import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../src/index.js';

type Handler = (method: string, url: string) => { status: number; body?: unknown } | undefined;

let server: Server;
let base = '';
let handler: Handler = () => undefined;
let cwd: string;
let oldCwd: string;

beforeEach(async () => {
  oldCwd = process.cwd();
  cwd = mkdtempSync(join(tmpdir(), 'kb-doctor-'));
  process.chdir(cwd);
  vi.stubEnv('KB_AGENT', 'doctor-test');
  server = createServer((req, res) => {
    const reply = handler(req.method ?? '', req.url ?? '');
    res.setHeader('content-type', 'application/json');
    res.setHeader('x-agentboard-version', '0.1.0');
    if (!reply) {
      res.writeHead(404);
      res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'mock 未匹配' } }));
      return;
    }
    res.writeHead(reply.status);
    res.end(JSON.stringify(reply.body));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  process.chdir(oldCwd);
  await new Promise<void>(resolve => server.close(() => resolve()));
  rmSync(cwd, { recursive: true, force: true });
  vi.unstubAllEnvs();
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

const versionReply = (version = '0.1.0') => ({
  status: 200,
  body: { name: 'agentboard-server', version, pid: 123, instance_id: 'instance-1' },
});

const run = async (args: string[]) => {
  const t = makeIo();
  const code = await main(['node', 'kb', '--server', base, ...args], t.io);
  return { code, out: t.out(), err: t.err() };
};

describe('kb doctor', () => {
  it('服务与 cwd 工作区正常时退出 0，文本与 raw-json 均给诊断', async () => {
    handler = (method, url) => {
      if (method === 'GET' && url === '/api/version') return versionReply();
      if (method === 'GET' && url.startsWith('/api/workspaces')) {
        return { status: 200, body: [{ id: 'ws1', name: 'ws', path: cwd, created_at: 1 }] };
      }
      return undefined;
    };
    const text = await run(['doctor']);
    expect(text.code).toBe(0);
    expect(text.out).toContain('DOCTOR | ok=0');
    expect(text.out).toContain('WORKSPACE | status=ok');
    expect(text.out).toContain('agent=doctor-test');

    const raw = await run(['--raw-json', 'doctor']);
    expect(raw.code).toBe(0);
    const parsed = JSON.parse(raw.out) as { ok: boolean; workspace: { id: string }; server: { version: string } };
    expect(parsed.ok).toBe(true);
    expect(parsed.workspace.id).toBe('ws1');
    expect(parsed.server.version).toBe('0.1.0');
  });

  it('服务不可达时退出 1，raw-json 仍输出结构化诊断', async () => {
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', 'http://127.0.0.1:1', '--raw-json', 'doctor'], t.io);
    expect(code).toBe(1);
    const parsed = JSON.parse(t.out()) as { ok: boolean; server: { reachable: boolean }; issues: string[] };
    expect(parsed.ok).toBe(false);
    expect(parsed.server.reachable).toBe(false);
    expect(parsed.issues.length).toBeGreaterThan(0);
  });

  it('当前目录不属于工作区时退出 1 并给修复提示', async () => {
    handler = (method, url) => {
      if (method === 'GET' && url === '/api/version') return versionReply();
      if (method === 'GET' && url.startsWith('/api/workspaces')) {
        return { status: 200, body: [{ id: 'ws1', name: 'ws', path: join(cwd, 'not-here'), created_at: 1 }] };
      }
      return undefined;
    };
    const result = await run(['doctor']);
    expect(result.code).toBe(1);
    expect(result.out).toContain('WORKSPACE | status=missing');
    expect(result.out).toContain('请移动到工作区根目录后重试');
  });

  it('多个工作区根同时包含 cwd 时退出 1 并标记 ambiguous', async () => {
    handler = (method, url) => {
      if (method === 'GET' && url === '/api/version') return versionReply();
      if (method === 'GET' && url.startsWith('/api/workspaces')) {
        return { status: 200, body: [
          { id: 'ws1', name: 'parent', path: dirname(cwd), created_at: 1 },
          { id: 'ws2', name: 'grandparent', path: dirname(dirname(cwd)), created_at: 1 },
        ] };
      }
      return undefined;
    };
    const result = await run(['doctor']);
    expect(result.code).toBe(1);
    expect(result.out).toContain('WORKSPACE | status=ambiguous');
    expect(result.out).toContain('请移动到唯一工作区根目录后重试');
  });

  it('CLI 与服务端版本不匹配时退出 1', async () => {
    handler = (method, url) => {
      if (method === 'GET' && url === '/api/version') return versionReply('9.9.9');
      if (method === 'GET' && url.startsWith('/api/workspaces')) {
        return { status: 200, body: [{ id: 'ws1', name: 'ws', path: cwd, created_at: 1 }] };
      }
      return undefined;
    };
    const result = await run(['doctor']);
    expect(result.code).toBe(1);
    expect(result.out).toContain('版本不匹配');
  });
});
