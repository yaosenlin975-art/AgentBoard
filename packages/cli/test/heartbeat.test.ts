/**
 * LEASE-EXPIRY：`kb heartbeat` 占用续租 + `--watch` 退出释放。
 *
 * 覆盖：
 * 1. 单卡续租带本地 fence；无本地记录按软模式不带 fence；
 * 2. `--all` 只续租当前身份、结构合法的记录（他人身份 / 损坏文件一律跳过，不误动）；
 * 3. `--watch` 收到 SIGINT 后释放**本进程成功续租过的**占用（带 workspace_id + fence）并清本地记录；
 * 4. `--no-release-on-exit` 不释放；续租失败的占用不会被退出释放（防误释放）。
 */
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main } from '../src/index.js';

interface Recorded { method: string; url: string; body: unknown; }

const AGENT = 'agent-hb';
const OTHER = 'agent-other';

let server: Server;
let base = '';
let calls: Recorded[] = [];
let handler: (method: string, url: string, body: unknown) => { status: number; body?: unknown } | undefined = () => undefined;
let cwd: string;
let oldCwd: string;
let oldAgent: string | undefined;

beforeEach(async () => {
  calls = [];
  handler = () => undefined;
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c as Buffer));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: unknown;
      try { body = raw === '' ? undefined : JSON.parse(raw); } catch { body = raw; }
      calls.push({ method: req.method ?? '', url: req.url ?? '', body });
      const reply = handler(req.method ?? '', req.url ?? '', body);
      if (!reply) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'mock 未匹配' } }));
        return;
      }
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.end(reply.body === undefined ? '' : JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  oldCwd = process.cwd();
  cwd = mkdtempSync(join(tmpdir(), 'kb-heartbeat-'));
  process.chdir(cwd);
  oldAgent = process.env.KB_AGENT;
  process.env.KB_AGENT = AGENT;
});

afterEach(async () => {
  process.chdir(oldCwd);
  if (oldAgent === undefined) delete process.env.KB_AGENT;
  else process.env.KB_AGENT = oldAgent;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(cwd, { recursive: true, force: true });
});

const claimsDir = () => join(cwd, '.agentboard', 'claims');
const claimFile = (id: string) => join(claimsDir(), `${id}.json`);

function writeClaim(id: string, over: Record<string, unknown> = {}): void {
  mkdirSync(claimsDir(), { recursive: true });
  writeFileSync(claimFile(id), JSON.stringify({
    issue_id: id, fence: 3, agent_id: AGENT, claimed_at: 1, base, ...over,
  }), 'utf8');
}

const run = async (args: string[]) => {
  const out: string[] = []; const err: string[] = [];
  const io = { write: (s: string) => { out.push(s); }, writeErr: (s: string) => { err.push(s); }, readStdin: async () => '' };
  const code = await main(['node', 'kb', '--server', base, ...args], io);
  return { code, out: out.join(''), err: err.join('') };
};

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('等待超时');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const heartbeatOk = (fence = 3) => ({
  status: 200,
  body: { claimed_by: AGENT, claim_fence: fence, claim_lease_until: Date.now() + 900_000, last_heartbeat_at: Date.now(), stop_requested: false },
});

describe('kb heartbeat 单次续租', () => {
  it('带本地 fence 续租；输出 OK 记录', async () => {
    handler = (method, url) => (method === 'POST' && url === '/api/issues/iss-1/heartbeat' ? heartbeatOk() : undefined);
    writeClaim('iss-1');
    const result = await run(['heartbeat', 'iss-1']);
    expect(result.code).toBe(0);
    const call = calls.find((c) => c.url === '/api/issues/iss-1/heartbeat');
    expect(call?.body).toEqual({ agent_id: AGENT, fence: 3 });
    expect(result.out).toContain('OK heartbeat id=iss-1');
  });

  it('无本地记录：软模式不带 fence', async () => {
    handler = (method, url) => (method === 'POST' && url === '/api/issues/iss-2/heartbeat' ? heartbeatOk(1) : undefined);
    const result = await run(['heartbeat', 'iss-2']);
    expect(result.code).toBe(0);
    const call = calls.find((c) => c.url === '/api/issues/iss-2/heartbeat');
    expect((call?.body as { fence?: number }).fence).toBeUndefined();
  });

  it('单卡续租被拒（409）→ 退出码 2，不写任何释放', async () => {
    handler = (method, url) => (method === 'POST' && url === '/api/issues/iss-3/heartbeat'
      ? { status: 409, body: { error: { code: 'NOT_TASK_OWNER', message: '只有当前占用者可续租' } } }
      : undefined);
    writeClaim('iss-3');
    const result = await run(['heartbeat', 'iss-3']);
    expect(result.code).toBe(2);
    expect(calls.some((c) => c.url.includes('/release'))).toBe(false);
  });

  it('--all：只续租当前身份且结构合法的记录', async () => {
    handler = (method, url) => (method === 'POST' && url.endsWith('/heartbeat') ? heartbeatOk() : undefined);
    writeClaim('iss-mine');
    writeClaim('iss-other', { agent_id: OTHER });
    mkdirSync(claimsDir(), { recursive: true });
    writeFileSync(claimFile('iss-broken'), '{ not json', 'utf8');

    const result = await run(['heartbeat', '--all']);
    expect(result.code).toBe(0);
    const beaten = calls.filter((c) => c.url.endsWith('/heartbeat')).map((c) => c.url);
    expect(beaten).toEqual(['/api/issues/iss-mine/heartbeat']);
  });

  it('--all 且本机无记录 → 参数错误退出码 1', async () => {
    const result = await run(['heartbeat', '--all']);
    expect(result.code).toBe(1);
    expect(result.err).toContain('没有当前身份的占用记录');
  });
});

describe('kb heartbeat --watch 退出释放', () => {
  it('SIGINT 后释放本进程续租过的占用（带 workspace_id + fence）并清本地记录', async () => {
    handler = (method, url) => {
      if (method === 'POST' && url === '/api/issues/iss-1/heartbeat') return heartbeatOk(5);
      if (method === 'GET' && url === '/api/issues/iss-1') {
        return { status: 200, body: { id: 'iss-1', workspace_id: 'ws1', status: '进行中', claimed_by: AGENT } };
      }
      if (method === 'POST' && url === '/api/issues/iss-1/release') {
        return { status: 200, body: { id: 'iss-1', workspace_id: 'ws1', status: '待规划', claimed_by: null } };
      }
      return undefined;
    };
    writeClaim('iss-1', { fence: 5 });

    const pending = run(['heartbeat', '--all', '--watch', '--interval', '3600']);
    await waitFor(() => calls.some((c) => c.url === '/api/issues/iss-1/heartbeat'));
    process.emit('SIGINT');
    const result = await pending;

    expect(result.code).toBe(0);
    const release = calls.find((c) => c.url === '/api/issues/iss-1/release');
    expect(release?.body).toMatchObject({ agent_id: AGENT, workspace_id: 'ws1', fence: 5 });
    expect(existsSync(claimFile('iss-1'))).toBe(false);
  });

  it('续租失败的占用不会被退出释放（防误释放）', async () => {
    handler = (method, url) => {
      if (method === 'POST' && url === '/api/issues/iss-lost/heartbeat') {
        return { status: 409, body: { error: { code: 'NOT_TASK_OWNER', message: '只有当前占用者可续租' } } };
      }
      return undefined;
    };
    writeClaim('iss-lost');

    const pending = run(['heartbeat', '--all', '--watch', '--interval', '3600']);
    await waitFor(() => calls.some((c) => c.url === '/api/issues/iss-lost/heartbeat'));
    process.emit('SIGINT');
    const result = await pending;

    expect(result.code).toBe(0);
    expect(calls.some((c) => c.url.includes('/release'))).toBe(false);
    expect(existsSync(claimFile('iss-lost'))).toBe(true);
  });

  it('--no-release-on-exit：退出不释放', async () => {
    handler = (method, url) => (method === 'POST' && url === '/api/issues/iss-1/heartbeat' ? heartbeatOk(5) : undefined);
    writeClaim('iss-1', { fence: 5 });

    const pending = run(['heartbeat', '--all', '--watch', '--interval', '3600', '--no-release-on-exit']);
    await waitFor(() => calls.some((c) => c.url === '/api/issues/iss-1/heartbeat'));
    process.emit('SIGINT');
    const result = await pending;

    expect(result.code).toBe(0);
    expect(calls.some((c) => c.url.includes('/release'))).toBe(false);
    expect(existsSync(claimFile('iss-1'))).toBe(true);
  });

  it('占用已被别人接走：退出释放前复核占用者，不误释放', async () => {
    handler = (method, url) => {
      if (method === 'POST' && url === '/api/issues/iss-1/heartbeat') return heartbeatOk(5);
      if (method === 'GET' && url === '/api/issues/iss-1') {
        return { status: 200, body: { id: 'iss-1', workspace_id: 'ws1', status: '进行中', claimed_by: OTHER } };
      }
      return undefined;
    };
    writeClaim('iss-1', { fence: 5 });

    const pending = run(['heartbeat', '--all', '--watch', '--interval', '3600']);
    await waitFor(() => calls.some((c) => c.url === '/api/issues/iss-1/heartbeat'));
    process.emit('SIGINT');
    const result = await pending;

    expect(result.code).toBe(0);
    expect(calls.some((c) => c.url.includes('/release'))).toBe(false);
    expect(result.err).toContain('跳过退出释放');
  });

  it('--stop-file：停止文件出现即优雅退出并释放（Windows 跨进程停止）', async () => {
    handler = (method, url) => {
      if (method === 'POST' && url === '/api/issues/iss-1/heartbeat') return heartbeatOk(5);
      if (method === 'GET' && url === '/api/issues/iss-1') {
        return { status: 200, body: { id: 'iss-1', workspace_id: 'ws1', status: '进行中', claimed_by: AGENT } };
      }
      if (method === 'POST' && url === '/api/issues/iss-1/release') {
        return { status: 200, body: { id: 'iss-1', workspace_id: 'ws1', status: '待规划', claimed_by: null } };
      }
      return undefined;
    };
    writeClaim('iss-1', { fence: 5 });
    const stopFile = join(cwd, 'stop.flag');

    const pending = run(['heartbeat', '--all', '--watch', '--interval', '3600', '--stop-file', stopFile]);
    await waitFor(() => calls.some((c) => c.url === '/api/issues/iss-1/heartbeat'));
    writeFileSync(stopFile, 'stop', 'utf8');
    const result = await pending;

    expect(result.code).toBe(0);
    expect(calls.some((c) => c.url === '/api/issues/iss-1/release')).toBe(true);
    expect(existsSync(claimFile('iss-1'))).toBe(false);
  });
});
import { mkdirSync, mkdtempSync, existsSync, rmSync, writeFileSync } from 'node:fs';


describe('LEASE-EXPIRY：任意 kb 命令顺带续租', () => {
  const UUID = '11111111-1111-4111-8111-111111111111';

  const ok = (fence = 3) => ({
    status: 200,
    body: { claimed_by: AGENT, claim_fence: fence, claim_lease_until: Date.now() + 900000, last_heartbeat_at: Date.now() },
  });

  it('带本地占用记录的命令先续租再执行', async () => {
    handler = (method, url) => {
      if (method === 'GET' && url === '/api/issues/iss-auto') {
        return { status: 200, body: { id: 'iss-auto', workspace_id: 'ws1', status: '进行中', claimed_by: AGENT } };
      }
      if (method === 'POST' && url === '/api/issues/iss-auto/heartbeat') return ok();
      if (method === 'POST' && url === '/api/issues/iss-auto/release') {
        return { status: 200, body: { id: 'iss-auto', status: '待规划', claimed_by: null } };
      }
      return undefined;
    };
    writeClaim('iss-auto');

    const result = await run(['release', 'iss-auto']);
    expect(result.code).toBe(0);
    const beats = calls.filter((c) => c.method === 'POST' && c.url === '/api/issues/iss-auto/heartbeat');
    expect(beats).toHaveLength(1);
    expect(beats[0]!.body).toMatchObject({ agent_id: AGENT, fence: 3 });
    expect(calls.findIndex((c) => c.url === '/api/issues/iss-auto/heartbeat'))
      .toBeLessThan(calls.findIndex((c) => c.url === '/api/issues/iss-auto/release'));
  });

  it('短 id 命令按前缀命中本地占用记录，用完整 id 续租', async () => {
    const short = UUID.slice(0, 8);
    handler = (method, url) => {
      if (method === 'GET' && url.startsWith('/api/workspaces')) {
        return { status: 200, body: [{ id: 'ws1', name: 'ws1', path: cwd }] };
      }
      if (method === 'GET' && url.startsWith('/api/issues?workspace=')) {
        return { status: 200, body: [{ id: UUID, workspace_id: 'ws1', title: '续租探针', status: '进行中' }] };
      }
      if (method === 'GET' && (url === `/api/issues/${short}` || url === `/api/issues/${UUID}`)) {
        return { status: 200, body: { id: UUID, workspace_id: 'ws1', status: '进行中', claimed_by: AGENT } };
      }
      if (method === 'POST' && url === `/api/issues/${UUID}/heartbeat`) return ok();
      if (method === 'POST' && url === `/api/issues/${UUID}/release`) {
        return { status: 200, body: { id: UUID, status: '待规划', claimed_by: null } };
      }
      return undefined;
    };
    writeClaim(UUID);

    const result = await run(['release', short]);
    expect(result.code).toBe(0);
    expect(calls.filter((c) => c.url === `/api/issues/${UUID}/heartbeat`)).toHaveLength(1);
  });

  it('无本地占用记录不发心跳；heartbeat 命令自身不重复发', async () => {
    handler = (method, url) => (method === 'POST' && url === '/api/issues/iss-1/heartbeat' ? ok() : undefined);
    writeClaim('iss-1', { fence: 5 });

    const result = await run(['heartbeat', 'iss-1']);
    expect(result.code).toBe(0);
    expect(calls.filter((c) => c.url.endsWith('/heartbeat'))).toHaveLength(1);
  });
});
