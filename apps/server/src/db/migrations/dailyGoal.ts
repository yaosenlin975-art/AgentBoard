/**
 * DAILY-GOAL-SRV（bf48da5a）：今日目标主存储（纯追加单行表，幂等）。
 *
 * 2026-12-16 事故根因是 WebView2 LocalStorage LevelDB 损坏导致目标丢失；
 * 服务端 SQLite 作为主存储，localStorage 降级为缓存/迁移来源。整库只存一行
 * （id=1 CHECK 约束），payload 为 DailyGoalStore 的原样 JSON。
 */
import type { Db } from '../connection.js';

const DDL = `
CREATE TABLE IF NOT EXISTS daily_goal_store (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  payload TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
`;

export function migrateDailyGoal(db: Db): void {
  db.exec(DDL);
}
