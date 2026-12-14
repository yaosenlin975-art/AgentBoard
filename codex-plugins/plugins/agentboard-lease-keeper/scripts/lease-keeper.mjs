#!/usr/bin/env node
/**
 * AgentBoard 租约保活（Codex 插件）——只做「拉起 / 停止 kb CLI」这一件事。
 *
 * 心跳、fence、退出释放**全部复用 `kb heartbeat`**（packages/cli/src/commands/heartbeat.ts），插件不重复实现：
 * - start：在会话 cwd 起一个 detached 的 `kb heartbeat --all --watch --stop-file <file>`；
 * - stop ：写停止文件 → watcher 1 秒内检测到 → 优雅退出并释放它**自己成功续租过**的占用
 *          （Windows 无法向别的进程投递 SIGTERM，所以用停止文件而不是 kill）。
 *
 * 任何失败都只写 stderr 并以 0 退出：保活失败不该打断会话，占用由服务端
 * 「租约到期 + 15 分钟宽限期」周期扫描兜底。
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const mode = process.argv[2] ?? 'start';

async function readHookPayload() {
  if (process.stdin.isTTY) return {};
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (raw === '') return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function dataDir() {
  const configured = process.env.PLUGIN_DATA?.trim();
  const dir = configured !== undefined && configured !== '' ? configured : join(tmpdir(), 'agentboard-lease-keeper');
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** 子代理 hook 的 session_id 是父会话 id；带上 agent_id 才不会让一个子代理的 stop 停掉父会话的 watcher */
const sessionKey = (payload) => {
  const parts = [payload.session_id ?? 'default', payload.agent_id ?? payload.subagent_id]
    .filter((part) => part !== undefined && part !== null && part !== '')
    .map((part) => String(part).replace(/[^A-Za-z0-9_-]/g, '_'));
  return parts.join('_');
};
const stateFile = (dir, key) => join(dir, `keeper-${key}.json`);
const stopFile = (dir, key) => join(dir, `keeper-${key}.stop`);
const quote = (value) => (/[\s"]/.test(value) ? `"${value.replace(/"/g, '\\"')}"` : value);

/** kb 可执行名：KB_CLI 覆盖 > Windows 的 kb.cmd > POSIX 的 kb */
function cliCommand() {
  const override = process.env.KB_CLI?.trim();
  if (override !== undefined && override !== '') return override;
  return process.platform === 'win32' ? 'kb.cmd' : 'kb';
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readState(file) {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

async function start() {
  const payload = await readHookPayload();
  const dir = dataDir();
  const key = sessionKey(payload);
  const state = stateFile(dir, key);
  const previous = readState(state);
  if (previous?.pid !== undefined && isAlive(previous.pid)) {
    process.stderr.write(`[lease-keeper] 已在运行 pid=${previous.pid}，不重复拉起\n`);
    return;
  }
  const stop = stopFile(dir, key);
  rmSync(stop, { force: true });
  const cwd = typeof payload.cwd === 'string' && payload.cwd !== '' ? payload.cwd : process.cwd();
  const args = ['heartbeat', '--all', '--watch', '--stop-file', stop];
  const command = cliCommand();
  // Windows：.cmd 只能经 shell 拉起（Node 拒绝直接 spawn .cmd），参数逐个加引号防空格
  const child = process.platform === 'win32'
    ? spawn([command, ...args.map(quote)].join(' '), { cwd, detached: true, stdio: 'ignore', shell: true, env: process.env })
    : spawn(command, args, { cwd, detached: true, stdio: 'ignore', env: process.env });
  child.unref();
  writeFileSync(state, JSON.stringify({ pid: child.pid, stop_file: stop, cwd, started_at: Date.now() }), 'utf8');
  process.stderr.write(`[lease-keeper] started pid=${child.pid} cwd=${cwd} stop_file=${stop}\n`);
}

async function stop() {
  const payload = await readHookPayload();
  const dir = dataDir();
  const key = sessionKey(payload);
  const state = stateFile(dir, key);
  const stop = stopFile(dir, key);
  writeFileSync(stop, `stop ${Date.now()}`, 'utf8');
  // 等 watcher 优雅退出（它退出时会释放自己续租过的占用）；超时也不强杀，状态文件留着无害
  const deadline = Date.now() + 8_000;
  let exited = false;
  while (Date.now() < deadline) {
    const current = readState(state);
    if (current?.pid === undefined || !isAlive(current.pid)) {
      exited = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (exited) rmSync(state, { force: true });
  process.stderr.write(`[lease-keeper] stop requested（watcher ${exited ? '已退出' : '仍在退出中'}）\n`);
}

try {
  if (mode === 'stop') await stop();
  else await start();
} catch (error) {
  process.stderr.write(`[lease-keeper] ${mode} 失败：${error instanceof Error ? error.message : String(error)}\n`);
}
