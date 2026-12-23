/**
 * 共享今日目标面板（首页与浮窗宿主共用的唯一今日目标卡 DOM）。
 * 纯 props 契约：日期、条目、CRUD/排序回调、番茄会话与设置、专注/设置/日历动作全部由宿主传入；
 * 面板内不读路由、navStore 或 Tauri 全局。专注飞行动画只在本 WebView 内用本窗口 DOM 坐标执行。
 */
import { useLayoutEffect, useRef, useState } from 'react';
import { entriesForDate, type DailyGoalEntry } from '../../lib/dailyGoal';
import {
  focusMetaHTML,
  focusSnapshotFromEl,
  type PomodoroPhase,
  type PomodoroSession,
  type PomodoroSettings,
} from '../../lib/pomodoro';
import { DailyGoalList } from './DailyGoalList';
import { PomodoroFocusBlock } from '../pomodoro/PomodoroFocusBlock';
import { PomodoroSettingsPopover } from '../pomodoro/PomodoroSettingsPopover';
import { useFocusFlight } from '../pomodoro/useFocusFlight';

export type TodayGoalPanelScope = 'home' | 'panel';

export interface TodayGoalPanelProps {
  /** home 输出首页卡 testid；panel 供浮窗宿主复用同一结构而不与首页 testid 撞名。 */
  scope?: TodayGoalPanelScope;
  /** 查看日期：列表过滤与计数口径。 */
  viewDate: string;
  /** 本机当日：番茄计数日期与选中日过滤。 */
  today: string;
  entries: readonly DailyGoalEntry[];
  onAdd: (text: string) => void;
  onToggle: (id: string) => void;
  onEditText: (id: string, text: string) => void;
  onRemove: (id: string) => void;
  /** 只传当前列表可见 ID；不传则不渲染排序握柄。 */
  onReorder?: (orderedVisibleIds: readonly string[]) => void;
  /** 番茄计数：goalId -> 日期 -> 完成数；不传则不渲染番茄列。 */
  pomodoroCounts?: Record<string, Record<string, number>>;
  /** 原始会话；null 即 idle。 */
  session: PomodoroSession | null;
  /** 宿主 hook 已按 now 派生的会话；休息相位显示已过时间。 */
  displaySession: PomodoroSession | null;
  remainingMs: number;
  settings: PomodoroSettings;
  /** 活动会话目标行：从可见列表排除（DailyGoalList §4）。 */
  activePomodoroGoalId?: string | null;
  hasActivePomodoro?: boolean;
  /** 目标行专注启动：面板先在本窗口捕获 .dg-text rect，再交给宿主起会话。 */
  onStartFocus: (entry: DailyGoalEntry) => void;
  /** 圆环单击：暂停 / 继续 / 开始下一轮，动作由宿主按 timerAction 决定。 */
  onToggleFocus: () => void;
  /** 圆环长按 1 秒直接停止。 */
  onStopFocus: () => void;
  /** 日历入口：面板只 preventDefault 并回调，导航语义归宿主。 */
  onOpenCalendar: () => void;
  onUpdateSettings: (patch: Partial<PomodoroSettings>) => void;
  onResetSettings: () => void;
}

type PanelPhase = PomodoroPhase | 'idle';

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

export function TodayGoalPanel({
  scope = 'home',
  viewDate,
  today,
  entries,
  onAdd,
  onToggle,
  onEditText,
  onRemove,
  onReorder,
  pomodoroCounts,
  session,
  displaySession,
  remainingMs,
  settings,
  activePomodoroGoalId = null,
  hasActivePomodoro = false,
  onStartFocus,
  onToggleFocus,
  onStopFocus,
  onOpenCalendar,
  onUpdateSettings,
  onResetSettings,
}: TodayGoalPanelProps) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** 活动→idle 时保留的旧会话：让退场飞行有仍挂载、可量 rect 的 #dg-focus 节点。 */
  const [exitSession, setExitSession] = useState<PomodoroSession | null>(null);
  const prevPhaseRef = useRef<PanelPhase>('idle');
  const lastActiveRef = useRef<PomodoroSession | null>(null);
  /** 点击目标行专注按钮时捕获的 .dg-text rect：活动会话会过滤掉该行，入场飞行用占位元素补 source。 */
  const pendingInRef = useRef<PendingInFlight | null>(null);
  const { start } = useFocusFlight();

  const active = session !== null;

  if (active && displaySession) lastActiveRef.current = displaySession;

  // 与列表过滤同一次提交：旧 #dg-focus 会被卸载，先保留旧会话供退场飞行取 rect。
  if (!active && prevPhaseRef.current !== 'idle' && exitSession === null && lastActiveRef.current) {
    setExitSession(lastActiveRef.current);
  }

  const focusSession = active ? displaySession : exitSession;

  useLayoutEffect(() => {
    const nextPhase: PanelPhase = session?.phase ?? 'idle';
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
          metaHTML: focusMetaHTML(displaySession, settings),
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
          metaHTML: focusMetaHTML(exitSession, settings),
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
  }, [session, displaySession, exitSession, start, settings]);

  const count = entriesForDate(entries, viewDate, today).length;

  const startFocusFromGoal = (goal: DailyGoalEntry): void => {
    const row = findGoalRow(goal.id);
    const text =
      row?.querySelector<HTMLElement>('.dg-text') ??
      row?.querySelector<HTMLElement>(`[data-testid="daily-goal-text-${goal.id}"]`);
    if (row && text) pendingInRef.current = { goalId: goal.id, rect: readRect(text) };
    onStartFocus(goal);
  };

  return (
    <section
      data-testid={scope === 'home' ? 'home-daily-goal' : 'today-goal-panel'}
      aria-label="今日目标"
      className="rounded-xl border border-hairline bg-surface-card p-3"
    >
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
            onOpenCalendar();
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
          settings={settings}
          onClose={() => setSettingsOpen(false)}
          onUpdate={onUpdateSettings}
          onReset={onResetSettings}
        />
      </div>
      {focusSession && (
        <PomodoroFocusBlock
          session={focusSession}
          remainingMs={focusSession.remainingMs}
          settings={settings}
          scope={scope}
          onToggle={active ? onToggleFocus : () => undefined}
          onStop={active ? onStopFocus : () => undefined}
          className={active ? undefined : 'is-fly-pending'}
        />
      )}
      <DailyGoalList
        entries={entries}
        viewDate={viewDate}
        onAdd={onAdd}
        onToggle={onToggle}
        onEditText={onEditText}
        onRemove={onRemove}
        onReorder={onReorder}
        pomodoroCounts={pomodoroCounts}
        today={today}
        activePomodoroGoalId={activePomodoroGoalId}
        hasActivePomodoro={hasActivePomodoro}
        onStartPomodoro={startFocusFromGoal}
        homeActionIcons
        compact
      />
    </section>
  );
}
