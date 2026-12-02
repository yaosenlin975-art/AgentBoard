import type { Db } from '../connection.js';
import { ensureColumn } from './column.js';

/**
 * RUN-QUEUE（卡 08c3cc81）：run 状态机持久化（纯追加表，不改既有 pinned DDL）。
 *
 * 参考 multica agent_task_queue（refs/multica migrations/001_init.up.sql:127、055 租约列）：
 * - 生命周期 queued → dispatched → running → completed | failed | cancelled；
 * - attempt / max_attempts（默认 2）、failure_reason、result(JSON 文本) 为 multica 055 语义；
 * - lease_expires_at / last_heartbeat_at 为租约与心跳列（单机进程内执行器主要做存证，
 *   跨进程抢占不需要）；
 * - 同 (issue, cli) 串行、不同 cli 并行的并发语义由服务层执行器保证（ClaimAgentTask
 *   NOT EXISTS 语义的单机等价实现）。
 * - session.retired_at（P0-2，multica agent_task_queue.retired_session_id 语义）：非空 = 该会话
 *   永久退役，续接查询跳过，后续派发新建会话行。取消且零输出的会话落此列。
 *
 * 幂等依据：表与索引全部 `IF NOT EXISTS`；重复启动结构收敛一致。
 *
 * 回滚步骤（事务外执行，SQLite ≥ 3.35）：
 *   DROP TABLE IF EXISTS agent_run;
 *   ALTER TABLE session DROP COLUMN retired_at;
 * 回滚只丢 run 历史与退役标记，不动 message / issue。
 */
export function migrateAgentRun(db: Db): void {
  ensureColumn(db, 'session', 'retired_at', 'retired_at INTEGER');
  db.exec(`CREATE TABLE IF NOT EXISTS agent_run (
    id TEXT PRIMARY KEY,
    issue_id TEXT NOT NULL REFERENCES issue(id) ON DELETE CASCADE,
    session_id TEXT REFERENCES session(id) ON DELETE SET NULL,
    cli TEXT NOT NULL,
    model TEXT,
    prompt TEXT NOT NULL,
    cwd TEXT,
    status TEXT NOT NULL DEFAULT 'queued'
      CHECK (status IN ('queued','dispatched','running','completed','failed','cancelled')),
    attempt INTEGER NOT NULL DEFAULT 1,
    max_attempts INTEGER NOT NULL DEFAULT 2,
    failure_reason TEXT,
    error TEXT,
    result TEXT,
    lease_expires_at INTEGER,
    last_heartbeat_at INTEGER,
    created_at INTEGER NOT NULL,
    dispatched_at INTEGER,
    started_at INTEGER,
    completed_at INTEGER);
    CREATE INDEX IF NOT EXISTS ix_agent_run_issue ON agent_run(issue_id, created_at);
    CREATE INDEX IF NOT EXISTS ix_agent_run_status ON agent_run(status, cli);`);
}
