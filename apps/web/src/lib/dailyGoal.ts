/**
 * 今日目标（DAILY-GOAL）：手输每日方向；SQLite 服务端主存储 + localStorage 缓存/迁移（§15），
 * 写路径与远端同步统一走 useDailyGoals。
 * 依据 Docs/design-daily-goal.md（§15/§16 为当前契约）：
 * - 存储 key agentboard.home.dailyGoals.v1 仅作离线缓存与迁移来源；损坏 JSON / version 不符 → 空库。
 * - 选中日规则（§16.2）：d === today 用 createdDate ≤ d ∧ (done=false ∨ doneDate ≥ d)；
 *   非今天（过去/未来）仅 createdDate === d，不过滤完成状态。
 * - 全局排序（§16.2/§16.3）：按 (createdOrder, id) 升序，id 直接字符串字典序，不按 createdDate 分组。
 * - 超时 overdue(e,d) ⟺ d > createdDate ∧ done=false；仅展示态，不改存储。
 * - doneDate 一律取操作时的视图日期（§7 D2）。
 * - done 的布尔与 null 语义归一：序列化统一写 false，读取把 null 归一 false。
 */
import { useEffect, useState } from 'react';

export interface DailyGoalEntry {
  id: string;
  text: string;
  createdDate: string;
  createdOrder: number;
  done: boolean | null;
  doneDate: string | null;
}

export interface DailyGoalStore {
  version: 1;
  nextOrder: number;
  entries: DailyGoalEntry[];
}

export const DAILY_GOALS_STORAGE_KEY = 'agentboard.home.dailyGoals.v1';

export function localDateStr(now: Date): string {
  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  const day = now.getDate();
  return `${year}-${month >= 10 ? month : `0${month}`}-${day >= 10 ? day : `0${day}`}`;
}

function emptyStore(): DailyGoalStore {
  return { version: 1, nextOrder: 1, entries: [] };
}

function sanitizeEntry(value: unknown): DailyGoalEntry | null {
  if (typeof value !== 'object' || value === null) return null;
  const entry = value as Record<string, unknown>;
  const id = entry.id;
  const text = entry.text;
  const createdDate = entry.createdDate;
  const createdOrder = entry.createdOrder;
  if (typeof id !== 'string' || id === '' || typeof text !== 'string') return null;
  if (typeof createdDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(createdDate)) return null;
  if (typeof createdOrder !== 'number' || !Number.isFinite(createdOrder)) return null;
  // done: boolean|null 兼容；null 与 false 同义（设计 §6.1），读取归一 false。
  // 非字符串日期 / doneDate < createdDate 的坏数据归一为未完成，保证 I1。
  const storedDate = typeof entry.doneDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(entry.doneDate) ? entry.doneDate : null;
  const done = entry.done === true && storedDate !== null && storedDate >= createdDate;
  return { id, text, createdDate, createdOrder, done, doneDate: done ? storedDate : null };
}

function sanitizeStore(value: unknown): DailyGoalStore | null {
  if (typeof value !== 'object' || value === null) return null;
  const store = value as Record<string, unknown>;
  if (store.version !== 1) return null;
  if (!Array.isArray(store.entries)) return null;
  const entries = store.entries
    .map(sanitizeEntry)
    .filter((entry): entry is DailyGoalEntry => entry !== null);
  const nextOrderRaw = store.nextOrder;
  const maxOrder = entries.reduce((max, entry) => Math.max(max, entry.createdOrder), 0);
  const nextOrder =
    typeof nextOrderRaw === 'number' && Number.isFinite(nextOrderRaw) && nextOrderRaw >= maxOrder
      ? nextOrderRaw
      : maxOrder + 1;
  return { version: 1, nextOrder, entries };
}

/** 解析存储值；非法/损坏 JSON、version 不符 → 空库（与 parseDisplayOptions 同口径）。 */
export function parseDailyGoalStore(raw: string | null): DailyGoalStore {
  if (raw === null) return emptyStore();
  try {
    const parsed: unknown = JSON.parse(raw);
    return sanitizeStore(parsed) ?? emptyStore();
  } catch {
    return emptyStore();
  }
}

/** 全局排序键（§16.2）：先 createdOrder 数值升序，相同则 id 直接字符串字典序（不用 localeCompare）。 */
function compareEntries(a: DailyGoalEntry, b: DailyGoalEntry): number {
  if (a.createdOrder !== b.createdOrder) return a.createdOrder - b.createdOrder;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

/**
 * 选中日视图（§16.2）：
 * - d === today：createdDate ≤ d ∧ (done=false ∨ doneDate ≥ d)，仅今天带入此前未完成项；
 * - d !== today（过去/未来）：仅 createdDate === d，不过滤完成状态。
 * 展示顺序：未完成在前、已完成统一置底；各组内仍按全局 (createdOrder, id) 升序，
 * 取消勾选后回到原全局顺序。
 */
export function entriesForDate(
  entries: readonly DailyGoalEntry[],
  d: string,
  today: string = localDateStr(new Date()),
): DailyGoalEntry[] {
  const visible =
    d === today
      ? entries.filter((entry) => entry.createdDate <= d && (!entry.done || (entry.doneDate !== null && entry.doneDate >= d)))
      : entries.filter((entry) => entry.createdDate === d);
  return visible.sort((a, b) => {
    const doneA = a.done === true;
    const doneB = b.done === true;
    if (doneA !== doneB) return doneA ? 1 : -1;
    return compareEntries(a, b);
  });
}

/**
 * 全局槽位重排（§16.3）：全部 entries 先按全局 (createdOrder, id) 排成序列，
 * 把这些可见 ID 在全局序列中占用的槽位依次替换为 orderedVisibleIds 的顺序；
 * 隐藏项槽位与相对次序不变；完整序列唯一重编号 1..N，nextOrder = N + 1。
 * 未知/重复/过期 ID 忽略，不丢任何条目；只改 createdOrder 与 nextOrder。
 */
export function reorderEntries(store: DailyGoalStore, orderedVisibleIds: readonly string[]): DailyGoalStore {
  const byId = new Map(store.entries.map((entry) => [entry.id, entry]));
  const requested: string[] = [];
  const visibleIds = new Set<string>();
  for (const id of orderedVisibleIds) {
    if (!byId.has(id) || visibleIds.has(id)) continue;
    visibleIds.add(id);
    requested.push(id);
  }
  if (requested.length === 0) return store;
  const rebuilt = [...store.entries].sort(compareEntries);
  let next = 0;
  for (let index = 0; index < rebuilt.length; index += 1) {
    const current = rebuilt[index];
    if (current === undefined || !visibleIds.has(current.id)) continue;
    const target = byId.get(requested[next] ?? '');
    next += 1;
    if (target !== undefined) rebuilt[index] = target;
  }
  const orderById = new Map<string, number>();
  rebuilt.forEach((entry, index) => orderById.set(entry.id, index + 1));
  const nextOrder = rebuilt.length + 1;
  let changed = nextOrder !== store.nextOrder;
  const entries = store.entries.map((entry) => {
    const createdOrder = orderById.get(entry.id) ?? entry.createdOrder;
    if (createdOrder === entry.createdOrder) return entry;
    changed = true;
    return { ...entry, createdOrder };
  });
  return changed ? { version: 1, nextOrder, entries } : store;
}

/** 超时判定（§7）：d > createdDate ∧ done=false；仅展示态。 */
export function isOverdue(entry: DailyGoalEntry, d: string): boolean {
  return d > entry.createdDate && !entry.done;
}

/** 新增（trim 空串不入库，返回原 store）；默认 viewDate=写入日期（§6.2）。 */
export function addEntry(store: DailyGoalStore, text: string, viewDate: string): DailyGoalStore {
  const trimmed = text.trim();
  if (trimmed === '') return store;
  const order = store.nextOrder;
  const entry: DailyGoalEntry = {
    id: crypto.randomUUID(),
    text: trimmed,
    createdDate: viewDate,
    createdOrder: order,
    done: false,
    doneDate: null,
  };
  return { version: 1, nextOrder: order + 1, entries: [...store.entries, entry] };
}

/** 改文字：只改条目本身，V(d) 全部同步（§7 I5）。trim 空串不改。 */
export function setEntryText(store: DailyGoalStore, id: string, text: string): DailyGoalStore {
  const trimmed = text.trim();
  if (trimmed === '') return store;
  return {
    version: 1,
    nextOrder: store.nextOrder,
    entries: store.entries.map((entry) => (entry.id === id ? { ...entry, text: trimmed } : entry)),
  };
}

/** 勾选/取消：doneDate 一律取操作时的视图日期（§7 D2）；取消勾选清回 null。 */
export function toggleEntryDone(store: DailyGoalStore, id: string, viewDate: string): DailyGoalStore {
  return {
    version: 1,
    nextOrder: store.nextOrder,
    entries: store.entries.map((entry) => {
      if (entry.id !== id) return entry;
      if (entry.done) return { ...entry, done: false, doneDate: null };
      return { ...entry, done: true, doneDate: viewDate < entry.createdDate ? entry.createdDate : viewDate };
    }),
  };
}

/** 删除：条目整体消失，所有日期不再显示。 */
export function removeEntry(store: DailyGoalStore, id: string): DailyGoalStore {
  return {
    version: 1,
    nextOrder: store.nextOrder,
    entries: store.entries.filter((entry) => entry.id !== id),
  };
}

/** React hook：返回 today 字符串并跨零点自动切换（60s tick + visibilitychange 时重取）。 */
export function useLocalToday(): string {
  const [today, setToday] = useState(() => localDateStr(new Date()));
  useEffect(() => {
    const refresh = (): void => {
      setToday(localDateStr(new Date()));
    };
    const tick = window.setInterval(refresh, 60_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(tick);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  return today;
}

/** storage 读取；storage=null（隐私模式降级）或抛错 → 空库，不抛异常。 */
export function readDailyGoals(storage: Storage | null): DailyGoalStore {
  try {
    return parseDailyGoalStore(storage?.getItem(DAILY_GOALS_STORAGE_KEY) ?? null);
  } catch {
    return emptyStore();
  }
}

/** storage 写入；返回是否落盘（storage=null 或抛错 → false，不抛出）。 */
export function writeDailyGoals(storage: Storage | null, store: DailyGoalStore): boolean {
  try {
    if (storage === null) return false;
    storage.setItem(
      DAILY_GOALS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        nextOrder: store.nextOrder,
        entries: store.entries.map((entry) => ({ ...entry, done: entry.done === true, doneDate: entry.done === true ? entry.doneDate : null })),
      }),
    );
    return true;
  } catch {
    return false;
  }
}
