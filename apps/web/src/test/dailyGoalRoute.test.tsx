import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MemoryRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { DailyGoalRouteSync, DAILY_GOAL_CALENDAR_PATH } from '../components/dailyGoal/DailyGoalRouteSync';
import { useNavStore } from '../state/navStore';
import { HomeDailyGoalSection } from '../components/home/HomeDailyGoalSection';
import { DailyGoalHistoryPage } from '../components/dailyGoal/DailyGoalHistoryPage';

function Probe() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const view = useNavStore((state) => state.view);
  return <>
    <output data-testid="path">{pathname}</output>
    <output data-testid="view">{view}</output>
    <button onClick={() => navigate(DAILY_GOAL_CALENDAR_PATH)}>日历链接</button>
    <button onClick={() => navigate(-1)}>后退</button>
  </>;
}

function mount(path = '/', entries?: string[]) {
  return render(<MemoryRouter initialEntries={entries ?? [path]}>
    <DailyGoalRouteSync />
    <Probe />
    <Routes>
      <Route path="/daily-goal" element={<Navigate to={DAILY_GOAL_CALENDAR_PATH} replace />} />
      <Route path="*" element={null} />
    </Routes>
  </MemoryRouter>);
}

beforeEach(() => {
  localStorage.clear();
  useNavStore.setState({ view: 'board', drawer: null });
});
afterEach(cleanup);

describe('日历 URL 与应用视图接线', () => {
  it('首页日历图标实际点击走站内导航而不提交文档导航', async () => {
    render(<MemoryRouter initialEntries={['/']}>
      <DailyGoalRouteSync />
      <Probe />
      <HomeDailyGoalSection />
    </MemoryRouter>);
    const link = screen.getByRole('link', { name: '目标日历' });
    expect(link).toHaveAttribute('href', DAILY_GOAL_CALENDAR_PATH);
    expect(fireEvent.click(link)).toBe(false);
    await waitFor(() => expect(screen.getByTestId('path')).toHaveTextContent(DAILY_GOAL_CALENDAR_PATH));
    expect(screen.getByTestId('view')).toHaveTextContent('dailyGoalCalendar');
  });

  it('直接访问日历覆盖此前主视图，保留应用导航状态', () => {
    mount(DAILY_GOAL_CALENDAR_PATH);
    expect(screen.getByTestId('view')).toHaveTextContent('dailyGoalCalendar');
    expect(useNavStore.getState().drawer).toBeNull();
  });

  it('旧 URL replace 到正式日历路径', async () => {
    mount('/daily-goal');
    await waitFor(() => expect(screen.getByTestId('path')).toHaveTextContent(DAILY_GOAL_CALENDAR_PATH));
    expect(screen.getByTestId('view')).toHaveTextContent('dailyGoalCalendar');
  });

  it('链接进入后，侧栏同一套 setView 可以离开并清除日历 URL', async () => {
    mount();
    fireEvent.click(screen.getByText('日历链接'));
    expect(screen.getByTestId('view')).toHaveTextContent('dailyGoalCalendar');
    act(() => useNavStore.getState().setView('board'));
    await waitFor(() => expect(screen.getByTestId('path').textContent).toBe('/'));
    expect(screen.getByTestId('view')).toHaveTextContent('board');
  });

  it('在日历按深链定位任务也离开日历', async () => {
    mount(DAILY_GOAL_CALENDAR_PATH);
    act(() => useNavStore.getState().focusIssue('issue-a'));
    await waitFor(() => expect(screen.getByTestId('path').textContent).toBe('/'));
    expect(useNavStore.getState().boardFocus).toBe('issue-a');
  });

  it('日历 URL 刷新后仍进日历，根路径不被旧持久化日历状态劫持', () => {
    const first = mount(DAILY_GOAL_CALENDAR_PATH);
    first.unmount();
    const second = mount(DAILY_GOAL_CALENDAR_PATH);
    expect(screen.getByTestId('view')).toHaveTextContent('dailyGoalCalendar');
    second.unmount();
    mount('/');
    expect(screen.getByTestId('view')).toHaveTextContent('home');
  });

  it('浏览器后退离开日历并恢复首页视图', async () => {
    mount();
    fireEvent.click(screen.getByText('日历链接'));
    fireEvent.click(screen.getByText('后退'));
    await waitFor(() => expect(screen.getByTestId('path').textContent).toBe('/'));
    expect(screen.getByTestId('view')).toHaveTextContent('home');
  });

  it('内部日历视图切换也产生正式路径', async () => {
    mount();
    act(() => useNavStore.getState().setView('dailyGoalCalendar'));
    await waitFor(() => expect(screen.getByTestId('path')).toHaveTextContent(DAILY_GOAL_CALENDAR_PATH));
  });

  it('回看页返回首页链接：href 为 /，普通点击走 SPA 回首页且不提交文档导航', async () => {
    render(<MemoryRouter initialEntries={[DAILY_GOAL_CALENDAR_PATH]}>
      <DailyGoalRouteSync />
      <Probe />
      <DailyGoalHistoryPage />
    </MemoryRouter>);
    const back = screen.getByTestId('daily-goal-back-home');
    expect(back).toHaveAttribute('href', '/');
    expect(back).toHaveAccessibleName('返回首页');
    expect(screen.getByTestId('view')).toHaveTextContent('dailyGoalCalendar');
    expect(fireEvent.click(back)).toBe(false);
    await waitFor(() => expect(screen.getByTestId('path').textContent).toBe('/'));
    expect(screen.getByTestId('view')).toHaveTextContent('home');
  });

  it('回看页返回首页链接保留修饰键语义：不 preventDefault、不切换视图', () => {
    render(<MemoryRouter initialEntries={[DAILY_GOAL_CALENDAR_PATH]}>
      <DailyGoalRouteSync />
      <Probe />
      <DailyGoalHistoryPage />
    </MemoryRouter>);
    const back = screen.getByTestId('daily-goal-back-home');
    // 去掉 href 避免 jsdom 对修饰键点击尝试真实文档导航；只验证 onClick 不拦截修饰键。
    back.removeAttribute('href');
    expect(fireEvent.click(back, { ctrlKey: true })).toBe(true);
    expect(screen.getByTestId('view')).toHaveTextContent('dailyGoalCalendar');
    expect(screen.getByTestId('path')).toHaveTextContent(DAILY_GOAL_CALENDAR_PATH);
  });
});
