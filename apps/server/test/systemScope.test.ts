/**
 * HOME-SYS（卡 c698b9ca）：工作区系统实体 / 任务归类 / 当前系统 / 首页进度聚合。
 * 真库 + 真实 HTTP（supertest），不 mock 仓储层；外加一条旧库升级用例直接走 initSchema。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import type { AgentAdapter } from '@agentboard/adapters';
import { createTestDb, type TestDb, issuePayload } from './helpers.js';
import { FakeAdapter } from './fakeAdapter.js';
import { createApp } from '../src/index.js';
import { createWorkspace } from '../src/db/repos/workspace.js';
import { openDb, type Db } from '../src/db/connection.js';
import { initSchema } from '../src/db/schema.js';

interface SystemBody {
  id: string;
  workspace_id: string;
  name: string;
  sort_order: number;
}

interface Summary {
  workspace_id: string;
  current_system_id: string | null;
  total: number;
  closed: number;
  deprecated: number;
  counts: Record<string, number>;
  systems: Array<{ system_id: string; name: string; total: number; closed: number; deprecated: number; counts: Record<string, number> }>;
  unassigned: { system_id: null; name: string; total: number; closed: number; deprecated: number; counts: Record<string, number> };
}

describe('workspace systems (HOME-SYS)', () => {
  let t: TestDb;
  let app: Express;
  let dirs: string[];
  let ws: string;

  const systemsPath = (workspaceId = ws) => `/api/workspaces/${workspaceId}/systems`;
  const createSystem = async (name: string, workspaceId = ws): Promise<SystemBody> => {
    const res = await request(app).post(systemsPath(workspaceId)).send({ name });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body as SystemBody;
  };
  const createIssue = async (title: string, extra: Record<string, unknown> = {}): Promise<string> => {
    const res = await request(app).post('/api/issues').send(issuePayload(ws, { title, ...extra }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body as { id: string }).id;
  };
  const newWorkspace = (name: string): string => {
    const dir = mkdtempSync(join(tmpdir(), 'agentboard-home-sys-'));
    dirs.push(dir);
    return createWorkspace(t.db, { name, path: dir }).id;
  };

  beforeEach(async () => {
    t = createTestDb();
    dirs = [];
    const adapter = new FakeAdapter();
    const created = await createApp({
      db: t.db,
      getAdapter: (id: string): AgentAdapter => {
        if (id === 'fake') return adapter;
        throw new Error(`未知适配器 id: ${id}`);
      },
      adapters: [adapter],
      refreshClisOnBoot: false,
    });
    app = created.app;
    ws = newWorkspace('系统空间');
  });

  afterEach(() => {
    t.cleanup();
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  it('creates, lists, renames and deletes systems with uniqueness', async () => {
    const first = await createSystem('前端');
    const second = await createSystem('后端');

    const listed = await request(app).get(systemsPath());
    expect(listed.status).toBe(200);
    expect((listed.body as SystemBody[]).map(row => [row.name, row.sort_order])).toEqual([['前端', 10], ['后端', 20]]);

    const dup = await request(app).post(systemsPath()).send({ name: '前端' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('SYSTEM_EXISTS');

    const renamed = await request(app).patch(`${systemsPath()}/${second.id}`).send({ name: '前端' });
    expect(renamed.status).toBe(409);
    expect(renamed.body.error.code).toBe('SYSTEM_EXISTS');

    const ok = await request(app).patch(`${systemsPath()}/${second.id}`).send({ name: '服务端', sort_order: 5 });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ id: second.id, name: '服务端', sort_order: 5 });

    const empty = await request(app).patch(`${systemsPath()}/${second.id}`).send({});
    expect(empty.status).toBe(400);

    const missing = await request(app).patch(`${systemsPath()}/nope`).send({ name: 'x' });
    expect(missing.status).toBe(404);

    const removed = await request(app).delete(`${systemsPath()}/${first.id}`);
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({ id: first.id, unassigned_issues: 0 });
    expect(((await request(app).get(systemsPath())).body as SystemBody[]).map(row => row.name)).toEqual(['服务端']);
  });

  it('assigns tasks only to systems of the same workspace', async () => {
    const mine = await createSystem('本区系统');
    const otherWs = newWorkspace('另一空间');
    const theirs = await createSystem('外区系统', otherWs);

    const assigned = await createIssue('归到本区系统', { system_id: mine.id });
    expect(((await request(app).get(`/api/issues/${assigned}`)).body as { system_id: string | null }).system_id).toBe(mine.id);

    const crossPatch = await request(app).patch(`/api/issues/${assigned}`).send({ system_id: theirs.id });
    expect(crossPatch.status).toBe(409);
    expect(crossPatch.body.error.code).toBe('SYSTEM_WORKSPACE_MISMATCH');

    const crossCreate = await request(app).post('/api/issues').send(issuePayload(ws, { title: '跨区归类', system_id: theirs.id }));
    expect(crossCreate.status).toBe(409);
    expect(crossCreate.body.error.code).toBe('SYSTEM_WORKSPACE_MISMATCH');

    const unknown = await request(app).patch(`/api/issues/${assigned}`).send({ system_id: 'no-such-system' });
    expect(unknown.status).toBe(404);

    const cleared = await request(app).patch(`/api/issues/${assigned}`).send({ system_id: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.system_id).toBeNull();
  });

  it('switches the current system within the workspace only', async () => {
    const mine = await createSystem('当前系统');
    const otherWs = newWorkspace('当前系统外部空间');
    const theirs = await createSystem('外区当前', otherWs);

    const set = await request(app).put(`${systemsPath()}/current`).send({ system_id: mine.id });
    expect(set.status).toBe(200);
    expect(set.body).toEqual({ workspace_id: ws, current_system_id: mine.id });
    expect((await request(app).get(`${systemsPath()}/summary`)).body.current_system_id).toBe(mine.id);

    const cross = await request(app).put(`${systemsPath()}/current`).send({ system_id: theirs.id });
    expect(cross.status).toBe(409);
    expect(cross.body.error.code).toBe('SYSTEM_WORKSPACE_MISMATCH');

    const unknown = await request(app).put(`${systemsPath()}/current`).send({ system_id: 'no-such' });
    expect(unknown.status).toBe(404);

    const clear = await request(app).put(`${systemsPath()}/current`).send({ system_id: null });
    expect(clear.body.current_system_id).toBeNull();

    const invalid = await request(app).put(`${systemsPath()}/current`).send({});
    expect(invalid.status).toBe(400);
  });

  it('deleting a system unassigns its tasks and clears the current system', async () => {
    const system = await createSystem('要删的系统');
    const a = await createIssue('卡 A', { system_id: system.id });
    const b = await createIssue('卡 B', { system_id: system.id });
    await request(app).put(`${systemsPath()}/current`).send({ system_id: system.id });

    const removed = await request(app).delete(`${systemsPath()}/${system.id}`);
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({ id: system.id, unassigned_issues: 2 });

    for (const id of [a, b]) {
      expect(((await request(app).get(`/api/issues/${id}`)).body as { system_id: string | null }).system_id).toBeNull();
    }
    const summary = (await request(app).get(`${systemsPath()}/summary`)).body as Summary;
    expect(summary.current_system_id).toBeNull();
    expect(summary.unassigned.total).toBe(2);
    expect(summary.systems).toEqual([]);
  });

  it('summarizes leaf tasks per system using status kinds', async () => {
    const front = await createSystem('前端');
    const back = await createSystem('后端');
    await createIssue('前端待规划', { system_id: front.id });
    const frontDone = await createIssue('前端已关闭', { system_id: front.id });
    expect((await request(app).patch(`/api/issues/${frontDone}`).send({ status: '已关闭' })).status).toBe(200);
    const frontDeprecated = await createIssue('前端已废弃', { system_id: front.id });
    expect((await request(app).patch(`/api/issues/${frontDeprecated}`).send({ status: '已废弃' })).status).toBe(200);

    // 汇总父卡不计，只有末级子任务计
    const parent = await createIssue('后端父卡', { system_id: back.id });
    await createIssue('后端子卡', { system_id: back.id, parent_issue_id: parent });

    // 自定义状态按 kind 分类：kind=done 计入 closed
    const shipped = await request(app).post(`/api/workspaces/${ws}/statuses`).send({ name: '交付完成', kind: 'done' });
    expect(shipped.status, JSON.stringify(shipped.body)).toBe(201);
    const custom = await createIssue('后端已交付', { system_id: back.id });
    expect((await request(app).patch(`/api/issues/${custom}`).send({ status: '交付完成' })).status).toBe(200);

    await createIssue('未分系统卡');

    const summary = (await request(app).get(`${systemsPath()}/summary`)).body as Summary;
    expect(summary.systems.map(s => [s.name, s.total, s.closed, s.deprecated, s.counts])).toEqual([
      ['前端', 2, 1, 1, { 待规划: 1, 已关闭: 1 }],
      ['后端', 2, 1, 0, { 待规划: 1, 交付完成: 1 }],
    ]);
    expect(summary.unassigned).toMatchObject({ system_id: null, name: '未分系统', total: 1, counts: { 待规划: 1 } });
    expect(summary.total).toBe(5);
    expect(summary.closed).toBe(2);
    expect(summary.deprecated).toBe(1);
    expect(summary.counts).toEqual({ 待规划: 3, 已关闭: 1, 交付完成: 1 });
  });

  it('aggregates summaries across workspaces in request order', async () => {
    const otherWs = newWorkspace('聚合空间');
    await createSystem('聚合系统');
    await createSystem('另一系统', otherWs);
    await createIssue('归聚合系统', { system_id: (await request(app).get(systemsPath())).body[0].id });

    const res = await request(app).get(`/api/systems/summary?workspace_ids=${ws},${otherWs}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const items = (res.body as { items: Summary[] }).items;
    expect(items.map(item => item.workspace_id)).toEqual([ws, otherWs]);
    expect(items[0]!.systems.map(s => s.name)).toEqual(['聚合系统']);

    const dup = await request(app).get(`/api/systems/summary?workspace_ids=${ws},${ws}`);
    expect(dup.status).toBe(400);

    const unknown = await request(app).get('/api/systems/summary?workspace_ids=nope');
    expect(unknown.status).toBe(404);

    const empty = await request(app).get('/api/systems/summary?workspace_ids=');
    expect(empty.status).toBe(400);
  });
});

describe('system scope migration (HOME-SYS)', () => {
  let dir: string;
  let db: Db;

  // 旧结构：issue 还带 status CHECK；system_id 由先行迁移加上，重建时必须搬运
  const LEGACY_DDL = `
CREATE TABLE workspace (id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL);
CREATE TABLE system (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  name TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE issue (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL DEFAULT '中' CHECK (priority IN ('低','中','高')),
  labels TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT '待规划' CHECK (status IN ('待规划','进行中','待验收','已关闭')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  claimed_by TEXT, claimed_at INTEGER, session_id TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
`;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'agentboard-home-sys-migration-'));
    db = openDb(join(dir, 'legacy.db'));
    db.exec(LEGACY_DDL);
    db.exec('ALTER TABLE issue ADD COLUMN system_id TEXT REFERENCES system(id) ON DELETE SET NULL');
    const now = 1_700_000_000_000;
    db.prepare('INSERT INTO workspace (id, name, path, created_at) VALUES (?,?,?,?)').run('ws-legacy', '老空间', 'D:\\legacy', now);
    db.prepare("INSERT INTO system (id, workspace_id, name, sort_order, created_at, updated_at) VALUES ('sys-1','ws-legacy','老系统',10,?,?)").run(now, now);
    db.prepare("INSERT INTO issue (id, workspace_id, title, status, system_id, created_at, updated_at) VALUES ('i-1','ws-legacy','已归类卡','待规划','sys-1',?,?)").run(now, now);
  });

  afterEach(() => {
    try { db.close(); } catch { /* already closed */ }
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });

  it('keeps system_id when rebuilding the legacy issue table', () => {
    expect((db.prepare("SELECT sql FROM sqlite_master WHERE name='issue'").get() as { sql: string }).sql).toMatch(/CHECK\s*\(\s*status\s+IN/i);

    initSchema(db);

    const sql = (db.prepare("SELECT sql FROM sqlite_master WHERE name='issue'").get() as { sql: string }).sql;
    expect(sql).not.toMatch(/CHECK\s*\(\s*status\s+IN/i);
    expect((db.prepare("SELECT system_id FROM issue WHERE id='i-1'").get() as { system_id: string | null }).system_id).toBe('sys-1');
    expect((db.prepare("PRAGMA table_info(issue)").all() as Array<{ name: string }>).map(c => c.name)).toContain('system_id');
    expect((db.prepare("PRAGMA table_info(workspace)").all() as Array<{ name: string }>).map(c => c.name)).toContain('current_system_id');
  });
});
