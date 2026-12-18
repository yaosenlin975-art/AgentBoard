/** 首页「今日目标」区：共享番茄钟专注区 + 往返飞行，数据仅走本机 dailyGoal / pomodoro 模块。 */
import { useLayoutEffect, useRef, useState } from 'react';
import { entriesForDate, useLocalToday } from '../../lib/dailyGoal';
import { useNavStore } from '../../state/navStore';
import {
  DEFAULT_SETTINGS,
  focusMetaHTML,
  focusSnapshotFromEl,
  type PomodoroPhase,
  type PomodoroSession,
} from '../../lib/pomodoro';
import { DailyGoalList } from '../dailyGoal/DailyGoalList';
import { useDailyGoals } from '../dailyGoal/useDailyGoals';
import { PomodoroFocusBlock } from '../pomodoro/PomodoroFocusBlock';
import { PomodoroSettingsPopover } from '../pomodoro/PomodoroSettingsPopover';
import { useFocusFlight } from '../pomodoro/useFocusFlight';
import { usePomodoro } from '../pomodoro/usePomodoro';

type HomePhase = PomodoroPhase | 'idle';

interface PendingInFlight {
  goalId: string;
  rect: { left: number; top: number; width: number; height: number };
}

function findGoalRow(goalId: string | undefined): HTMLElement | null {
  if (!goalId) return null;
  const rows = Array.from(document.querySelectorAll<HTMLElement>('.dg-item'));
  return rows.find((row) => row.getAttribute('data-testid') === `daily-goal-item-${goalId}`) ?? null;
}

function readRect(el: HTMLElement): PendingInFlight['rect'] {
  const rect = el.getBoundingClientRect();
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

function SettingsIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="12" cy="12" r="3" />
      <path d="M12 15a3 3 0 100-6 3 3 0 000 6M4 12h2M18 12h2M12 4v2M12 18v2M6.5 6.5l1.4 1.4M16.1 16.1l1.4 1.4M17.5 6.5l-1.4 1.4M7.9 16.1l-1.4 1.4" />
    </svg>
  );
}

export function HomeDailyGoalSection() {
  const today = useLocalToday();
  const { store, add, setText, toggle, remove, reorder } = useDailyGoals(today);
  const pomodoro = usePomodoro();
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** 活动→idle 时保留的旧会话：让退场飞行有仍挂载、可量 rect 的 #dg-focus 节点。 */
  const [exitSession, setExitSession] = useState<PomodoroSession | null>(null);
  const prevPhaseRef = useRef<HomePhase>('idle');
  const lastActiveRef = useRef<PomodoroSession | null>(null);
  /** 点击目标行专注按钮时捕获的 .dg-text rect：活动会话会过滤掉该行，入场飞行用占位元素补 source。 */
  const pendingInRef = useRef<PendingInFlight | null>(null);
  const { start } = useFocusFlight();

  const session = pomodoro.session;
  const displaySession = pomodoro.displaySession;
  const active = session !== null;

  if (active && displaySession) lastActiveRef.current = displaySession;

  // 与列表过滤同一次提交：旧 #dg-focus 会被卸载，先保留旧会话供退场飞行取 rect。
  if (!active && prevPhaseRef.current !== 'idle' && exitSession === null && lastActiveRef.current) {
    setExitSession(lastActiveRef.current);
  }

  const focusSession = active ? displaySession : exitSession;

  useLayoutEffect(() => {
    const nextPhase: HomePhase = session?.phase ?? 'idle';
    const prev = prevPhaseRef.current;
    if (nextPhase === prev) return;

    if (prev === 'idle' && nextPhase !== 'idle' && displaySession) {
      const destination = document.getElementById('dg-focus');
      let source: HTMLElement | null = null;
      let standIn: HTMLElement | null = null;
      const pending = pendingInRef.current;
      if (pending) {
        standIn = document.createElement('div');
        standIn.id = 'dg-fly-source';
        standIn.style.position = 'fixed';
        standIn.style.left = `${pending.rect.left}px`;
        standIn.style.top = `${pending.rect.top}px`;
        standIn.style.width = `${pending.rect.width}px`;
        standIn.style.height = `${pending.rect.height}px`;
        standIn.style.visibility = 'hidden';
        standIn.style.pointerEvents = 'none';
        document.body.appendChild(standIn);
        source = standIn;
      } else {
        const row = findGoalRow(displaySession.goalId);
        source = row?.querySelector<HTMLElement>('.dg-text') ?? row;
      }
      if (destination && source) {
        start({
          mode: 'in',
          sourceEl: source,
          destinationEl: destination,
          snapshot: focusSnapshotFromEl(destination),
          metaHTML: focusMetaHTML(displaySession, pomodoro.settings),
          rest: false,
        });
      }
      standIn?.remove();
      pendingInRef.current = null;
      prevPhaseRef.current = nextPhase;
    } else if (prev !== 'idle' && nextPhase === 'idle') {
      const source = document.getElementById('dg-focus');
      const destination = exitSession ? findGoalRow(exitSession.goalId) : null;
      if (source && destination && exitSession) {
        start({
          mode: 'out',
          sourceEl: source,
          destinationEl: destination,
          snapshot: focusSnapshotFromEl(source),
          metaHTML: focusMetaHTML(exitSession, pomodoro.settings),
          rest: prev === 'shortBreak' || prev === 'longBreak',
          onDone: () => setExitSession(null),
        });
      } else {
        setExitSession(null);
      }
      prevPhaseRef.current = nextPhase;
    } else {
      // 活动相位之间原地更新，不飞行。
      prevPhaseRef.current = nextPhase;
    }
  }, [session, displaySession, exitSession, start, pomodoro.settings]);

  const handleToggle = (): void => {
    const action = pomodoro.timerAction;
    if (action === 'toggle') {
      if (pomodoro.session?.status === 'running') pomodoro.pause();
      else pomodoro.resume();
    } else if (action === 'continue') {
      // 暂停中的专注：继续本轮（原型 toggleSession 1001-1011）。
      pomodoro.resume();
    } else {
      pomodoro.startNextFocus();
    }
  };

  const goals = entriesForDate(store.entries, today);
  const count = goals.length;

  return (
    <section data-testid="home-daily-goal" aria-label="今日目标" className="rounded-xl border border-hairline bg-surface-card p-3">
      <div className="relative mb-2 flex items-center gap-2">
        <h2 className="shrink-0 text-sm font-semibold text-ink">今日目标</h2>
        <span data-testid="home-daily-goal-count" className="shrink-0 rounded-full bg-surface-raised px-1.5 py-0.5 text-[11px] text-ink-2">
          {count}
        </span>
        <a
          data-testid="home-daily-goal-review"
          href="/daily-goal/calendar"
          aria-label="目标日历"
          title="目标日历"
          className="ml-auto inline-flex size-11 items-center justify-center rounded-lg text-ink-2 hover:bg-surface-raised hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          onClick={(event) => {
            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            useNavStore.getState().setView('dailyGoalCalendar');
          }}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
            <rect x="3" y="5" width="18" height="16" rx="2" />
            <path d="M16 3v4M8 3v4M3 11h18M8 15h2M14 15h2" />
          </svg>
        </a>
        <button
          type="button"
          data-testid="pomodoro-settings-open"
          aria-label="番茄钟设置"
          title="番茄钟设置"
          aria-haspopup="dialog"
          aria-expanded={settingsOpen}
          onClick={() => setSettingsOpen((open) => !open)}
          className="flex size-7 shrink-0 items-center justify-center rounded text-ink-3 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
        >
          <SettingsIcon />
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
        {focusSession && (
          <PomodoroFocusBlock
            session={focusSession}
            remainingMs={focusSession.remainingMs}
            settings={pomodoro.settings}
            scope="home"
            onToggle={active ? handleToggle : () => undefined}
            onStop={active ? () => pomodoro.stop() : () => undefined}
            className={active ? undefined : 'is-fly-pending'}
          />
        )}
        <DailyGoalList
          entries={store.entries}
          viewDate={today}
          onAdd={(text) => add(text, today)}
          onToggle={(id) => toggle(id, today)}
          onEditText={setText}
          onRemove={remove}
          onReorder={reorder}
          pomodoroCounts={pomodoro.focusCounts}
          today={today}
          homeActionIcons
          homeCompact
          activePomodoroGoalId={pomodoro.session?.goalId ?? null}
          hasActivePomodoro={pomodoro.session !== null}
          onStartPomodoro={(goal) => {
            const row = findGoalRow(goal.id);
            const text =
              row?.querySelector<HTMLElement>('.dg-text') ??
              row?.querySelector<HTMLElement>(`[data-testid="daily-goal-text-${goal.id}"]`);
            if (row && text) pendingInRef.current = { goalId: goal.id, rect: readRect(text) };
            pomodoro.startFocus({ id: goal.id, text: goal.text, done: goal.done === true });
          }}
        />
      </div>
    </section>
  );
}
