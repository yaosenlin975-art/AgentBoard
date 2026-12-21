/**
 * 今日目标纯函数与存储单测：对应 Docs/design-daily-goal.md §7 形式化规则与 §8 清单（U1–U16），
 * 以及 §16.2 日期视图 / §16.3 全局槽位重排。
 * 选中日公式（§16.2）：d === today 用 createdDate ≤ d ∧ (done=false ∨ doneDate ≥ d)；非今天仅 createdDate === d。
 * 全局排序按 (createdOrder, id) 升序，id 直接字符串比较。
 * U15 依赖本机时区为 UTC+8（Asia/Shanghai）：UTC 20:00 = 本地次日 04:00。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import {
  DAILY_GOALS_STORAGE_KEY,
  addEntry,
  entriesForDate,
  isOverdue,
  localDateStr,
  parseDailyGoalStore,
  readDailyGoals,
  removeEntry,
  reorderEntries,
  setEntryText,
  toggleEntryDone,
  useLocalToday,
  writeDailyGoals,
  type DailyGoalEntry,
  type DailyGoalStore,
} from '../lib/dailyGoal';

function entry(partial: Partial<DailyGoalEntry> & Pick<DailyGoalEntry, 'id' | 'createdDate' | 'createdOrder'>): DailyGoalEntry {
  return { text: `目标 ${partial.id}`, done: false, doneDate: null, ...partial };
}

function storeOf(entries: DailyGoalEntry[]): DailyGoalStore {
  const nextOrder = entries.reduce((max, e) => Math.max(max, e.createdOrder), 0) + 1;
  return { version: 1, nextOrder, entries };
}

describe('日期视图（§16.2）：今天延续、非今天仅当日（I2/I3/I4）', () => {
  it('U1: 今天视图含 createdDate≤today 的未完成项，未写入的不出现；非今天仅 createdDate===d', () => {
    const s = storeOf([
      entry({ id: 'b', createdDate: '2026-12-14', createdOrder: 1 }),
      entry({ id: 'a', createdDate: '2026-12-15', createdOrder: 2 }),
      entry({ id: 'c', createdDate: '2026-12-16', createdOrder: 3 }),
    ]);
    expect(entriesForDate(s.entries, '2026-12-15', '2026-12-15').map((e) => e.id)).toEqual(['b', 'a']);
    expect(entriesForDate(s.entries, '2026-12-14', '2026-12-15').map((e) => e.id)).toEqual(['b']);
    expect(entriesForDate(s.entries, '2026-12-16', '2026-12-15').map((e) => e.id)).toEqual(['c']);
  });

  it('U2: 完成日为昨天：今天不显示；创建日历史视图显示且为已完成；其他非创建日不延续', () => {
    const s = storeOf([entry({ id: 'x', createdDate: '2026-12-10', createdOrder: 1, done: true, doneDate: '2026-12-14' })]);
    expect(entriesForDate(s.entries, '2026-12-15', '2026-12-15')).toEqual([]);
    expect(entriesForDate(s.entries, '2026-12-14', '2026-12-15')).toEqual([]);
    const created = entriesForDate(s.entries, '2026-12-10', '2026-12-15');
    expect(created.map((e) => e.id)).toEqual(['x']);
    expect(created[0]?.done).toBe(true);
  });

  it('U3: 完成日为今天：今天仍显示（已完成），明天起不显示', () => {
    const s = storeOf([entry({ id: 'x', createdDate: '2026-12-15', createdOrder: 1, done: true, doneDate: '2026-12-15' })]);
    expect(entriesForDate(s.entries, '2026-12-15', '2026-12-15').map((e) => e.id)).toEqual(['x']);
    expect(entriesForDate(s.entries, '2026-12-16', '2026-12-15')).toEqual([]);
    expect(entriesForDate(s.entries, '2026-12-16', '2026-12-16')).toEqual([]);
  });

  it('U4: 勾选后再取消：今天及以后重新显示，doneDate 清回 null', () => {
    const s0 = storeOf([entry({ id: 'x', createdDate: '2026-12-10', createdOrder: 1 })]);
    const s1 = toggleEntryDone(s0, 'x', '2026-12-15');
    expect(s1.entries[0]).toMatchObject({ done: true, doneDate: '2026-12-15' });
    expect(entriesForDate(s1.entries, '2026-12-15', '2026-12-15').map((e) => e.id)).toEqual(['x']);
    expect(entriesForDate(s1.entries, '2026-12-16', '2026-12-16')).toEqual([]);
    const s2 = toggleEntryDone(s1, 'x', '2026-12-15');
    expect(s2.entries[0]).toMatchObject({ done: false, doneDate: null });
    expect(entriesForDate(s2.entries, '2026-12-15', '2026-12-15').map((e) => e.id)).toEqual(['x']);
    expect(entriesForDate(s2.entries, '2026-12-16', '2026-12-16').map((e) => e.id)).toEqual(['x']);
  });

  it('U5: 改文字后，创建日视图与今天视图的文本一致（I5），其他非今天日期不显示', () => {
    const s0 = storeOf([entry({ id: 'x', createdDate: '2026-12-10', createdOrder: 1 })]);
    const s1 = setEntryText(s0, 'x', '新方向');
    for (const d of ['2026-12-10', '2026-12-15']) {
      const view = entriesForDate(s1.entries, d, '2026-12-15');
      expect(view).toHaveLength(1);
      expect(view[0]?.text).toBe('新方向');
    }
    expect(entriesForDate(s1.entries, '2026-12-12', '2026-12-15')).toEqual([]);
  });

  it('U9: 全局按 (createdOrder, id) 升序，不按 createdDate 分组；同序 id 直接字符串比较', () => {
    const s = storeOf([
      entry({ id: 'c2', createdDate: '2026-12-15', createdOrder: 2 }),
      entry({ id: 'b1', createdDate: '2026-12-14', createdOrder: 1 }),
      entry({ id: 'c1', createdDate: '2026-12-15', createdOrder: 1 }),
      entry({ id: 'b0', createdDate: '2026-12-13', createdOrder: 1 }),
    ]);
    expect(entriesForDate(s.entries, '2026-12-15', '2026-12-15').map((e) => e.id)).toEqual(['b0', 'b1', 'c1', 'c2']);
    // 同一 createdOrder 时按 id 直接比较：'B' < 'a'（localeCompare 会给出相反结果）。
    const tie = storeOf([
      entry({ id: 'a', createdDate: '2026-12-15', createdOrder: 1 }),
      entry({ id: 'B', createdDate: '2026-12-15', createdOrder: 1 }),
    ]);
    expect(entriesForDate(tie.entries, '2026-12-15', '2026-12-15').map((e) => e.id)).toEqual(['B', 'a']);
  });
});

describe('超时判定 overdue(e, d) = d > createdDate ∧ done=false', () => {
  it('U6: viewDate 晚于 createdDate 且未完成 → 超时', () => {
    expect(isOverdue(entry({ id: 'x', createdDate: '2026-12-10', createdOrder: 1 }), '2026-12-15')).toBe(true);
  });

  it('U7: viewDate=createdDate（当日）不超时', () => {
    expect(isOverdue(entry({ id: 'x', createdDate: '2026-12-10', createdOrder: 1 }), '2026-12-10')).toBe(false);
  });

  it('U8: done=true 的条目任意日期都不超时', () => {
    const e = entry({ id: 'x', createdDate: '2026-12-10', createdOrder: 1, done: true, doneDate: '2026-12-11' });
    expect(isOverdue(e, '2026-12-15')).toBe(false);
    expect(isOverdue(e, '2027-01-01')).toBe(false);
  });
});

describe('增删改与补记（D2/D3）', () => {
  it('U10: addEntry 空串/全空白返回原 store；非空 trim 后入库并占用 nextOrder', () => {
    const s = storeOf([]);
    expect(addEntry(s, '', '2026-12-15')).toBe(s);
    expect(addEntry(s, '   \t ', '2026-12-15')).toBe(s);
    const s1 = addEntry(s, '  写周报  ', '2026-12-15');
    expect(s1.entries).toHaveLength(1);
    expect(s1.entries[0]).toMatchObject({ text: '写周报', createdDate: '2026-12-15', createdOrder: 1, done: false, doneDate: null });
    expect(s1.nextOrder).toBe(2);
    expect(s1).not.toBe(s);
  });

  it('U11: removeEntry 后任意 V(d) 均不含该条目', () => {
    const s0 = storeOf([entry({ id: 'x', createdDate: '2026-12-10', createdOrder: 1 })]);
    const s1 = removeEntry(s0, 'x');
    expect(s1.entries).toHaveLength(0);
    for (const d of ['2026-12-10', '2026-12-12', '2026-12-15']) {
      expect(entriesForDate(s1.entries, d)).toEqual([]);
    }
  });

  it('U12: 补记 createdDate=过去日：仅创建日视图与今天视图含它，其他非今天日期不含', () => {
    const s = addEntry(storeOf([]), '补记的方向', '2026-12-10');
    const id = s.entries[0]!.id;
    expect(entriesForDate(s.entries, '2026-12-09', '2026-12-15')).toEqual([]);
    expect(entriesForDate(s.entries, '2026-12-10', '2026-12-15').map((e) => e.id)).toEqual([id]);
    expect(entriesForDate(s.entries, '2026-12-12', '2026-12-15')).toEqual([]);
    expect(entriesForDate(s.entries, '2026-12-15', '2026-12-15').map((e) => e.id)).toEqual([id]);
  });

  it('U13: doneDate 取操作时视图日期：历史日勾选 doneDate=历史日（I1），主页勾选 doneDate=今天，早于写入日期不破坏 I1', () => {
    const s0 = storeOf([entry({ id: 'x', createdDate: '2026-12-10', createdOrder: 1 })]);
    const s1 = toggleEntryDone(s0, 'x', '2026-12-10');
    expect(s1.entries[0]).toMatchObject({ done: true, doneDate: '2026-12-10' });
    expect(entriesForDate(s1.entries, '2026-12-10', '2026-12-15').map((e) => e.id)).toEqual(['x']);
    expect(entriesForDate(s1.entries, '2026-12-11', '2026-12-15')).toEqual([]);
    expect(entriesForDate(s1.entries, '2026-12-11', '2026-12-11')).toEqual([]);
    const s2 = toggleEntryDone(s0, 'x', '2026-12-15');
    expect(s2.entries[0]?.doneDate).toBe('2026-12-15');
    const s3 = toggleEntryDone(s0, 'x', '2026-12-09');
    expect(s3.entries[0]?.doneDate).toBe('2026-12-10');
  });
});

describe('解析与存储健壮性（隐私模式降级）', () => {
  it('U14: 损坏 JSON / version 不符 / 非 null done / 非法条目 → 空库或归一 false', () => {
    expect(parseDailyGoalStore(null)).toEqual({ version: 1, nextOrder: 1, entries: [] });
    expect(parseDailyGoalStore('{oops')).toEqual({ version: 1, nextOrder: 1, entries: [] });
    expect(parseDailyGoalStore('{"version":2,"entries":[]}')).toEqual({ version: 1, nextOrder: 1, entries: [] });
    expect(parseDailyGoalStore('42')).toEqual({ version: 1, nextOrder: 1, entries: [] });
    const valid = { id: 'x', text: '写周报', createdDate: '2026-12-15', createdOrder: 1 };
    const mixed = parseDailyGoalStore(
      JSON.stringify({
        version: 1,
        nextOrder: 2,
        entries: [
          42,
          { ...valid, done: 7, doneDate: '2026-12-15' },
          { ...valid, id: 'y', done: null },
          { ...valid, id: 'z', done: true, doneDate: null },
          { ...valid, id: 'w', done: true, doneDate: '2026-12-09' },
        ],
      }),
    );
    expect(mixed.entries).toHaveLength(4);
    expect(mixed.entries[0]).toMatchObject({ id: 'x', done: false, doneDate: null });
    expect(mixed.entries[1]).toMatchObject({ id: 'y', done: false, doneDate: null });
    expect(mixed.entries[2]).toMatchObject({ id: 'z', done: false, doneDate: null });
    expect(mixed.entries[3]).toMatchObject({ id: 'w', done: false, doneDate: null });
  });

  it('U15: localDateStr 用本机时区字段：UTC 20:00（本地次日 04:00）产生本地次日', () => {
    const instant = new Date('2026-12-14T20:00:00Z');
    expect(instant.toISOString().slice(0, 10)).toBe('2026-12-14');
    expect(localDateStr(instant)).toBe('2026-12-15');
    expect(localDateStr(new Date(2026, 0, 5, 23, 59, 59))).toBe('2026-01-05');
  });

  it('U16: storage 抛错或 null → 读空库不抛；写 null/抛错静默；真实 storage 往返一致', () => {
    const throwingGet = { getItem: () => { throw new Error('denied'); } } as unknown as Storage;
    expect(readDailyGoals(throwingGet)).toEqual({ version: 1, nextOrder: 1, entries: [] });
    expect(readDailyGoals(null)).toEqual({ version: 1, nextOrder: 1, entries: [] });
    const throwingSet = { setItem: () => { throw new Error('quota'); } } as unknown as Storage;
    const s = storeOf([entry({ id: 'x', createdDate: '2026-12-15', createdOrder: 1, done: true, doneDate: '2026-12-15' })]);
    expect(writeDailyGoals(null, s)).toBe(false);
    expect(writeDailyGoals(throwingSet, s)).toBe(false);
    localStorage.clear();
    expect(writeDailyGoals(window.localStorage, s)).toBe(true);
    expect(window.localStorage.getItem(DAILY_GOALS_STORAGE_KEY)).not.toBeNull();
    expect(readDailyGoals(window.localStorage)).toEqual(s);
  });
});

describe('useLocalToday：60s tick 与 visibilitychange 跨零点换日', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('初始为当前本机日期，跨零点后 60s tick 内自动切换到新日期', () => {
    vi.setSystemTime(new Date(2026, 11, 15, 23, 59, 30));
    const { result } = renderHook(() => useLocalToday());
    expect(result.current).toBe('2026-12-15');
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(result.current).toBe('2026-12-16');
  });

  it('页面重新可见（visibilitychange）时立即重取本机日期', () => {
    vi.setSystemTime(new Date(2026, 11, 15, 23, 58, 0));
    const { result } = renderHook(() => useLocalToday());
    expect(result.current).toBe('2026-12-15');
    vi.setSystemTime(new Date(2026, 11, 16, 8, 0, 0));
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(result.current).toBe('2026-12-16');
  });
});

describe('§16.2 日期视图边界（今天 vs 非今天）', () => {
  const TODAY = '2026-12-15';

  it('今天：doneDate 等于今天仍显示，早于今天隐藏；createdDate 晚于今天隐藏', () => {
    const entries = [
      entry({ id: 'done-today', createdDate: '2026-12-10', createdOrder: 1, done: true, doneDate: TODAY }),
      entry({ id: 'done-before', createdDate: '2026-12-10', createdOrder: 2, done: true, doneDate: '2026-12-14' }),
      entry({ id: 'future', createdDate: '2026-12-16', createdOrder: 3 }),
      entry({ id: 'open-old', createdDate: '2026-12-10', createdOrder: 4 }),
    ];
    expect(entriesForDate(entries, TODAY, TODAY).map((e) => e.id)).toEqual(['open-old', 'done-today']);
  });

  it('已完成项统一置底，组内保持全局 (createdOrder, id) 顺序；取消勾选后回到原全局位置', () => {
    const s = storeOf([
      entry({ id: 'done-a', createdDate: TODAY, createdOrder: 1, done: true, doneDate: TODAY }),
      entry({ id: 'open-b', createdDate: TODAY, createdOrder: 2 }),
      entry({ id: 'done-c', createdDate: TODAY, createdOrder: 3, done: true, doneDate: TODAY }),
      entry({ id: 'open-d', createdDate: TODAY, createdOrder: 4 }),
    ]);
    expect(entriesForDate(s.entries, TODAY, TODAY).map((e) => e.id)).toEqual(['open-b', 'open-d', 'done-a', 'done-c']);
    const undone = toggleEntryDone(s, 'done-a', TODAY);
    expect(entriesForDate(undone.entries, TODAY, TODAY).map((e) => e.id)).toEqual(['done-a', 'open-b', 'open-d', 'done-c']);
  });

  it('非今天：过去不延续未完成项，未来仅显示当日创建项，完成状态不过滤', () => {
    const entries = [
      entry({ id: 'old-open', createdDate: '2026-12-10', createdOrder: 1 }),
      entry({ id: 'old-done', createdDate: '2026-12-10', createdOrder: 2, done: true, doneDate: '2026-12-10' }),
      entry({ id: 'future-open', createdDate: '2026-12-16', createdOrder: 3 }),
    ];
    expect(entriesForDate(entries, '2026-12-11', TODAY)).toEqual([]);
    expect(entriesForDate(entries, '2026-12-10', TODAY).map((e) => e.id)).toEqual(['old-open', 'old-done']);
    expect(entriesForDate(entries, '2026-12-16', TODAY).map((e) => e.id)).toEqual(['future-open']);
    expect(entriesForDate(entries, '2026-12-14', TODAY)).toEqual([]);
  });

  it('today 参数缺省取本机当天', () => {
    const today = localDateStr(new Date());
    const entries = [entry({ id: 'now', createdDate: today, createdOrder: 1 })];
    expect(entriesForDate(entries, today).map((e) => e.id)).toEqual(['now']);
  });
});

describe('§16.3 reorderEntries：全局槽位重排', () => {
  function globalOrder(store: DailyGoalStore): string[] {
    return [...store.entries]
      .sort((a, b) => a.createdOrder - b.createdOrder || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map((e) => e.id);
  }

  function orderOf(store: DailyGoalStore, id: string): number | undefined {
    return store.entries.find((e) => e.id === id)?.createdOrder;
  }

  function item(id: string, createdOrder: number): DailyGoalEntry {
    return entry({ id, createdDate: '2026-12-15', createdOrder });
  }

  it('验收例：全局 [H1,A,H2,B,H3] 仅可见 A/B，[A,B]→[B,A] 后隐藏项保槽位 1/3/5，编号 1..5，nextOrder=6', () => {
    const base = storeOf([
      entry({ id: 'A', createdDate: '2026-12-15', createdOrder: 2 }),
      entry({ id: 'H1', createdDate: '2026-12-14', createdOrder: 1 }),
      entry({ id: 'H3', createdDate: '2026-12-14', createdOrder: 5 }),
      entry({ id: 'B', createdDate: '2026-12-15', createdOrder: 4 }),
      entry({ id: 'H2', createdDate: '2026-12-14', createdOrder: 3 }),
    ]);
    const snapshot = JSON.parse(JSON.stringify(base)) as DailyGoalStore;
    const next = reorderEntries(base, ['B', 'A']);

    expect(next).not.toBe(base);
    expect(next.nextOrder).toBe(6);
    expect(next.entries).toHaveLength(5);
    expect(globalOrder(next)).toEqual(['H1', 'B', 'H2', 'A', 'H3']);
    expect(['H1', 'H2', 'H3'].map((id) => orderOf(next, id))).toEqual([1, 3, 5]);
    expect(['B', 'A'].map((id) => orderOf(next, id))).toEqual([2, 4]);
    // 条目数组顺序保持原样，只更新 createdOrder；其他字段与 id 不变。
    expect(next.entries.map((e) => e.id)).toEqual(base.entries.map((e) => e.id));
    for (const original of base.entries) {
      expect(next.entries.find((e) => e.id === original.id)).toMatchObject({
        id: original.id,
        text: original.text,
        createdDate: original.createdDate,
        done: original.done,
        doneDate: original.doneDate,
      });
    }
    expect(base).toEqual(snapshot);
  });

  it('只传部分可见 ID：可见项按传入顺序填空，隐藏项相对顺序不动', () => {
    const base = storeOf([
      item('H1', 1),
      item('A', 2),
      item('H2', 3),
      item('B', 4),
      item('H3', 5),
    ]);
    const next = reorderEntries(base, ['B', 'A']);
    expect(globalOrder(next)).toEqual(['H1', 'B', 'H2', 'A', 'H3']);
    expect(next.nextOrder).toBe(6);
    expect([...new Set(next.entries.map((e) => e.createdOrder))].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
  });

  it('无变化、空列表或全是无效 ID 时返回原 store 引用', () => {
    const base = storeOf([item('A', 1), item('B', 2)]);
    expect(reorderEntries(base, ['A', 'B'])).toBe(base);
    expect(reorderEntries(base, [])).toBe(base);
    expect(reorderEntries(base, ['ghost', 'stale'])).toBe(base);
  });

  it('未知/重复/过期 ID 忽略且不丢数据', () => {
    const base = storeOf([item('H1', 1), item('A', 2), item('H2', 3), item('B', 4)]);
    const next = reorderEntries(base, ['ghost', 'B', 'B', 'A', 'stale']);
    expect(next.entries).toHaveLength(4);
    expect(next.entries.map((e) => e.id).sort()).toEqual(['A', 'B', 'H1', 'H2']);
    expect(globalOrder(next)).toEqual(['H1', 'B', 'H2', 'A']);
    expect(next.nextOrder).toBe(5);
  });

  it('同 createdOrder 的条目先按 id 直接字典序排入全局序列，再替换槽位', () => {
    const base = storeOf([item('H', 1), item('a', 2), item('B', 2)]);
    expect(globalOrder(base)).toEqual(['H', 'B', 'a']);
    const next = reorderEntries(base, ['a', 'B']);
    expect(globalOrder(next)).toEqual(['H', 'a', 'B']);
    expect([orderOf(next, 'H'), orderOf(next, 'a'), orderOf(next, 'B')]).toEqual([1, 2, 3]);
    expect(next.nextOrder).toBe(4);
  });

  it('createdOrder 有重复/跳号时先按全局顺序规范化，编号唯一 1..N', () => {
    const base: DailyGoalStore = {
      version: 1,
      nextOrder: 99,
      entries: [item('b', 10), item('a', 10), item('c', 2)],
    };
    expect(globalOrder(base)).toEqual(['c', 'a', 'b']);
    const next = reorderEntries(base, ['b', 'a', 'c']);
    expect(globalOrder(next)).toEqual(['b', 'a', 'c']);
    expect(next.entries.map((e) => e.createdOrder).sort((x, y) => x - y)).toEqual([1, 2, 3]);
    expect(next.nextOrder).toBe(4);
  });

  it('不修改入参（冻结的 store 与 entries 可安全调用）', () => {
    const frozenEntries = Object.freeze([Object.freeze(item('A', 2)), Object.freeze(item('B', 1))]) as unknown as DailyGoalEntry[];
    const frozenStore: DailyGoalStore = Object.freeze({
      version: 1,
      nextOrder: 3,
      entries: frozenEntries,
    });
    const next = reorderEntries(frozenStore, ['A', 'B']);
    expect(globalOrder(next)).toEqual(['A', 'B']);
    expect(orderOf(next, 'A')).toBe(1);
    expect(orderOf(next, 'B')).toBe(2);
    expect(orderOf(frozenStore, 'A')).toBe(2);
    expect(orderOf(frozenStore, 'B')).toBe(1);
  });
});
