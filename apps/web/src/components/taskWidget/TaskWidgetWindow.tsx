import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import type { Issue, Workspace, WorkspaceStatus } from '@agentboard/shared';
import { api } from '../../api/client';
import { listIssues } from '../../api/endpoints';
import { useWsEvents } from '../../api/useWsEvents';
import { fallbackStatuses, statusesKey } from '../../lib/workspaceStatuses';

const MODE_KEY = 'agentboard.task-widget.mode';

interface WidgetGroup {
  workspace: Workspace;
  issues: Issue[];
}

interface TauriInternals {
  invoke<T = unknown>(command: string, args?: Record<string, unknown>): Promise<T>;
}

function readCompactMode(): boolean {
  const nativeMode = (window as Window & { __AB_TASK_WIDGET_COMPACT__?: boolean }).__AB_TASK_WIDGET_COMPACT__;
  if (typeof nativeMode === 'boolean') return nativeMode;
  try {
    return localStorage.getItem(MODE_KEY) === 'compact';
  } catch {
    return false;
  }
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
    })),
  });
  const statusQueries = useQueries({
    queries: workspaces.map((workspace) => ({
      queryKey: statusesKey(workspace.id),
      queryFn: () => api.get<WorkspaceStatus[]>(`/api/workspaces/${encodeURIComponent(workspace.id)}/statuses`),
    })),
  });
  const [isCompact, setIsCompact] = useState(readCompactMode);
  const compactButton = useRef<HTMLButtonElement>(null);
  const minimizeButton = useRef<HTMLButtonElement>(null);
  const mounted = useRef(false);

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

  useEffect(() => {
    try {
      localStorage.setItem(MODE_KEY, isCompact ? 'compact' : 'expanded');
    } catch {
      // Storage can be disabled; current window mode still works.
    }
    invokeWidget('set_widget_compact', { compact: isCompact });
    if (mounted.current) (isCompact ? compactButton : minimizeButton).current?.focus();
    mounted.current = true;
  }, [isCompact]);

  const openIssue = (issue: Issue): void => {
    invokeWidget('open_widget_issue', { workspaceId: issue.workspace_id, issueId: issue.id });
  };

  const windowStyle = isCompact
    ? { backgroundColor: 'var(--ab-card)' }
    : {
      width: '100%',
      height: '100%',
      backgroundColor: 'color-mix(in srgb, var(--ab-page) 78%, transparent)',
      backdropFilter: 'blur(12px)',
    };

  return (
    <main
      aria-label="AgentBoard 任务浮窗"
      data-testid="task-widget"
      className={`${isCompact ? 'h-full w-full' : 'flex h-full w-full flex-col'} overflow-hidden rounded-[6px] border border-hairline text-ink shadow-xl`}
      style={windowStyle}
    >
      {isCompact ? (
        <button
          ref={compactButton}
          type="button"
          data-testid="task-widget-expand"
          aria-label={`${count} 项已领取的进行中任务，展开浮窗`}
          className="flex h-full w-full min-h-[42px] items-center gap-[10px] rounded-[5px] px-[11px] text-ink hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-offset-[-3px] focus-visible:outline-accent"
          onClick={() => setIsCompact(false)}
        >
          <span aria-hidden="true" className="grid h-4 w-4 place-items-center rounded-[3px] bg-accent text-[9px] font-bold text-accent-ink">A</span>
          <span data-testid="task-widget-compact-count" className="min-w-[1.5ch] text-center text-lg font-semibold tabular-nums">{count}</span>
          <span aria-hidden="true" className="mb-[3px] mr-[2px] h-[7px] w-[7px] rotate-45 border-b border-r border-ink-2" />
        </button>
      ) : (
        <>
          <header
            data-tauri-drag-region="deep"
            className="flex h-8 flex-none select-none items-center rounded-t-[5px] border-b border-hairline pl-3"
            style={{ backgroundColor: 'color-mix(in srgb, var(--ab-card) 28%, transparent)' }}
          >
            <div data-tauri-drag-region="deep" className="flex items-center gap-[6px] text-[11.5px] font-medium tracking-wide text-ink-2">
              <span aria-hidden="true" className="grid h-4 w-4 place-items-center rounded-[3px] bg-accent text-[9px] font-bold text-accent-ink">A</span>
              <span>AgentBoard</span>
            </div>
            <button
              ref={minimizeButton}
              type="button"
              data-testid="task-widget-minimize"
              aria-label="缩小浮窗"
              title="缩小浮窗"
              className="ml-auto grid h-full w-11 place-items-center text-ink-2 hover:bg-surface-raised hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
              onClick={() => setIsCompact(true)}
            >
              <span aria-hidden="true" className="h-px w-2 bg-current" />
            </button>
          </header>
          <section className="flex min-h-0 flex-1 flex-col p-3">
            <div className="mb-[10px] flex flex-none items-center justify-between gap-2">
              <h1 className="m-0 text-sm font-semibold leading-[1.5]">已领取的进行中任务</h1>
              <span data-testid="task-widget-count" className="text-xs tabular-nums text-ink-3">{count} 项</span>
            </div>
            {isLoading && count === 0 && <p role="status" className="m-0 py-6 text-center text-ink-3">正在加载任务…</p>}
            {!isLoading && groups.length === 0 && <p className="m-0 flex flex-1 items-center justify-center px-2.5 text-center text-[13px] text-ink-3">暂无已领取的进行中任务</p>}
            {groups.length > 0 && (
              <div className="min-h-0 flex-1 overflow-auto p-0.5">
                {groups.map(({ workspace, issues }) => (
                  <section key={workspace.id} data-testid="task-widget-group" className="grid gap-2.5">
                    <h2 className="m-0 mb-1 text-xs font-medium text-ink-2">{workspace.name}</h2>
                    <div className="grid gap-1">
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
                          <span className="[overflow-wrap:anywhere] font-medium">{issue.title}</span>
                          <span className="shrink-0 rounded-[2px] bg-surface-raised px-[5px] py-px text-xs text-ink-2">{issue.claimed_by}</span>
                        </button>
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            )}
            {hasError && <p role="alert" className="mt-2 text-xs text-ink-2">部分工作区任务暂时无法加载</p>}
          </section>
        </>
      )}
    </main>
  );
}
