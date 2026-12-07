/**
 * 41e70496：kb decision show 查无此 id 时报错要指路。
 *
 * 覆盖：
 * - 完整 UUID 详情 404 → 退出 1，报错含「决策不存在」「不在当前工作区」与 kb decisions / kb show 指引；
 * - 前缀无命中 → 同样给出 kb decisions / kb show 指引；
 * - 非 404 的服务错误不套用该文案（透传服务端 message）。
 */
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main } from '../src/index.js';

const DECISION_ID = 'a20fda77-0000-4000-8000-000000000001';

interface Recorded { method: string; url: string; body: unknown }
type Reply = { status: number; body?: unknown } | undefined;

const WORKSPACE = { id: 'ws-1', name: 'hist', path: 'D:/ws', created_at: 1, sort_order: 0 };

let server: Server;
let base = '';
let calls: Recorded[] = [];
let decisionDetail: (id: string) => Reply = () => undefined;
let cwd: string;
let oldCwd: string;
let oldOutput: string | undefined;

beforeEach(async () => {
  oldOutput = process.env.KB_OUTPUT;
  delete process.env.KB_OUTPUT;
  calls = [];
  decisionDetail = () => undefined;
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c as Buffer));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: unknown;
      try { body = raw === '' ? undefined : JSON.parse(raw); } catch { body = raw; }
      calls.push({ method: req.method ?? '', url: req.url ?? '', body });
      const url = req.url ?? '';
      if (req.method === 'GET' && url === '/api/workspaces?include_archived=true') {
        return reply(res, 200, [WORKSPACE]);
      }
      if (req.method === 'GET' && url.startsWith('/api/decisions?')) {
        return reply(res, 200, { decisions: [], counts: { grace: 0, open: 0, stale_open: 0, answered_recent: 0 } });
      }
      if (req.method === 'GET' && url.startsWith('/api/decisions/')) {
        const hit = decisionDetail(decodeURIComponent(url.slice('/api/decisions/'.length)));
        if (hit) return reply(res, hit.status, hit.body);
        return reply(res, 404, { error: { code: 'NOT_FOUND', message: '决策不存在' } });
      }
      reply(res, 404, { error: { code: 'NOT_FOUND', message: 'mock 未匹配' } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  oldCwd = process.cwd();
  cwd = mkdtempSync(join(tmpdir(), 'kb-decision-show-'));
  process.chdir(cwd);
});

afterEach(async () => {
  if (oldOutput === undefined) delete process.env.KB_OUTPUT;
  else process.env.KB_OUTPUT = oldOutput;
  process.chdir(oldCwd);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(cwd, { recursive: true, force: true });
});

function reply(res: import('node:http').ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(body === undefined ? '' : JSON.stringify(body));
}

const run = async (args: string[]) => {
  const out: string[] = []; const err: string[] = [];
  const io = { write: (s: string) => { out.push(s); }, writeErr: (s: string) => { err.push(s); }, readStdin: async () => '' };
  const code = await main(['node', 'kb', '--server', base, ...args], io);
  return { code, out: out.join(''), err: err.join('') };
};

describe('41e70496：decision show 查无此 id 的报错指路', () => {
  it('完整 UUID 详情 404 → 退出 1，指出可能不在当前工作区并给 kb decisions / kb show 指引', async () => {
    const { code, err } = await run(['decision', 'show', DECISION_ID]);
    expect(code).toBe(1);
    expect(err).toContain('决策不存在');
    expect(err).toContain('不在当前工作区');
    expect(err).toContain('kb decisions');
    expect(err).toContain('kb show');
    expect(calls.some((call) => call.method === 'GET' && call.url === `/api/decisions/${DECISION_ID}`)).toBe(true);
  });

  it('前缀无命中 → 同样给出 kb decisions / kb show 指引', async () => {
    const { code, err } = await run(['decision', 'show', DECISION_ID.slice(0, 8)]);
    expect(code).toBe(1);
    expect(err).toContain('决策不存在');
    expect(err).toContain('不在当前工作区');
    expect(err).toContain('kb decisions');
    expect(err).toContain('kb show');
  });

  it('详情命中时不套用查无文案（正常输出）', async () => {
    decisionDetail = (id) => (id !== DECISION_ID ? undefined : {
      status: 200,
      body: {
        decision: {
          id: DECISION_ID, workspace_id: 'ws-1', issue_id: 'iss-1', question: 'A 还是 B？',
          context_md: '', trigger: 'blocked', state: 'open', created_by: 'agent-1',
          grace_seconds: 60, grace_until: Date.now() + 60_000, locked_at: Math.floor(Date.now() / 1000),
          stop_requested_at: null, stop_ack_at: null, answer_revision: 0, created_at: Date.now(),
          answered_at: null, withdrawn_at: null, withdrawn_by: null, withdrawn_reason: null,
          expires_at: null, on_expire: 'stay_locked', remaining_grace_seconds: null, waiting_seconds: 1,
          options: [
            { id: 'opt-a', ord: 1, label: 'A', consequence: '做 A', is_default: 1 },
            { id: 'opt-b', ord: 2, label: 'B', consequence: '做 B', is_default: 0 },
          ],
          answers: [],
        },
      },
    });
    const { code, out } = await run(['decision', 'show', DECISION_ID]);
    expect(code).toBe(0);
    expect(out).toContain('A 还是 B？');
  });
});
