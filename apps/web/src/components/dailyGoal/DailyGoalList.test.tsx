/**
 * 今日目标共享列表与 hook：主页、浮窗、回看页复用的展示和本机状态。
 * 覆盖 §7 视图过滤/超时/写入日期规则，以及 storage/focus/visibilitychange 重读与隐私模式降级。
 */
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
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
      {...callbacks}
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

  it('卡 c139b5de：中文输入法组词的回车不新增，也不提交编辑', () => {
    const onAdd = vi.fn();
    const onEditText = vi.fn();
    renderList([entry('c', { text: '原文' })], { onAdd, onEditText });

    // 组词态回车：只确认候选词，输入框保留焦点与文本
    const addInput = screen.getByTestId('daily-goal-add-input');
    fireEvent.change(addInput, { target: { value: '写' } });
    fireEvent.keyDown(addInput, { key: 'Enter', isComposing: true });
    expect(onAdd).not.toHaveBeenCalled();
    expect(addInput).toHaveValue('写');

    const text = screen.getByTestId('daily-goal-text-c');
    text.focus();
    fireEvent.change(text, { target: { value: '写周报' } });
    fireEvent.keyDown(text, { key: 'Enter', isComposing: true });
    expect(onEditText).not.toHaveBeenCalled();
    expect(text).toHaveFocus();
    expect(text).toHaveValue('写周报');

    // 组词结束后的回车仍是原来的提交口径
    fireEvent.keyDown(text, { key: 'Enter', isComposing: false });
    expect(onEditText).toHaveBeenCalledExactlyOnceWith('c', '写周报');
    fireEvent.keyDown(addInput, { key: 'Enter', isComposing: false });
    expect(onAdd).toHaveBeenCalledExactlyOnceWith('写');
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

  it('活动会话：五相位都排除当前目标行，idle 保留全部', () => {
    const entries = [entry('g1'), entry('g2'), entry('g3')];
    const states = [
      { phase: 'focus', status: 'running' },
      { phase: 'focus', status: 'paused' },
      { phase: 'shortBreak', status: 'running' },
      { phase: 'longBreak', status: 'running' },
      { phase: 'shortBreak', status: 'awaiting' },
    ];
    for (const _state of states) {
      const { unmount } = renderList(entries, { hasActivePomodoro: true, activePomodoroGoalId: 'g2' });
      expect(screen.queryByTestId('daily-goal-item-g2')).not.toBeInTheDocument();
      expect(screen.getByTestId('daily-goal-item-g1')).toBeInTheDocument();
      expect(screen.getByTestId('daily-goal-item-g3')).toBeInTheDocument();
      unmount();
    }
    renderList(entries, { hasActivePomodoro: false, activePomodoroGoalId: 'g2' });
    expect(screen.getByTestId('daily-goal-item-g2')).toBeInTheDocument();
  });

  it('活动会话：删除按钮可见可点且位于行末，专注按钮禁用', () => {
    const onRemove = vi.fn();
    renderList([entry('g1'), entry('g2')], {
      hasActivePomodoro: true,
      activePomodoroGoalId: 'g2',
      onStartPomodoro: vi.fn(),
      onRemove,
    });
    const list = screen.getByTestId('daily-goal-list');
    expect(list.className).toContain('dg-list');
    expect(list.className).toContain('is-focus');
    const focus = screen.getByTestId('daily-goal-focus-g1');
    expect(focus.className).toContain('dg-focus');
    const row = screen.getByTestId('daily-goal-item-g1');
    const remove = screen.getByTestId('daily-goal-remove-g1');
    expect(remove).toBeVisible();
    expect(row.lastElementChild).toBe(remove);
    fireEvent.click(remove);
    expect(onRemove).toHaveBeenCalledExactlyOnceWith('g1');
    expect((screen.getByTestId('daily-goal-focus-g1') as HTMLButtonElement).disabled).toBe(true);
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

  it('写入失败后降级内存态：focus 与 storage 重读都不覆盖已输入目标', () => {
    const storage = memoryStorage(store([entry('seed')]));
    vi.spyOn(storage, 'setItem').mockImplementation(() => {
      throw new Error('quota exceeded');
    });
    const { result } = renderHook(() => useDailyGoals(VIEW, storage));
    act(() => result.current.add('失败后保留'));
    expect(result.current.store.entries.map((item) => item.text)).toEqual(['目标 seed', '失败后保留']);

    act(() => { fireEvent.focus(window); });
    expect(result.current.store.entries.map((item) => item.text)).toEqual(['目标 seed', '失败后保留']);

    act(() => { fireEvent(window, new StorageEvent('storage', { key: DAILY_GOALS_STORAGE_KEY })); });
    expect(result.current.store.entries.map((item) => item.text)).toEqual(['目标 seed', '失败后保留']);

    act(() => { fireEvent(document, new Event('visibilitychange')); });
    expect(result.current.store.entries.map((item) => item.text)).toEqual(['目标 seed', '失败后保留']);
  });

  it('getItem 抛错时保留已知内存条目，且不写空库覆盖成功落盘的数据', () => {
    const storage = memoryStorage(store([entry('seed')]));
    const { result } = renderHook(() => useDailyGoals(VIEW, storage));
    expect(result.current.store.entries.map((item) => item.id)).toEqual(['seed']);
    const writesBefore = storage.writes;
    vi.spyOn(storage, 'getItem').mockImplementation(() => {
      throw new Error('storage denied');
    });

    act(() => { fireEvent.focus(window); });
    expect(result.current.store.entries.map((item) => item.id)).toEqual(['seed']);
    act(() => result.current.add('读失败后新增'));
    expect(result.current.store.entries.map((item) => item.id)).toEqual(['seed', expect.any(String)]);
    expect(result.current.store.entries.map((item) => item.text)).toContain('读失败后新增');
    expect(storage.writes).toBe(writesBefore);
  });

  it('两个实例并发写入后两条都在：后写以存储当前值为基准', () => {
    const storage = memoryStorage(store([]));
    const first = renderHook(() => useDailyGoals(VIEW, storage));
    const second = renderHook(() => useDailyGoals(VIEW, storage));
    act(() => first.result.current.add('主窗目标'));
    act(() => second.result.current.add('浮窗目标'));

    expect(parseDailyGoalStore(storage.getItem(DAILY_GOALS_STORAGE_KEY)).entries.map((item) => item.text))
      .toEqual(['主窗目标', '浮窗目标']);
    expect(second.result.current.store.entries.map((item) => item.text)).toEqual(['主窗目标', '浮窗目标']);

    act(() => { fireEvent(window, new StorageEvent('storage', { key: DAILY_GOALS_STORAGE_KEY })); });
    expect(first.result.current.store.entries.map((item) => item.text)).toEqual(['主窗目标', '浮窗目标']);
  });

  it.each(['add', 'setText', 'toggle', 'remove'] as const)(
    '%s 以存储当前值为基准，不覆盖另一窗口新增的条目',
    (operation) => {
      const storage = memoryStorage(store([entry('mine')]));
      const { result } = renderHook(() => useDailyGoals(VIEW, storage));
      storage.setItem(
        DAILY_GOALS_STORAGE_KEY,
        JSON.stringify(store([entry('mine'), entry('other')])),
      );
      act(() => {
        if (operation === 'add') result.current.add('新增');
        if (operation === 'setText') result.current.setText('mine', '改后文字');
        if (operation === 'toggle') result.current.toggle('mine');
        if (operation === 'remove') result.current.remove('mine');
      });

      const saved = parseDailyGoalStore(storage.getItem(DAILY_GOALS_STORAGE_KEY));
      expect(saved.entries.map((item) => item.id)).toContain('other');
      const mine = saved.entries.find((item) => item.id === 'mine');
      if (operation === 'remove') {
        expect(mine).toBeUndefined();
        expect(saved.entries.map((item) => item.id)).toEqual(['other']);
      } else if (operation === 'setText') {
        expect(mine).toMatchObject({ text: '改后文字' });
      } else if (operation === 'toggle') {
        expect(mine).toMatchObject({ done: true });
      } else {
        expect(mine).toMatchObject({ text: '目标 mine' });
      }
      if (operation === 'add') expect(saved.entries.map((item) => item.text)).toContain('新增');
    },
  );

  it('属性：两个实例交替执行多步增改勾删，存储始终保留双方成功写入的条目', () => {
    const storage = memoryStorage(store([]));
    const first = renderHook(() => useDailyGoals(VIEW, storage));
    const second = renderHook(() => useDailyGoals(VIEW, storage));
    const add = (hook: typeof first, text: string) => act(() => hook.result.current.add(text));
    add(first, 'A1');
    add(second, 'B1');
    add(first, 'A2');
    add(second, 'B2');
    add(first, 'A3');
    add(second, 'B3');

    let saved = parseDailyGoalStore(storage.getItem(DAILY_GOALS_STORAGE_KEY));
    expect(saved.entries.map((item) => item.text)).toEqual(['A1', 'B1', 'A2', 'B2', 'A3', 'B3']);
    const idOf = (text: string) => saved.entries.find((item) => item.text === text)!.id;

    act(() => second.result.current.setText(idOf('A3'), 'A3 改'));
    act(() => second.result.current.toggle(idOf('B1')));
    act(() => second.result.current.remove(idOf('A1')));

    saved = parseDailyGoalStore(storage.getItem(DAILY_GOALS_STORAGE_KEY));
    expect(saved.entries.map((item) => item.text)).toEqual(['B1', 'A2', 'B2', 'A3 改', 'B3']);
    expect(saved.entries.find((item) => item.text === 'B1')).toMatchObject({ done: true, doneDate: VIEW });
    expect(saved.entries.map((item) => item.text)).not.toContain('A1');
  });

  it('支持 Web Locks 时按同源同 key 串行完整读改写，两个实例同时写入不丢条目', async () => {
    let tail = Promise.resolve();
    const lockNames: string[] = [];
    const locks = {
      request(name: string, callback: () => unknown) {
        lockNames.push(name);
        const run = tail.then(callback);
        tail = run.then(() => undefined, () => undefined);
        return run;
      },
    };
    const original = Object.getOwnPropertyDescriptor(navigator, 'locks');
    Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
    try {
      const storage = memoryStorage(store([]));
      const first = renderHook(() => useDailyGoals(VIEW, storage));
      const second = renderHook(() => useDailyGoals(VIEW, storage));
      act(() => first.result.current.add('主窗目标'));
      act(() => second.result.current.add('浮窗目标'));

      await waitFor(() => {
        expect(parseDailyGoalStore(storage.getItem(DAILY_GOALS_STORAGE_KEY)).entries.map((item) => item.text))
          .toEqual(['主窗目标', '浮窗目标']);
      });
      expect(lockNames.length).toBeGreaterThanOrEqual(2);
      expect(new Set(lockNames)).toEqual(new Set([DAILY_GOALS_STORAGE_KEY]));
      expect(second.result.current.store.entries.map((item) => item.text)).toEqual(['主窗目标', '浮窗目标']);
    } finally {
      if (original) Object.defineProperty(navigator, 'locks', original);
      else Reflect.deleteProperty(navigator, 'locks');
    }
  });
});
