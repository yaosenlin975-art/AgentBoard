/**
 * CLI-1：`kb work` 工作包验证——首跑 claim（resumed=0）、同身份续跑（resumed=1）、raw-json 形状。
 * 与 claimFence.test 同样用临时目录 + 本地 mock server，不碰真实 8787。
 */
import { createServer, type Server } from 'node:http';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main } from '../src/index.js';

interface Recorded { method: string; url: string; body: unknown; }

const AGENT = process.env.KB_AGENT || 'kb-cli';
const ID = 'iss-work';
const UPDATED = 1_767_000_000_000;

const baseIssue = {
  id: ID, workspace_id: 'ws1', title: '工作包卡', description: '卡面正文', priority: '高',
  labels: ['cli'], status: '待规划', sort_order: 0, parent_issue_id: null,
  claimed_by: null, claimed_at: null, session_id: null, comment_count: 2,
  created_at: 1, updated_at: UPDATED, due_date: null, due_time: null,
};

const comments = [
  { id: 'c1', author: 'agent:a', content: '第一条', ts: 1, attachments: [] },
  { id: 'c2', author: 'agent:b', content: '第二条', ts: 2, attachments: [] },
];

let server: Server;
let base = '';
let calls: Recorded[] = [];
let claimedBy: string | null = null;
let cwd: string;
let oldCwd: string;

beforeEach(async () => {
  calls = [];
  claimedBy = null;
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c as Buffer));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: unknown;
      try { body = raw === '' ? undefined : JSON.parse(raw); } catch { body = raw; }
      calls.push({ method: req.method ?? '', url: req.url ?? '', body });
      const url = req.url ?? '';
      let reply: { status: number; body?: unknown } | undefined;
      if (req.method === 'GET' && url.startsWith(`/api/issues/${ID}?`)) {
        reply = { status: 200, body: { ...baseIssue, claimed_by: claimedBy, status: claimedBy === null ? '待规划' : '进行中' } };
      } else if (req.method === 'GET' && url === `/api/issues/${ID}`) {
        reply = { status: 200, body: { ...baseIssue, claimed_by: claimedBy, status: claimedBy === null ? '待规划' : '进行中' } };
      } else if (req.method === 'POST' && url === `/api/issues/${ID}/claim`) {
        claimedBy = AGENT;
        reply = {
          status: 200,
          body: {
            ...baseIssue, status: '进行中', claimed_by: AGENT, claimed_at: Date.now(), claim_fence: 9,
            knowledge: { items: [{ id: 'kb-1', scope: 'workspace', revision: 3, title: '参考页', snippet: '片段', sources: [] }] },
          },
        };
      } else if (req.method === 'GET' && url.startsWith(`/api/issues/${ID}/dependencies`)) {
        reply = { status: 200, body: {
          blockers: [{ issue_id: '12345678-0000-0000-0000-000000000000', title: '前置', status: '待规划', resolved: false }],
          blocked: [],
        } };
      } else if (req.method === 'GET' && url === `/api/issues/${ID}/comments`) {
        reply = { status: 200, body: comments };
      } else if (req.method === 'GET' && url.split('?')[0] === '/api/workspaces') {
        reply = { status: 200, body: [{ id: 'ws1', path: cwd }] };
      }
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
  cwd = mkdtempSync(join(tmpdir(), 'kb-work-'));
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

describe('kb work 工作包', () => {
  it('首跑 claim 并输出完整工作包（resumed=0）', async () => {
    const result = await run(['work', ID, '--comments', '1']);
    expect(result.code).toBe(0);
    expect(result.out).toContain(`OK work id=${ID} | resumed=0\n`);
    expect(result.out).toContain('DESC ');
    expect(result.out).toContain(`卡面正文\n`);
    expect(result.out).toContain(`fence=9`);
    expect(result.out).toMatch(/updated_at=\d{4}-\d{2}-\d{2} \d{2}:\d{2} \| updated_ms=\d+/);
    expect(result.out).toContain('DEPS blockers=12345678:待规划 | blocked=-');
    expect(result.out).toContain('KNOWLEDGE 1');
    expect(result.out).toContain('COMMENTS 1/2');
    expect(result.out).toContain(`NEXT kb show ${ID} --comments all`);
    expect(calls.filter((c) => c.method === 'POST' && c.url === `/api/issues/${ID}/claim`)).toHaveLength(1);
    expect(calls.filter((c) => c.method === 'GET' && c.url.split('?')[0] === `/api/issues/${ID}`)).toHaveLength(1);
    const claimIndex = calls.findIndex((c) => c.method === 'POST' && c.url === `/api/issues/${ID}/claim`);
    expect(calls.slice(claimIndex + 1).filter((c) => c.method === 'GET' && c.url.split('?')[0] === '/api/workspaces')).toHaveLength(1);
  });

  it('带幂等键工作包复用同一次卡面读取', async () => {
    const result = await run(['work', ID, '--request-id', 'a4515914-5207-490a-89be-d61e83bcf4c7']);
    expect(result.code).toBe(0);
    expect(calls.filter((c) => c.method === 'GET' && c.url.split('?')[0] === `/api/issues/${ID}`)).toHaveLength(1);
    expect(calls.find((c) => c.url === `/api/issues/${ID}/claim`)?.body).toMatchObject({ workspace_id: 'ws1' });
  });

  it('同 KB_AGENT 续跑不重复 claim，fence 取本地文件（resumed=1）', async () => {
    claimedBy = AGENT;
    mkdirSync(join(cwd, '.agentboard', 'claims'), { recursive: true });
    writeFileSync(join(cwd, '.agentboard', 'claims', `${ID}.json`), JSON.stringify({
      issue_id: ID, fence: 9, agent_id: AGENT, claimed_at: 1, base,
    }), 'utf8');
    const result = await run(['work', ID]);
    expect(result.code).toBe(0);
    expect(result.out).toContain(`OK work id=${ID} | resumed=1\n`);
    expect(result.out).toContain('fence=9');
    expect(calls.filter((c) => c.method === 'POST' && c.url === `/api/issues/${ID}/claim`)).toHaveLength(0);
    expect(calls.filter((c) => c.method === 'GET' && c.url.split('?')[0] === `/api/issues/${ID}`)).toHaveLength(1);
  });

  it('start 别名与 work 等价，续跑不重复 claim', async () => {
    const first = await run(['start', ID]);
    expect(first.code).toBe(0);
    expect(first.out).toContain(`OK work id=${ID} | resumed=0\n`);
    const second = await run(['work', ID]);
    expect(second.code).toBe(0);
    expect(second.out).toContain(`OK work id=${ID} | resumed=1\n`);
    expect(calls.filter((c) => c.method === 'POST' && c.url === `/api/issues/${ID}/claim`)).toHaveLength(1);
  });

  it('--raw-json 输出 { issue, fence, blockers, blocked, comments }', async () => {
    const result = await run(['--raw-json', 'work', ID]);
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.out) as Record<string, unknown>;
    expect(parsed.issue).toBeDefined();
    expect(parsed.fence).toBe(9);
    expect(Array.isArray(parsed.blockers)).toBe(true);
    expect(Array.isArray(parsed.blocked)).toBe(true);
    expect(parsed.comments).toHaveLength(2);
  });
});
