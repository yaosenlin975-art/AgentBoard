/**
 * 今日目标共享状态：本机存储读写 + storage/focus/visibilitychange 重读。
 * 仅提供状态与写操作；视图日期、过滤、排序由调用方与 lib/dailyGoal.ts 决定。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DAILY_GOALS_STORAGE_KEY,
  addEntry,
  parseDailyGoalStore,
  readDailyGoals,
  removeEntry,
  setEntryText,
  toggleEntryDone,
  writeDailyGoals,
  type DailyGoalStore,
} from '../../lib/dailyGoal';

export interface UseDailyGoalsResult {
  store: DailyGoalStore;
  /** text 写入 viewDate；可覆盖为回看页选中的历史日期。 */
  add: (text: string, viewDate?: string) => void;
  setText: (id: string, text: string) => void;
  /** doneDate 取传入日期，默认 hook 的 viewDate。 */
  toggle: (id: string, viewDate?: string) => void;
  remove: (id: string) => void;
}

function browserStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** 读取当前存储；getItem 抛错返回 null，区别于「合法的空库」。 */
function readCurrent(storage: Storage): DailyGoalStore | null {
  try {
    return parseDailyGoalStore(storage.getItem(DAILY_GOALS_STORAGE_KEY));
  } catch {
    return null;
  }
}

/**
 * @param viewDate 当前操作日期（主页/浮窗传今天，回看页传选中日期）。
 * @param storage 可注入测试；undefined 取浏览器 storage，null 表示隐私模式内存态。
 */
export function useDailyGoals(viewDate: string, storage?: Storage | null): UseDailyGoalsResult {
  const detected = useMemo(() => (storage === undefined ? browserStorage() : storage), [storage]);
  const [store, setStore] = useState<DailyGoalStore>(() => (detected === null ? readDailyGoals(null) : readDailyGoals(detected)));
  const storeRef = useRef(store);
  const memoryOnlyRef = useRef(false);
  const queueRef = useRef<Promise<void>>(Promise.resolve());

  const apply = useCallback((next: DailyGoalStore): void => {
    storeRef.current = next;
    setStore(next);
  }, []);

  const reread = useCallback((): void => {
    // 隐私模式或已降级内存态时，存储不再是权威来源。
    if (detected === null || memoryOnlyRef.current) return;
    const next = readCurrent(detected);
    if (next === null) {
      memoryOnlyRef.current = true;
      return;
    }
    apply(next);
  }, [apply, detected]);

  useEffect(() => {
    reread();
    const onStorage = (event: StorageEvent): void => {
      if (event.key === null || event.key === DAILY_GOALS_STORAGE_KEY) reread();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', reread);
    document.addEventListener('visibilitychange', reread);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', reread);
      document.removeEventListener('visibilitychange', reread);
    };
  }, [reread]);

  const execute = useCallback(
    (mutate: (current: DailyGoalStore) => DailyGoalStore): void => {
      if (detected === null || memoryOnlyRef.current) {
        apply(mutate(storeRef.current));
        return;
      }
      const current = readCurrent(detected);
      if (current === null) {
        memoryOnlyRef.current = true;
        apply(mutate(storeRef.current));
        return;
      }
      const next = mutate(current);
      apply(next);
      if (!writeDailyGoals(detected, next)) memoryOnlyRef.current = true;
    },
    [apply, detected],
  );

  const commit = useCallback(
    (mutate: (current: DailyGoalStore) => DailyGoalStore): void => {
      const locks = detected === null ? undefined : globalThis.navigator?.locks;
      if (!locks) {
        execute(mutate);
        return;
      }
      // 支持 Web Locks 时按同源同 key 串行完整读改写。
      // 旧环境无 Web Locks 时退回同步读改写：能避免连续旧快照覆盖，但不保证两个浏览器线程同时读写。
      queueRef.current = queueRef.current.then(async () => {
        try {
          await locks.request(DAILY_GOALS_STORAGE_KEY, () => execute(mutate));
        } catch {
          memoryOnlyRef.current = true;
          execute(mutate);
        }
      });
    },
    [detected, execute],
  );

  const add = useCallback(
    (text: string, date: string = viewDate): void => commit((current) => addEntry(current, text, date)),
    [commit, viewDate],
  );
  const setText = useCallback(
    (id: string, text: string): void => commit((current) => setEntryText(current, id, text)),
    [commit],
  );
  const toggle = useCallback(
    (id: string, date: string = viewDate): void => commit((current) => toggleEntryDone(current, id, date)),
    [commit, viewDate],
  );
  const remove = useCallback(
    (id: string): void => commit((current) => removeEntry(current, id)),
    [commit],
  );

  return { store, add, setText, toggle, remove };
}
