/**
 * pi 适配器（卡 b48a2325）：注册表防漂移 + 命令行拼装 + 一次性文本模式行为。
 *
 * - 防漂移断言（SMART-CREATE-CB 同款做法）：pi 必须同时出现在 4 处注册点——
 *   ① ADAPTERS 注册表 / getAdapter；② DRAFT_ADAPTERS（草稿）；③ dispatchSchema.cli（派发）；
 *   ④ commentTriggers.RUNNABLE_CLIS（@pi 触发）。漏任何一处这里就红。
 * - 行为测试用 setSpawnFn 注入假进程（不依赖本机真实 pi）：`pi --print <prompt>` 的
 *   stdout 整体作为一个 text 事件在子进程退出后交付（streaming: 'none' 的一次性模式）。
 */
import { spawn as nodeSpawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ADAPTERS,
  PI_ADAPTER_ID,
  buildPiArgs,
  getAdapter,
  parsePiVersion,
  piAdapter,
  setSpawnFn,
  type AgentAdapter,
} from '@agentboard/adapters';
import { dispatchSchema, draftRequestSchema } from '../src/api/schemas.js';
import { DRAFT_ADAPTERS } from '../src/services/smartCreateDraft.js';
import { parseMentionedClis } from '../src/services/commentTriggers.js';
import { refreshClis } from '../src/services/cliDetect.js';
import { assertBuildFresh } from './helpers.js';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
// apps/server 测试运行时 import 的是 @agentboard/adapters 的 dist 产物；落后于 src 直接失败并给出重建命令
assertBuildFresh(join(repoRoot, 'packages/adapters'), 'pnpm --filter @agentboard/adapters build');

/* ---------- 假进程（参照 packages/adapters/test/helpers.ts 的 makeFakeChild 形态） ---------- */

interface FakeStdin extends EventEmitter {
  end: () => void;
  write: (chunk: string) => boolean;
  writable: boolean;
  destroyed: boolean;
}

interface FakeChild extends EventEmitter {
  pid: number;
  stdout: EventEmitter;
  stderr: EventEmitter;
  stdin: FakeStdin;
  kill: () => boolean;
}

function makeFakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.pid = 4242;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  const stdin = new EventEmitter() as FakeStdin;
  stdin.end = () => {};
  stdin.write = () => true;
  stdin.writable = true;
  stdin.destroyed = false;
  child.stdin = stdin;
  child.kill = () => true;
  return child;
}

function autoChild(lines: Array<{ source: 'stdout' | 'stderr'; text: string }>, code: number | null): FakeChild {
  const child = makeFakeChild();
  queueMicrotask(() => {
    for (const l of lines) child[l.source].emit('data', Buffer.from(l.text));
    child.emit('exit', code);
    child.emit('close', code);
  });
  return child;
}

/** 本测试注入的 spawn 调用记录（cmd/args/cwd），供参数拼装断言 */
const spawnCalls: Array<{ cmd: string; args: string[]; cwd: string }> = [];

/** 假 spawn：where/which 只认 pi（其余 CLI 一律未安装），--print 调用回给定的 stdout 文本 */
function injectFakeSpawn(piStdout: string, piExitCode: number | null = 0): void {
  setSpawnFn((cmd, args, options) => {
    spawnCalls.push({ cmd, args, cwd: options.cwd });
    if (cmd === 'where' || cmd === 'which') {
      return args[0] === 'pi'
        ? autoChild([{ source: 'stdout', text: process.platform === 'win32' ? 'C:\\fake\\pi.cmd' : 'C:\\fake\\pi' }], 0)
        : autoChild([], 0);
    }
    if (args.includes('--version')) return autoChild([{ source: 'stdout', text: 'pi 1.2.3 (node v22)' }], 0);
    if (args.includes('--print')) return autoChild([{ source: 'stdout', text: piStdout }], piExitCode);
    return autoChild([], 0);
  });
}

afterEach(() => {
  spawnCalls.length = 0;
  // 还原真实 spawn，避免泄漏到同文件后续用例（vitest 按文件隔离，不加也安全，属卫生措施）
  setSpawnFn((cmd, args, options) => nodeSpawn(cmd, args, options));
});

/* ---------- ① 注册表：ADAPTERS / getAdapter ---------- */

describe('pi 注册表防漂移（卡 b48a2325）', () => {
  it('ADAPTERS 注册表包含 pi，getAdapter 能解析回来', () => {
    expect(ADAPTERS.map((a) => a.id)).toEqual(['codebuddy', 'codex', 'opencode', 'dsh', PI_ADAPTER_ID]);
    const resolved: AgentAdapter = getAdapter(PI_ADAPTER_ID);
    expect(resolved.displayName).toBe('Pi');
    expect(resolved.supportsModelSelection).toBe(false);
  });

  it('② DRAFT_ADAPTERS 包含 pi，且 draftRequestSchema 接受 pi 拒绝未知值', () => {
    expect([...DRAFT_ADAPTERS]).toEqual(['dsh', 'codex', 'opencode', 'codebuddy', 'pi']);
    expect(draftRequestSchema.safeParse({ workspace_id: 'w', requirement: 'r', adapter: 'pi' }).success).toBe(true);
    expect(draftRequestSchema.safeParse({ workspace_id: 'w', requirement: 'r', adapter: 'cursor' }).success).toBe(false);
  });

  it('③ dispatchSchema.cli 接受 pi、拒绝清单外的 cli', () => {
    expect(dispatchSchema.safeParse({ cli: 'pi', prompt: '你好' }).success).toBe(true);
    expect(dispatchSchema.safeParse({ cli: 'pi2', prompt: '你好' }).success).toBe(false);
  });

  it('④ commentTriggers.RUNNABLE_CLIS：@pi 触发、user@pi（邮件形态）不触发', () => {
    expect(parseMentionedClis('请 @pi 帮忙看下')).toEqual(['pi']);
    expect(parseMentionedClis('user@pi 是邮件不是指令')).toEqual([]);
  });
});

/* ---------- /api/clis 数据源接线：refreshClis 默认吃 ADAPTERS ---------- */

describe('pi 经 refreshClis 进入 /api/clis 数据源', () => {
  beforeEach(() => {
    injectFakeSpawn('');
  });

  it('pi 出现在 CLI 清单且 installed/version 来自真实探测路径', async () => {
    const list = await refreshClis();
    const pi = list.find((cli) => cli.id === PI_ADAPTER_ID);
    expect(pi).toMatchObject({
      displayName: 'Pi',
      installed: true,
      version: '1.2.3',
      supportsModelSelection: false,
      streaming: 'none',
    });
  });
});

/* ---------- ② 命令行拼装（纯函数） ---------- */

describe('buildPiArgs / parsePiVersion', () => {
  it('命令行拼装：pi --print <prompt>，prompt 为单个 argv 直传', () => {
    expect(buildPiArgs({ prompt: '你好' })).toEqual(['--print', '你好']);
  });

  it('prompt 含引号/换行/前导连字符时不做 shell 拆分（单 argv 语义）', () => {
    const prompt = '"多行"\n第二行 --looks-like-flag';
    const args = buildPiArgs({ prompt });
    expect(args).toHaveLength(2);
    expect(args[1]).toBe(prompt);
  });

  it('parsePiVersion 提取 semver；无版本号返回 null', () => {
    expect(parsePiVersion('pi 1.2.3 (node v22)')).toBe('1.2.3');
    expect(parsePiVersion('not a version')).toBeNull();
    expect(parsePiVersion('')).toBeNull();
  });
});

/* ---------- ③ 适配器能力位与 listModels ---------- */

describe('piAdapter 能力位', () => {
  it('模型只读、图片不支持、流式粒度 none（一次性整段交付）', () => {
    expect(piAdapter.id).toBe(PI_ADAPTER_ID);
    expect(piAdapter.streaming).toBe('none');
    expect(piAdapter.supportsModelSelection).toBe(false);
    expect(piAdapter.supportsImageInput(undefined)).toBe(false);
  });

  it('listModels 不抛错，返回静态空清单', async () => {
    await expect(piAdapter.listModels()).resolves.toEqual([]);
  });

  it('带图片附件的请求在入口被拒（IMAGE_DELIVERY_UNVERIFIED）', () => {
    expect(() =>
      piAdapter.runTurn({
        cwd: process.cwd(),
        prompt: 'p',
        attachments: [{ path: 'a.png', mimeType: 'image/png' }],
      }),
    ).toThrow('IMAGE_DELIVERY_UNVERIFIED');
  });
});

/* ---------- ④ runTurn 一次性文本模式（假 spawn，不依赖真实 pi） ---------- */

describe('piAdapter.runTurn（--print 一次性模式）', () => {
  let cwd: string;

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'pi-adapter-test-'));
  });

  afterAll(() => {
    rmSync(cwd, { force: true, recursive: true });
  });

  it('子进程退出后把 stdout 整体作为一个 text 事件交付，并以真实退出码收尾', async () => {
    injectFakeSpawn('你好，我是 pi\n第二行回复');
    const events: Array<{ type: string; delta?: string; exitCode?: number }> = [];
    const handle = piAdapter.runTurn({ cwd, prompt: '介绍你自己' });
    handle.onEvent((e) => events.push(e as never));
    const result = await handle.result;
    expect(events).toEqual([
      { type: 'text', delta: '你好，我是 pi\n第二行回复' },
      { type: 'end', exitCode: 0 },
    ]);
    expect(result).toEqual({ exitCode: 0, adapterSessionId: null });
    // 参数拼装与 cwd 传递：--print 后紧跟完整 prompt；CLI 形态（pi / pi.cmd 垫片）交给 resolveSpawnForm
    const turn = spawnCalls.find((c) => c.args.includes('--print'));
    expect(turn).toBeDefined();
    const flagIndex = turn!.args.indexOf('--print');
    expect(turn!.args.slice(flagIndex)).toEqual(['--print', '介绍你自己']);
    expect(turn!.cwd).toBe(cwd);
  });

  it('非零退出：无 text 事件，end 带真实退出码', async () => {
    injectFakeSpawn('', 3);
    const events: Array<{ type: string; delta?: string; exitCode?: number }> = [];
    const handle = piAdapter.runTurn({ cwd, prompt: 'p' });
    handle.onEvent((e) => events.push(e as never));
    const result = await handle.result;
    expect(result.exitCode).toBe(3);
    expect(events.some((e) => e.type === 'text')).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: 'end', exitCode: 3 });
  });

  it('pi 未安装（spawn ENOENT）：发诊断 error 事件并以 -1 收尾，不挂起', async () => {
    setSpawnFn((_cmd, _args, _options) => {
      const child = makeFakeChild();
      queueMicrotask(() => child.emit('error', Object.assign(new Error('spawn pi ENOENT'), { code: 'ENOENT' })));
      return child;
    });
    const events: Array<{ type: string; message?: string; exitCode?: number }> = [];
    const handle = piAdapter.runTurn({ cwd, prompt: 'p' });
    handle.onEvent((e) => events.push(e as never));
    const result = await handle.result;
    expect(result.exitCode).toBe(-1);
    expect(result.adapterSessionId).toBeNull();
    expect(events.at(-1)).toMatchObject({ type: 'end', exitCode: -1 });
    expect(events.some((e) => e.type === 'error' && (e.message ?? '').includes('spawn 失败'))).toBe(true);
  });
});
