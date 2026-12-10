/**
 * chat 私聊域（卡 3699c9e5）：
 * - `chat_session`：人机私聊会话（每用户 × 每 CLI 一个，UNIQUE 收敛），`session_id` 指向
 *   复用的 `session` 行（issue_id=NULL，首条消息时懒建）用于 adapter_session_id 续接；
 * - `chat_run`：每轮 run 审计（串行守卫按 queued/running 计数）；
 * - `message.run_id`：消息行与 run 关联，前端 live/落库共享 key `task:<run_id>` 防重挂。
 *
 * 幂等：`CREATE TABLE/INDEX IF NOT EXISTS` + ensureColumn（先查 PRAGMA 再 ALTER）。
 * 不建 FK（工作区库约定：关系在应用层维护，chat_session.session_id 失效即懒建新 session）。
 * 卡 30827ee1 / f57aac5a：会话列表元数据列 title/archived/pinned（旧库 ensureColumn 增量补列）。
 */
import { ensureColumn } from './column.js';
import type { Db } from '../connection.js';

export function migrateChatSession(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_session (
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
    CREATE TABLE IF NOT EXISTS chat_run (
      id TEXT PRIMARY KEY,
      chat_session_id TEXT NOT NULL,
      prompt TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('queued','running','completed','failed','cancelled')),
      error TEXT,
      created_at INTEGER NOT NULL,
      completed_at INTEGER);
    CREATE INDEX IF NOT EXISTS idx_chat_session_workspace ON chat_session(workspace_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_chat_run_session ON chat_run(chat_session_id, created_at);
  `);
  ensureColumn(db, 'message', 'run_id', 'run_id TEXT');
  // 卡 30827ee1 / f57aac5a：旧库增量补列（fresh 建表已含；ensureColumn 先查 PRAGMA 幂等）
  ensureColumn(db, 'chat_session', 'title', 'title TEXT');
  ensureColumn(db, 'chat_session', 'archived', 'archived INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'chat_session', 'pinned', 'pinned INTEGER NOT NULL DEFAULT 0');
}
