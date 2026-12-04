/**
 * e0df2ab3：真实 kb CLI 黑盒探针 —— agent 通过 `kb create-issue --parent <终态父卡>` 挂子任务时，
 * 服务端把父卡拉回待规划。只通过 HTTP + CLI stdout 断言，不 import CLI 内部函数。
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertBuildFresh, createTestDb, type TestDb } from './helpers.js';
import { createApp } from '../src/index.js';

const testDir = fileURLToPath(new URL('.', import.meta.url));
const repoRoot = resolve(testDir, '../../..');
const cliEntry = join(repoRoot, 'packages/cli/dist/index.js');
const sharedDir = join(repoRoot, 'packages/shared');

interface CliRun {
  code: number | null;
  stdout: string;
  stderr: string;
}

let t: TestDb;
let server: Server;
let base = '';
let spaceDir = '';
let wsId = '';

async function apiCall<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} → ${response.status} ${text}`);
  return (text === '' ? undefined : JSON.parse(text)) as T;
}

function runCli(args: string[]): Promise<CliRun> {
  return new Promise((resolveRun, rejectRun) => {
    const env: NodeJS.ProcessEnv = { ...process.env, KB_AGENT: 'e0df2ab3-agent' };
    delete env.KB_SERVER;
    delete env.KB_METRICS;
    const child = spawn(process.execPath, [cliEntry, '--server', base, ...args], {
      cwd: spaceDir,
      env,
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout!.setEncoding('utf8');
    child.stderr!.setEncoding('utf8');
    child.stdout!.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr!.on('data', (chunk: string) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => {
      child.kill();
      rejectRun(new Error(`kb 子进程超时 60s：${args.join(' ')}`));
    }, 60_000);
    child.on('error', (error) => {
      clearTimeout(timer);
      rejectRun(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolveRun({ code, stdout, stderr });
    });
    child.stdin!.end('');
  });
}

beforeAll(async () => {
  assertBuildFresh(sharedDir, 'pnpm --filter @agentboard/shared build');
  assertBuildFresh(join(repoRoot, 'packages/cli'), 'pnpm --filter @agentboard/cli build');
  t = createTestDb();
  spaceDir = mkdtempSync(join(tmpdir(), 'agentboard-parent-child-cli-'));
  const created = await createApp({
    db: t.db,
    getAdapter: () => {
      throw new Error('CLI 探针不注入适配器');
    },
    adapters: [],
    refreshClisOnBoot: false,
  });
  server = createServer(created.app);
  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  wsId = (await apiCall<{ id: string }>('POST', '/api/workspaces', { name: 'parent-child-cli', path: spaceDir })).id;
}, 180_000);

afterAll(async () => {
  if (server !== undefined) await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  t?.cleanup();
  if (spaceDir !== '') rmSync(spaceDir, { recursive: true, force: true });
});

describe('agent 通过 kb create-issue --parent 挂子任务', () => {
  it('待验收父卡 → 待规划', async () => {
    const parent = await apiCall<{ id: string }>('POST', '/api/issues', {
      workspace_id: wsId,
      title: 'CLI 探针父卡',
      description: 'CLI 探针父卡正文',
    });
    await apiCall('PATCH', `/api/issues/${parent.id}`, { status: '待验收' });
    const result = await runCli([
      '--json',
      'create-issue',
      wsId,
      'CLI 探针子卡',
      '--description',
      'CLI 探针子卡正文',
      '--parent',
      parent.id,
    ]);
    expect(result.code).toBe(0);
    const child = JSON.parse(result.stdout) as { id: string; parent_issue_id: string };
    expect(child.parent_issue_id).toBe(parent.id);
    const after = await apiCall<{ status: string }>('GET', `/api/issues/${parent.id}`);
    expect(after.status).toBe('待规划');
  }, 60_000);
});
