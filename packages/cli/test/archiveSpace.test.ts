import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main } from '../src/index.js';

interface Recorded { method: string; url: string; body: unknown }
type Handler = (method: string, url: string, body: unknown) => { status: number; body?: unknown } | undefined;

const WORKSPACE = {
  id: 'ws1', name: '任务看板', path: 'D:/ws', created_at: 1, sort_order: 0,
  archived_at: null, archived_reason: null,
};

let server: Server;
let base = '';
let calls: Recorded[] = [];
let handler: Handler = () => undefined;

beforeEach(async () => {
  calls = [];
  handler = () => undefined;
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk as Buffer));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: unknown;
      try { body = raw === '' ? undefined : JSON.parse(raw); } catch { body = raw; }
      calls.push({ method: req.method ?? '', url: req.url ?? '', body });
      const reply = handler(req.method ?? '', req.url ?? '', body);
      res.setHeader('content-type', 'application/json');
      if (!reply) {
        res.writeHead(404);
        res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'mock 未匹配' } }));
        return;
      }
      res.writeHead(reply.status);
      res.end(JSON.stringify(reply.body));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
});

function makeIo() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: { write: (text: string) => out.push(text), writeErr: (text: string) => err.push(text), readStdin: async () => '' },
    out: () => out.join(''),
    err: () => err.join(''),
  };
}

const run = async (args: string[]) => {
  const t = makeIo();
  const code = await main(['node', 'kb', '--server', base, ...args], t.io);
  return { code, out: t.out(), err: t.err() };
};

const workspacesReply = (workspace: Record<string, unknown> = WORKSPACE) => ({ status: 200, body: [workspace] });

describe('archive-space / restore-space', () => {
  it('普通归档只发 archived:true，并输出 agent-v1 回执', async () => {
    handler = (method, url, body) => {
      if (method === 'GET' && url.startsWith('/api/workspaces')) return workspacesReply();
      if (method === 'PATCH' && url === '/api/workspaces/ws1') {
        return { status: 200, body: { ...WORKSPACE, archived_at: 3, archived_reason: (body as { reason?: string }).reason ?? null } };
      }
      return undefined;
    };
    const result = await run(['archive-space', '任务看板']);
    expect(result.code).toBe(0);
    expect(calls.find(call => call.method === 'PATCH')?.body).toEqual({ archived: true });
    expect(result.out).toBe('OK archive-space | id=ws1 | archived_at=3 | reason=-\n');
  });

  it('强制归档裁剪 reason 并原样输出服务端结果', async () => {
    handler = (method, url, body) => {
      if (method === 'GET' && url.startsWith('/api/workspaces')) return workspacesReply();
      if (method === 'PATCH' && url === '/api/workspaces/ws1') {
        return { status: 200, body: { ...WORKSPACE, archived_at: 4, archived_reason: (body as { reason?: string }).reason } };
      }
      return undefined;
    };
    const result = await run(['--raw-json', 'archive-space', 'ws1', '--reason', '  业务确认  ']);
    expect(result.code).toBe(0);
    expect(calls.find(call => call.method === 'PATCH')?.body).toEqual({ archived: true, reason: '业务确认' });
    expect(JSON.parse(result.out)).toMatchObject({ id: 'ws1', archived_at: 4, archived_reason: '业务确认' });
  });

  it('保护冲突退出 2，原因原样透传且不误报任务占用', async () => {
    handler = (method, url) => {
      if (method === 'GET' && url.startsWith('/api/workspaces')) return workspacesReply();
      if (method === 'PATCH' && url === '/api/workspaces/ws1') {
        return { status: 409, body: { error: { code: 'WORKSPACE_ARCHIVE_BLOCKED', message: '工作区仍有 2 张未完成任务；请提供非空 reason' } } };
      }
      return undefined;
    };
    const result = await run(['archive-space', 'ws1']);
    expect(result.code).toBe(2);
    expect(result.err).toBe('ERROR WORKSPACE_ARCHIVE_BLOCKED 工作区仍有 2 张未完成任务；请提供非空 reason\n');
    expect(result.err).not.toContain('已被占用');
  });

  it('恢复可按名称定位归档区，只发 archived:false', async () => {
    handler = (method, url) => {
      if (method === 'GET' && url.startsWith('/api/workspaces')) return workspacesReply({ ...WORKSPACE, archived_at: 5, archived_reason: '旧原因' });
      if (method === 'PATCH' && url === '/api/workspaces/ws1') return { status: 200, body: WORKSPACE };
      return undefined;
    };
    const result = await run(['restore-space', '任务看板']);
    expect(result.code).toBe(0);
    expect(calls.find(call => call.method === 'PATCH')?.body).toEqual({ archived: false });
    expect(result.out).toBe('OK restore-space | id=ws1 | archived_at=-\n');
  });

  it('空 reason 本地拒绝，不发 PATCH', async () => {
    handler = (method, url) => (method === 'GET' && url.startsWith('/api/workspaces') ? workspacesReply() : undefined);
    const result = await run(['archive-space', 'ws1', '--reason', '   ']);
    expect(result.code).toBe(1);
    expect(result.err).toContain('--reason 不能为空');
    expect(calls.some(call => call.method === 'PATCH')).toBe(false);
  });

  it('工作区不存在退出 1，不发 PATCH', async () => {
    handler = (method, url) => (method === 'GET' && url.startsWith('/api/workspaces') ? { status: 200, body: [] } : undefined);
    const result = await run(['restore-space', 'missing']);
    expect(result.code).toBe(1);
    expect(result.err).toContain('工作空间不存在');
    expect(calls.some(call => call.method === 'PATCH')).toBe(false);
  });
});
