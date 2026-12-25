/**
 * chat 私聊域（卡 3699c9e5）：
 * - `chat_session`：人机私聊会话，`session_id` 指向复用的 `session` 行（issue_id=NULL，首条消息时懒建）
 *   用于 adapter_session_id 续接；
 * - `chat_run`：每轮 run 审计（串行守卫按 queued/running 计数）；
 * - `message.run_id`：消息行与 run 关联，前端 live/落库共享 key `task:<run_id>` 防重挂。
 *
 * 幂等：`CREATE TABLE/INDEX IF NOT EXISTS` + ensureColumn（先查 PRAGMA 再 ALTER）。
 * 不建 FK（工作区库约定：关系在应用层维护，chat_session.session_id 失效即懒建新 session）。
 * 卡 30827ee1 / f57aac5a：会话列表元数据列 title/archived/pinned（旧库 ensureColumn 增量补列）。
 * 卡 e2fd21e5：会话列表 + 新建弹窗已是同工作区多会话，「新建」必须真正新建；去掉 3699c9e5 时代
 *   `UNIQUE (workspace_id, user_id, agent_cli)` 的一 CLI 一会话收敛（否则第二会话插不进去、服务端
 *   upsert 只能复用旧行）。SQLite 删不掉表级 UNIQUE：判据是 sqlite_master 里旧表 SQL 仍含该约束，
 *   命中则同一事务内建新表 → 搬全部行 → 删旧表 → 改名 → 重建索引；新库或已迁移库直接跳过（可重入）。
 */
import { ensureColumn } from './column.js';
import type { Db } from '../connection.js';

/** chat_session 行定义：fresh 建表与旧表重建共用同一份列清单（无表级 UNIQUE、无 FK） */
const CHAT_SESSION_COLUMNS = `
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      agent_cli TEXT NOT NULL,
      session_id TEXT,
      model TEXT,
      title TEXT,
      archived INTEGER NOT NULL DEFAULT 0,
      pinned INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
`;

/** 旧表（卡 3699c9e5）表级 UNIQUE 约束：一 (工作区,用户,CLI) 只能有一行 */
const LEGACY_CLI_UNIQUE = /UNIQUE\s*\(\s*workspace_id\s*,\s*user_id\s*,\s*agent_cli\s*\)/i;

function chatSessionTableSql(db: Db): string | null {
  const row = db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'chat_session'`).get() as
    | { sql: string | null }
    | undefined;
  return row?.sql ?? null;
}

/** 去旧 UNIQUE：仅当存量 chat_session 表 DDL 仍含 (workspace_id,user_id,agent_cli) 唯一约束时整表重建。 */
function dropLegacyCliUnique(db: Db): void {
  const sql = chatSessionTableSql(db);
  if (sql === null || !LEGACY_CLI_UNIQUE.test(sql)) return;
  // 建新表 → 搬数据 → 删旧表 → 改名 → 重建索引在同一事务，失败整体回滚。
  // chat_session 无 FK 子表与触发器（全仓 grep REFERENCES chat_session / TRIGGER 命中 0），无需摘挂依赖。
  db.transaction(() => {
    db.exec(`
      CREATE TABLE chat_session_new (${CHAT_SESSION_COLUMNS});
      INSERT INTO chat_session_new (id, workspace_id, user_id, agent_cli, session_id, model, title, archived, pinned, created_at)
        SELECT id, workspace_id, user_id, agent_cli, session_id, model, title, archived, pinned, created_at FROM chat_session;
      DROP TABLE chat_session;
      ALTER TABLE chat_session_new RENAME TO chat_session;
      CREATE INDEX IF NOT EXISTS idx_chat_session_workspace ON chat_session(workspace_id, created_at);
    `);
  })();
}

export function migrateChatSession(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_session (${CHAT_SESSION_COLUMNS});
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
  // 补列之后再判旧表，保证搬数据时 SELECT 的列齐全
  dropLegacyCliUnique(db);
}
