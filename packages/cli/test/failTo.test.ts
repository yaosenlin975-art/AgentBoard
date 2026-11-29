/**
 * CLI-4：kb fail --to <状态> 与 --fence 显式值（含 --ids-file 批量）。
 */
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main } from '../src/index.js';

const ID = 'iss1';
const OTHER = 'iss2';
const ISSUE = {
  id: ID, workspace_id: 'ws1', title: 'fail 卡', description: '', priority: '高', labels: [],
  status: '进行中', sort_order: 0, parent_issue_id: null, claimed_by: 'kb-cli', claimed_at: 1,
  session_id: null, comment_count: 0, created_at: 1, updated_at: 2, due_date: null, due_time: null,
};

let server: Server;
let base = '';
let calls: Array<{ method: string; url: string; body: unknown }> = [];
let cwd: string;
let oldCwd: string;

beforeEach(async () => {
  calls = [];
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c as Buffer));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: unknown;
      try { body = raw === '' ? undefined : JSON.parse(raw); } catch { body = raw; }
      calls.push({ method: req.method ?? '', url: req.url ?? '', body });
      const url = req.url ?? '';
      const reply = req.method === 'POST' && /^\/api\/issues\/[^/]+\/fail$/.test(url)
        ? { status: 200, body: { ...ISSUE, status: '待规划', claimed_by: null } }
        : req.method === 'GET' && url.split('?')[0] === '/api/workspaces'
          ? { status: 200, body: [{ id: 'ws1', name: '空间', path: cwd, created_at: 1 }] }
          : url.startsWith('/api/issues/')
            ? { status: 200, body: ISSUE }
            : undefined;
      if (!reply) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'mock 未匹配' } }));
        return;
      }
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  oldCwd = process.cwd();
  cwd = mkdtempSync(join(tmpdir(), 'kb-fail-to-'));
  process.chdir(cwd);
});

afterEach(async () => {
  process.chdir(oldCwd);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(cwd, { recursive: true, force: true });
});

const run = async (args: string[]) => {
  const out: string[] = []; const err: string[] = [];
  const io = { write: (s: string) => { out.push(s); }, writeErr: (s: string) => { err.push(s); }, readStdin: async () => '' };
  const code = await main(['node', 'kb', '--server', base, ...args], io);
  return { code, out: out.join(''), err: err.join('') };
};

describe('kb fail --to / --fence', () => {
  it('--to 进入请求体 to_status', async () => {
    const result = await run(['fail', ID, '--reason', '受阻', '--to', '待规划']);
    expect(result.code).toBe(0);
    const call = calls.find((c) => c.url === `/api/issues/${ID}/fail`);
    expect((call!.body as { to_status?: string }).to_status).toBe('待规划');
  });

  it('不带 --to 时请求体无 to_status', async () => {
    const result = await run(['fail', ID, '--reason', '受阻']);
    expect(result.code).toBe(0);
    const call = calls.find((c) => c.url === `/api/issues/${ID}/fail`);
    expect((call!.body as { to_status?: string }).to_status).toBeUndefined();
  });

  it('--fence 显式值优先于本地 claim 文件', async () => {
    mkdirSync(join(cwd, '.agentboard', 'claims'), { recursive: true });
    writeFileSync(join(cwd, '.agentboard', 'claims', `${ID}.json`), JSON.stringify({
      issue_id: ID, fence: 3, agent_id: 'kb-cli', claimed_at: 1, base,
    }), 'utf8');
    const result = await run(['fail', ID, '--reason', '受阻', '--fence', '7']);
    expect(result.code).toBe(0);
    const call = calls.find((c) => c.url === `/api/issues/${ID}/fail`);
    expect((call!.body as { fence?: number }).fence).toBe(7);
  });

  it('--ids-file 批量同样支持 --to，且不接受 --fence', async () => {
    writeFileSync(join(cwd, 'ids.txt'), `${ID}\n${OTHER}\n`, 'utf8');
    const result = await run(['fail', '--ids-file', 'ids.txt', '--reason', '批量受阻', '--to', '待规划']);
    expect(result.code).toBe(0);
    const fails = calls.filter((c) => c.url.endsWith('/fail'));
    expect(fails).toHaveLength(2);
    for (const call of fails) expect((call.body as { to_status?: string }).to_status).toBe('待规划');
    expect((await run(['fail', '--ids-file', 'ids.txt', '--reason', 'x', '--fence', '1'])).code).toBe(1);
  });

  it('--fence 非法值退出 1', async () => {
    expect((await run(['fail', ID, '--reason', 'x', '--fence', 'abc'])).code).toBe(1);
  });
});
