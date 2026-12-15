import type { Db } from '../connection.js';

/**
 * HOME-FOCUS 下线（卡 26116446）：一次性删除「我的重点」关系表与索引。
 * 幂等：IF EXISTS，新库无此表时为空操作；不迁移、不备份（用户已确认该功能从未使用）。
 * 回滚：git revert 本卡提交（旧数据不保留）。
 */
export function migrateDropHomeFocus(db: Db): void {
  db.exec(`
    DROP INDEX IF EXISTS ix_user_focus_issue_user;
    DROP TABLE IF EXISTS user_focus_issue;
  `);
}
