/**
 * 今日目标回看页（/daily-goal）：日期选择（上限今天）、按日期补记/勾选/改字/删除与主页入口可达。
 * 日期通过系统时间注入；存储走 jsdom localStorage，与真实页面同一路径。
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

function pickDate(value: string): void {
  fireEvent.change(screen.getByTestId('daily-goal-history-date'), { target: { value } });
}

function addGoal(text: string): void {
  const input = screen.getByTestId('daily-goal-add-input');
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: 'Enter' });
}

function onlyRowId(): string {
  const rows = screen.getAllByTestId(/^daily-goal-item-/);
  expect(rows).toHaveLength(1);
  return rows[0]!.getAttribute('data-testid')!.replace('daily-goal-item-', '');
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

describe('DailyGoalHistoryPage（回看页）', () => {
  it('默认选中今天：日期选择器为今天，按 entriesForDate 展示并以 isOverdue 标超时', () => {
    seed([
      goal('old', { createdDate: '2026-12-10', createdOrder: 1 }),
      goal('today', { createdDate: TODAY, createdOrder: 2 }),
      goal('done-before', { createdDate: '2026-12-12', createdOrder: 3, done: true, doneDate: '2026-12-14' }),
      goal('future', { createdDate: '2026-12-16', createdOrder: 4 }),
    ]);
    render(<DailyGoalHistoryPage />);

    expect(screen.getByRole('heading', { name: '今日目标回看' })).toBeInTheDocument();
    expect(screen.getByTestId('daily-goal-history-date')).toHaveValue(TODAY);
    expect(screen.getByTestId('daily-goal-history-today')).toHaveTextContent('今天');
    expect(screen.getByTestId('daily-goal-history-count')).toHaveTextContent('2');

    const oldRow = screen.getByTestId('daily-goal-item-old');
    expect(oldRow).toHaveAttribute('data-overdue', 'true');
    expect(screen.getByTestId('daily-goal-overdue-old')).toHaveTextContent('超时');

    const todayRow = screen.getByTestId('daily-goal-item-today');
    expect(todayRow).toHaveAttribute('data-overdue', 'false');
    expect(screen.queryByTestId('daily-goal-overdue-today')).not.toBeInTheDocument();

    expect(screen.queryByTestId('daily-goal-item-done-before')).not.toBeInTheDocument();
    expect(screen.queryByTestId('daily-goal-item-future')).not.toBeInTheDocument();
  });

  it('切到过去日期：新增写入 createdDate=所看日期，勾选写入 doneDate=所看日期，取消勾选清空', () => {
    render(<DailyGoalHistoryPage />);
    pickDate('2026-12-10');
    expect(screen.getByTestId('daily-goal-history-date')).toHaveValue('2026-12-10');
    expect(screen.getByTestId('daily-goal-empty')).toHaveTextContent('2026-12-10 没有目标');

    addGoal('  补记目标  ');
    const id = onlyRowId();
    expect(stored().entries).toEqual([
      expect.objectContaining({
        id,
        text: '补记目标',
        createdDate: '2026-12-10',
        done: false,
        doneDate: null,
      }),
    ]);

    const toggle = screen.getByTestId(`daily-goal-toggle-${id}`);
    fireEvent.click(toggle);
    expect(toggle).toBeChecked();
    expect(screen.getByTestId(`daily-goal-item-${id}`)).toHaveAttribute('data-done', 'true');
    expect(stored().entries[0]).toMatchObject({ done: true, doneDate: '2026-12-10' });

    // doneDate=过去日期：完成日之后（今天）不再带入。
    pickDate(TODAY);
    expect(screen.queryByTestId(`daily-goal-item-${id}`)).not.toBeInTheDocument();
    expect(screen.getByTestId('daily-goal-history-count')).toHaveTextContent('0');

    pickDate('2026-12-10');
    expect(screen.getByTestId(`daily-goal-toggle-${id}`)).toBeChecked();
    fireEvent.click(screen.getByTestId(`daily-goal-toggle-${id}`));
    expect(screen.getByTestId(`daily-goal-toggle-${id}`)).not.toBeChecked();
    expect(stored().entries[0]).toMatchObject({ done: false, doneDate: null });

    // 未完成条目在创建日之后显示为超时，超时口径取当前查看日期。
    pickDate('2026-12-11');
    expect(screen.getByTestId(`daily-goal-item-${id}`)).toHaveAttribute('data-overdue', 'true');
    expect(screen.getByTestId(`daily-goal-overdue-${id}`)).toHaveTextContent('超时');
  });

  it('任意日期可改文字、删除；改动同步到其他日期视图并从存储移除', () => {
    seed([goal('old', { createdDate: '2026-12-10', text: '原文' })]);
    render(<DailyGoalHistoryPage />);

    pickDate('2026-12-10');
    const text = screen.getByTestId('daily-goal-text-old');
    fireEvent.change(text, { target: { value: '  改后的目标  ' } });
    fireEvent.blur(text);
    expect(stored().entries[0]).toMatchObject({ id: 'old', text: '改后的目标', createdDate: '2026-12-10' });

    pickDate(TODAY);
    expect(screen.getByTestId('daily-goal-text-old')).toHaveValue('改后的目标');
    expect(screen.getByTestId('daily-goal-overdue-old')).toHaveTextContent('超时');

    pickDate('2026-12-10');
    fireEvent.click(screen.getByTestId('daily-goal-remove-old'));
    expect(screen.queryByTestId('daily-goal-item-old')).not.toBeInTheDocument();
    expect(screen.getByTestId('daily-goal-empty')).toHaveTextContent('2026-12-10 没有目标');
    expect(stored().entries).toEqual([]);

    pickDate(TODAY);
    expect(screen.queryByTestId('daily-goal-item-old')).not.toBeInTheDocument();
  });

  it('日期上限为今天：max=今天，选中今天时后一天禁用，直接输入未来日期被夹紧到今天', () => {
    render(<DailyGoalHistoryPage />);
    const dateInput = screen.getByTestId('daily-goal-history-date');
    const next = screen.getByTestId('daily-goal-history-next');

    expect(dateInput).toHaveAttribute('max', TODAY);
    expect(next).toBeDisabled();
    fireEvent.click(next);
    expect(dateInput).toHaveValue(TODAY);

    // 从今天直接改输入到未来：夹紧到今天，仍处于今天视图。
    pickDate('2026-12-16');
    expect(dateInput).toHaveValue(TODAY);
    expect(screen.getByTestId('daily-goal-history-today')).toHaveTextContent('今天');
    expect(next).toBeDisabled();
    expect(screen.queryByTestId('daily-goal-history-reset')).not.toBeInTheDocument();

    // 从过去日期直接改输入到未来：同样夹紧到今天，不能借输入框进入未来。
    pickDate('2026-12-10');
    expect(dateInput).toHaveValue('2026-12-10');
    expect(next).toBeEnabled();
    pickDate('2027-01-01');
    expect(dateInput).toHaveValue(TODAY);
    expect(screen.getByTestId('daily-goal-history-today')).toHaveTextContent('今天');
    expect(next).toBeDisabled();
    expect(stored().entries).toEqual([]);
  });

  it('过去日期可跨年切换并补记，后一天最多到今天就禁用，回到今天恢复默认视图', () => {
    render(<DailyGoalHistoryPage />);
    const dateInput = screen.getByTestId('daily-goal-history-date');
    const next = screen.getByTestId('daily-goal-history-next');

    fireEvent.click(screen.getByTestId('daily-goal-history-prev'));
    expect(dateInput).toHaveValue('2026-12-14');
    expect(next).toBeEnabled();
    addGoal('昨天补记');

    // 跨年回退：2026-01-01 的前一天是 2025-12-31，仍可补记到所看日期。
    pickDate('2026-01-01');
    fireEvent.click(screen.getByTestId('daily-goal-history-prev'));
    expect(dateInput).toHaveValue('2025-12-31');
    addGoal('跨年补记');
    expect(screen.getAllByTestId(/^daily-goal-item-/)).toHaveLength(1);

    fireEvent.click(next);
    expect(dateInput).toHaveValue('2026-01-01');
    fireEvent.click(screen.getByTestId('daily-goal-history-reset'));
    expect(dateInput).toHaveValue(TODAY);
    expect(screen.getByTestId('daily-goal-history-today')).toHaveTextContent('今天');
    expect(screen.queryByTestId('daily-goal-history-reset')).not.toBeInTheDocument();

    const crossYearId = rowIdForText('跨年补记');
    const yesterdayId = rowIdForText('昨天补记');
    expect(crossYearId).not.toBeNull();
    expect(yesterdayId).not.toBeNull();
    expect(screen.getByTestId(`daily-goal-item-${crossYearId}`)).toHaveAttribute('data-overdue', 'true');
    expect(screen.getByTestId(`daily-goal-item-${yesterdayId}`)).toHaveAttribute('data-overdue', 'true');
    expect(screen.getByTestId(`daily-goal-overdue-${crossYearId}`)).toHaveTextContent('超时');

    const dates = stored().entries.map((entry) => [entry.text, entry.createdDate]);
    expect(dates).toEqual([
      ['昨天补记', '2026-12-14'],
      ['跨年补记', '2025-12-31'],
    ]);

    // 从昨天点后一天到今天就禁用，再点也不能越过今天。
    fireEvent.click(screen.getByTestId('daily-goal-history-prev'));
    expect(dateInput).toHaveValue('2026-12-14');
    expect(next).toBeEnabled();
    fireEvent.click(next);
    expect(dateInput).toHaveValue(TODAY);
    expect(next).toBeDisabled();
    fireEvent.click(next);
    expect(dateInput).toHaveValue(TODAY);
  });

  it('卡 c139b5de：选中「今天」后跨零点，回看页跟随到新的一天', () => {
    render(<DailyGoalHistoryPage />);
    const dateInput = screen.getByTestId('daily-goal-history-date');
    // 用户显式把日期选成当天（此时记下 todayAtPick=2026-12-15）
    pickDate(TODAY);
    expect(dateInput).toHaveValue(TODAY);

    vi.setSystemTime(new Date('2026-12-16T00:05:00'));
    act(() => {
      vi.advanceTimersByTime(60_000);
    });

    expect(dateInput).toHaveValue('2026-12-16');
    expect(screen.getByTestId('daily-goal-history-today')).toHaveTextContent('今天');
    expect(screen.queryByTestId('daily-goal-history-reset')).not.toBeInTheDocument();
  });

  it('卡 c139b5de：选中历史日期跨零点仍钉住那一天，不跟随', () => {
    render(<DailyGoalHistoryPage />);
    const dateInput = screen.getByTestId('daily-goal-history-date');
    pickDate('2026-12-14');
    expect(dateInput).toHaveValue('2026-12-14');

    vi.setSystemTime(new Date('2026-12-16T00:05:00'));
    act(() => {
      vi.advanceTimersByTime(60_000);
    });

    expect(dateInput).toHaveValue('2026-12-14');
    expect(screen.getByTestId('daily-goal-history-reset')).toBeInTheDocument();
  });

  it('主页「回看」指向 /daily-goal，页面在 /daily-goal 可达', () => {
    render(
      <MemoryRouter initialEntries={['/daily-goal']}>
        <Routes>
          <Route path="/daily-goal" element={<DailyGoalHistoryPage />} />
          <Route path="*" element={<div data-testid="app-shell" />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByTestId('daily-goal-history-page')).toBeInTheDocument();
    expect(screen.queryByTestId('app-shell')).not.toBeInTheDocument();

    cleanup();
    render(<HomeDailyGoalSection />);
    const link = screen.getByTestId('home-daily-goal-view-all');
    expect(link).toHaveAttribute('href', '/daily-goal');
    expect(link).toHaveTextContent('回看');
  });
});

function rowIdForText(text: string): string | null {
  const row = screen
    .getAllByTestId(/^daily-goal-item-/)
    .find((item) =>
      Array.from(item.querySelectorAll('input')).some((input) => input.getAttribute('aria-label') === `编辑目标：${text}`),
    );
  return row?.getAttribute('data-testid')?.replace('daily-goal-item-', '') ?? null;
}
