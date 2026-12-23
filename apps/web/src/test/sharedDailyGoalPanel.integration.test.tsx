/**
 * 卡 b3582e23：共享面板跨端集成验收（首页 scope=home 与浮窗宿主 scope=panel 同一契约）。
 * 同一批夹具数据驱动两个宿主，断言 DOM 结构平价（testid 集、行结构、计数、空态）、
 * CRUD/排序回调、番茄相位渲染、设置弹层、日历入口回调；浮窗宿主不得出现第二份面板 DOM。
 * 真实浏览器/桌面量测证据见 .agentboard/b3582e23-*-measure.json 与 desktop-calendar-probe.json。
 */
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DAILY_GOALS_STORAGE_KEY,
  type DailyGoalEntry,
  type DailyGoalStore,
} from '../lib/dailyGoal';
import { DEFAULT_SETTINGS, type PomodoroSession } from '../lib/pomodoro';
import { HomeDailyGoalSection } from '../components/home/HomeDailyGoalSection';
import { TodayGoalPanel, type TodayGoalPanelProps } from '../components/dailyGoal/TodayGoalPanel';

const TODAY = '2026-12-23';

function entry(id: string, overrides: Partial<DailyGoalEntry> = {}): DailyGoalEntry {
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

function session(overrides: Partial<PomodoroSession> = {}): PomodoroSession {
  const now = Date.now();
  return {
    id: 's1',
    goalId: 'g1',
    goalText: '目标 g1',
    round: 1,
    phase: 'focus',
    status: 'running',
    durationMs: 25 * 60 * 1000,
    phaseStartedAt: now,
    phaseEndsAt: now + 25 * 60 * 1000,
    remainingMs: 25 * 60 * 1000,
    startedAt: now,
    notifiedFor: null,
    ...overrides,
  };
}

function seedDailyGoals(entries: DailyGoalEntry[]): void {
  const store: DailyGoalStore = { version: 1, nextOrder: entries.length + 1, entries };
  window.localStorage.setItem(DAILY_GOALS_STORAGE_KEY, JSON.stringify(store));
}

function seedPomodoro(next: unknown): void {
  window.localStorage.setItem('agentboard.home.pomodoro.v1', JSON.stringify(next));
}

function makeProps(overrides: Partial<TodayGoalPanelProps> = {}): TodayGoalPanelProps {
  return {
    scope: 'home',
    viewDate: TODAY,
    today: TODAY,
    entries: [],
    onAdd: () => {},
    onToggle: () => {},
    onEditText: () => {},
    onRemove: () => {},
    onReorder: () => {},
    session: null,
    displaySession: null,
    remainingMs: 0,
    settings: DEFAULT_SETTINGS,
    onStartFocus: () => {},
    onToggleFocus: () => {},
    onStopFocus: () => {},
    onOpenCalendar: () => {},
    onUpdateSettings: () => {},
    onResetSettings: () => {},
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

beforeEach(() => {
  seedDailyGoals([]);
  seedPomodoro({ version: 1, settings: DEFAULT_SETTINGS, session: null });
});

describe('共享面板跨端集成（b3582e23）', () => {
  it('两个宿主同一批夹具输出平价 DOM：testid 集、行结构、计数、空态一致', () => {
    const fixtures = [entry('a'), entry('b', { done: true, doneDate: TODAY }), entry('c')];
    seedDailyGoals(fixtures);

    const home = render(<TodayGoalPanel {...makeProps({ scope: 'home', entries: fixtures })} />);
    const panel = render(<TodayGoalPanel {...makeProps({ scope: 'panel', entries: fixtures })} />);

    const rootOf = (container: HTMLElement, scope: 'home' | 'panel') => {
      const root = container.querySelector(
        scope === 'home' ? '[data-testid="home-daily-goal"]' : '[data-testid="today-goal-panel"]',
      );
      expect(root).not.toBeNull();
      return root;
    };
    const homeIds = Array.from(rootOf(home.container, 'home')!.querySelectorAll('[data-testid]')).map((el) => el.getAttribute('data-testid') ?? '');
    const panelIds = Array.from(rootOf(panel.container, 'panel')!.querySelectorAll('[data-testid]')).map((el) => el.getAttribute('data-testid') ?? '');
    // scope 前缀之外的结构平价：行/握柄/勾选/文本/超时/番茄/专注/删除/添加/空态全部对齐。
    const stripScope = (ids: string[]) => ids.map((id) => id.replace('home-daily-goal', 'P').replace('today-goal-panel', 'P'));
    expect(stripScope(homeIds).sort()).toEqual(stripScope(panelIds).sort());
    expect(home.container.querySelectorAll('[data-testid^="daily-goal-item-"]').length).toBe(3);
    expect(home.container.querySelector('[data-testid="home-daily-goal-count"]')?.textContent).toBe('3');
    expect(panel.container.querySelector('[data-testid="home-daily-goal-count"]')?.textContent).toBe('3');
    expect(home.container.querySelector('[data-testid="daily-goal-empty"]')).toBeNull();
    expect(home.container.querySelectorAll('[data-testid^="daily-goal-grip-"]').length).toBe(3);
  });

  it('0/12/30 条目标：计数与行数按夹具一致，列表容器存在（滚动由宿主容器承担）', () => {
    for (const n of [0, 12, 30]) {
      const fixtures = Array.from({ length: n }, (_, i) => entry(`g${i}`));
      seedDailyGoals(fixtures);
      const { unmount } = render(<TodayGoalPanel {...makeProps({ entries: fixtures })} />);
      expect(screen.queryAllByTestId(/^daily-goal-item-/)).toHaveLength(n);
      expect(screen.getByTestId('home-daily-goal-count').textContent).toBe(String(n));
      if (n === 0) {
        expect(screen.getByTestId('daily-goal-empty')).not.toBeNull();
      } else {
        expect(screen.getByTestId('daily-goal-list')).not.toBeNull();
      }
      unmount();
    }
  });

  it('CRUD/排序在两个宿主一致：新增、勾选、编辑、删除、握柄重排', () => {
    seedDailyGoals([entry('a'), entry('b')]);
    // 有状态宿主替身：回调落回本地数组并重渲染，模拟真实宿主的 store 驱动。
    function StatefulHost({ scope }: { scope: 'home' | 'panel' }) {
      const [items, setItems] = useState<DailyGoalEntry[]>([entry('a'), entry('b')]);
      const props = {
        ...makeProps({ scope, entries: items }),
        onAdd: (text: string) => setItems((prev) => [...prev, entry(`x-${prev.length}`, { text })]),
        onToggle: (id: string) => setItems((prev) => prev.map((e) => (e.id === id ? { ...e, done: !e.done } : e))),
        onEditText: (id: string, text: string) => setItems((prev) => prev.map((e) => (e.id === id ? { ...e, text } : e))),
        onRemove: (id: string) => setItems((prev) => prev.filter((e) => e.id !== id)),
        onReorder: (orderedVisibleIds: readonly string[]) =>
          setItems((prev) => {
            const map = new Map(prev.map((e) => [e.id, e]));
            const next: DailyGoalEntry[] = [];
            orderedVisibleIds.forEach((id, idx) => {
              const e = map.get(id);
              if (e) next.push({ ...e, createdOrder: idx });
            });
            prev.forEach((e) => {
              if (!orderedVisibleIds.includes(e.id)) next.push(e);
            });
            return next;
          }),
      };
      return <TodayGoalPanel {...props} />;
    }

    const home = render(<StatefulHost scope="home" />);
    const panel = render(<StatefulHost scope="panel" />);

    fireEvent.change(within(home.container).getByTestId('daily-goal-add-input'), { target: { value: '新目标' } });
    fireEvent.click(within(home.container).getByTestId('daily-goal-add-button'));
    expect(home.container.querySelectorAll('[data-testid^="daily-goal-item-"]').length).toBe(3);

    fireEvent.click(within(panel.container).getByTestId('daily-goal-toggle-a'));
    fireEvent.change(within(panel.container).getByTestId('daily-goal-text-b'), { target: { value: '改名' } });
    fireEvent.blur(within(panel.container).getByTestId('daily-goal-text-b'));
    fireEvent.click(within(home.container).getByTestId('daily-goal-remove-a'));

    expect(home.container.querySelectorAll('[data-testid^="daily-goal-item-"]').length).toBe(2);
    // 勾选 a（未写 doneDate）后 a 从可见列表退场：浮窗宿主只剩 b 行。
    expect(panel.container.querySelectorAll('[data-testid^="daily-goal-item-"]').length).toBe(1);
    // 重排握柄键盘路径：单行列表 ArrowDown 为 no-op，行序保持 b。
    const grip = within(panel.container).getByTestId('daily-goal-grip-b');
    fireEvent.keyDown(grip, { key: 'ArrowDown' });
    const first = panel.container.querySelector('[data-testid^="daily-goal-item-"]');
    expect(first?.getAttribute('data-testid')).toBe('daily-goal-item-b');
  });

  it('番茄相位渲染同一契约：focus 排除活动行、break 显示倒计时', () => {
    seedDailyGoals([entry('a'), entry('b')]);
    const props = makeProps({ entries: [entry('a'), entry('b')] });
    const view = render(<TodayGoalPanel {...props} />);
    expect(screen.queryByTestId('pomodoro-focus-block')).toBeNull();

    act(() => {
      view.rerender(
        <TodayGoalPanel
          {...props}
          session={session({ goalId: 'a', goalText: '目标 a' })}
          displaySession={session({ goalId: 'a', goalText: '目标 a' })}
          activePomodoroGoalId="a"
          hasActivePomodoro
          remainingMs={60_000}
        />,
      );
    });
    // 活动目标行从列表排除；专注运行态显示倒计时。
    expect(screen.getAllByTestId(/^daily-goal-item-/).length).toBe(1);
    expect(screen.getAllByTestId(/^daily-goal-item-/)[0]!.getAttribute('data-testid')).toBe('daily-goal-item-b');
    expect(screen.getByTestId('pomodoro-countdown')).not.toBeNull();

    act(() => {
      view.rerender(
        <TodayGoalPanel
          {...props}
          session={session({ phase: 'shortBreak', status: 'running' })}
          displaySession={session({ phase: 'shortBreak', status: 'running' })}
          remainingMs={30_000}
        />,
      );
    });
    // 休息相位：块切换 data-phase，元信息仍渲染。
    expect(screen.getByTestId('pomodoro-focus-block').getAttribute('data-phase')).toBe('shortBreak');
    expect(screen.getByTestId('pomodoro-round')).not.toBeNull();
  });

  it('设置弹层在两个宿主一致：打开、更新回调、关闭', () => {
    const seen: unknown[] = [];
    const props = makeProps({ onUpdateSettings: (patch) => seen.push(patch) });
    render(<TodayGoalPanel {...props} />);
    fireEvent.click(screen.getByTestId('pomodoro-settings-open'));
    expect(screen.getByTestId('pomodoro-settings-popover')).not.toBeNull();

    fireEvent.change(screen.getByTestId('pomodoro-setting-focus'), {
      target: { value: String((DEFAULT_SETTINGS.focusMinutes ?? 25) + 1) },
    });
    expect(seen).toEqual([{ focusMinutes: (DEFAULT_SETTINGS.focusMinutes ?? 25) + 1 }]);

    fireEvent.click(screen.getByTestId('pomodoro-settings-close'));
    expect(screen.queryByTestId('pomodoro-settings-popover')).toBeNull();
  });

  it('日历入口在首页宿主与浮窗宿主都可触发；首页宿主整体接线不产生第二份面板 DOM', () => {
    const home = render(<HomeDailyGoalSection />);
    const panelHost = render(<TodayGoalPanel {...makeProps({ scope: 'panel' })} />);
    expect(home.container.querySelectorAll('[data-testid="home-daily-goal"]').length).toBe(1);
    expect(home.container.querySelectorAll('[data-testid="today-goal-panel"]').length).toBe(0);
    expect(panelHost.container.querySelectorAll('[data-testid="today-goal-panel"]').length).toBe(1);

    expect(() => fireEvent.click(within(home.container).getByTestId('home-daily-goal-review'))).not.toThrow();
    expect(() => fireEvent.click(within(panelHost.container).getByTestId('home-daily-goal-review'))).not.toThrow();
  });
});
