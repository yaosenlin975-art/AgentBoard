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
import { pillWidthFor, type PomodoroSession } from '../../lib/pomodoro';
import { fallbackStatuses, statusesKey } from '../../lib/workspaceStatuses';
import { DailyGoalList } from '../dailyGoal/DailyGoalList';
import { useDailyGoals } from '../dailyGoal/useDailyGoals';
import { consumePomodoroNotice } from '../pomodoro/notifyPhase';
import { usePomodoro } from '../pomodoro/usePomodoro';
import './taskWidget.css';

const IDLE_MS = 1500;
const MOTION_MS = 180;
const MAX_HEIGHT = 700;
/** 卡 4e9b92ea：长按判定阈值——按住超过此时长进入窗口拖动，松手不展开。 */
const LONG_PRESS_MS = 350;
const DRAG_DISTANCE = 4;

/** 卡 de597d29：胶囊倒计时手势（与首页圆环同一套规则，设计 §9.1 / §9.3）。 */
const CLICK_MAX_MS = 250;
const HOLD_VISIBLE_AFTER = 180;
const LONG_PRESS_STOP_MS = 3000;
const PILL_HEIGHT = 28;
const PILL_HOLD_TICK_MS = 20;
const PILL_HOLD_RAMP_MS = LONG_PRESS_STOP_MS - HOLD_VISIBLE_AFTER;
/** 键盘入口复用指针 begin/finish 状态机时使用的 pointerId 哨兵。 */
const KEY_POINTER_ID = -1;

/** 同一时刻只允许一个活动长按（模块级单活动控制）。 */
let activePillHold: symbol | null = null;

interface WidgetGroup {
  workspace: Workspace;
  issues: Issue[];
}

interface TauriInternals {
  invoke<T = unknown>(command: string, args?: Record<string, unknown>): Promise<T>;
}

interface PillPress {
  pointerId: number;
  token: symbol;
  startedAt: number;
  holding: boolean;
  holdTimer: number | null;
  stopTimer: number | null;
  holdInterval: number | null;
}

function invokeWidget(command: string, args: Record<string, unknown>): void {
  const internals = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
  if (!internals) return;
  void internals.invoke(command, args).catch((error: unknown) => {
    console.error(`任务浮窗命令 ${command} 失败`, error);
  });
}

function pillBadgeText(session: PomodoroSession | null): string {
  if (session === null) return '';
  if (session.status === 'awaiting') return '待开始';
  if (session.status === 'paused') return '暂停';
  if (session.phase === 'focus') return `第${session.round}轮`;
  return session.phase === 'shortBreak' ? '短休' : '长休';
}

export function TaskWidgetWindow() {
  useWsEvents();
  const today = useLocalToday();
  const dailyGoals = useDailyGoals(today);
  const goalCount = entriesForDate(dailyGoals.store.entries, today).length;
  const pomodoro = usePomodoro();
  const session = pomodoro.session;
  const pomodoroActive = session !== null;
  const pillBadge = pillBadgeText(session);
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
  const [pillHolding, setPillHolding] = useState(false);
  const pill = useRef<HTMLDivElement>(null);
  const focusPanel = useRef(false);
  const ring = useRef<HTMLButtonElement>(null);
  const pillOpen = useRef<HTMLButtonElement>(null);
  const pillRuler = useRef<HTMLDivElement>(null);
  const pillWidthRef = useRef<number | null>(null);
  const pillPress = useRef<PillPress | null>(null);
  // RW-2：键盘 keyup 后浏览器补发的 detail=0 合成 click 只吞一次，避免二次切换。
  const suppressClickRef = useRef(false);
  const panel = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  // dragging 保留到 click，避免原生拖动结束后误展开。
  const dragging = useRef(false);
  const pressTimer = useRef<number | null>(null);
  const press = useRef<{ pointerId: number; x: number; y: number } | null>(null);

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

  // 长按进度条每 20ms 变一次：直接写 CSS 变量，避免整窗 50Hz 重渲染。
  const setHoldProgress = (value: number): void => {
    pill.current?.style.setProperty('--hold', String(value));
  };

  const clearPillPress = (active: PillPress): void => {
    if (active.holdTimer !== null) window.clearTimeout(active.holdTimer);
    if (active.stopTimer !== null) window.clearTimeout(active.stopTimer);
    if (active.holdInterval !== null) window.clearInterval(active.holdInterval);
    if (activePillHold === active.token) activePillHold = null;
    if (pillPress.current === active) pillPress.current = null;
    setPillHolding(false);
    setHoldProgress(0);
  };

  // RW-2：指针与键盘共用同一 finish 结算；source 决定是否吞掉随后的合成 click。
  const finishPillPress = (source: 'pointer' | 'key', pointerId: number): void => {
    const active = pillPress.current;
    if (active === null) return;
    if (source === 'pointer' && active.pointerId !== pointerId) return;
    const elapsed = Date.now() - active.startedAt;
    const wasHolding = active.holding;
    clearPillPress(active);
    // 键盘 keyup 后浏览器会补 detail=0 合成 click，须吞掉以免二次切换。
    if (source === 'key') suppressClickRef.current = true;
    if (wasHolding || elapsed >= CLICK_MAX_MS) return;
    togglePomodoro();
  };

  // Esc / blur / pointercancel：只取消，不切换、不停止。
  const cancelPillHold = (): void => {
    const active = pillPress.current;
    if (active === null) return;
    clearPillPress(active);
  };

  const togglePomodoro = (): void => {
    if (pomodoro.status === 'running') pomodoro.pause();
    else if (pomodoro.status === 'paused') pomodoro.resume();
  };

  const startPillPress = (pointerId: number): void => {
    if (pillPress.current !== null || activePillHold !== null) return;
    if (pomodoro.status !== 'running' && pomodoro.status !== 'paused') return;
    suppressClickRef.current = false;
    const token = Symbol('pill-hold');
    activePillHold = token;
    const active: PillPress = {
      pointerId,
      token,
      startedAt: Date.now(),
      holding: false,
      holdTimer: null,
      stopTimer: null,
      holdInterval: null,
    };
    pillPress.current = active;
    active.holdTimer = window.setTimeout(() => {
      if (pillPress.current !== active) return;
      active.holding = true;
      setPillHolding(true);
      setHoldProgress(0);
      let elapsed = 0;
      active.holdInterval = window.setInterval(() => {
        if (pillPress.current !== active) return;
        elapsed += PILL_HOLD_TICK_MS;
        setHoldProgress(Math.min(1, elapsed / PILL_HOLD_RAMP_MS));
      }, PILL_HOLD_TICK_MS);
    }, HOLD_VISIBLE_AFTER);
    active.stopTimer = window.setTimeout(() => {
      if (pillPress.current !== active) return;
      // 长按满 3 秒直接停止：不弹确认、不涨番茄。
      clearPillPress(active);
      pomodoro.stop();
    }, LONG_PRESS_STOP_MS);
  };

  const onPillTimerPointerDown = (event: React.PointerEvent<HTMLButtonElement>): void => {
    if (event.button !== 0) return;
    startPillPress(event.pointerId);
    if (pillPress.current !== null) event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const onPillTimerPointerUp = (event: React.PointerEvent<HTMLButtonElement>): void => {
    if (event.button !== 0) return;
    finishPillPress('pointer', event.pointerId);
  };

  const onPillTimerCancel = (event: React.PointerEvent<HTMLButtonElement>): void => {
    if (pillPress.current?.pointerId !== event.pointerId) return;
    cancelPillHold();
  };

  useEffect(() => cancelPillHold, []);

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
  }, [session, pomodoro.notice, pomodoro.settings]);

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

  const onStripStop = (): void => {
    // 胶囊 / 首页圆环长按 3 秒不弹确认；展开态停止按钮保留二次确认（focus 相位才问）。
    if (pomodoro.phase === 'focus' && !window.confirm('结束本次专注？')) return;
    pomodoro.stop();
  };

  const pillIcon = pillHolding
    ? (
      <svg viewBox="0 0 24 24" className="size-3" fill="currentColor" aria-hidden="true">
        <rect x="6" y="6" width="12" height="12" rx="2" />
      </svg>
    )
    : pomodoro.isPaused
      ? (
        <svg viewBox="0 0 24 24" className="size-3" fill="currentColor" aria-hidden="true">
          <path d="M8 5l11 7-11 7z" />
        </svg>
      )
      : (
        <svg viewBox="0 0 24 24" className="size-3" fill="currentColor" aria-hidden="true">
          <rect x="6" y="5" width="4" height="14" rx="1" />
          <rect x="14" y="5" width="4" height="14" rx="1" />
        </svg>
      );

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
          ref={pill}
          className={`task-widget-pill${pillHolding ? ' is-holding' : ''}`}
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
            <span
              aria-hidden="true"
              className="task-widget-ring-outline"
              data-testid="task-widget-ring-outline"
              data-complete={count === 0 ? 'true' : 'false'}
            />
            <span data-testid="task-widget-compact-count">{count}</span>
            <span
              data-testid="task-widget-pill-goal"
              className="task-widget-pill-goal"
              title={session.goalText}
            >
              {session.goalText}
            </span>
          </button>
          {session.status === 'awaiting' ? (
            <span data-testid="task-widget-pill-countdown" className="task-widget-pill-time">
              休息结束
            </span>
          ) : (
            <button
              id="pill-timer"
              type="button"
              data-testid="task-widget-pill-countdown"
              aria-label="单击暂停或继续计时，长按 3 秒停止"
              className="task-widget-pill-timer"
              onPointerDown={onPillTimerPointerDown}
              onPointerUp={onPillTimerPointerUp}
              onPointerCancel={onPillTimerCancel}
              onLostPointerCapture={onPillTimerCancel}
              onKeyDown={(event) => {
                if (event.key === ' ' || event.key === 'Enter') {
                  if (event.repeat) return;
                  event.preventDefault();
                  startPillPress(KEY_POINTER_ID);
                  return;
                }
                if (event.key === 'Escape') cancelPillHold();
              }}
              onKeyUp={(event) => {
                if (event.key !== ' ' && event.key !== 'Enter') return;
                event.preventDefault();
                finishPillPress('key', KEY_POINTER_ID);
              }}
              onBlur={() => cancelPillHold()}
              onClick={(event) => {
                // 鼠标 click（detail > 0）已在 pointerup 处理；键盘 keyup 的合成 click 由 suppressClickRef 吞掉。
                if (event.detail !== 0) return;
                if (suppressClickRef.current) {
                  suppressClickRef.current = false;
                  return;
                }
                togglePomodoro();
              }}
            >
              <span className="task-widget-pill-time">{pomodoro.countdown}</span>
              <span className="task-widget-pill-icon" aria-hidden="true">{pillIcon}</span>
            </button>
          )}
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
          <span className="task-widget-pill-ring" />
          <span className="task-widget-pill-goal">{session.goalText}</span>
          {/* 尺子要与真实胶囊同宽：倒计时按钮有 min-width，awaiting 时退化成纯文本。 */}
          {session.status === 'awaiting' ? (
            <span className="task-widget-pill-time">休息结束</span>
          ) : (
            <span className="task-widget-pill-timer">
              <span className="task-widget-pill-time">{pomodoro.countdown}</span>
            </span>
          )}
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
        {/* 卡 4e9b92ea：右上角收起按钮——恢复圆环+数字收起态（与 Esc 同路径）。
            挂在 panel 而非 content：absolute 不占布局，不影响内容测高。 */}
        <button
          type="button"
          data-testid="task-widget-collapse"
          aria-label="收起任务浮窗"
          title="收起任务浮窗"
          className="absolute right-1.5 top-1.5 z-10 flex size-6 items-center justify-center rounded-full text-ink-3 hover:bg-black/10 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent dark:hover:bg-white/10"
          onClick={() => {
            setKeyboard(false);
            setExpanded(false);
          }}
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
        <div ref={content} className="grid gap-3 p-3" data-testid="task-widget-content">
          <section
            data-testid="pomodoro-strip"
            aria-label="番茄钟"
            className="pomodoro-strip select-text"
          >
            {session !== null ? (
              <>
                <span data-testid="pomodoro-strip-goal" className="pomodoro-strip-goal" title={session.goalText}>
                  {session.goalText}
                </span>
                <span className="pomodoro-strip-time">{pomodoro.countdown}</span>
                <span className="pomodoro-strip-round">{pillBadge}</span>
                {session.status !== 'awaiting' && (
                  <button
                    type="button"
                    data-testid="pomodoro-strip-pause"
                    className="pomodoro-strip-button"
                    onClick={togglePomodoro}
                  >
                    {pomodoro.isPaused ? '继续' : '暂停'}
                  </button>
                )}
                {session.status === 'awaiting' && (
                  <button
                    type="button"
                    data-testid="pomodoro-strip-next-round"
                    className="pomodoro-strip-button"
                    onClick={() => {
                      // 卡 fff48676：休息结束直接在浮窗续跑下一轮，不用回首页。
                      pomodoro.startNextFocus();
                    }}
                  >
                    {session.phase === 'longBreak'
                      ? '开始第 1 轮专注'
                      : `开始第 ${Math.min(session.round + 1, pomodoro.settings.roundsPerLongBreak)} 轮专注`}
                  </button>
                )}
                <button
                  type="button"
                  data-testid="pomodoro-strip-stop"
                  className="pomodoro-strip-button"
                  onClick={onStripStop}
                >
                  停止
                </button>
              </>
            ) : (
              <>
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
              </>
            )}
          </section>
          <section
            data-testid="task-widget-daily-goal"
            aria-label="今日目标"
            className="select-text rounded-xl border border-hairline bg-surface-card p-3"
          >
            <header className="mb-2 flex items-center gap-2">
              <h2 data-tauri-drag-region="deep" className="m-0 shrink-0 text-xs font-semibold text-ink">今日目标</h2>
              <span
                data-testid="task-widget-daily-goal-count"
                className="shrink-0 rounded-full bg-surface-raised px-1.5 py-0.5 text-[11px] text-ink-2"
              >
                {goalCount}
              </span>
            </header>
            <DailyGoalList
              entries={dailyGoals.store.entries}
              viewDate={today}
              onAdd={(text) => dailyGoals.add(text, today)}
              onToggle={(id) => dailyGoals.toggle(id, today)}
              onEditText={dailyGoals.setText}
              onRemove={dailyGoals.remove}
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
