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
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import type { Issue, Workspace, WorkspaceStatus } from '@agentboard/shared';
import { api } from '../../api/client';
import { listIssues } from '../../api/endpoints';
import { useWsEvents } from '../../api/useWsEvents';
import { entriesForDate, useLocalToday } from '../../lib/dailyGoal';
import { fallbackStatuses, statusesKey } from '../../lib/workspaceStatuses';
import { DailyGoalList } from '../dailyGoal/DailyGoalList';
import { useDailyGoals } from '../dailyGoal/useDailyGoals';
import './taskWidget.css';

const IDLE_MS = 1500;
const MOTION_MS = 180;
const MAX_HEIGHT = 700;
/** 卡 4e9b92ea：长按判定阈值——按住超过此时长进入窗口拖动，松手不展开。 */
const LONG_PRESS_MS = 350;
const DRAG_DISTANCE = 4;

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
  const focusPanel = useRef(false);
  const ring = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  // dragging 保留到 click，避免原生拖动结束后误展开。
  const pressTimer = useRef<number | null>(null);
  const press = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const dragging = useRef(false);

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
    const resize = () => invokeWidget('set_widget_compact', { compact: true });
    const timer = window.setTimeout(resize, window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : MOTION_MS);
    return () => window.clearTimeout(timer);
  }, [expanded]);

  useEffect(() => {
    const reset = () => {
      setInside(false);
      setKeyboard(false);
      setExpanded(false);
      invokeWidget('set_widget_compact', { compact: true });
    };
    window.addEventListener('agentboard:task-widget-hidden', reset);
    return () => window.removeEventListener('agentboard:task-widget-hidden', reset);
  }, []);

  const openIssue = (issue: Issue): void => {
    invokeWidget('open_widget_issue', { workspaceId: issue.workspace_id, issueId: issue.id });
  };

  return (
    <main
      aria-label="AgentBoard 任务浮窗"
      data-testid="task-widget"
      data-expanded={expanded}
      className="task-widget relative h-full w-full overflow-hidden text-ink select-none"
      onPointerEnter={() => setInside(true)}
      onPointerLeave={() => setInside(false)}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !expanded) return;
        const restoreFocus = keyboard;
        setKeyboard(false);
        setExpanded(false);
        if (restoreFocus) window.requestAnimationFrame(() => ring.current?.focus());
      }}
    >
      <div className="task-widget-frame" aria-hidden="true" />
      <span id="task-widget-summary" data-testid="task-widget-summary" className="sr-only">
        {`${count} 项已领取的进行中任务`}
      </span>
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
        onClick={(event) => {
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
        }}
      >
        <span
          aria-hidden="true"
          className="task-widget-ring-outline"
          data-testid="task-widget-ring-outline"
          data-complete={count === 0 ? 'true' : 'false'}
        />
        <span data-testid="task-widget-compact-count">{count}</span>
      </button>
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
