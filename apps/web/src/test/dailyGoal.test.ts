/**
 * 今日目标纯函数与存储单测：对应 Docs/design-daily-goal.md §7 形式化规则与 §8 清单（U1–U16）。
 * 视图公式 V(d)（修订口径，经主会话确认）：createdDate ≤ d ∧ (done=false ∨ doneDate ≥ d)。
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

describe('日期视图 V(d)：延续与完成日过滤（I2/I3/I4）', () => {
  it('U1: 未完成且 createdDate≤today 的条目都出现在 V(today)，未写入的不出现', () => {
    const s = storeOf([
      entry({ id: 'b', createdDate: '2026-12-14', createdOrder: 1 }),
      entry({ id: 'a', createdDate: '2026-12-15', createdOrder: 2 }),
      entry({ id: 'c', createdDate: '2026-12-16', createdOrder: 3 }),
    ]);
    expect(entriesForDate(s.entries, '2026-12-15').map((e) => e.id)).toEqual(['b', 'a']);
  });

  it('U2: 完成日为昨天：今天不显示；昨天及更早历史日显示且为已完成（反向：去掉 doneDate≥d 过滤此例必红）', () => {
    const s = storeOf([entry({ id: 'x', createdDate: '2026-12-10', createdOrder: 1, done: true, doneDate: '2026-12-14' })]);
    expect(entriesForDate(s.entries, '2026-12-15')).toEqual([]);
    const yesterday = entriesForDate(s.entries, '2026-12-14');
    expect(yesterday.map((e) => e.id)).toEqual(['x']);
    expect(yesterday[0]?.done).toBe(true);
    expect(entriesForDate(s.entries, '2026-12-10').map((e) => e.id)).toEqual(['x']);
  });

  it('U3: 完成日为今天：今天仍显示（已完成），明天起不显示', () => {
    const s = storeOf([entry({ id: 'x', createdDate: '2026-12-15', createdOrder: 1, done: true, doneDate: '2026-12-15' })]);
    expect(entriesForDate(s.entries, '2026-12-15').map((e) => e.id)).toEqual(['x']);
    expect(entriesForDate(s.entries, '2026-12-16')).toEqual([]);
  });

  it('U4: 勾选后再取消：今天及以后重新显示，doneDate 清回 null', () => {
    const s0 = storeOf([entry({ id: 'x', createdDate: '2026-12-10', createdOrder: 1 })]);
    const s1 = toggleEntryDone(s0, 'x', '2026-12-15');
    expect(s1.entries[0]).toMatchObject({ done: true, doneDate: '2026-12-15' });
    const s2 = toggleEntryDone(s1, 'x', '2026-12-15');
    expect(s2.entries[0]).toMatchObject({ done: false, doneDate: null });
    expect(entriesForDate(s2.entries, '2026-12-15').map((e) => e.id)).toEqual(['x']);
    expect(entriesForDate(s2.entries, '2026-12-16').map((e) => e.id)).toEqual(['x']);
  });

  it('U5: 改文字后，三个不同 viewDate 的 V(d) 文本一致（I5）', () => {
    const s0 = storeOf([entry({ id: 'x', createdDate: '2026-12-10', createdOrder: 1 })]);
    const s1 = setEntryText(s0, 'x', '新方向');
    for (const d of ['2026-12-10', '2026-12-12', '2026-12-15']) {
      const view = entriesForDate(s1.entries, d);
      expect(view).toHaveLength(1);
      expect(view[0]?.text).toBe('新方向');
    }
  });

  it('U9: 排序跨日按 createdDate 升序，同日按 createdOrder 升序（写入顺序）', () => {
    const s = storeOf([
      entry({ id: 'c2', createdDate: '2026-12-15', createdOrder: 2 }),
      entry({ id: 'b1', createdDate: '2026-12-14', createdOrder: 1 }),
      entry({ id: 'c1', createdDate: '2026-12-15', createdOrder: 1 }),
      entry({ id: 'b0', createdDate: '2026-12-13', createdOrder: 1 }),
    ]);
    expect(entriesForDate(s.entries, '2026-12-15').map((e) => e.id)).toEqual(['b0', 'b1', 'c1', 'c2']);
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

  it('U12: 补记 createdDate=过去日：该日及之后的 V(d) 含它，之前不含', () => {
    const s = addEntry(storeOf([]), '补记的方向', '2026-12-10');
    const id = s.entries[0]!.id;
    expect(entriesForDate(s.entries, '2026-12-09')).toEqual([]);
    expect(entriesForDate(s.entries, '2026-12-10').map((e) => e.id)).toEqual([id]);
    expect(entriesForDate(s.entries, '2026-12-15').map((e) => e.id)).toEqual([id]);
  });

  it('U13: doneDate 取操作时视图日期：历史日勾选 doneDate=历史日（I1），主页勾选 doneDate=今天，早于写入日期不破坏 I1', () => {
    const s0 = storeOf([entry({ id: 'x', createdDate: '2026-12-10', createdOrder: 1 })]);
    const s1 = toggleEntryDone(s0, 'x', '2026-12-10');
    expect(s1.entries[0]).toMatchObject({ done: true, doneDate: '2026-12-10' });
    expect(entriesForDate(s1.entries, '2026-12-10').map((e) => e.id)).toEqual(['x']);
    expect(entriesForDate(s1.entries, '2026-12-11')).toEqual([]);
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
