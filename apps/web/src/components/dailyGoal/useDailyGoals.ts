/**
 * 今日目标共享状态：服务端主存储 + localStorage 缓存/迁移 + storage/focus/visibilitychange 重读。
 * 仅提供状态与写操作；视图日期、过滤、排序由调用方与 lib/dailyGoal.ts 决定。
 * 显式注入 storage（测试/隐私模式）时只走本地；storage===undefined（真实应用）启用远端同步。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DAILY_GOALS_STORAGE_KEY,
  addEntry,
  parseDailyGoalStore,
  readDailyGoals,
  removeEntry,
  reorderEntries,
  setEntryText,
  toggleEntryDone,
  writeDailyGoals,
  type DailyGoalStore,
} from '../../lib/dailyGoal';
import { fetchDailyGoalsRemote, saveDailyGoalsRemote } from '../../api/dailyGoals';

export interface UseDailyGoalsResult {
  store: DailyGoalStore;
  /** text 写入 viewDate；可覆盖为回看页选中的历史日期。 */
  add: (text: string, viewDate?: string) => void;
  setText: (id: string, text: string) => void;
  /** doneDate 取传入日期，默认 hook 的 viewDate。 */
  toggle: (id: string, viewDate?: string) => void;
  remove: (id: string) => void;
  /** 全局槽位重排（§16.3）：只传当前列表可见 ID；隐藏项保槽位，完整序列重编号。 */
  reorder: (orderedVisibleIds: readonly string[]) => void;
}

function browserStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** 读取当前存储；getItem 抛错返回 null，区别于「合法的空库」。 */
function readCurrent(storage: Storage | null): DailyGoalStore | null {
  if (storage === null) return null;
  try {
    return parseDailyGoalStore(storage.getItem(DAILY_GOALS_STORAGE_KEY));
  } catch {
    return null;
  }
}

/** 服务端 store 可能含 done:null 等旧形状，统一走本地解析归一。 */
function normalizeRemoteStore(store: DailyGoalStore): DailyGoalStore {
  return parseDailyGoalStore(JSON.stringify(store));
}

/**
 * @param viewDate 当前操作日期（主页/浮窗传今天，回看页传选中日期）。
 * @param storage 可注入测试；undefined 取浏览器 storage 并启用远端同步，null 表示隐私模式内存态。
 */
export function useDailyGoals(viewDate: string, storage?: Storage | null): UseDailyGoalsResult {
  const detected = useMemo(() => (storage === undefined ? browserStorage() : storage), [storage]);
  const remoteEnabled = storage === undefined;
  const [store, setStore] = useState<DailyGoalStore>(() => (detected === null ? readDailyGoals(null) : readDailyGoals(detected)));
  const storeRef = useRef(store);
  const memoryOnlyRef = useRef(false);
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const putQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  /** 本实例是否已写入：挂载后 GET 追上来时，只要写过就不再用服务端覆盖本地。 */
  const dirtyRef = useRef(false);

  const apply = useCallback((next: DailyGoalStore): void => {
    storeRef.current = next;
    setStore(next);
  }, []);

  /** 镜像回 localStorage；写失败即降级为内存态，后续不再把存储当权威来源。 */
  const persist = useCallback(
    (next: DailyGoalStore): void => {
      if (detected === null) return;
      if (!writeDailyGoals(detected, next)) memoryOnlyRef.current = true;
    },
    [detected],
  );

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

  /**
   * 同步读改写：内存与 localStorage 立即可见，现有注入 storage 的同步断言不受影响。
   * 返回是否产生了新 store；无变化时不再重复写盘、也不触发 PUT。
   */
  const execute = useCallback(
    (mutate: (current: DailyGoalStore) => DailyGoalStore): boolean => {
      if (detected === null || memoryOnlyRef.current) {
        const next = mutate(storeRef.current);
        if (next === storeRef.current) return false;
        apply(next);
        return true;
      }
      const current = readCurrent(detected);
      if (current === null) {
        memoryOnlyRef.current = true;
        const next = mutate(storeRef.current);
        if (next === storeRef.current) return false;
        apply(next);
        return true;
      }
      const next = mutate(current);
      if (next === current) return false;
      apply(next);
      persist(next);
      return true;
    },
    [apply, detected, persist],
  );

  /** PUT 串行队列：每次带调用时的最新 store；失败吞掉，不阻塞后续写入、不留未处理 rejection。 */
  const sendPut = useCallback((next: DailyGoalStore): Promise<unknown> => {
    const task = putQueueRef.current.then(() => saveDailyGoalsRemote(next).catch(() => undefined));
    putQueueRef.current = task;
    return task;
  }, []);

  const commit = useCallback(
    (mutate: (current: DailyGoalStore) => DailyGoalStore): void => {
      dirtyRef.current = true;
      const locks = detected === null ? undefined : globalThis.navigator?.locks;
      const run = async (): Promise<void> => {
        const changed = execute(mutate);
        if (changed && remoteEnabled) await sendPut(storeRef.current);
      };
      // 旧环境无 Web Locks：本地读改写保持同步（注入 storage 测试依赖这一点），之后再排队 PUT。
      if (!locks) {
        const changed = execute(mutate);
        if (changed && remoteEnabled) void sendPut(storeRef.current);
        return;
      }
      // 支持 Web Locks 时按同源同 key 串行完整读改写，本地写入与 PUT 在同一把锁内顺序执行；
      // 锁不可用（如请求被拒）时退回无锁执行并标记内存态。
      queueRef.current = queueRef.current.then(async () => {
        try {
          await locks.request(DAILY_GOALS_STORAGE_KEY, run);
        } catch {
          memoryOnlyRef.current = true;
          await run();
        }
      });
    },
    [detected, execute, remoteEnabled, sendPut],
  );

  // 远端主存储：挂载后 GET。服务端有库且本实例未写入 → 采用并镜像回 localStorage；
  // 服务端空库且本地有旧条目 → PUT 迁移。GET 失败静默回落本地；卸载后迟到结果不再 setState。
  useEffect(() => {
    if (!remoteEnabled) return;
    let cancelled = false;
    void (async () => {
      let remote: { store: DailyGoalStore | null; updatedAt: number | null };
      try {
        remote = await fetchDailyGoalsRemote();
      } catch {
        return;
      }
      if (cancelled) return;
      if (remote.store !== null) {
        if (dirtyRef.current) return;
        const next = normalizeRemoteStore(remote.store);
        apply(next);
        persist(next);
        return;
      }
      if (!dirtyRef.current && storeRef.current.entries.length > 0) void sendPut(storeRef.current);
    })();
    return () => {
      cancelled = true;
    };
  }, [remoteEnabled, apply, persist, sendPut]);

  const add = useCallback(
    (text: string, date?: string) => {
      const trimmed = text.trim();
      if (trimmed === '') return;
      commit((current) => addEntry(current, trimmed, date ?? viewDate));
    },
    [commit, viewDate],
  );

  const setText = useCallback(
    (id: string, text: string) => {
      const trimmed = text.trim();
      if (trimmed === '') return;
      commit((current) => setEntryText(current, id, trimmed));
    },
    [commit],
  );

  const toggle = useCallback(
    (id: string, date?: string) => {
      commit((current) => toggleEntryDone(current, id, date ?? viewDate));
    },
    [commit, viewDate],
  );

  const remove = useCallback((id: string) => {
    commit((current) => removeEntry(current, id));
  }, [commit]);

  const reorder = useCallback(
    (orderedVisibleIds: readonly string[]) => {
      commit((current) => reorderEntries(current, orderedVisibleIds));
    },
    [commit],
  );

  return { store, add, setText, toggle, remove, reorder };
}
