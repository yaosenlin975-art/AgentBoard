/**
 * 今日目标日历页（/daily-goal/calendar）：月历网格、日期侧写清单、过去/未来 CRUD、全局排序与跨零点语义。
 * 日期通过系统时间注入；存储走 jsdom localStorage，与真实页面同一路径。
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  DAILY_GOALS_STORAGE_KEY,
  parseDailyGoalStore,
  type DailyGoalEntry,
  type DailyGoalStore,
} from '../lib/dailyGoal';
import { HomeDailyGoalSection } from '../components/home/HomeDailyGoalSection';
import { DailyGoalHistoryPage } from '../components/dailyGoal/DailyGoalHistoryPage';

const TODAY = '2026-12-15';

function goal(id: string, overrides: Partial<DailyGoalEntry> = {}): DailyGoalEntry {
  return {
    id,
    text: `目标 ${id}`,
    createdDate: TODAY,
    createdOrder: 1,
    done: false,
    doneDate: null,
    ...overrides,
  };
}

function seed(entries: DailyGoalEntry[]): void {
  const store: DailyGoalStore = {
    version: 1,
    nextOrder: entries.reduce((max, entry) => Math.max(max, entry.createdOrder), 0) + 1,
    entries,
  };
  localStorage.setItem(DAILY_GOALS_STORAGE_KEY, JSON.stringify(store));
}

function stored(): DailyGoalStore {
  return parseDailyGoalStore(localStorage.getItem(DAILY_GOALS_STORAGE_KEY));
}

/** 全局顺序：按 (createdOrder, id) 升序，id 直接字典序（§16.2）。 */
function storedIds(): string[] {
  return [...stored().entries]
    .sort((a, b) => a.createdOrder - b.createdOrder || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((entry) => entry.id);
}

function rowIds(): string[] {
  return screen
    .getAllByTestId(/^daily-goal-item-/)
    .map((row) => row.getAttribute('data-testid')!.replace('daily-goal-item-', ''));
}

function cells(): HTMLElement[] {
  return screen.getAllByTestId(/^daily-goal-calendar-cell-/);
}

function pickDay(date: string): void {
  fireEvent.click(screen.getByTestId(`daily-goal-calendar-cell-${date}`));
}

function addGoal(text: string): void {
  const input = screen.getByTestId('daily-goal-add-input');
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: 'Enter' });
}

function crossMidnight(nextIso: string): void {
  act(() => {
    vi.setSystemTime(new Date(nextIso));
    vi.advanceTimersByTime(60_000);
  });
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date('2026-12-15T10:00:00'));
});

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

describe('DailyGoalHistoryPage 月历与默认选中', () => {
  it('默认选中今天：35 格周一首列、今天格与按 entriesForDate 过滤的清单', () => {
    seed([
      goal('old', { createdDate: '2026-12-10', createdOrder: 1 }),
      goal('today', { createdDate: TODAY, createdOrder: 2 }),
      goal('done-before', { createdDate: '2026-12-12', createdOrder: 3, done: true, doneDate: '2026-12-14' }),
      goal('future', { createdDate: '2026-12-16', createdOrder: 4 }),
      goal('carry', { createdDate: '2026-12-14', createdOrder: 5 }),
      goal('done-yesterday', {
        createdDate: '2026-12-14',
        createdOrder: 6,
        done: true,
        doneDate: '2026-12-14',
      }),
    ]);
    render(<DailyGoalHistoryPage />);

    const page = screen.getByTestId('daily-goal-history-page');
    expect(page.tagName).toBe('DIV');
    expect(page).toHaveClass('dgc-page');
    expect(page).not.toHaveClass('min-h-screen');
    // 页面渲染在 App main 内：不自建 main/侧栏导航
    expect(screen.queryByRole('main')).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();

    expect(screen.getByRole('heading', { level: 1, name: '2026年12月' })).toBeInTheDocument();
    expect(screen.getByTestId('daily-goal-calendar-title')).toHaveTextContent('2026年12月');

    // 2026-12：周一首列、5 周 35 格，首格 2026-11-30（周一），末格 2027-01-03
    const all = cells();
    expect(all).toHaveLength(35);
    expect(all[0]).toHaveAttribute('data-date', '2026-11-30');
    expect(all[0]).toHaveClass('is-outside');
    expect(all[0]).toHaveAttribute('aria-label', '2026年11月30日，0 项目');
    expect(all[34]).toHaveAttribute('data-date', '2027-01-03');
    expect(screen.getByTestId('daily-goal-calendar-cell-2026-12-01')).not.toHaveClass('is-outside');

    const todayCell = screen.getByTestId('daily-goal-calendar-cell-2026-12-15');
    expect(todayCell).toHaveClass('is-today', 'is-selected');
    expect(todayCell).toHaveAttribute('aria-pressed', 'true');
    expect(todayCell).toHaveAttribute('aria-label', '2026年12月15日，今天，3 项目');
    expect(screen.getByTestId('daily-goal-calendar-badge-2026-12-15')).toHaveTextContent('3');

    expect(screen.getByTestId('daily-goal-history-year')).toHaveTextContent('2026');
    expect(screen.getByTestId('daily-goal-history-month')).toHaveTextContent('12月');
    expect(screen.getByTestId('daily-goal-history-day')).toHaveTextContent('15');
    expect(screen.getByTestId('daily-goal-history-weekday')).toHaveTextContent('周二');
    expect(screen.getByTestId('daily-goal-history-chip')).toHaveTextContent('今天');
    expect(screen.getByTestId('daily-goal-history-chip')).toHaveClass('is-today');
    expect(screen.getByTestId('daily-goal-history-count')).toHaveTextContent('3');

    // 今天：带入此前未完成项（old/carry 超时），不带入已完成且 doneDate 在今天之前的项与未来项
    expect(rowIds()).toEqual(['old', 'today', 'carry']);
    expect(screen.queryByTestId('daily-goal-item-done-before')).not.toBeInTheDocument();
    expect(screen.queryByTestId('daily-goal-item-future')).not.toBeInTheDocument();
    expect(screen.queryByTestId('daily-goal-item-done-yesterday')).not.toBeInTheDocument();
    expect(screen.getByTestId('daily-goal-item-old')).toHaveAttribute('data-overdue', 'true');
    expect(screen.getByTestId('daily-goal-overdue-old')).toHaveTextContent('超时');
    expect(screen.getByTestId('daily-goal-item-today')).toHaveAttribute('data-overdue', 'false');
    expect(screen.queryByTestId('daily-goal-overdue-today')).not.toBeInTheDocument();

    // 非今天徽标只看 createdDate === date，0 不显示
    expect(screen.getByTestId('daily-goal-calendar-badge-2026-12-10')).toHaveTextContent('1');
    expect(screen.getByTestId('daily-goal-calendar-badge-2026-12-12')).toHaveTextContent('1');
    expect(screen.getByTestId('daily-goal-calendar-badge-2026-12-14')).toHaveTextContent('2');
    expect(screen.getByTestId('daily-goal-calendar-badge-2026-12-16')).toHaveTextContent('1');
    expect(screen.queryByTestId('daily-goal-calendar-badge-2026-12-11')).not.toBeInTheDocument();
    expect(screen.queryByTestId('daily-goal-calendar-badge-2026-12-13')).not.toBeInTheDocument();

    // 不带原型控制条与原型存储键
    expect(screen.queryByText(/静态原型|重置夹具/)).not.toBeInTheDocument();
    expect(localStorage.getItem('agentboard.proto.dailyGoalCalendar.cSheet.v1')).toBeNull();
  });

  it('月导航跨年与格数：2026-08 为 42 格、2027-01 为 35 格，今天按钮回今天月', () => {
    render(<DailyGoalHistoryPage />);
    const prev = screen.getByTestId('daily-goal-calendar-prev');
    const next = screen.getByTestId('daily-goal-calendar-next');

    for (let i = 0; i < 4; i += 1) fireEvent.click(prev);
    expect(screen.getByTestId('daily-goal-calendar-title')).toHaveTextContent('2026年8月');
    const aug = cells();
    expect(aug).toHaveLength(42);
    expect(aug[0]).toHaveAttribute('data-date', '2026-07-27');
    expect(aug[0]).toHaveClass('is-outside');
    expect(aug[41]).toHaveAttribute('data-date', '2026-09-06');
    expect(screen.getByTestId('daily-goal-calendar-cell-2026-08-01')).not.toHaveClass('is-outside');
    // 翻月不改选中日
    expect(screen.getByTestId('daily-goal-history-day')).toHaveTextContent('15');
    expect(screen.getByTestId('daily-goal-history-chip')).toHaveTextContent('今天');

    for (let i = 0; i < 5; i += 1) fireEvent.click(next);
    expect(screen.getByTestId('daily-goal-calendar-title')).toHaveTextContent('2027年1月');
    const jan = cells();
    expect(jan).toHaveLength(35);
    expect(jan[0]).toHaveAttribute('data-date', '2026-12-28');
    expect(jan[34]).toHaveAttribute('data-date', '2027-01-31');

    fireEvent.click(screen.getByTestId('daily-goal-calendar-today'));
    expect(screen.getByTestId('daily-goal-calendar-title')).toHaveTextContent('2026年12月');
    expect(screen.getByTestId('daily-goal-calendar-cell-2026-12-15')).toHaveClass('is-selected');
    expect(screen.getByTestId('daily-goal-history-day')).toHaveTextContent('15');
    expect(screen.getByTestId('daily-goal-history-chip')).toHaveTextContent('今天');
  });

  it('点邻月溢出格切到该月并选中该日，不限制未来日期', () => {
    render(<DailyGoalHistoryPage />);

    pickDay('2026-11-30');
    expect(screen.getByTestId('daily-goal-calendar-title')).toHaveTextContent('2026年11月');
    expect(screen.getByTestId('daily-goal-history-year')).toHaveTextContent('2026');
    expect(screen.getByTestId('daily-goal-history-month')).toHaveTextContent('11月');
    expect(screen.getByTestId('daily-goal-history-day')).toHaveTextContent('30');
    expect(screen.getByTestId('daily-goal-history-weekday')).toHaveTextContent('周一');
    expect(screen.getByTestId('daily-goal-history-chip')).toHaveTextContent('历史日');
    expect(screen.getByTestId('daily-goal-history-chip')).not.toHaveClass('is-today');
    const selected = screen.getByTestId('daily-goal-calendar-cell-2026-11-30');
    expect(selected).toHaveClass('is-selected');
    expect(selected).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('daily-goal-history-count')).toHaveTextContent('0');
    expect(screen.getByTestId('daily-goal-empty')).toHaveTextContent('2026-11-30');

    fireEvent.click(screen.getByTestId('daily-goal-calendar-today'));
    pickDay('2027-01-03');
    expect(screen.getByTestId('daily-goal-calendar-title')).toHaveTextContent('2027年1月');
    expect(screen.getByTestId('daily-goal-history-year')).toHaveTextContent('2027');
    expect(screen.getByTestId('daily-goal-history-month')).toHaveTextContent('1月');
    expect(screen.getByTestId('daily-goal-history-day')).toHaveTextContent('3');
    expect(screen.getByTestId('daily-goal-history-weekday')).toHaveTextContent('周日');
    expect(screen.getByTestId('daily-goal-history-chip')).toHaveTextContent('未来日');
    expect(screen.getByTestId('daily-goal-calendar-cell-2027-01-03')).toHaveClass('is-selected');
    expect(screen.getByTestId('daily-goal-empty')).toHaveTextContent('2027-01-03');
    expect(screen.getByTestId('daily-goal-empty')).toHaveTextContent('未来日只显示在该日新增的目标');
  });

  it('徽标 0 不显示、>9 显示 9+，真实计数写入 aria-label 与清单计数', () => {
    seed([
      ...Array.from({ length: 12 }, (_, index) =>
        goal(`f${index + 1}`, { createdDate: '2026-12-20', createdOrder: index + 1 }),
      ),
      goal('single', { createdDate: '2026-12-21', createdOrder: 13 }),
    ]);
    render(<DailyGoalHistoryPage />);

    expect(screen.getByTestId('daily-goal-calendar-badge-2026-12-20')).toHaveTextContent('9+');
    expect(screen.getByTestId('daily-goal-calendar-cell-2026-12-20')).toHaveAttribute(
      'aria-label',
      '2026年12月20日，12 项目',
    );
    expect(screen.getByTestId('daily-goal-calendar-badge-2026-12-21')).toHaveTextContent('1');
    expect(screen.queryByTestId('daily-goal-calendar-badge-2026-12-22')).not.toBeInTheDocument();

    pickDay('2026-12-20');
    expect(screen.getByTestId('daily-goal-history-count')).toHaveTextContent('12');
    expect(rowIds()).toHaveLength(12);
  });
});

describe('DailyGoalHistoryPage 过去/未来日期操作', () => {
  it('未来日期完整 CRUD：新增写入 viewDate、改字、勾选/恢复与删除', () => {
    render(<DailyGoalHistoryPage />);
    pickDay('2026-12-18');

    expect(screen.getByTestId('daily-goal-calendar-title')).toHaveTextContent('2026年12月');
    expect(screen.getByTestId('daily-goal-history-day')).toHaveTextContent('18');
    expect(screen.getByTestId('daily-goal-history-weekday')).toHaveTextContent('周五');
    expect(screen.getByTestId('daily-goal-history-chip')).toHaveTextContent('未来日');
    expect(screen.getByTestId('daily-goal-history-count')).toHaveTextContent('0');
    expect(screen.getByTestId('daily-goal-empty')).toHaveTextContent('2026-12-18');
    expect(screen.getByTestId('daily-goal-empty')).toHaveTextContent('未来日只显示在该日新增的目标');

    addGoal('  计划目标  ');
    expect(stored().entries).toEqual([
      expect.objectContaining({ text: '计划目标', createdDate: '2026-12-18', done: false, doneDate: null }),
    ]);
    const id = stored().entries[0]!.id;
    expect(rowIds()).toEqual([id]);
    expect(screen.getByTestId('daily-goal-history-count')).toHaveTextContent('1');
    expect(screen.getByTestId('daily-goal-calendar-badge-2026-12-18')).toHaveTextContent('1');

    const textInput = screen.getByTestId(`daily-goal-text-${id}`);
    fireEvent.change(textInput, { target: { value: '改后的计划' } });
    fireEvent.blur(textInput);
    expect(stored().entries[0]!.text).toBe('改后的计划');

    fireEvent.click(screen.getByTestId(`daily-goal-toggle-${id}`));
    expect(stored().entries[0]).toMatchObject({ done: true, doneDate: '2026-12-18' });
    expect(screen.getByTestId(`daily-goal-item-${id}`)).toHaveAttribute('data-done', 'true');
    expect(screen.getByTestId(`daily-goal-toggle-${id}`)).toBeChecked();
    // 未来日不过滤完成状态：完成后仍留在当日列表
    expect(rowIds()).toEqual([id]);

    fireEvent.click(screen.getByTestId(`daily-goal-toggle-${id}`));
    expect(stored().entries[0]).toMatchObject({ done: false, doneDate: null });

    fireEvent.click(screen.getByTestId(`daily-goal-remove-${id}`));
    expect(stored().entries).toEqual([]);
    expect(screen.getByTestId('daily-goal-empty')).toHaveTextContent('2026-12-18');
    expect(screen.queryByTestId('daily-goal-calendar-badge-2026-12-18')).not.toBeInTheDocument();
  });

  it('过去日期补记与完成恢复：仅显示当日新增，doneDate 取所看日期', () => {
    seed([
      goal('old', { createdDate: '2026-12-10', createdOrder: 1 }),
      goal('carry', { createdDate: '2026-12-14', createdOrder: 2 }),
      goal('done-yesterday', {
        createdDate: '2026-12-14',
        createdOrder: 3,
        done: true,
        doneDate: '2026-12-14',
      }),
    ]);
    render(<DailyGoalHistoryPage />);
    expect(rowIds()).toEqual(['old', 'carry']);

    pickDay('2026-12-10');
    expect(screen.getByTestId('daily-goal-history-chip')).toHaveTextContent('历史日');
    expect(screen.getByTestId('daily-goal-history-count')).toHaveTextContent('1');
    expect(rowIds()).toEqual(['old']);
    expect(screen.getByTestId('daily-goal-item-old')).toHaveAttribute('data-overdue', 'false');

    addGoal('补记目标');
    const added = stored().entries.find((entry) => entry.text === '补记目标');
    expect(added).toMatchObject({ createdDate: '2026-12-10', done: false, doneDate: null });
    expect(screen.getByTestId('daily-goal-history-count')).toHaveTextContent('2');
    expect(screen.getByTestId('daily-goal-calendar-badge-2026-12-10')).toHaveTextContent('2');

    fireEvent.click(screen.getByTestId('daily-goal-toggle-old'));
    expect(stored().entries.find((entry) => entry.id === 'old')).toMatchObject({
      done: true,
      doneDate: '2026-12-10',
    });
    expect(screen.getByTestId('daily-goal-item-old')).toHaveAttribute('data-done', 'true');
    expect(screen.getByTestId('daily-goal-toggle-old')).toBeChecked();
    // 历史日不过滤完成状态：已完成项仍显示
    expect(rowIds()).toEqual(['old', added!.id]);

    fireEvent.click(screen.getByTestId('daily-goal-calendar-today'));
    expect(screen.getByTestId('daily-goal-history-chip')).toHaveTextContent('今天');
    // old 完成日 12-10 早于今天，不再带入；carry 与未完成的补记项带入并标超时
    expect(rowIds()).toEqual(['carry', added!.id]);
    expect(screen.getByTestId('daily-goal-item-carry')).toHaveAttribute('data-overdue', 'true');
    expect(screen.getByTestId('daily-goal-overdue-carry')).toHaveTextContent('超时');
    expect(screen.getByTestId(`daily-goal-item-${added!.id}`)).toHaveAttribute('data-overdue', 'true');

    pickDay('2026-12-10');
    expect(screen.getByTestId('daily-goal-toggle-old')).toBeChecked();
    fireEvent.click(screen.getByTestId('daily-goal-toggle-old'));
    expect(stored().entries.find((entry) => entry.id === 'old')).toMatchObject({
      done: false,
      doneDate: null,
    });
  });
});

describe('DailyGoalHistoryPage 跨零点语义', () => {
  it('选中今天跨零点跟随新日期，月视图同步到新月份', () => {
    vi.setSystemTime(new Date('2026-12-31T23:59:30'));
    render(<DailyGoalHistoryPage />);
    expect(screen.getByTestId('daily-goal-calendar-title')).toHaveTextContent('2026年12月');
    expect(screen.getByTestId('daily-goal-history-day')).toHaveTextContent('31');
    expect(screen.getByTestId('daily-goal-history-chip')).toHaveTextContent('今天');
    expect(screen.getByTestId('daily-goal-calendar-cell-2026-12-31')).toHaveClass('is-today', 'is-selected');

    crossMidnight('2027-01-01T00:00:05');

    expect(screen.getByTestId('daily-goal-calendar-title')).toHaveTextContent('2027年1月');
    expect(screen.getByTestId('daily-goal-history-year')).toHaveTextContent('2027');
    expect(screen.getByTestId('daily-goal-history-month')).toHaveTextContent('1月');
    expect(screen.getByTestId('daily-goal-history-day')).toHaveTextContent('1');
    expect(screen.getByTestId('daily-goal-history-weekday')).toHaveTextContent('周五');
    expect(screen.getByTestId('daily-goal-history-chip')).toHaveTextContent('今天');
    const nextToday = screen.getByTestId('daily-goal-calendar-cell-2027-01-01');
    expect(nextToday).toHaveClass('is-today', 'is-selected');
    expect(nextToday).toHaveAttribute('aria-label', '2027年1月1日，今天，0 项目');
    const oldToday = screen.getByTestId('daily-goal-calendar-cell-2026-12-31');
    expect(oldToday).toHaveClass('is-outside');
    expect(oldToday).not.toHaveClass('is-today');
    expect(oldToday).not.toHaveClass('is-selected');
  });

  it('选未来/历史日期后跨零点固定所选日期，翻月不改选中日', () => {
    render(<DailyGoalHistoryPage />);

    // 未来：点 12 月网格末格 2027-01-03，切到 2027-01 并选中
    pickDay('2027-01-03');
    expect(screen.getByTestId('daily-goal-calendar-title')).toHaveTextContent('2027年1月');
    expect(screen.getByTestId('daily-goal-history-year')).toHaveTextContent('2027');
    expect(screen.getByTestId('daily-goal-history-month')).toHaveTextContent('1月');
    expect(screen.getByTestId('daily-goal-history-day')).toHaveTextContent('3');
    expect(screen.getByTestId('daily-goal-history-chip')).toHaveTextContent('未来日');
    expect(screen.getByTestId('daily-goal-calendar-cell-2027-01-03')).toHaveClass('is-selected');

    crossMidnight('2026-12-16T00:00:05');
    expect(screen.getByTestId('daily-goal-calendar-title')).toHaveTextContent('2027年1月');
    expect(screen.getByTestId('daily-goal-history-year')).toHaveTextContent('2027');
    expect(screen.getByTestId('daily-goal-history-month')).toHaveTextContent('1月');
    expect(screen.getByTestId('daily-goal-history-day')).toHaveTextContent('3');
    expect(screen.getByTestId('daily-goal-history-chip')).toHaveTextContent('未来日');
    expect(screen.getByTestId('daily-goal-calendar-cell-2027-01-03')).toHaveClass('is-selected');

    fireEvent.click(screen.getByTestId('daily-goal-calendar-prev'));
    expect(screen.getByTestId('daily-goal-calendar-title')).toHaveTextContent('2026年12月');
    expect(screen.getByTestId('daily-goal-history-day')).toHaveTextContent('3');
    expect(screen.getByTestId('daily-goal-history-month')).toHaveTextContent('1月');
    expect(screen.getByTestId('daily-goal-history-chip')).toHaveTextContent('未来日');

    // 历史：回今天月选 2026-12-10，跨零点后固定 12-10，跨月也不把月视图拉走
    fireEvent.click(screen.getByTestId('daily-goal-calendar-today'));
    expect(screen.getByTestId('daily-goal-history-day')).toHaveTextContent('16');
    expect(screen.getByTestId('daily-goal-history-chip')).toHaveTextContent('今天');
    pickDay('2026-12-10');
    expect(screen.getByTestId('daily-goal-history-day')).toHaveTextContent('10');
    expect(screen.getByTestId('daily-goal-history-chip')).toHaveTextContent('历史日');

    crossMidnight('2027-01-01T00:00:05');
    expect(screen.getByTestId('daily-goal-calendar-title')).toHaveTextContent('2026年12月');
    expect(screen.getByTestId('daily-goal-history-year')).toHaveTextContent('2026');
    expect(screen.getByTestId('daily-goal-history-month')).toHaveTextContent('12月');
    expect(screen.getByTestId('daily-goal-history-day')).toHaveTextContent('10');
    expect(screen.getByTestId('daily-goal-history-chip')).toHaveTextContent('历史日');
    expect(screen.getByTestId('daily-goal-calendar-cell-2026-12-10')).toHaveClass('is-selected');
  });
});

describe('DailyGoalHistoryPage 全局排序', () => {
  it('今天列表内键盘上移/下移改序与边界', () => {
    seed([
      goal('a', { createdDate: TODAY, createdOrder: 1 }),
      goal('b', { createdDate: TODAY, createdOrder: 2 }),
      goal('c', { createdDate: TODAY, createdOrder: 3 }),
    ]);
    render(<DailyGoalHistoryPage />);
    expect(rowIds()).toEqual(['a', 'b', 'c']);
    expect(storedIds()).toEqual(['a', 'b', 'c']);

    // 首项上移越界：不变
    fireEvent.keyDown(screen.getByTestId('daily-goal-grip-a'), { key: 'ArrowUp' });
    expect(rowIds()).toEqual(['a', 'b', 'c']);

    fireEvent.keyDown(screen.getByTestId('daily-goal-grip-a'), { key: 'ArrowDown' });
    expect(rowIds()).toEqual(['b', 'a', 'c']);
    expect(storedIds()).toEqual(['b', 'a', 'c']);

    fireEvent.keyDown(screen.getByTestId('daily-goal-grip-a'), { key: 'ArrowUp' });
    expect(rowIds()).toEqual(['a', 'b', 'c']);
    expect(storedIds()).toEqual(['a', 'b', 'c']);

    // 末项下移越界：不变
    fireEvent.keyDown(screen.getByTestId('daily-goal-grip-c'), { key: 'ArrowDown' });
    expect(rowIds()).toEqual(['a', 'b', 'c']);
    expect(storedIds()).toEqual(['a', 'b', 'c']);
  });

  it('跨日期视图改序写入全局 createdOrder，其它日期的同一批条目先后同步', () => {
    seed([
      goal('x', { createdDate: '2026-12-10', createdOrder: 1 }),
      goal('y', { createdDate: TODAY, createdOrder: 2 }),
      goal('z', { createdDate: '2026-12-10', createdOrder: 3, done: true, doneDate: '2026-12-10' }),
    ]);
    render(<DailyGoalHistoryPage />);
    // 今天带入未完成 x；z 已在 12-10 完成（doneDate 早于今天）不带入
    expect(rowIds()).toEqual(['x', 'y']);

    pickDay('2026-12-10');
    expect(rowIds()).toEqual(['x', 'z']);
    fireEvent.keyDown(screen.getByTestId('daily-goal-grip-z'), { key: 'ArrowUp' });
    expect(rowIds()).toEqual(['z', 'x']);
    expect(storedIds()).toEqual(['z', 'y', 'x']);

    fireEvent.click(screen.getByTestId('daily-goal-calendar-today'));
    expect(rowIds()).toEqual(['y', 'x']);
  });
});

describe('主页日历入口', () => {
  it('今日目标标题旁为日历图标链接，指向 /daily-goal/calendar', () => {
    render(<HomeDailyGoalSection />);
    const link = screen.getByTestId('home-daily-goal-review');
    expect(link).toHaveAttribute('href', '/daily-goal/calendar');
    expect(link).toHaveAttribute('aria-label', '目标日历');
    expect(link).toHaveTextContent('');
    expect(link.querySelector('svg')).not.toBeNull();
    expect(screen.queryByTestId('home-daily-goal-view-all')).not.toBeInTheDocument();
    expect(screen.queryByText('回看')).not.toBeInTheDocument();
  });
});

describe('回看页返回首页入口', () => {
  it('返回首页链接位于两栏容器之外，指向 / 且可访问名称为「返回首页」', () => {
    seed([goal('a')]);
    render(<DailyGoalHistoryPage />);
    const page = screen.getByTestId('daily-goal-history-page');
    const back = screen.getByTestId('daily-goal-back-home');
    expect(back).toHaveAttribute('href', '/');
    expect(back).toHaveAccessibleName('返回首页');
    expect(back.closest('.dgc-stack')).toBeNull();
    expect(back.parentElement).toHaveClass('dgc-topbar');
    expect(page.firstElementChild).toBe(back.parentElement);
  });
});
describe('选中日清单不被右侧裁切（单列轨道宽度契约）', () => {
  /**
   * jsdom 不应用外部 CSS，这里对日历页样式源码断言。单列 grid 用隐式 auto 轨道时，
   * 轨道宽度取行内文本输入的固有最小宽（44 握柄 + 44 删除键 + 输入框 ≈ 341px），
   * 宽屏下超过面板内容盒（≈279px）后被 .dgc-day-sheet 的 overflow:hidden 裁掉，
   * 行尾删除键不可见、添加键被切一半。删掉这两条 minmax(0, 1fr) 本用例即失败。
   */
  it('.dgc-day-pane 内层与 .dg-list 都把单列轨道收敛到容器宽度', () => {
    const css = readFileSync(
      resolve(process.cwd(), 'src/components/dailyGoal/dailyGoalCalendar.css'),
      'utf8',
    );
    expect(css).toMatch(/\.dgc-day-pane > div\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
    expect(css).toMatch(/\.dgc-page \.dg-list\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  });
});

describe('行尾按钮不被浮窗按钮列盖住（右侧安全区契约）', () => {
  /**
   * 会话浮窗的两个按钮是 fixed 定位（right: 24px、48px 宽），钉在视口右下，日历页滚动时
   * 会盖住选中日清单行尾删除键与添加键的右侧点击区。容器右侧按 --dgc-fab-safe 留白，
   * 让内容右缘落在按钮列左侧；小屏页内边距更小，安全区相应加宽。删掉任一条本用例即失败。
   */
  it('.dgc-stack 右侧留出浮窗按钮列安全区，小屏加宽', () => {
    const css = readFileSync(
      resolve(process.cwd(), 'src/components/dailyGoal/dailyGoalCalendar.css'),
      'utf8',
    );
    expect(css).toMatch(/\.dgc-page\s*\{[^}]*--dgc-fab-safe:\s*32px/);
    expect(css).toMatch(/\.dgc-stack\s*\{[^}]*padding-right:\s*var\(--dgc-fab-safe\)/);
    expect(css).toMatch(/@media \(max-width: 700px\)[\s\S]*?--dgc-fab-safe:\s*60px/);
  });
});
