/**
 * 今日目标共享列表与 hook：主页、浮窗、回看页复用的展示和本机状态。
 * 覆盖 §7 视图过滤/超时/写入日期规则，以及 storage/focus/visibilitychange 重读与隐私模式降级。
 */
import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DAILY_GOALS_STORAGE_KEY,
  addEntry,
  entriesForDate,
  parseDailyGoalStore,
  type DailyGoalEntry,
  type DailyGoalStore,
} from '../../lib/dailyGoal';
import { DailyGoalList } from './DailyGoalList';
import { useDailyGoals } from './useDailyGoals';

const VIEW = '2026-12-15';

function entry(id: string, overrides: Partial<DailyGoalEntry> = {}): DailyGoalEntry {
  return {
    id,
    text: `目标 ${id}`,
    createdDate: VIEW,
    createdOrder: 1,
    done: false,
    doneDate: null,
    ...overrides,
  };
}

function store(entries: DailyGoalEntry[]): DailyGoalStore {
  return { version: 1, nextOrder: entries.length + 1, entries };
}

function memoryStorage(initial: DailyGoalStore | null = null): Storage & { writes: number } {
  const values = new Map<string, string>();
  if (initial !== null) values.set(DAILY_GOALS_STORAGE_KEY, JSON.stringify(initial));
  return {
    writes: 0,
    get length() { return values.size; },
    clear() { values.clear(); },
    getItem(key: string) { return values.get(key) ?? null; },
    key(index: number) { return [...values.keys()][index] ?? null; },
    removeItem(key: string) { values.delete(key); },
    setItem(key: string, value: string) { values.set(key, value); this.writes += 1; },
  };
}

function renderList(entries: DailyGoalEntry[], callbacks: Partial<Parameters<typeof DailyGoalList>[0]> = {}) {
  return render(
    <DailyGoalList
      entries={entries}
      viewDate={VIEW}
      onAdd={callbacks.onAdd ?? vi.fn()}
      onToggle={callbacks.onToggle ?? vi.fn()}
      onEditText={callbacks.onEditText ?? vi.fn()}
      onRemove={callbacks.onRemove ?? vi.fn()}
      emptyText={callbacks.emptyText}
    />,
  );
}

describe('DailyGoalList（共享展示组件）', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('按 (createdDate, createdOrder) 排序；完成日之后不显示；空态与未来日期不显示', () => {
    const entries = [
      entry('b', { createdDate: '2026-12-14', createdOrder: 2 }),
      entry('done', { done: true, doneDate: '2026-12-14' }),
      entry('future', { createdDate: '2026-12-16' }),
      entry('a', { createdDate: '2026-12-14', createdOrder: 1 }),
      entry('today'),
    ];
    renderList(entries);
    const list = screen.getByTestId('daily-goal-list');
    expect(within(list).getAllByTestId(/^daily-goal-item-/).map((row) => row.getAttribute('data-testid'))).toEqual([
      'daily-goal-item-a',
      'daily-goal-item-b',
      'daily-goal-item-today',
    ]);
    expect(screen.queryByTestId('daily-goal-item-done')).not.toBeInTheDocument();
    expect(screen.queryByTestId('daily-goal-item-future')).not.toBeInTheDocument();
  });

  it('空库显示空态文案', () => {
    renderList([], { emptyText: '暂无今日方向' });
    expect(screen.getByTestId('daily-goal-empty')).toHaveTextContent('暂无今日方向');
    expect(screen.queryByTestId('daily-goal-list')).not.toBeInTheDocument();
  });

  it('早于查看日期且未完成显示红色超时标签；当日与已完成不显示', () => {
    renderList([
      entry('old', { createdDate: '2026-12-10' }),
      entry('today'),
      entry('old-done', { createdDate: '2026-12-10', done: true, doneDate: '2026-12-14' }),
    ]);
    expect(screen.getByTestId('daily-goal-overdue-old')).toHaveTextContent('超时');
    expect(screen.getByTestId('daily-goal-overdue-old')).toHaveClass('text-red-600');
    expect(screen.queryByTestId('daily-goal-overdue-today')).not.toBeInTheDocument();
    expect(screen.queryByTestId('daily-goal-overdue-old-done')).not.toBeInTheDocument();
  });

  it('回车新增 trim 文本，空串不提交；回调只传文本，写入日期由调用方决定', () => {
    const onAdd = vi.fn();
    renderList([], { onAdd });
    const input = screen.getByTestId('daily-goal-add-input');
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onAdd).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '  写周报  ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onAdd).toHaveBeenCalledExactlyOnceWith('写周报');
    expect(input).toHaveValue('');
  });

  it('勾选、编辑（回车或失焦提交）、删除均走回调；空编辑不改', () => {
    const onToggle = vi.fn();
    const onEditText = vi.fn();
    const onRemove = vi.fn();
    renderList([entry('x', { text: '原文' })], { onToggle, onEditText, onRemove });

    fireEvent.click(screen.getByTestId('daily-goal-toggle-x'));
    expect(onToggle).toHaveBeenCalledExactlyOnceWith('x');

    const text = screen.getByTestId('daily-goal-text-x');
    fireEvent.change(text, { target: { value: '  新文  ' } });
    fireEvent.blur(text);
    expect(onEditText).toHaveBeenCalledExactlyOnceWith('x', '新文');

    fireEvent.change(text, { target: { value: '   ' } });
    fireEvent.blur(text);
    expect(onEditText).toHaveBeenCalledTimes(1);
    expect(text).toHaveValue('原文');

    fireEvent.click(screen.getByTestId('daily-goal-remove-x'));
    expect(onRemove).toHaveBeenCalledExactlyOnceWith('x');
  });

  it('反向断言：删除 entriesForDate 过滤后，完成日之后条目会显示，本例变红', () => {
    const done = entry('done', { done: true, doneDate: '2026-12-14' });
    expect(entriesForDate([done], VIEW)).toEqual([]);
    renderList([done]);
    expect(screen.queryByTestId('daily-goal-item-done')).not.toBeInTheDocument();
  });
});

describe('useDailyGoals（共享状态 hook）', () => {
  it('写入即持久化，并从注入 storage 初始化', () => {
    const storage = memoryStorage(store([entry('seed')]));
    const { result } = renderHook(() => useDailyGoals(VIEW, storage));
    expect(result.current.store.entries.map((item) => item.id)).toEqual(['seed']);
    act(() => result.current.add('  新目标  '));
    expect(result.current.store.entries.map((item) => item.text)).toEqual(['目标 seed', '新目标']);
    expect(storage.writes).toBe(1);
    expect(parseDailyGoalStore(storage.getItem(DAILY_GOALS_STORAGE_KEY)).entries).toHaveLength(2);
    expect(result.current.store.entries[1]).toMatchObject({ createdDate: VIEW, done: false });
  });

  it('storage 事件、window focus、visibilitychange 后重读外部写入', () => {
    const storage = memoryStorage();
    const { result } = renderHook(() => useDailyGoals(VIEW, storage));
    storage.setItem(DAILY_GOALS_STORAGE_KEY, JSON.stringify(store([entry('external')])));
    act(() => { fireEvent(window, new StorageEvent('storage', { key: DAILY_GOALS_STORAGE_KEY })); });
    expect(result.current.store.entries.map((item) => item.id)).toEqual(['external']);

    storage.setItem(DAILY_GOALS_STORAGE_KEY, JSON.stringify(store([entry('focus')])));
    act(() => { fireEvent.focus(window); });
    expect(result.current.store.entries.map((item) => item.id)).toEqual(['focus']);

    storage.setItem(DAILY_GOALS_STORAGE_KEY, JSON.stringify(store([entry('visible')])));
    act(() => { fireEvent(document, new Event('visibilitychange')); });
    expect(result.current.store.entries.map((item) => item.id)).toEqual(['visible']);
  });

  it('隐私模式 storage=null 降级内存态；重读不丢本实例写入', () => {
    const { result } = renderHook(() => useDailyGoals(VIEW, null));
    act(() => result.current.add('内存目标'));
    act(() => { fireEvent.focus(window); });
    expect(result.current.store.entries.map((item) => item.text)).toEqual(['内存目标']);
  });

  it('勾选 doneDate 取操作日期；可传历史日期补记与勾选', () => {
    const storage = memoryStorage(store([entry('x', { createdDate: '2026-12-10' })]));
    const { result, rerender } = renderHook(({ date }) => useDailyGoals(date, storage), { initialProps: { date: '2026-12-14' } });
    act(() => result.current.toggle('x'));
    expect(result.current.store.entries[0]).toMatchObject({ done: true, doneDate: '2026-12-14' });
    rerender({ date: '2026-12-12' });
    act(() => result.current.add('补记', '2026-12-12'));
    expect(result.current.store.entries[1]).toMatchObject({ text: '补记', createdDate: '2026-12-12' });
  });

  it('writeDailyGoals 走共享模块：写入结构与 lib 读取一致', () => {
    const storage = memoryStorage();
    const { result } = renderHook(() => useDailyGoals(VIEW, storage));
    act(() => result.current.add('A'));
    expect(parseDailyGoalStore(storage.getItem(DAILY_GOALS_STORAGE_KEY))).toEqual(result.current.store);
    const seeded = addEntry(store([]), 'B', VIEW);
    storage.setItem(DAILY_GOALS_STORAGE_KEY, JSON.stringify(seeded));
    act(() => { fireEvent(window, new StorageEvent('storage', { key: DAILY_GOALS_STORAGE_KEY })); });
    expect(result.current.store.entries.map((item) => item.text)).toEqual(['B']);
  });
});
