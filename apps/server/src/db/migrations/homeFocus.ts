/**
 * HOME-FOCUS（卡 014e3dc3）：跨工作区「个人重点」。
 *
 * 纯追加表：焦点关系属于用户（`user_key`，即 resolveActor 归一后的身份），不属于工作区；
 * issue 可随工作区库下沉，因此不建跨库 FK，读侧按实体定位解析并过滤失效关系。
 */
import type { Db } from '../connection.js';

export function migrateHomeFocus(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_focus_issue (
      user_key TEXT NOT NULL,
      issue_id TEXT NOT NULL,
      sort_order INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_key, issue_id));
    CREATE INDEX IF NOT EXISTS ix_user_focus_issue_user
      ON user_focus_issue(user_key, sort_order, created_at);
  `);
}
