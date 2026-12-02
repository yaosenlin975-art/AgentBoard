import type { Db } from '../connection.js';
import { ensureColumn } from './column.js';

/**
 * P1-5（卡 ae77b31b）评论 @mention 触发路由：评论线程列 + run 触发/追评列（幂等加列，无重建依赖）。
 * - issue_comment.parent_comment_id：回复的父评论；thread_root_comment_id：线程根（反范式落列，免递归回溯）；
 * - agent_run.trigger_comment_id：run 由哪条评论触发；coalesced_comment_ids：活跃 run 合并的追评 id（JSON 数组）。
 *
 * multica migrations/452 的 thread 级 pending 唯一索引未落地：执行器对同 (issue, cli) 本就串行，
 * pending 唯一性由触发路径应用层判定（routeCommentTriggers 活跃 run 即合并）保证；
 * 索引待执行器支持按线程并行时再补。
 *
 * 回滚步骤（SQLite ≥ 3.35）：
 *   ALTER TABLE issue_comment DROP COLUMN parent_comment_id;
 *   ALTER TABLE issue_comment DROP COLUMN thread_root_comment_id;
 *   ALTER TABLE agent_run DROP COLUMN trigger_comment_id;
 *   ALTER TABLE agent_run DROP COLUMN coalesced_comment_ids;
 */
export function migrateCommentTrigger(db: Db): void {
  ensureColumn(db, 'issue_comment', 'parent_comment_id', 'parent_comment_id TEXT');
  ensureColumn(db, 'issue_comment', 'thread_root_comment_id', 'thread_root_comment_id TEXT');
  ensureColumn(db, 'agent_run', 'trigger_comment_id', 'trigger_comment_id TEXT');
  ensureColumn(db, 'agent_run', 'coalesced_comment_ids', 'coalesced_comment_ids TEXT');
}
