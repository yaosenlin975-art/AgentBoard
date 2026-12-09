/**
 * fd927877：kb doctor 的 AGENTBOARD_WORKSPACE_ID 绑定检查。
 *
 * 覆盖：
 * - 未设置 → 警告（不转 issue，doctor 仍退出 0），只给 setx 修复命令，不再罗列工作区长列表；
 * - 已设置且命中登记区 → ENV 行回显 matched_workspace，无警告；
 * - 已设置但不命中任何登记区 → issue，doctor 退出 1。
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
  cwd = mkdtempSync(join(tmpdir(), 'kb-doctor-env-'));
  process.chdir(cwd);
  vi.stubEnv('KB_AGENT', 'doctor-env-test');
  delete process.env.AGENTBOARD_WORKSPACE_ID;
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
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  process.chdir(oldCwd);
  await new Promise<void>((resolve) => server.close(() => resolve()));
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

const handler_ = (method: string, url: string): { status: number; body?: unknown } | undefined => {
  if (method === 'GET' && url === '/api/version') {
    return { status: 200, body: { name: 'agentboard-server', version: '0.1.0', pid: 123, instance_id: 'instance-1' } };
  }
  if (method === 'GET' && url.startsWith('/api/workspaces')) {
    return {
      status: 200,
      body: [
        { id: 'aaaa1111-0000-4000-8000-000000000001', name: '甲区', path: cwd, created_at: 1 },
        { id: 'bbbb2222-0000-4000-8000-000000000002', name: '乙区', path: 'D:/other', created_at: 2 },
      ],
    };
  }
  return undefined;
};

const run = async (args: string[]) => {
  const t = makeIo();
  const code = await main(['node', 'kb', '--server', base, ...args], t.io);
  return { code, out: t.out(), err: t.err() };
};

describe('kb doctor AGENTBOARD_WORKSPACE_ID 检查', () => {
  it('未设置 → 警告仅含 setx 修复命令（无工作区长列表），doctor 仍退出 0', async () => {
    handler = handler_;
    vi.stubEnv('KB_OUTPUT', 'legacy');
    const { code, out } = await run(['doctor']);
    expect(code).toBe(0);
    expect(out).toContain('ENV workspace_id_env=-');
    expect(out).toContain('AGENTBOARD_WORKSPACE_ID 未设置');
    expect(out).toContain('kb CLI 不受影响');
    expect(out).toContain('setx AGENTBOARD_WORKSPACE_ID <id>');
    expect(out).toContain('kb list-spaces');
    expect(out).not.toContain('当前可用：');
    expect(out).not.toContain('bbbb2222-0000-4000-8000-000000000002=乙区');
    expect(out).toContain('WARNING AGENTBOARD_WORKSPACE_ID 未设置');
    expect(out).not.toContain('ISSUE AGENTBOARD_WORKSPACE_ID');
  });

  it('已设置且命中登记区 → ENV 回显 matched_workspace，无该警告', async () => {
    handler = handler_;
    vi.stubEnv('AGENTBOARD_WORKSPACE_ID', 'aaaa1111-0000-4000-8000-000000000001');
    const { code, out } = await run(['doctor', '--raw-json']);
    expect(code).toBe(0);
    const parsed = JSON.parse(out) as { environment: { workspace_id_env: string | null; matched_workspace: string | null }; warnings: string[] };
    expect(parsed.environment.workspace_id_env).toBe('aaaa1111-0000-4000-8000-000000000001');
    expect(parsed.environment.matched_workspace).toBe('甲区');
    expect(parsed.warnings.some((warning) => warning.includes('AGENTBOARD_WORKSPACE_ID 未设置'))).toBe(false);
  });

  it('已设置但不命中任何登记区 → issue，doctor 退出 1', async () => {
    handler = handler_;
    vi.stubEnv('KB_OUTPUT', 'legacy');
    vi.stubEnv('AGENTBOARD_WORKSPACE_ID', 'cccc3333-0000-4000-8000-000000000003');
    const { code, out } = await run(['doctor']);
    expect(code).toBe(1);
    expect(out).toContain('ISSUE AGENTBOARD_WORKSPACE_ID=cccc3333-0000-4000-8000-000000000003 不在任何已登记工作区');
  });
});
