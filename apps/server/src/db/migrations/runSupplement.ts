import type { Db } from '../connection.js';
import { ensureColumn } from './column.js';

/**
 * P1-7（卡 77a8bc15）：运行中 run 的补充输入（steer）与投递回执。
 *
 * 参考 multica（refs/multica migrations/538_task_supplement.up.sql:16）做单机简化：
 * - 状态机 pending → delivering → delivered | failed；after_run 降级 = 停在 pending，
 *   下一 run start 时并入 prompt 并置 delivered（multica 的 daemon claim/poll 在单机
 *   进程内执行器下等价为 taskQueue.supplement 直接注入）；
 * - 关系无数据库级联树（对齐 multica 538 的 teardown 解耦口径）：run_supplement 对
 *   agent_run / issue / issue_comment 均为普通外键引用，删除归属行时由应用层清理；
 *   单机版本沿用 schema 其余表的 ON DELETE CASCADE 约定。
 *
 * 幂等依据：表与索引全部 `IF NOT EXISTS`；列 `IF NOT EXISTS`。重复启动结构收敛一致。
 *
 * 回滚步骤（事务外执行，SQLite ≥ 3.35）：
 *   DROP TABLE IF EXISTS run_supplement;
 *   ALTER TABLE agent_run DROP COLUMN supplement_capability;
 * 回滚只丢 steer 回执历史，不动 run / comment。
 */
export function migrateRunSupplement(db: Db): void {
  // P1-7：能力探测结果（'steer'=TurnHandle.supplement 可用 / 'after_run'=不支持已降级）
  ensureColumn(db, 'agent_run', 'supplement_capability', 'supplement_capability TEXT');
  db.exec(`CREATE TABLE IF NOT EXISTS run_supplement (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES agent_run(id) ON DELETE CASCADE,
    issue_id TEXT NOT NULL REFERENCES issue(id) ON DELETE CASCADE,
    comment_id TEXT REFERENCES issue_comment(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending','delivering','delivered','failed')),
    failure_reason TEXT,
    attempt_count INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    delivered_at INTEGER);
    CREATE INDEX IF NOT EXISTS ix_run_supplement_issue ON run_supplement(issue_id, created_at);`);
}
