/**
 * CLI-4：done 已生效但提交未完成（退出码 5）、COMMIT_NOTE / pending、close-record 回滚与 --fence。
 */
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main } from '../src/index.js';

const ID = 'iss1';
const ISSUE = {
  id: ID, workspace_id: 'ws1', title: 'done 卡', description: '', priority: '高', labels: [],
  status: '进行中', sort_order: 0, parent_issue_id: null, claimed_by: 'kb-cli', claimed_at: 1,
  session_id: null, comment_count: 0, created_at: 1, updated_at: 2, due_date: null, due_time: null,
};
const NOT_COMMITTED = {
  status: 'not-committed', reason: 'ZERO_HIT', note: '补救：git add -- src/feature.ts',
  pending: ['src/feature.ts', 'src/other.ts'],
};

type Reply = { status: number; body?: unknown; destroy?: boolean } | undefined;
let server: Server;
let base = '';
let calls: Array<{ method: string; url: string; body: unknown }> = [];
let handler: (method: string, url: string) => Reply = () => undefined;
let cwd: string;
let oldCwd: string;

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
      const reply = handler(req.method ?? '', req.url ?? '');
      if (reply?.destroy === true) { res.destroy(); return; }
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
  cwd = mkdtempSync(join(tmpdir(), 'kb-done-partial-'));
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

const doneOk = (extra: Record<string, unknown> = {}) => ({
  status: 200, body: { ...ISSUE, status: '待验收', claimed_by: null, ...extra },
});

describe('done 部分提交与回执', () => {
  it('not-committed：退出 5、回执带 pending 与 COMMIT_NOTE', async () => {
    handler = (m, u) => {
      if (m === 'POST' && u === `/api/issues/${ID}/done`) return doneOk({ git_commit: NOT_COMMITTED });
      return undefined;
    };
    const result = await run(['done', ID, '--notes', '完成', '--scope', 'src/feature.ts']);
    expect(result.code).toBe(5);
    expect(result.out).toContain('commit=not-committed');
    expect(result.out).toContain('pending=2');
    expect(result.out).toMatch(/COMMIT_NOTE \d+\n/);
    expect(result.out).toContain('补救：git add -- src/feature.ts');
  });

  it('committed：退出 0', async () => {
    handler = (m, u) => {
      if (m === 'POST' && u === `/api/issues/${ID}/done`) return doneOk({ git_commit: { status: 'committed', reason: null, note: null, pending: [] } });
      return undefined;
    };
    expect((await run(['done', ID, '--notes', '完成'])).code).toBe(0);
  });

  it('close-record + done 4xx：DELETE changelog 并提示已回滚', async () => {
    handler = (m, u) => {
      if (m === 'GET' && u === `/api/issues/${ID}`) return { status: 200, body: ISSUE };
      if (m === 'GET' && u.startsWith('/api/knowledge/pages?')) return { status: 200, body: { items: [], next_offset: null } };
      if (m === 'POST' && u === '/api/workspaces/ws1/changelog') return { status: 200, body: { id: 'log-1', revision: 2, workspace_id: 'ws1' } };
      if (m === 'POST' && u === `/api/issues/${ID}/done`) return { status: 409, body: { error: { code: 'CONFLICT', message: '未被占用' } } };
      if (m === 'DELETE' && u === '/api/workspaces/ws1/changelog/log-1') return { status: 200, body: {} };
      return undefined;
    };
    const result = await run(['done', ID, '--close-record', '--changelog-title', '标题', '--type', '修复', '--notes', '完成']);
    expect(result.code).toBe(2);
    expect(calls.some((c) => c.method === 'DELETE' && c.url === '/api/workspaces/ws1/changelog/log-1')).toBe(true);
    expect(result.err).toContain('close-record 已回滚：已删除 changelog log-1');
  });

  it('close-record + done 无响应：不发 DELETE，提示已保留', async () => {
    handler = (m, u) => {
      if (m === 'GET' && u === `/api/issues/${ID}`) return { status: 200, body: ISSUE };
      if (m === 'GET' && u.startsWith('/api/knowledge/pages?')) return { status: 200, body: { items: [], next_offset: null } };
      if (m === 'POST' && u === '/api/workspaces/ws1/changelog') return { status: 200, body: { id: 'log-2', revision: 3, workspace_id: 'ws1' } };
      if (m === 'POST' && u === `/api/issues/${ID}/done`) return { status: 500, destroy: true };
      return undefined;
    };
    const result = await run(['done', ID, '--close-record', '--changelog-title', '标题', '--type', '修复', '--notes', '完成']);
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    expect(result.err).toContain('changelog log-2 已保留：done 未确认成功');
  });

  it('--fence 显式值优先于本地 claim 文件', async () => {
    mkdirSync(join(cwd, '.agentboard', 'claims'), { recursive: true });
    writeFileSync(join(cwd, '.agentboard', 'claims', `${ID}.json`), JSON.stringify({
      issue_id: ID, fence: 3, agent_id: 'kb-cli', claimed_at: 1, base,
    }), 'utf8');
    handler = (m, u) => {
      if (m === 'POST' && u === `/api/issues/${ID}/done`) return doneOk();
      return undefined;
    };
    await run(['done', ID, '--notes', '完成', '--fence', '9']);
    const call = calls.find((c) => c.url === `/api/issues/${ID}/done`);
    expect((call!.body as { fence?: number }).fence).toBe(9);
  });

  it('--fence 非法值退出 1', async () => {
    expect((await run(['done', ID, '--notes', '完成', '--fence', '-1'])).code).toBe(1);
  });

  it('--notes-file 与 stdin 等效：剥 BOM、CRLF→LF、去末尾一个换行', async () => {
    const file = join(cwd, 'notes.md');
    writeFileSync(file, '\uFEFF第一行\r\n- 第二行\r\n', 'utf8');
    handler = (m, u) => (m === 'POST' && u === `/api/issues/${ID}/done` ? doneOk() : undefined);
    const result = await run(['done', ID, '--notes-file', file]);
    expect(result.code).toBe(0);
    expect((calls.find(c => c.url === `/api/issues/${ID}/done`)!.body as { notes?: string }).notes).toBe('第一行\n- 第二行');
  });

  it('--notes-file 与 --notes/--notes-stdin 互斥且不发请求', async () => {
    const file = join(cwd, 'notes.md');
    writeFileSync(file, '文件备注', 'utf8');
    for (const extra of [['--notes', '行内备注'], ['--notes-stdin']]) {
      const result = await run(['done', ID, '--notes-file', file, ...extra]);
      expect(result.code).toBe(1);
      expect(result.err).toContain('--notes-file 与 --notes、--notes-stdin 互斥');
    }
    expect(calls).toHaveLength(0);
  });

  it('--notes-file 不存在时退出 1 且不发请求', async () => {
    const result = await run(['done', ID, '--notes-file', join(cwd, 'missing.md')]);
    expect(result.code).toBe(1);
    expect(result.err).toContain('--notes-file 读取失败');
    expect(calls).toHaveLength(0);
  });
});
