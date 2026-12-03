/**
 * HOME-SYS（卡 c698b9ca）：工作区级「系统」实体（设计 §4.1 方案 B / §5）。
 *
 * 三件事，全部幂等：
 * 1. `system` 表：工作区内系统（名称 + 排序），同区名称唯一（ux_system_workspace_name）；
 * 2. `issue.system_id`：任务单选归属，NULL = 未分系统；删系统由服务层事务置空；
 * 3. `workspace.current_system_id`：当前系统，NULL = 无。
 *
 * 注册点必须在 `migrateIssueStatusModel` 之前：该迁移会重建 `issue` 表，`issue_new` 的 FK
 * 需要 `system` 表已存在；重建时 `system_id` 由 TARGET_COLUMNS 搬运。
 *
 * `workspace.current_system_id` 不建 FK：库下沉时 workspace 行先于 system 行写入目标库，
 * FK 会挡住首次插入；删除系统时的清空由服务层事务保证。
 */
import type { Db } from '../connection.js';
import { ensureColumn } from './column.js';

/** 建 system 表与唯一索引（幂等）。issue 重建迁移单独调用，保证 `issue_new` 的 FK 目标存在。 */
export function ensureSystemTable(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS system (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS ux_system_workspace_name ON system(workspace_id, name);
  `);
}

export function migrateSystemScope(db: Db): void {
  ensureSystemTable(db);
  ensureColumn(db, 'issue', 'system_id', 'system_id TEXT REFERENCES system(id) ON DELETE SET NULL');
  ensureColumn(db, 'workspace', 'current_system_id', 'current_system_id TEXT');
}
