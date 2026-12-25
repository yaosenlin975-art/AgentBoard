/**
 * 卡 e2fd21e5：chat_session 去掉 (workspace_id,user_id,agent_cli) 表级 UNIQUE——
 * 会话列表 + 新建弹窗已是同工作区多会话，「新建」必须真正新建，不能被旧 upsert 复用。
 * 存量旧表（3699c9e5 DDL）整表重建：原行全列保留、约束消失、同配置可并存第二行、索引重建、重复执行幂等。
 */
import { describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './helpers.js';
import { migrateChatSession } from '../src/db/migrations/chatSession.js';

/** 旧库（卡 e2fd21e5 前）的 chat_session DDL：含表级 UNIQUE 收敛 */
const LEGACY_CHAT_SESSION_DDL = `
  CREATE TABLE chat_session (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    agent_cli TEXT NOT NULL,
    session_id TEXT,
    model TEXT,
    title TEXT,
    archived INTEGER NOT NULL DEFAULT 0,
    pinned INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    UNIQUE (workspace_id, user_id, agent_cli));
`;

function chatSessionTableSql(db: TestDb['db']): string {
  return (db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'chat_session'`).get() as { sql: string }).sql;
}

function chatSessionCount(db: TestDb['db']): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM chat_session').get() as { n: number }).n;
}

describe('chat_session 去 CLI UNIQUE 迁移（卡 e2fd21e5）', () => {
  it('存量旧表整表重建：原行全列保留，UNIQUE 消失，同配置第二行可写入，索引重建，重复执行幂等', () => {
    const t = createTestDb();
    try {
      const db = t.db;
      // 把 fresh 表换成旧 DDL，并复现旧约束：同 (workspace,user,cli) 第二行插不进去
      db.exec('DROP TABLE chat_session;');
      db.exec(LEGACY_CHAT_SESSION_DDL);
      db.prepare(
        `INSERT INTO chat_session (id, workspace_id, user_id, agent_cli, session_id, model, title, archived, pinned, created_at)
         VALUES ('old-1', 'ws-1', 'user', 'codebuddy', 'sess-9', 'model-a', '老会话', 1, 1, 100)`,
      ).run();
      expect(() =>
        db.prepare(`INSERT INTO chat_session (id, workspace_id, user_id, agent_cli, created_at) VALUES ('old-2', 'ws-1', 'user', 'codebuddy', 101)`).run(),
      ).toThrow(/UNIQUE/);

      migrateChatSession(db);

      const sql = chatSessionTableSql(db);
      expect(sql).not.toMatch(/UNIQUE/i);
      expect(sql).not.toContain('chat_session_new');
      expect(
        db.prepare('SELECT id, workspace_id, user_id, agent_cli, session_id, model, title, archived, pinned, created_at FROM chat_session').all(),
      ).toEqual([
        {
          id: 'old-1',
          workspace_id: 'ws-1',
          user_id: 'user',
          agent_cli: 'codebuddy',
          session_id: 'sess-9',
          model: 'model-a',
          title: '老会话',
          archived: 1,
          pinned: 1,
          created_at: 100,
        },
      ]);
      // 同配置第二行可写入（迁移前会被 UNIQUE 拒绝）
      db.prepare(
        `INSERT INTO chat_session (id, workspace_id, user_id, agent_cli, model, created_at) VALUES ('new-2', 'ws-1', 'user', 'codebuddy', 'model-b', 200)`,
      ).run();
      expect(chatSessionCount(db)).toBe(2);
      const indexes = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'chat_session'`).all() as Array<{ name: string }>;
      expect(indexes.map((i) => i.name)).toContain('idx_chat_session_workspace');

      // 幂等：再执行不重建、行数与表 DDL 不变
      migrateChatSession(db);
      expect(chatSessionCount(db)).toBe(2);
      expect(chatSessionTableSql(db)).toBe(sql);
    } finally {
      t.cleanup();
    }
  });

  it('新库 fresh 建表即无 UNIQUE，重复执行稳定且可并存同配置多行', () => {
    const t = createTestDb();
    try {
      const db = t.db;
      expect(chatSessionTableSql(db)).not.toMatch(/UNIQUE/i);
      const before = chatSessionTableSql(db);
      migrateChatSession(db);
      expect(chatSessionTableSql(db)).toBe(before);
      db.prepare(`INSERT INTO chat_session (id, workspace_id, user_id, agent_cli, created_at) VALUES ('a', 'ws-1', 'user', 'codebuddy', 1)`).run();
      db.prepare(`INSERT INTO chat_session (id, workspace_id, user_id, agent_cli, created_at) VALUES ('b', 'ws-1', 'user', 'codebuddy', 2)`).run();
      expect(chatSessionCount(db)).toBe(2);
    } finally {
      t.cleanup();
    }
  });
});
