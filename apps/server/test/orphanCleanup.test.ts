import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { configDir, configFilePath, defaultDbPath, loadConfig, writeSettings } from '../src/config.js';
import type { RestartDeps } from '../src/api/systemRoutes.js';
import { openDb, type Db } from '../src/db/connection.js';
import { createIssue, getIssue } from '../src/db/repos/issue.js';
import { createWorkspace } from '../src/db/repos/workspace.js';
import { workspaceDbPath, workspaceStateDir } from '../src/db/resolver.js';
import { initSchema } from '../src/db/schema.js';
import { main, type StartedServer } from '../src/index.js';

vi.mock('../src/services/cliDetect.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/services/cliDetect.js')>(),
  refreshClis: async () => [],
}));

const restart = vi.hoisted(() => ({ deps: undefined as RestartDeps | undefined }));
vi.mock('../src/api/systemRoutes.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/systemRoutes.js')>();
  return {
    ...actual,
    createSystemRouter: (options: Parameters<typeof actual.createSystemRouter>[0]) => {
      restart.deps = options?.restart;
      return actual.createSystemRouter(options);
    },
  };
});

const minute = 60_000;
const signals = ['exit', 'SIGINT', 'SIGTERM'] as const;
let root: string;
let port: number;
let started: StartedServer | undefined;
let socket: WebSocket | undefined;
let priorListeners: Map<string, Function[]>;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'agentboard-orphan-cleanup-'));
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  port = (probe.address() as { port: number }).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  vi.stubEnv('APPDATA', root);
  vi.stubEnv('AGENTBOARD_DB', undefined);
  vi.stubEnv('AGENTBOARD_RESTART_FROM', undefined);
  vi.stubEnv('AGENTBOARD_WORKSPACE_DB', undefined);
  vi.stubEnv('AGENTBOARD_HOST', '127.0.0.1');
  vi.stubEnv('AGENTBOARD_PORT', String(port));
  vi.stubEnv('AGENTBOARD_LOG', join(root, 'server.log'));
  mkdirSync(configDir(), { recursive: true });
  priorListeners = new Map(signals.map(event => [event, process.listeners(event)]));
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
});

async function closeServer(): Promise<void> {
  socket?.terminate();
  socket = undefined;
  const server = started?.server;
  if (server?.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
}

afterEach(async () => {
  await closeServer();
  vi.clearAllTimers();
  for (const event of signals) {
    for (const listener of process.listeners(event)) {
      if (priorListeners.get(event)?.includes(listener)) continue;
      process.removeListener(event, listener);
      if (event === 'exit') (listener as (code: number) => void)(0);
    }
  }
  started?.db.close();
  started = undefined;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
});

function seedWorkspace(db: Db, name: string) {
  return createWorkspace(db, { name, path: join(root, name) });
}

function orphan(db: Db, workspace_id: string, title: string): string {
  const { id } = createIssue(db, { workspace_id, title });
  db.prepare("UPDATE issue SET status='进行中' WHERE id=?").run(id);
  return id;
}

function seedWorkspaceFile(ws: ReturnType<typeof seedWorkspace>, title: string): string {
  mkdirSync(workspaceStateDir(ws.path), { recursive: true });
  const db = openDb(workspaceDbPath(ws.path));
  try {
    initSchema(db);
    db.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    db.prepare("INSERT INTO meta VALUES ('localized','1'),('workspace_id',?)").run(ws.id);
    db.prepare('INSERT INTO workspace (id,name,path,created_at,db_mode) VALUES (?,?,?,?,?)')
      .run(ws.id, ws.name, ws.path, ws.created_at, 'localized');
    return orphan(db, ws.id, title);
  } finally {
    db.close();
  }
}

async function getStatus(id: string): Promise<string> {
  const response = await fetch(`http://127.0.0.1:${port}/api/issues/${id}`);
  expect(response.status).toBe(200);
  return (await response.json()).status;
}

it('默认关闭，任一无效 UUID 均禁用，设置写回不丢白名单或扩大 API 回显', () => {
  const id = randomUUID();
  expect(loadConfig().orphanCleanupWorkspaceIds).toEqual([]);
  writeFileSync(configFilePath(), JSON.stringify({ orphanCleanupWorkspaceIds: [id, 'invalid'] }));
  expect(loadConfig().orphanCleanupWorkspaceIds).toEqual([]);
  writeFileSync(configFilePath(), JSON.stringify({ orphanCleanupWorkspaceIds: [id, id.toUpperCase()] }));
  expect(writeSettings({ maxConcurrentTurns: 7 })).not.toHaveProperty('orphanCleanupWorkspaceIds');
  expect(loadConfig()).toMatchObject({ orphanCleanupWorkspaceIds: [id], maxConcurrentTurns: 7 });
});

it('真实服务启动和五分钟定时扫描走正确数据库、写闸门与 HTTP/WS', async () => {
  const db = openDb(defaultDbPath());
  initSchema(db);
  const center = seedWorkspace(db, 'center');
  const local = seedWorkspace(db, 'local');
  const frozen = seedWorkspace(db, 'frozen');
  const missing = seedWorkspace(db, 'missing');
  const unlisted = seedWorkspace(db, 'unlisted');
  const reverted = seedWorkspace(db, 'reverted');
  db.prepare("UPDATE workspace SET db_mode='localized' WHERE id IN (?,?)").run(local.id, missing.id);
  db.prepare("UPDATE workspace SET db_mode='failed' WHERE id=?").run(frozen.id);
  const startup = orphan(db, center.id, '启动退回');
  db.prepare(`INSERT INTO issue_git_baseline
    (issue_id, workspace_id, head_sha, paths_json, file_count, captured_at, claimed_by) VALUES (?,?,?,'{}',0,?,'previous')`)
    .run(startup, center.id, 'head', Date.now());
  const untouched = [orphan(db, frozen.id, '迁移冻结'), orphan(db, missing.id, '库缺失'), orphan(db, unlisted.id, '名单外'),
    orphan(db, reverted.id, '回迁后的中心库任务')];
  const retiredIssue = seedWorkspaceFile(reverted, '回迁后残留的旧库任务');
  vi.setSystemTime(Date.now() + 10 * minute);
  const scheduled = seedWorkspaceFile(local, '定时退回');
  vi.setSystemTime(Date.now() + 4 * minute);
  const stopped = orphan(db, center.id, '停表后不扫描');
  db.close();

  const absentId = randomUUID();
  writeFileSync(configFilePath(), JSON.stringify({ orphanCleanupWorkspaceIds: [frozen.id, missing.id, absentId, reverted.id, center.id, local.id] }));
  vi.setSystemTime(Date.now() + 21 * minute + 1);
  started = await main();
  expect(await getStatus(startup)).toBe('待规划');
  expect(started.db.prepare('SELECT 1 FROM issue_git_baseline WHERE issue_id=?').get(startup)).toBeUndefined();
  const reclaim = await fetch(`http://127.0.0.1:${port}/api/issues/${startup}/claim`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ agent_id: 'new-owner', workspace_id: center.id }),
  });
  expect(reclaim.status).toBe(200);
  expect(await reclaim.json()).toMatchObject({ claimed_by: 'new-owner' });
  expect(await getStatus(scheduled)).toBe('进行中');
  expect(getIssue(started.db, scheduled)).toBeNull();
  for (const id of untouched) expect(getIssue(started.db, id)?.status).toBe('进行中');
  const retiredDb = openDb(workspaceDbPath(reverted.path));
  try {
    expect(getIssue(retiredDb, retiredIssue)?.status).toBe('进行中');
  } finally {
    retiredDb.close();
  }
  const log = readFileSync(join(root, 'server.log'), 'utf8');
  for (const id of [frozen.id, missing.id, absentId, reverted.id]) expect(log).toContain(`跳过工作区 ${id}`);

  socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  await once(socket, 'open');
  vi.advanceTimersByTime(5 * minute - 1);
  expect(await getStatus(scheduled)).toBe('进行中');
  const nextMessage = once(socket, 'message', { signal: AbortSignal.timeout(2000) });
  vi.advanceTimersByTime(1);
  const [raw] = await nextMessage;
  expect(JSON.parse(String(raw))).toMatchObject({ type: 'issue.changed', issue: { id: scheduled, status: '待规划' } });
  expect(await getStatus(scheduled)).toBe('待规划');

  const closing = restart.deps!.closeServer!();
  try {
    expect(socket.readyState).toBe(WebSocket.OPEN);
    vi.advanceTimersByTime(5 * minute);
    expect(getIssue(started.db, stopped)?.status).toBe('进行中');
  } finally {
    socket.terminate();
    await closing;
  }

  await restart.deps!.reopenServer!();
  expect(await getStatus(stopped)).toBe('待规划');
});

it('真实服务未配置白名单时不回收符合条件的任务', async () => {
  const db = openDb(defaultDbPath());
  initSchema(db);
  const id = orphan(db, seedWorkspace(db, 'center').id, '应保留的老任务');
  db.close();
  vi.setSystemTime(Date.now() + 35 * minute);
  started = await main();
  vi.advanceTimersByTime(5 * minute);
  expect(await getStatus(id)).toBe('进行中');
});
