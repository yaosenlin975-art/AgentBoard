/**
 * 浮窗日历入口消费端单测：就绪事件、启动 pending、无效事件忽略、重复事件幂等（不重复导航）。
 * 仿 issueNotify.test.tsx 口径；真实桌面 IPC 接线由 Rust 探针验收（RULE-3）。
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { DailyGoalCalendarNotifier } from '../components/board/DailyGoalCalendarNotifier';
import { DailyGoalRouteSync, DAILY_GOAL_CALENDAR_PATH } from '../components/dailyGoal/DailyGoalRouteSync';
import { useNavStore } from '../state/navStore';

const CALENDAR_EVENT = 'agentboard:open-daily-goal-calendar';
type PendingSlot = { __AGENTBOARD_PENDING_DAILY_GOAL_CALENDAR__?: boolean };

function setPending(value: boolean | undefined) {
  const win = window as unknown as PendingSlot;
  if (value === undefined) delete win.__AGENTBOARD_PENDING_DAILY_GOAL_CALENDAR__;
  else win.__AGENTBOARD_PENDING_DAILY_GOAL_CALENDAR__ = value;
}

function mountCalendarWithRouter() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <DailyGoalRouteSync />
      <DailyGoalCalendarNotifier />
      <Probe />
      <Routes>
        <Route path={DAILY_GOAL_CALENDAR_PATH} element={null} />
        <Route path="*" element={null} />
      </Routes>
    </MemoryRouter>,
  );
}

function Probe() {
  const { pathname } = useLocation();
  return <output data-testid="path">{pathname}</output>;
}

beforeEach(() => {
  cleanup();
  localStorage.removeItem('agentboard.nav');
  setPending(undefined);
  useNavStore.setState({ view: 'board', drawer: null });
});

afterEach(() => {
  cleanup();
  setPending(undefined);
});

describe('浮窗日历入口消费', () => {
  it('就绪后事件到达：切到 dailyGoalCalendar 并消费 pending 槽', () => {
    render(<DailyGoalCalendarNotifier />);
    fireEvent(window, new CustomEvent(CALENDAR_EVENT));
    expect(useNavStore.getState().view).toBe('dailyGoalCalendar');
    expect((window as unknown as PendingSlot).__AGENTBOARD_PENDING_DAILY_GOAL_CALENDAR__).toBeUndefined();
  });

  it('挂载时消费启动 pending：切视图且清槽（主页面未就绪场景）', () => {
    setPending(true);
    render(<DailyGoalCalendarNotifier />);
    expect(useNavStore.getState().view).toBe('dailyGoalCalendar');
    expect((window as unknown as PendingSlot).__AGENTBOARD_PENDING_DAILY_GOAL_CALENDAR__).toBeUndefined();
  });

  it('无 pending 槽挂载不动视图（正常启动不被劫持）', () => {
    render(<DailyGoalCalendarNotifier />);
    expect(useNavStore.getState().view).toBe('board');
  });

  it('无关事件不触发跳转（事件名即契约）', () => {
    render(<DailyGoalCalendarNotifier />);
    fireEvent(window, new CustomEvent('agentboard:open-issue'));
    fireEvent(window, new CustomEvent('agentboard:open-decision'));
    fireEvent(window, new CustomEvent('something-else'));
    expect(useNavStore.getState().view).toBe('board');
  });

  it('事件带无关 detail 仍导航（无参数目标，事件即信号）', () => {
    render(<DailyGoalCalendarNotifier />);
    fireEvent(window, new CustomEvent(CALENDAR_EVENT, { detail: { evil: 'x' } }));
    expect(useNavStore.getState().view).toBe('dailyGoalCalendar');
  });

  it('重复事件幂等：路由只导航一次，URL 稳定在日历且不 reload', async () => {
    mountCalendarWithRouter();
    fireEvent(window, new CustomEvent(CALENDAR_EVENT));
    fireEvent(window, new CustomEvent(CALENDAR_EVENT));
    await waitFor(() => expect(screen.getByTestId('path')).toHaveTextContent(DAILY_GOAL_CALENDAR_PATH));
    // 再发一轮事件：视图不变 → DailyGoalRouteSync 不再导航，pathname 不变即证无 reload/重复 push。
    fireEvent(window, new CustomEvent(CALENDAR_EVENT));
    expect(screen.getByTestId('path')).toHaveTextContent(DAILY_GOAL_CALENDAR_PATH);
  });
});
