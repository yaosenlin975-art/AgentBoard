/** 首页「今日目标」区：替换原「我的重点」，数据仅走本机 dailyGoal 模块。 */
import { useState } from 'react';
import { entriesForDate, useLocalToday } from '../../lib/dailyGoal';
import { DEFAULT_SETTINGS, focusCountFor } from '../../lib/pomodoro';
import { DailyGoalList } from '../dailyGoal/DailyGoalList';
import { useDailyGoals } from '../dailyGoal/useDailyGoals';
import { PomodoroSettingsPopover } from '../pomodoro/PomodoroSettingsPopover';
import { usePomodoro } from '../pomodoro/usePomodoro';

export function HomeDailyGoalSection() {
  const today = useLocalToday();
  const { store, add, setText, toggle, remove } = useDailyGoals(today);
  const pomodoro = usePomodoro();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const goals = entriesForDate(store.entries, today);
  const count = goals.length;
  const todayTotal = goals.reduce((total, goal) => total + focusCountFor(pomodoro.focusCounts, goal.id, today), 0);

  return (
    <section data-testid="home-daily-goal" aria-label="今日目标" className="rounded-xl border border-hairline bg-surface-card p-3">
      <div className="relative mb-2 flex items-center gap-2">
        <h2 className="shrink-0 text-sm font-semibold text-ink">今日目标</h2>
        <span data-testid="home-daily-goal-count" className="shrink-0 rounded-full bg-surface-raised px-1.5 py-0.5 text-[11px] text-ink-2">
          {count}
        </span>
        <span data-testid="home-daily-goal-pomodoro-total" className="shrink-0 rounded-full bg-surface-raised px-1.5 py-0.5 text-[11px] text-ink-2">
          🍅 今日 {todayTotal} 个番茄
        </span>
        <a
          href="/daily-goal"
          data-testid="home-daily-goal-view-all"
          className="ml-auto shrink-0 text-xs text-accent hover:underline focus-visible:outline-2 focus-visible:outline-accent"
        >
          回看
        </a>
        <button
          type="button"
          data-testid="pomodoro-settings-open"
          aria-label="番茄钟设置"
          title="番茄钟设置"
          aria-expanded={settingsOpen}
          onClick={() => setSettingsOpen((open) => !open)}
          className="flex size-7 shrink-0 items-center justify-center rounded text-ink-3 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
        >
          ⚙
        </button>
        <PomodoroSettingsPopover
          open={settingsOpen}
          settings={pomodoro.settings}
          onClose={() => setSettingsOpen(false)}
          onUpdate={pomodoro.updateSettings}
          onReset={() => pomodoro.updateSettings({ ...DEFAULT_SETTINGS })}
        />
      </div>
      <div className="mt-2">
        <DailyGoalList
          entries={store.entries}
          viewDate={today}
          onAdd={(text) => add(text, today)}
          onToggle={(id) => toggle(id, today)}
          onEditText={setText}
          onRemove={remove}
          pomodoroCounts={pomodoro.focusCounts}
          today={today}
          homeActionIcons
          activePomodoroGoalId={pomodoro.session?.goalId ?? null}
          hasActivePomodoro={pomodoro.session !== null}
          onStartPomodoro={(entry) =>
            pomodoro.startFocus({ id: entry.id, text: entry.text, done: entry.done === true })
          }
        />
      </div>
    </section>
  );
}
