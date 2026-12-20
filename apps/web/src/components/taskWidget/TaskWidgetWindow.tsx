/**
 * 任务浮窗（浮动任务列表）。
 *
 * 展开触发：只有「单击浮标」或「键盘激活浮标（Tab 聚焦 + Enter/Space）」才展开，
 * 指针掠过（pointerenter）只记录 inside 状态、不再展开，避免鼠标扫过时误弹面板。
 *
 * 收起路径（全部保留）：Esc、右上角收起按钮（卡 4e9b92ea）、点击某个任务、
 * 原生侧 agentboard:task-widget-hidden 事件、以及鼠标单击展开后离开浮窗 1500ms 的空闲收起。
 *
 * 拖拽：圆环左键移动 4 CSS px 或长按 350ms 进入原生窗口拖动。
 * 拖动后的 click 被吞掉不展开；短按仍是普通单击展开。
 * pointerup / pointercancel / lostpointercapture 清理待拖拽状态。
 *
 * 卡 de597d29：番茄钟活动时收起态切换为胶囊（设计 §9.3），展开态顶部加番茄条（§9.4）。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import type { Issue, Workspace, WorkspaceStatus } from '@agentboard/shared';
import { api } from '../../api/client';
import { listIssues } from '../../api/endpoints';
import { useWsEvents } from '../../api/useWsEvents';
import { entriesForDate, useLocalToday } from '../../lib/dailyGoal';
import { pillWidthFor, badgeText, pillRightText, pillTimerIconMode, pillTimerLabel } from '../../lib/pomodoro';
import { fallbackStatuses, statusesKey } from '../../lib/workspaceStatuses';
import { DailyGoalList } from '../dailyGoal/DailyGoalList';
import { useDailyGoals } from '../dailyGoal/useDailyGoals';
import { PomodoroFocusBlock } from '../pomodoro/PomodoroFocusBlock';
import { consumePomodoroNotice } from '../pomodoro/notifyPhase';
import { useHoldGesture } from '../pomodoro/useHoldGesture';
import { usePomodoro } from '../pomodoro/usePomodoro';
import './taskWidget.css';

const IDLE_MS = 1500;
const MOTION_MS = 180;
const MAX_HEIGHT = 700;
/** 卡 4e9b92ea：长按判定阈值——按住超过此时长进入窗口拖动，松手不展开。 */
const LONG_PRESS_MS = 350;
const DRAG_DISTANCE = 4;

const PILL_HEIGHT = 28;

interface WidgetGroup {
  workspace: Workspace;
  issues: Issue[];
}

interface TauriInternals {
  invoke<T = unknown>(command: string, args?: Record<string, unknown>): Promise<T>;
}

function invokeWidget(command: string, args: Record<string, unknown>): void {
  const internals = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
  if (!internals) return;
  void internals.invoke(command, args).catch((error: unknown) => {
    console.error(`任务浮窗命令 ${command} 失败`, error);
  });
}

export function TaskWidgetWindow() {
  useWsEvents();
  const today = useLocalToday();
  const dailyGoals = useDailyGoals(today);
  const goalCount = entriesForDate(dailyGoals.store.entries, today).length;
  const pomodoro = usePomodoro();
  // displaySession 的 remainingMs 由 hook 按 now 派生；直接读 session 会停在启动时写盘的旧值。
  const session = pomodoro.displaySession;
  const pomodoroActive = session !== null;
  const pillBadge = badgeText(session);
  const workspacesQuery = useQuery({
    queryKey: ['workspaces'],
    queryFn: () => api.get<Workspace[]>('/api/workspaces'),
    refetchInterval: 15_000,
    refetchIntervalInBackground: true,
  });
  const workspaces = workspacesQuery.data ?? [];
  const issueQueries = useQueries({
    queries: workspaces.map((workspace) => ({
      queryKey: ['issues', workspace.id] as const,
      queryFn: () => listIssues(workspace.id),
      staleTime: 15_000,
      refetchInterval: 15_000,
      refetchIntervalInBackground: true,
      refetchOnWindowFocus: 'always',
    })),
  });
  const statusQueries = useQueries({
    queries: workspaces.map((workspace) => ({
      queryKey: statusesKey(workspace.id),
      queryFn: () => api.get<WorkspaceStatus[]>(`/api/workspaces/${encodeURIComponent(workspace.id)}/statuses`),
      staleTime: 15_000,
      refetchInterval: 15_000,
      refetchIntervalInBackground: true,
      refetchOnWindowFocus: 'always',
    })),
  });
  const [expanded, setExpanded] = useState(false);
  const [inside, setInside] = useState(false);
  const [keyboard, setKeyboard] = useState(false);
  const [stripGoalId, setStripGoalId] = useState('');
  const focusPanel = useRef(false);
  const ring = useRef<HTMLButtonElement>(null);
  const pillOpen = useRef<HTMLButtonElement>(null);
  const pillRuler = useRef<HTMLDivElement>(null);
  const pillWidthRef = useRef<number | null>(null);
  const panel = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  // dragging 保留到 click，避免原生拖动结束后误展开。
  const dragging = useRef(false);
  const pressTimer = useRef<number | null>(null);
  const press = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  // 键盘短按在 keyup 已动作；环境补发的 detail=0 合成 click 只吞一次。
  const pillSuppressClick = useRef(false);

  const clearPress = (): void => {
    press.current = null;
    if (pressTimer.current !== null) {
      window.clearTimeout(pressTimer.current);
      pressTimer.current = null;
    }
  };

  const startWindowDrag = (): void => {
    clearPress();
    dragging.current = true;
    const internals = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
    if (!internals) return;
    void internals.invoke('plugin:window|start_dragging').catch((error: unknown) => {
      console.error('任务浮窗拖动失败', error);
    });
  };

  const onRingPointerDown = (event: React.PointerEvent<HTMLButtonElement>): void => {
    if (event.button !== 0 || expanded) return;
    clearPress();
    dragging.current = false;
    press.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    pressTimer.current = window.setTimeout(startWindowDrag, LONG_PRESS_MS);
  };

  const onRingPointerMove = (event: React.PointerEvent<HTMLButtonElement>): void => {
    const origin = press.current;
    if (origin === null || origin.pointerId !== event.pointerId) return;
    if (Math.hypot(event.clientX - origin.x, event.clientY - origin.y) < DRAG_DISTANCE) return;
    startWindowDrag();
  };

  const onRingPointerEnd = (event: React.PointerEvent<HTMLButtonElement>): void => {
    if (press.current?.pointerId !== event.pointerId) return;
    clearPress();
  };

  useEffect(() => clearPress, []);

  const measurePillWidth = (): number | null => {
    const ruler = pillRuler.current;
    if (!ruler) return null;
    const natural = ruler.getBoundingClientRect().width;
    if (!natural) return null;
    return pillWidthFor(natural);
  };

  const togglePomodoro = (): void => {
    if (session === null) return;
    const action = pomodoro.timerAction;
    if (action === 'toggle') {
      if (pomodoro.status === 'running') pomodoro.pause();
      else pomodoro.resume();
      return;
    }
    if (action === 'continue') {
      pomodoro.resume();
      return;
    }
    pomodoro.startNextFocus();
  };

  // 卡 84cf8452：胶囊统一走共享 useHoldGesture：1 秒长按直接停止、120ms 起显示按住反馈；
  // 指针与键盘 Space/Enter 共用同一 begin/finish，Esc / pointercancel / 卸载自动取消。
  const pillHold = useHoldGesture({
    holdMs: 1,
    shortPressMs: 0.12,
    onEvent: (event) => {
      if (event.type === 'begin' && event.source === 'pointer') pillSuppressClick.current = false;
      if (event.type === 'end' && !event.completed && event.source === 'key') pillSuppressClick.current = true;
    },
    onDone: () => pomodoro.stop(),
    onShortPress: () => togglePomodoro(),
  });

  const groups = useMemo<WidgetGroup[]>(() => workspaces.flatMap((workspace, index) => {
    const returnedStatuses = statusQueries[index]?.data;
    const statuses = returnedStatuses && returnedStatuses.length > 0
      ? returnedStatuses
      : fallbackStatuses(workspace.id);
    const startedNames = new Set(statuses.filter((status) => status.kind === 'started').map((status) => status.name));
    const issues = (issueQueries[index]?.data ?? []).filter(
      (issue) => startedNames.has(issue.status) && Boolean(issue.claimed_by?.trim()),
    );
    return issues.length > 0 ? [{ workspace, issues }] : [];
  }), [issueQueries, statusQueries, workspaces]);

  const count = groups.reduce((total, group) => total + group.issues.length, 0);
  const isLoading = workspacesQuery.isPending || issueQueries.some((query) => query.isPending)
    || statusQueries.some((query) => query.isPending);
  const hasError = workspacesQuery.isError || issueQueries.some((query) => query.isError)
    || statusQueries.some((query) => query.isError);
  const visibleGoals = entriesForDate(dailyGoals.store.entries, today).filter((entry) => !entry.done);
  const stripGoal = visibleGoals.find((entry) => entry.id === stripGoalId) ?? null;

  // 卡 de597d29：任务浮窗先推进相位时按 §11.1 发通知 / 跨窗 toast（otherWindow 面）。
  useEffect(() => {
    if (session === null || pomodoro.notice === null) return;
    void consumePomodoroNotice(pomodoro.notice, {
      settings: pomodoro.settings,
      sessionId: session.id,
      surface: 'otherWindow',
    });
  // 依赖收敛到 session.id：displaySession 每 tick 换引用，用对象做依赖会每秒重跑通知。
  }, [session?.id, pomodoro.notice, pomodoro.settings]);

  // 卡 de597d29：胶囊自然宽 → 原生窗口宽度（仅番茄钟模式且收起态）。
  useLayoutEffect(() => {
    if (!pomodoroActive || expanded) return;
    const width = measurePillWidth();
    if (width === null) return;
    pillWidthRef.current = width;
    invokeWidget('set_widget_compact', { compact: true, height: PILL_HEIGHT, pillWidth: width });
  // tabular-nums 下倒计时每秒变化不改变自然宽，故不依赖 countdown，避免每秒重复调原生命令。
  }, [pomodoroActive, expanded, session?.goalText, pomodoro.status, pillBadge]);

  useLayoutEffect(() => {
    if (!expanded || !content.current) return;
    const element = content.current;
    let lastHeight = 0;
    const resize = () => {
      const height = Math.min(MAX_HEIGHT, Math.max(1, Math.ceil(element.getBoundingClientRect().height)));
      if (height === lastHeight) return;
      lastHeight = height;
      invokeWidget('set_widget_compact', { compact: false, height });
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => observer.disconnect();
  }, [expanded]);

  useLayoutEffect(() => {
    if (expanded && focusPanel.current) {
      focusPanel.current = false;
      panel.current?.focus();
    }
  }, [expanded]);

  useEffect(() => {
    if (!expanded || inside || keyboard) return;
    const timer = window.setTimeout(() => setExpanded(false), IDLE_MS);
    return () => window.clearTimeout(timer);
  }, [expanded, inside, keyboard]);

  useEffect(() => {
    if (expanded) return;
    const resize = () => {
      if (!pomodoroActive) {
        invokeWidget('set_widget_compact', { compact: true });
        return;
      }
      const width = measurePillWidth();
      if (width !== null) pillWidthRef.current = width;
      invokeWidget('set_widget_compact', {
        compact: true,
        height: PILL_HEIGHT,
        pillWidth: pillWidthRef.current ?? pillWidthFor(0),
      });
    };
    const timer = window.setTimeout(resize, window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : MOTION_MS);
    return () => window.clearTimeout(timer);
  }, [expanded, pomodoroActive]);

  useEffect(() => {
    const reset = () => {
      setInside(false);
      setKeyboard(false);
      setExpanded(false);
      if (!pomodoroActive) {
        invokeWidget('set_widget_compact', { compact: true });
        return;
      }
      const width = measurePillWidth();
      if (width !== null) pillWidthRef.current = width;
      invokeWidget('set_widget_compact', {
        compact: true,
        height: PILL_HEIGHT,
        pillWidth: pillWidthRef.current ?? pillWidthFor(0),
      });
    };
    window.addEventListener('agentboard:task-widget-hidden', reset);
    return () => window.removeEventListener('agentboard:task-widget-hidden', reset);
  }, [pomodoroActive]);

  const openIssue = (issue: Issue): void => {
    invokeWidget('open_widget_issue', { workspaceId: issue.workspace_id, issueId: issue.id });
  };

  const onExpandClick = (event: React.MouseEvent<HTMLButtonElement>): void => {
    // 卡 4e9b92ea：长按拖动松手后的 click 吞掉，不展开。
    if (dragging.current) {
      dragging.current = false;
      return;
    }
    // 鼠标单击（detail > 0）只展开；键盘 Enter/Space 合成的 click（detail === 0）才进入键盘态。
    if (event.detail > 0) {
      setKeyboard(false);
      setExpanded(true);
      return;
    }
    focusPanel.current = true;
    setKeyboard(true);
    setExpanded(true);
  };

  return (
    <main
      aria-label="AgentBoard 任务浮窗"
      data-testid="task-widget"
      data-expanded={expanded}
      data-compact-mode={pomodoroActive ? 'pill' : 'ring'}
      className="task-widget relative h-full w-full overflow-hidden text-ink select-none"
      onPointerEnter={() => setInside(true)}
      onPointerLeave={() => setInside(false)}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !expanded) return;
        const restoreFocus = keyboard;
        setKeyboard(false);
        setExpanded(false);
        if (restoreFocus) window.requestAnimationFrame(() => (ring.current ?? pillOpen.current)?.focus());
      }}
    >
      <div className="task-widget-frame" aria-hidden="true" />
      <span id="task-widget-summary" data-testid="task-widget-summary" className="sr-only">
        {`${count} 项已领取的进行中任务`}
      </span>
      {session !== null ? (
        <div
          ref={(node) => { pillHold.nodeRef.current = node; }}
          className="task-widget-pill"
          data-testid="task-widget-pill"
          data-run={pomodoro.isRunning ? 'true' : 'false'}
          inert={expanded}
        >
          <span className="task-widget-pill-hold" data-testid="task-widget-pill-hold" aria-hidden="true" />
          <button
            ref={pillOpen}
            type="button"
            data-testid="task-widget-expand"
            aria-label="单击展开任务浮窗，按住拖动"
            aria-describedby="task-widget-summary"
            title="单击展开任务浮窗，按住拖动"
            className="task-widget-pill-open text-xs font-semibold tabular-nums focus-visible:outline-2 focus-visible:outline-offset-[-3px] focus-visible:outline-accent"
            onPointerDown={onRingPointerDown}
            onPointerMove={onRingPointerMove}
            onPointerUp={onRingPointerEnd}
            onPointerCancel={onRingPointerEnd}
            onLostPointerCapture={onRingPointerEnd}
            onClick={onExpandClick}
          >
            {count > 0 && (
              <span className="task-widget-pill-ring">
                <span
                  aria-hidden="true"
                  className="task-widget-ring-outline"
                  data-testid="task-widget-ring-outline"
                  data-complete={count === 0 ? 'true' : 'false'}
                />
                <span className="task-widget-pill-count" data-testid="task-widget-compact-count">{count}</span>
              </span>
            )}
            <span
              data-testid="task-widget-pill-goal"
              className="task-widget-pill-goal"
              title={session.goalText}
            >
              {session.goalText}
            </span>
          </button>
          <button
            id="pill-timer"
            type="button"
            data-testid="task-widget-pill-countdown"
            aria-label={pillTimerLabel(session)}
            title={pillTimerLabel(session)}
            className="task-widget-pill-timer"
            onPointerDown={pillHold.handlers.onPointerDown}
            onKeyDown={pillHold.handlers.onKeyDown}
            onClick={(event) => {
              // 指针短按已由 useHoldGesture 在 pointerup 结算；这里只接管无指针的激活（读屏 synthetic click）。
              if (event.detail !== 0) return;
              if (pillSuppressClick.current) {
                pillSuppressClick.current = false;
                return;
              }
              togglePomodoro();
            }}
          >
            <span className="task-widget-pill-time">{pillRightText(session)}</span>
            <span className="task-widget-pill-ticon task-widget-pill-act" aria-label={pillTimerIconMode(session) === 'pause' ? '暂停' : '开始专注'}>
              {pillTimerIconMode(session) === 'pause' ? (
                <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <rect x="6" y="5" width="4" height="14" rx="1" />
                  <rect x="14" y="5" width="4" height="14" rx="1" />
                </svg>
              ) : (
                <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M8 5l11 7-11 7z" />
                </svg>
              )}
            </span>
            <span className="task-widget-pill-ticon task-widget-pill-stopicon" aria-label="长按停止">
              <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <rect x="6" y="6" width="12" height="12" rx="2" />
              </svg>
            </span>
          </button>
          <span data-testid="task-widget-pill-badge" className="task-widget-pill-badge">{pillBadge}</span>
        </div>
      ) : (
        <button
          ref={ring}
          type="button"
          data-testid="task-widget-expand"
          inert={expanded}
          aria-label="单击展开任务浮窗，按住拖动"
          aria-describedby="task-widget-summary"
          title="单击展开任务浮窗，按住拖动"
          className="task-widget-ring text-xs font-semibold tabular-nums focus-visible:outline-2 focus-visible:outline-offset-[-3px] focus-visible:outline-accent"
          onPointerDown={onRingPointerDown}
          onPointerMove={onRingPointerMove}
          onPointerUp={onRingPointerEnd}
          onPointerCancel={onRingPointerEnd}
          onLostPointerCapture={onRingPointerEnd}
          onClick={onExpandClick}
        >
          <span
            aria-hidden="true"
            className="task-widget-ring-outline"
            data-testid="task-widget-ring-outline"
            data-complete={count === 0 ? 'true' : 'false'}
          />
          <span data-testid="task-widget-compact-count">{count}</span>
        </button>
      )}
      {session !== null && (
        <div
          ref={pillRuler}
          id="pill-ruler"
          aria-hidden="true"
          className="task-widget-pill task-widget-pill-ruler"
        >
          {count > 0 && <span className="task-widget-pill-ring" />}
          <span className="task-widget-pill-goal">{session.goalText}</span>
          <span className="task-widget-pill-timer">
            <span className="task-widget-pill-time">{pillRightText(session)}</span>
            <span className="task-widget-pill-ticon task-widget-pill-act" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="currentColor">
                <rect x="6" y="5" width="4" height="14" rx="1" />
                <rect x="14" y="5" width="4" height="14" rx="1" />
              </svg>
            </span>
            <span className="task-widget-pill-ticon task-widget-pill-stopicon" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="currentColor">
                <rect x="6" y="6" width="12" height="12" rx="2" />
              </svg>
            </span>
          </span>
          <span className="task-widget-pill-badge">{pillBadge}</span>
        </div>
      )}
      <section
        ref={panel}
        className="task-widget-panel"
        aria-label={`${count} 项已领取的进行中任务`}
        tabIndex={-1}
        inert={!expanded}
        onFocus={(event) => {
          if (event.target.matches(':focus-visible')) setKeyboard(true);
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setKeyboard(false);
        }}
      >
        <div ref={content} className="grid gap-3 p-3" data-testid="task-widget-content" data-active={session !== null ? 'true' : 'false'}>
          {session === null && (
            <section
              data-testid="pomodoro-strip"
              aria-label="番茄钟"
              className="task-widget-panel-section pomodoro-strip select-text"
            >
              <select
                data-testid="pomodoro-strip-goal"
                aria-label="选择专注目标"
                className="pomodoro-strip-select"
                value={stripGoal === null ? '' : stripGoal.id}
                onChange={(event) => setStripGoalId(event.target.value)}
              >
                <option value="">未选择</option>
                {visibleGoals.map((entry) => (
                  <option key={entry.id} value={entry.id}>{entry.text}</option>
                ))}
              </select>
              <button
                type="button"
                data-testid="pomodoro-strip-start"
                className="pomodoro-strip-button"
                disabled={stripGoal === null}
                onClick={() => {
                  if (stripGoal === null) return;
                  pomodoro.startFocus({ id: stripGoal.id, text: stripGoal.text, done: stripGoal.done });
                }}
              >
                开始专注
              </button>
            </section>
          )}
          <section
            data-testid="task-widget-daily-goal"
            aria-label="今日目标"
            className="task-widget-panel-section select-text rounded-xl border border-hairline bg-surface-card p-3"
          >
            <div className="dg-head">
              <h2 data-tauri-drag-region="deep" className="dg-head-title m-0 text-xs font-semibold text-ink">
                今日目标
                <span data-testid="task-widget-daily-goal-count" className="dg-count">{goalCount}</span>
              </h2>
              <button
                type="button"
                data-testid="task-widget-collapse"
                data-act="collapse"
                aria-label="收起为胶囊"
                title="收起为胶囊"
                className="task-widget-collapse dg-collapse"
                onClick={() => {
                  setKeyboard(false);
                  setExpanded(false);
                }}
              >
                <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M4 5h16" />
                  <path d="M4 12h10" />
                  <path d="M4 19h16" />
                  <path d="M17 9.5l3 2.5-3 2.5" />
                </svg>
              </button>
            </div>
            {session !== null && (
              <PomodoroFocusBlock
                session={session}
                remainingMs={pomodoro.remainingMs}
                settings={pomodoro.settings}
                scope="panel"
                onToggle={togglePomodoro}
                onStop={() => pomodoro.stop()}
              />
            )}
            <DailyGoalList
              entries={dailyGoals.store.entries}
              viewDate={today}
              onAdd={(text) => dailyGoals.add(text, today)}
              onToggle={(id) => dailyGoals.toggle(id, today)}
              onEditText={dailyGoals.setText}
              onRemove={dailyGoals.remove}
              onReorder={dailyGoals.reorder}
              pomodoroCounts={pomodoro.focusCounts}
              today={today}
              activePomodoroGoalId={session?.goalId ?? null}
              hasActivePomodoro={pomodoro.isActive}
              onStartPomodoro={(entry) => {
                if (entry.done) return;
                if (pomodoro.isActive && session?.goalId === entry.id) return;
                pomodoro.startFocus({ id: entry.id, text: entry.text, done: entry.done });
              }}
              homeActionIcons
              compact
            />
          </section>
          {isLoading && count === 0 && <p role="status" className="m-0 py-3 text-center text-ink-3">正在加载任务…</p>}
          {!isLoading && count === 0 && <p data-tauri-drag-region="deep" className="m-0 py-3 text-center text-[13px] text-ink-3">暂无已领取的进行中任务</p>}
          {groups.map(({ workspace, issues }) => (
            <section key={workspace.id} data-testid="task-widget-group" className="grid min-w-0 gap-2">
              <h2 data-tauri-drag-region="deep" className="m-0 select-none text-xs font-medium text-ink-2">{workspace.name}</h2>
              <div className="grid min-w-0 gap-1">
                {issues.map((issue) => (
                  <button
                    key={issue.id}
                    type="button"
                    data-testid={`task-widget-issue-${issue.id}`}
                    aria-label={`${issue.title}，负责人 ${issue.claimed_by}`}
                    className="flex min-h-11 w-full items-center justify-between gap-2.5 rounded-xl border border-hairline px-[9px] py-[7px] text-left text-ink hover:border-ink-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    style={{ backgroundColor: 'color-mix(in srgb, var(--ab-card) 58%, transparent)' }}
                    onClick={() => openIssue(issue)}
                  >
                    <span className="min-w-0 [overflow-wrap:anywhere] font-medium">{issue.title}</span>
                    <span className="max-w-[40%] truncate rounded-[2px] bg-surface-raised px-[5px] py-px text-xs text-ink-2">{issue.claimed_by}</span>
                  </button>
                ))}
              </div>
            </section>
          ))}
          {hasError && <p role="alert" className="m-0 text-xs text-ink-2">部分工作区任务暂时无法加载</p>}
        </div>
      </section>
    </main>
  );
}
