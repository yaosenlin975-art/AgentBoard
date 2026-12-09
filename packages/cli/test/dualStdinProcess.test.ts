/**
 * de4da0af：双 stdin 通道静默丢卡的进程级黑盒回归（spawn 真实进程 + 真实管道 stdin）。
 *
 * 根因：readAllStdin 一次性挂 data/end 监听；stdin 是单消费流，第二次读取挂在已结束的流上
 * 永不 resolve，事件循环排空后进程 exit 0、stdout/stderr 全空、服务端 0 请求（修复前实测）。
 * 修复：create-issue --title-stdin×--description-stdin、ask --context-stdin×--checkpoint-stdin
 * 在任何 stdin 读取与网络调用之前拒绝（退出码 1 / 3）。
 *
 * 断言含 stdout / stderr / exit 三元组与请求计数；单通道正例防误伤；doctor 三态同文件进程级覆盖。
 * 未构建 dist 时跳过（与 entry.test.ts 同款守卫）。
 * 注意：必须用异步 spawn——spawnSync 会阻塞父进程事件循环，进程内 mock server 将无法应答。
 */
process.env.KB_CLI_SKIP_CWD_WORKSPACE_HEADER = '1';
import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const distIndex = fileURLToPath(new URL('../dist/index.js', import.meta.url));

const WS = { id: 'ws1', name: '前端', created_at: 1 };
/** 工作区登记路径：doctor 用例把它设成子进程 cwd，令 findCurrentWorkspace 命中 */
let wsPath = 'D:/ws/frontend';

const issueBody = (title: string, description: string) => ({
  id: 'iss1', workspace_id: 'ws1', title, description, priority: '中', labels: [],
  status: '待规划', sort_order: 0, claimed_by: null, claimed_at: null, session_id: null,
  comment_count: 0, created_at: 1, updated_at: 1,
});

let server: Server;
let base = '';
let calls: Array<{ method: string; url: string; body: unknown }> = [];
let storedTitle = '';
let storedDescription = '';

beforeEach(async () => {
  calls = [];
  storedTitle = '';
  storedDescription = '';
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(c as Buffer));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: unknown;
      try { body = raw === '' ? undefined : JSON.parse(raw); } catch { body = raw; }
      calls.push({ method: req.method ?? '', url: req.url ?? '', body });
      res.setHeader('content-type', 'application/json');
      res.setHeader('x-agentboard-version', '0.1.0');
      const url = req.url ?? '';
      if (req.method === 'GET' && url.split('?')[0] === '/api/version') {
        res.writeHead(200); res.end(JSON.stringify({ name: 'agentboard-server', version: '0.1.0', pid: 4242, instance_id: 'proc-test' })); return;
      }
      if (req.method === 'GET' && url.split('?')[0] === '/api/workspaces') {
        res.writeHead(200); res.end(JSON.stringify([{ ...WS, path: wsPath }])); return;
      }
      if (req.method === 'POST' && url === '/api/issues') {
        const b = body as { title?: string; description?: string };
        storedTitle = b.title ?? '';
        storedDescription = b.description ?? '';
        res.writeHead(201); res.end(JSON.stringify(issueBody(storedTitle, storedDescription))); return;
      }
      if (req.method === 'GET' && url === '/api/issues/iss1') {
        res.writeHead(200); res.end(JSON.stringify(issueBody(storedTitle, storedDescription))); return;
      }
      res.writeHead(404); res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'mock 未匹配' } }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  wsPath = 'D:/ws/frontend';
});

interface RunOpts { input?: string; cwd?: string; env?: Record<string, string | undefined> }

/** 异步 spawn 真进程：父进程事件循环保持可服务 mock server，20s 超时强杀防挂 */
function run(args: string[], opts: RunOpts = {}) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
    const env: NodeJS.ProcessEnv = { ...process.env, ...opts.env };
    if (opts.env && !opts.env.AGENTBOARD_WORKSPACE_ID) delete env.AGENTBOARD_WORKSPACE_ID;
    const child = spawn(process.execPath, [distIndex, ...args], { env, cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d: string) => { stdout += d; });
    child.stderr.on('data', (d: string) => { stderr += d; });
    const timer = setTimeout(() => child.kill(), 20_000);
    child.on('close', (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
    child.stdin.end(opts.input ?? '');
  });
}

const kb = (args: string[], opts: RunOpts = {}) => run(['--server', base, ...args], opts);

describe.skipIf(!existsSync(distIndex))('进程级：stdin 单通道纪律（真实管道）', () => {
  // 反例（修复前实测）：status=0、stdout=''、stderr=''、calls=[] —— 静默成功丢卡。
  it('create-issue --title-stdin --description-stdin → 退出 1、stderr 明确互斥、服务端 0 请求', async () => {
    const t = await kb(['create-issue', 'ws1', '--title-stdin', '--description-stdin', '--allow-empty'], { input: '标题A\n描述B\n' });
    expect(t.status).toBe(1);
    expect(t.stdout).toBe('');
    expect(t.stderr).toContain('--title-stdin 与 --description-stdin 互斥：stdin 只能被消费一次');
    expect(calls).toHaveLength(0);
  }, 30_000);

  it('ask --context-stdin --checkpoint-stdin → 退出 3、stderr 明确互斥、服务端 0 请求', async () => {
    const t = await kb(['ask', 'iss1', '--question', 'Q？', '--option', 'A|a', '--option', 'B|b',
      '--context-stdin', '--checkpoint-stdin'], { input: '背景\n{"x":1}\n' });
    expect(t.status).toBe(3);
    expect(t.stdout).toBe('');
    expect(t.stderr).toContain('--context-stdin 与 --checkpoint-stdin 互斥：stdin 只能被消费一次');
    expect(calls).toHaveLength(0);
  }, 30_000);

  it('单通道 --title-stdin + -d 正常建卡：exit 0、stdout 回执、POST 标题来自管道', async () => {
    const t = await kb(['create-issue', 'ws1', '--title-stdin', '-d', '描述B'], { input: '标题A\n' });
    expect(t.status).toBe(0);
    expect(t.stdout).not.toBe('');
    expect(t.stderr).toBe('');
    const post = calls.find(c => c.method === 'POST' && c.url === '/api/issues');
    expect((post?.body as { title?: string }).title).toBe('标题A');
    expect((post?.body as { description?: string }).description).toBe('描述B');
  }, 30_000);

  it('单通道位置标题 + --description-stdin 正常建卡：描述来自管道且保真', async () => {
    const t = await kb(['create-issue', 'ws1', '标题C', '--description-stdin'], { input: '第一行\n第二行\n' });
    expect(t.status).toBe(0);
    expect(t.stdout).not.toBe('');
    expect(t.stderr).not.toContain('ERROR');
    const post = calls.find(c => c.method === 'POST' && c.url === '/api/issues');
    expect((post?.body as { description?: string }).description).toBe('第一行\n第二行');
  }, 30_000);
});

describe.skipIf(!existsSync(distIndex))('进程级：doctor 三态（CLI 失败 / 正常 / 仅 MCP 缺失）', () => {
  it('CLI 失败：服务不可达 → 退出 1 且 --raw-json 仍有结构化诊断（无静默）', async () => {
    const t = await run(['--server', 'http://127.0.0.1:1', '--raw-json', 'doctor'], { env: { KB_AGENT: 'proc-stdin-test' } });
    expect(t.status).toBe(1);
    const parsed = JSON.parse(t.stdout) as { ok: boolean; server: { reachable: boolean }; issues: string[] };
    expect(parsed.ok).toBe(false);
    expect(parsed.server.reachable).toBe(false);
    expect(parsed.issues.length).toBeGreaterThan(0);
  }, 30_000);

  it('正常：服务可达 + 工作区命中 + 环境变量已绑定 → 退出 0 且无 AGENTBOARD_WORKSPACE_ID 告警', async () => {
    const wsDir = mkdtempSync(join(tmpdir(), 'kb-proc-ws-'));
    wsPath = wsDir;
    try {
      const t = await kb(['--raw-json', 'doctor'], { cwd: wsDir, env: { AGENTBOARD_WORKSPACE_ID: WS.id } });
      expect(t.status).toBe(0);
      const parsed = JSON.parse(t.stdout) as { ok: boolean; warnings: string[]; environment: { matched_workspace: string | null } };
      expect(parsed.ok).toBe(true);
      expect(parsed.environment.matched_workspace).toBe('前端');
      expect(parsed.warnings.some(w => w.includes('AGENTBOARD_WORKSPACE_ID'))).toBe(false);
    } finally {
      rmSync(wsDir, { recursive: true, force: true });
    }
  }, 30_000);

  it('仅 MCP 缺失：AGENTBOARD_WORKSPACE_ID 未设置 → 退出 0、警告含 setx 修复命令、不再罗列工作区长列表', async () => {
    const wsDir = mkdtempSync(join(tmpdir(), 'kb-proc-ws-'));
    wsPath = wsDir;
    try {
      const t = await kb(['doctor'], { cwd: wsDir, env: { KB_OUTPUT: 'legacy' } });
      expect(t.status).toBe(0);
      expect(t.stdout).toContain('AGENTBOARD_WORKSPACE_ID 未设置');
      expect(t.stdout).toContain('kb CLI 不受影响');
      expect(t.stdout).toContain('setx AGENTBOARD_WORKSPACE_ID <id>');
      expect(t.stdout).not.toContain('当前可用：');
    } finally {
      rmSync(wsDir, { recursive: true, force: true });
    }
  }, 30_000);
});