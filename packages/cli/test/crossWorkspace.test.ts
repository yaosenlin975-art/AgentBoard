// CLI-5：跨工作区写闸门头的 mock 验收。本文件显式开启 makeCtx 的请求头求值。
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../src/index.js';

interface Recorded { method: string; url: string; headers: Record<string, string | string[] | undefined> }
type Handler = (method: string, url: string) => { status: number; body?: unknown } | undefined;

const WS = { id: 'ws1', name: '看板', path: process.cwd(), created_at: 1 };
const ISSUE = {
  id: 'iss1', workspace_id: 'ws1', title: '闸门测试卡', description: '正文', priority: '中', labels: [],
  status: '待规划', sort_order: 0, claimed_by: null, claimed_at: null, session_id: null,
  comment_count: 0, created_at: 1, updated_at: 1, open_decision_id: null,
};

let server: Server;
let base = '';
let calls: Recorded[] = [];
let handler: Handler = () => undefined;
let savedSkip: string | undefined;

beforeEach(async () => {
  savedSkip = process.env.KB_CLI_SKIP_CWD_WORKSPACE_HEADER;
  delete process.env.KB_CLI_SKIP_CWD_WORKSPACE_HEADER;
  calls = [];
  handler = () => undefined;
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(c as Buffer));
    req.on('end', () => {
      calls.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers });
      const reply = handler(req.method ?? '', req.url ?? '');
      if (!reply) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'mock 未匹配' } }));
        return;
      }
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.end(reply.body === undefined ? '' : JSON.stringify(reply.body));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  if (savedSkip === undefined) delete process.env.KB_CLI_SKIP_CWD_WORKSPACE_HEADER;
  else process.env.KB_CLI_SKIP_CWD_WORKSPACE_HEADER = savedSkip;
  vi.unstubAllEnvs();
});

function makeIo() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: { write: (s: string) => { out.push(s); }, writeErr: (s: string) => { err.push(s); }, readStdin: async () => '' },
    out: () => out.join(''),
    err: () => err.join(''),
  };
}

/** 让工作区解析成功，并让一次非 GET 的 /api/issues* 写成功（用 kb fail 避免额外工作区解析） */
function withWritableIssue(spaces: { status: number; body?: unknown } = { status: 200, body: [WS] }): void {
  handler = (method, url) => {
    if (method === 'GET' && url.split('?')[0] === '/api/workspaces') return spaces;
    if (method === 'GET' && url === '/api/issues/iss1') return { status: 200, body: ISSUE };
    if (method === 'POST' && url === '/api/issues/iss1/fail') return { status: 200, body: { ...ISSUE, status: '待规划' } };
    return undefined;
  };
}

const writeCall = () => calls.find(c => c.method === 'POST' && c.url.startsWith('/api/issues'));

describe('CLI-5 跨工作区写闸门头', () => {
  it('同工作区写带 x-agentboard-cwd-workspace；GET 不带', async () => {
    withWritableIssue();
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'fail', 'iss1', '--reason', '闸门测试'], t.io);
    expect(code).toBe(0);
    const write = writeCall();
    expect(write).toBeDefined();
    expect(write!.headers['x-agentboard-cwd-workspace']).toBe('ws1');
    const reads = calls.filter(c => c.method === 'GET');
    expect(reads.length).toBeGreaterThan(0);
    for (const read of reads) expect(read.headers['x-agentboard-cwd-workspace']).toBeUndefined();
  });

  it('--allow-cross-workspace 追加 x-agentboard-allow-cross-workspace: 1', async () => {
    withWritableIssue();
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, '--allow-cross-workspace', 'fail', 'iss1', '--reason', '放行测试'], t.io);
    expect(code).toBe(0);
    expect(writeCall()!.headers['x-agentboard-allow-cross-workspace']).toBe('1');
    expect(writeCall()!.headers['x-agentboard-cwd-workspace']).toBe('ws1');
  });

  it('未带 --allow-cross-workspace 时不追加放行头', async () => {
    withWritableIssue();
    const t = makeIo();
    await main(['node', 'kb', '--server', base, 'fail', 'iss1', '--reason', '不放行'], t.io);
    expect(writeCall()!.headers['x-agentboard-allow-cross-workspace']).toBeUndefined();
  });

  it('/api/workspaces 请求失败 → 写请求不带 cwd 头', async () => {
    withWritableIssue({ status: 500, body: { error: { code: 'SERVER_ERROR', message: 'boom' } } });
    const t = makeIo();
    await main(['node', 'kb', '--server', base, 'fail', 'iss1', '--reason', '解析失败'], t.io);
    expect(writeCall()!.headers['x-agentboard-cwd-workspace']).toBeUndefined();
  });

  it('返回的工作区路径不含 cwd → 写请求不带 cwd 头', async () => {
    withWritableIssue({ status: 200, body: [{ ...WS, path: 'Z:/definitely/not/cwd' }] });
    const t = makeIo();
    await main(['node', 'kb', '--server', base, 'fail', 'iss1', '--reason', '路径不匹配'], t.io);
    expect(writeCall()!.headers['x-agentboard-cwd-workspace']).toBeUndefined();
  });
});
