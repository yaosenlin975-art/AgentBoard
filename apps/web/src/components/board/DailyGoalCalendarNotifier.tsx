/**
 * 浮窗日历入口的消费端（App 层常驻）。
 *
 * 桌面壳（desktop/src-tauri/src/main.rs 的 open_widget_daily_goal_calendar）在主窗口
 * eval `agentboard:open-daily-goal-calendar` 事件 + 写 `__AGENTBOARD_PENDING_DAILY_GOAL_CALENDAR__`
 * 槽（页面未就绪时由本组件挂载侧消费），机制与 IssueNotifier 的 open-issue 对称。
 * 本组件只做一件事：setView('dailyGoalCalendar')，URL 由 DailyGoalRouteSync 更新；
 * 不 reload、不执行任意脚本/路径；重复事件重复 setView 幂等（视图未变不导航）。
 */
import { useEffect } from 'react';
import { useNavStore } from '../../state/navStore';

const CALENDAR_EVENT = 'agentboard:open-daily-goal-calendar';

declare global {
  interface Window {
    __AGENTBOARD_PENDING_DAILY_GOAL_CALENDAR__?: boolean;
  }
}

/// 消费启动 pending 意图：壳只在有待投意图时才写槽，返回是否命中。
function consumePendingCalendar(): boolean {
  if (window.__AGENTBOARD_PENDING_DAILY_GOAL_CALENDAR__ !== true) return false;
  delete window.__AGENTBOARD_PENDING_DAILY_GOAL_CALENDAR__;
  return true;
}

export function DailyGoalCalendarNotifier() {
  useEffect(() => {
    const openCalendar = () => {
      consumePendingCalendar();
      useNavStore.getState().setView('dailyGoalCalendar');
    };
    window.addEventListener(CALENDAR_EVENT, openCalendar);
    // 启动 pending：页面未就绪时壳把意图留在槽里，本组件挂载即消费（无槽不动视图）。
    if (consumePendingCalendar()) {
      useNavStore.getState().setView('dailyGoalCalendar');
    }
    return () => window.removeEventListener(CALENDAR_EVENT, openCalendar);
  }, []);
  return null;
}
