import { useLayoutEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useNavStore } from '../../state/navStore';

export const DAILY_GOAL_CALENDAR_PATH = '/daily-goal/calendar';

/** 日历是带 URL 的内部视图，其余入口仍由现有 navStore 驱动。 */
export function DailyGoalRouteSync() {
  const { pathname } = useLocation();
  const navigate = useNavigate();

  useLayoutEffect(() => {
    const inCalendar = pathname === DAILY_GOAL_CALENDAR_PATH;
    const state = useNavStore.getState();
    if (inCalendar) state.setView('dailyGoalCalendar');
    else if (state.view === 'dailyGoalCalendar') state.setView('home');

    return useNavStore.subscribe((next, previous) => {
      if (next.view === previous.view) return;
      if (next.view === 'dailyGoalCalendar' && !inCalendar) {
        navigate(DAILY_GOAL_CALENDAR_PATH);
      } else if (next.view !== 'dailyGoalCalendar' && inCalendar) {
        navigate('/', { replace: true });
      }
    });
  }, [pathname, navigate]);

  return null;
}
