/**
 * 今日目标共享状态：本机存储读写 + storage/focus/visibilitychange 重读。
 * 仅提供状态与写操作；视图日期、过滤、排序由调用方与 lib/dailyGoal.ts 决定。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DAILY_GOALS_STORAGE_KEY,
  addEntry,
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

/**
 * @param viewDate 当前操作日期（主页/浮窗传今天，回看页传选中日期）。
 * @param storage 可注入测试；undefined 取浏览器 storage，null 表示隐私模式内存态。
 */
export function useDailyGoals(viewDate: string, storage?: Storage | null): UseDailyGoalsResult {
  const detected = useMemo(() => (storage === undefined ? browserStorage() : storage), [storage]);
  const [store, setStore] = useState<DailyGoalStore>(() => (detected === null ? readDailyGoals(null) : readDailyGoals(detected)));
  const storeRef = useRef(store);

  const reread = useCallback((): void => {
    // 隐私模式没有跨实例存储，重读不得清掉本实例内存态。
    const next = detected === null ? storeRef.current : readDailyGoals(detected);
    storeRef.current = next;
    setStore(next);
  }, [detected]);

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

  const commit = useCallback(
    (mutate: (current: DailyGoalStore) => DailyGoalStore): void => {
      const next = mutate(storeRef.current);
      storeRef.current = next;
      setStore(next);
      writeDailyGoals(detected, next);
    },
    [detected],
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
