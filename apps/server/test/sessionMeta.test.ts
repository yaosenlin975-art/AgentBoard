/**
 * 卡 30827ee1 / f57aac5a：会话列表 meta 域——
 * 1) 迁移列：fresh 库含 title/archived/pinned 且默认 NULL/0/0；旧库（无 meta 列）跑 migrateChatSession 增量补列、幂等；
 * 2) PATCH /api/chat/sessions/:id：title/archived/pinned/model 局部更新生效（DB 落 1/0，响应层转 boolean）；
 * 3) GET 列表响应补 meta（boolean 类型）；反向：空 PATCH 400、空标题 400、未知会话 404、跨工作区 404。
 */
import express, { type Express } from 'express';
import request from 'supertest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './helpers.js';
import { createWorkspace } from '../src/db/repos/workspace.js';
import { createRouter, errorHandler } from '../src/api/routes.js';
import { closeWorkspaceDbs, resetResolverState } from '../src/db/resolver.js';
import { openDb, type Db } from '../src/db/connection.js';
import { migrateChatSession } from '../src/db/migrations/chatSession.js';
import { AttachmentStore } from '../src/services/attachments.js';
import { FakeAdapter } from './fakeAdapter.js';

let t: TestDb;
let app: Express;
let ws: string;
let spaceDir: string;

beforeEach(() => {
  t = createTestDb();
  spaceDir = mkdtempSync(join(tmpdir(), 'agentboard-session-meta-'));
  ws = createWorkspace(t.db, { name: 'meta 区', path: spaceDir }).id;
  app = express();
  app.use(express.json());
  app.use('/api', createRouter({ db: t.db, getAdapter: () => new FakeAdapter(), broadcast: () => {}, attachments: new AttachmentStore(t.db, join(spaceDir, 'attachments'), { attachmentQuotaBytes: 64 * 1024 * 1024, attachmentStagedTtlMs: 24 * 60 * 60 * 1000, attachmentCleanupIntervalMs: 60 * 60 * 1000 }) }));
  app.use(errorHandler);
});

afterEach(() => {
  closeWorkspaceDbs('session-meta');
  resetResolverState();
  rmSync(spaceDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  t.cleanup();
});

function chatColumns(db: Db): Array<{ name: string }> {
  return db.prepare('PRAGMA table_info(chat_session)').all() as Array<{ name: string }>;
}

async function createSession(): Promise<{ id: string }> {
  const res = await request(app).post('/api/chat/sessions').send({ workspace_id: ws, agent_cli: 'codebuddy' });
  expect(res.status).toBe(201);
  return res.body as { id: string };
}

describe('卡 30827ee1/f57aac5a：chat_session meta 迁移列', () => {
  it('fresh 库含 title/archived/pinned；新行默认 NULL/0/0；重复迁移幂等', () => {
    expect(chatColumns(t.db).map((c) => c.name)).toEqual(expect.arrayContaining(['title', 'archived', 'pinned']));
    migrateChatSession(t.db); // 幂等：CREATE IF NOT EXISTS + ensureColumn 不抛、不加重复列
    expect(chatColumns(t.db).filter((c) => c.name === 'archived')).toHaveLength(1);
    t.db.prepare(
      `INSERT INTO chat_session (id, workspace_id, user_id, agent_cli, created_at) VALUES ('c1', ?, 'user', 'dsh', 1)`,
    ).run(ws);
    const row = t.db.prepare(`SELECT title, archived, pinned FROM chat_session WHERE id = 'c1'`).get() as {
      title: null;
      archived: number;
      pinned: number;
    };
    expect(row).toEqual({ title: null, archived: 0, pinned: 0 });
  });

  it('旧库（无 meta 列）跑 migrateChatSession 增量补列；重复迁移幂等', () => {
    // 内存库造「旧库形态」（message 无 run_id、chat_session 无 meta 列），
    // 避开 Windows 临时目录文件句柄回收的 EPERM 清理竞态。
    const db = openDb(':memory:');
    db.exec(`
      CREATE TABLE message (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        ts INTEGER NOT NULL);
      CREATE TABLE chat_session (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        agent_cli TEXT NOT NULL,
        session_id TEXT,
        model TEXT,
        created_at INTEGER NOT NULL,
        UNIQUE (workspace_id, user_id, agent_cli));
    `);
    migrateChatSession(db);
    expect(chatColumns(db).map((c) => c.name)).toEqual(expect.arrayContaining(['title', 'archived', 'pinned']));
    migrateChatSession(db); // 幂等：ensureColumn 先查 PRAGMA，不抛、不加重复列
    expect(chatColumns(db).filter((c) => c.name === 'title')).toHaveLength(1);
    db.close();
  });
});

describe('卡 30827ee1/f57aac5a：PATCH /api/chat/sessions/:id + 列表 meta', () => {
  it('title/archived/pinned/model 局部更新生效；DB 落 1/0；列表回读 meta 为 boolean', async () => {
    const { id } = await createSession();
    const patched = await request(app).patch(`/api/chat/sessions/${id}`).send({ workspace_id: ws, title: '重构方案', pinned: true });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ id, title: '重构方案', pinned: true, archived: false });

    const archived = await request(app).patch(`/api/chat/sessions/${id}`).send({ workspace_id: ws, archived: true });
    expect(archived.body.archived).toBe(true);
    const dbRow = t.db.prepare(`SELECT archived FROM chat_session WHERE id = ?`).get(id) as { archived: number };
    expect(dbRow.archived).toBe(1); // SQLite 落 1/0，响应层才转 boolean

    const model = await request(app).patch(`/api/chat/sessions/${id}`).send({ workspace_id: ws, model: 'kimi-k2' });
    expect(model.body.model).toBe('kimi-k2'); // f57aac5a item③：模型切换持久化，后续轮次生效

    const list = await request(app).get('/api/chat/sessions').query({ workspace_id: ws });
    const row = list.body.sessions[0] as Record<string, unknown>;
    expect(row).toMatchObject({ id, title: '重构方案', pinned: true, archived: true, model: 'kimi-k2' });
    expect(typeof row.archived).toBe('boolean');
    expect(typeof row.pinned).toBe('boolean');

    const toggled = await request(app).patch(`/api/chat/sessions/${id}`).send({ workspace_id: ws, pinned: false, archived: false });
    expect(toggled.body.pinned).toBe(false);
    expect(toggled.body.archived).toBe(false);
  });

  it('反向：PATCH 空体 400；空 title 400；未知会话 404；跨工作区 404', async () => {
    const { id } = await createSession();
    expect((await request(app).patch(`/api/chat/sessions/${id}`).send({ workspace_id: ws })).status).toBe(400);
    expect((await request(app).patch(`/api/chat/sessions/${id}`).send({ workspace_id: ws, title: '   ' })).status).toBe(400);
    expect((await request(app).patch('/api/chat/sessions/nope').send({ workspace_id: ws, title: 'x' })).status).toBe(404);
    // 真实第二工作区：会话属 ws，用 ws2 PATCH → requireChatSession 一致性 404（防跨库改）
    const ws2Dir = mkdtempSync(join(tmpdir(), 'agentboard-meta-ws2-'));
    try {
      const ws2 = createWorkspace(t.db, { name: '第二区', path: ws2Dir }).id;
      expect((await request(app).patch(`/api/chat/sessions/${id}`).send({ workspace_id: ws2, title: 'x' })).status).toBe(404);
    } finally {
      rmSync(ws2Dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }
  });
});
