/**
 * DAILY-GOAL-SRV（bf48da5a）：今日目标 store 的读写仓储。
 *
 * 表 daily_goal_store 单行（id=1）；payload 按原样 JSON 保存/解析，
 * 服务端不重排、不丢弃字段，保证 GET 返回与 PUT 写入结构一致。
 */
import type { Db } from '../connection.js';

export interface DailyGoalEntry {
  id: string;
  text: string;
  createdDate: string;
  createdOrder: number;
  done: boolean;
  doneDate: string | null;
}

export interface DailyGoalStore {
  version: 1;
  nextOrder: number;
  entries: DailyGoalEntry[];
}

export interface DailyGoalReadResult {
  store: DailyGoalStore | null;
  updatedAt: number | null;
}

type StoreRow = { payload: string; updated_at: number };

/** 读单行；无记录 → store/updatedAt 均 null。payload 损坏时不抛错，按空库返回。 */
export function readDailyGoalStore(db: Db): DailyGoalReadResult {
  const row = db.prepare('SELECT payload, updated_at FROM daily_goal_store WHERE id = 1').get() as StoreRow | undefined;
  if (row === undefined) return { store: null, updatedAt: null };
  try {
    return { store: JSON.parse(row.payload) as DailyGoalStore, updatedAt: row.updated_at };
  } catch {
    return { store: null, updatedAt: row.updated_at };
  }
}

/** 单行 upsert（事务内写入），updatedAt 取服务端 Date.now()；保留最新 store 覆盖语义。 */
export function writeDailyGoalStore(db: Db, store: DailyGoalStore): { store: DailyGoalStore; updatedAt: number } {
  const updatedAt = Date.now();
  const payload = JSON.stringify(store);
  db.transaction(() => {
    db.prepare(
      `INSERT INTO daily_goal_store (id, payload, updated_at) VALUES (1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at`,
    ).run(payload, updatedAt);
  })();
  return { store, updatedAt };
}
