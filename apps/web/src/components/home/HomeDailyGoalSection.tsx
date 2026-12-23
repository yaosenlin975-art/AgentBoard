/** 首页「今日目标」宿主：只准备数据与动作，卡 DOM 全部由共享 TodayGoalPanel 输出。 */
import { useLocalToday } from '../../lib/dailyGoal';
import { DEFAULT_SETTINGS } from '../../lib/pomodoro';
import { useDailyGoals } from '../dailyGoal/useDailyGoals';
import { TodayGoalPanel } from '../dailyGoal/TodayGoalPanel';
import { useNavStore } from '../../state/navStore';
import { usePomodoro } from '../pomodoro/usePomodoro';

export function HomeDailyGoalSection() {
  const today = useLocalToday();
  const { store, add, setText, toggle, remove, reorder } = useDailyGoals(today);
  const pomodoro = usePomodoro();

  const handleToggleFocus = () => {
    const action = pomodoro.timerAction;
    if (action === 'toggle') {
      if (pomodoro.isPaused) pomodoro.resume();
      else pomodoro.pause();
    } else if (action === 'continue') {
      pomodoro.resume();
    } else {
      pomodoro.startNextFocus();
    }
  };

  return (
    <TodayGoalPanel
      viewDate={today}
      today={today}
      entries={store.entries}
      onAdd={(text) => add(text, today)}
      onToggle={(id) => toggle(id, today)}
      onEditText={setText}
      onRemove={remove}
      onReorder={reorder}
      pomodoroCounts={pomodoro.focusCounts}
      session={pomodoro.session}
      displaySession={pomodoro.displaySession}
      remainingMs={pomodoro.remainingMs}
      settings={pomodoro.settings}
      activePomodoroGoalId={pomodoro.session?.goalId ?? null}
      hasActivePomodoro={pomodoro.isActive}
      onStartFocus={(goal) => pomodoro.startFocus({ id: goal.id, text: goal.text, done: goal.done === true })}
      onToggleFocus={handleToggleFocus}
      onStopFocus={() => pomodoro.stop()}
      onOpenCalendar={() => useNavStore.getState().setView('dailyGoalCalendar')}
      onUpdateSettings={(patch) => pomodoro.updateSettings(patch)}
      onResetSettings={() => pomodoro.updateSettings({ ...DEFAULT_SETTINGS })}
    />
  );
}
