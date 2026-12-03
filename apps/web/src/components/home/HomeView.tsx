/**
 * HOME-01（卡 389129d5）：跨工作区总览——活跃工作区状态圆环 + 系统进度展开。
 * 统计口径以 `/api/systems/summary` 为唯一事实源：叶子卡计数、废弃单列、状态名含自定义状态。
 */
import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Workspace, WorkspaceSystemProgress, WorkspaceSystemSummary } from '@agentboard/shared';
import { api } from '../../api/client';
import { useAppStore } from '../../state/appStore';
import { useNavStore } from '../../state/navStore';
import { writeStatusFilter } from '../../lib/displayOptions';
import { EmptyState } from '../ui/EmptyState';
import { ErrorState } from '../ui/ErrorState';
import { Skeleton } from '../ui/Skeleton';
import { HomeSystemPanel } from './HomeSystemPanel';
import { HomeFocusSections } from './HomeFocusSections';

const RADIUS = 42;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
const STATUS_ORDER = ['待规划', '进行中', '待验收', '已关闭'];
const PALETTE = ['#3b82f6', '#f59e0b', '#10b981', '#8b5cf6', '#ef4444', '#06b6d4', '#84cc16', '#f97316'];

interface RingSegment {
  status: string;
  count: number;
  color: string;
  dashArray: string;
  dashOffset: number;
}

function statusColor(status: string): string {
  let hash = 0;
  for (const char of status) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return PALETTE[STATUS_ORDER.includes(status) ? STATUS_ORDER.indexOf(status) : hash % PALETTE.length] ?? PALETTE[0]!;
}

function ringSegments(summary: WorkspaceSystemSummary): RingSegment[] {
  if (summary.total <= 0) return [];
  const entries = Object.entries(summary.counts)
    .filter(([, count]) => count > 0)
    .sort(([a], [b]) => {
      const ai = STATUS_ORDER.indexOf(a);
      const bi = STATUS_ORDER.indexOf(b);
      return (ai < 0 ? STATUS_ORDER.length : ai) - (bi < 0 ? STATUS_ORDER.length : bi) || a.localeCompare(b);
    });
  let used = 0;
  return entries.map(([status, count]) => {
    const length = (count / summary.total) * CIRCUMFERENCE;
    const segment = {
      status,
      count,
      color: statusColor(status),
      dashArray: `${length} ${CIRCUMFERENCE - length}`,
      dashOffset: -used,
    };
    used += length;
    return segment;
  });
}

function systemRows(summary: WorkspaceSystemSummary): WorkspaceSystemProgress[] {
  const rows = [...summary.systems].sort((a, b) => a.sort_order - b.sort_order);
  if (summary.unassigned.total > 0 || summary.unassigned.deprecated > 0) rows.push(summary.unassigned);
  return rows;
}

interface CardProps {
  workspace: Workspace;
  summary: WorkspaceSystemSummary | undefined;
  active: boolean;
  expanded: boolean;
  onActivate: () => void;
  onToggleSystems: () => void;
  onOpenStatus: (status: string) => void;
}

function WorkspaceCard({ workspace, summary, active, expanded, onActivate, onToggleSystems, onOpenStatus }: CardProps) {
  const segments = summary === undefined ? [] : ringSegments(summary);
  const currentName = summary?.current_system_id == null
    ? '未设置当前系统'
    : (summary.systems.find((item) => item.system_id === summary.current_system_id)?.name ?? '未设置当前系统');

  return (
    <article
      data-testid={`home-workspace-card-${workspace.id}`}
      data-active={active ? 'true' : 'false'}
      className={`rounded-xl border p-3 ${active ? 'border-accent bg-surface-card' : 'border-hairline bg-surface-card'}`}
    >
      <button
        type="button"
        data-testid={`home-workspace-activate-${workspace.id}`}
        aria-pressed={active}
        onClick={onActivate}
        className="text-left text-sm font-medium text-ink hover:text-accent focus-visible:outline-2 focus-visible:outline-accent"
      >
        {workspace.name}
      </button>
      {active && (
        <p
          data-testid="home-current-system"
          data-system-id={summary?.current_system_id ?? ''}
          className="mt-1 text-xs text-ink-2"
        >
          当前系统：{currentName}
        </p>
      )}
      {summary === undefined || summary.total === 0 ? (
        <p data-testid={`home-empty-${workspace.id}`} className="mt-3 text-xs text-ink-2">
          {summary?.deprecated === 0 || summary === undefined
            ? '暂无任务'
            : `无有效任务 · 已废弃 ${summary.deprecated}`}
        </p>
      ) : (
        <div className="mt-3 flex items-center gap-3">
          <svg
            data-testid={`home-ring-${workspace.id}`}
            viewBox="0 0 100 100"
            className="size-24 shrink-0 -rotate-90"
            aria-label={`${workspace.name} 任务状态分布`}
          >
            <circle cx="50" cy="50" r={RADIUS} fill="none" stroke="currentColor" strokeWidth="12" className="text-hairline" opacity="0.35" />
            {segments.map((segment) => (
              <circle
                key={segment.status}
                data-testid={`home-ring-segment-${workspace.id}-${segment.status}`}
                data-status={segment.status}
                data-count={segment.count}
                cx="50"
                cy="50"
                r={RADIUS}
                fill="none"
                stroke={segment.color}
                strokeWidth="12"
                strokeDasharray={segment.dashArray}
                strokeDashoffset={segment.dashOffset}
                role="button"
                tabIndex={0}
                aria-label={`${segment.status} ${segment.count} 条，打开看板筛选`}
                className="cursor-pointer focus:outline-accent"
                onClick={() => onOpenStatus(segment.status)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onOpenStatus(segment.status);
                  }
                }}
              />
            ))}
            <text
              data-testid={`home-ring-center-${workspace.id}`}
              x="50"
              y="50"
              textAnchor="middle"
              dominantBaseline="middle"
              className="pointer-events-none fill-current text-[13px] font-medium text-ink"
              transform="rotate(90 50 50)"
            >
              {summary.closed} / {summary.total}
            </text>
          </svg>
          <ul data-testid={`home-legend-${workspace.id}`} className="min-w-0 flex-1 space-y-0.5 text-xs text-ink-2">
            {segments.map((segment) => (
              <li key={segment.status} data-testid={`home-status-${workspace.id}-${segment.status}`} className="flex items-center gap-1.5">
                <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ backgroundColor: segment.color }} />
                <span className="truncate">{segment.status}</span>
                <span className="ml-auto">{segment.count}</span>
              </li>
            ))}
            {summary.deprecated > 0 && (
              <li data-testid={`home-deprecated-${workspace.id}`} className="text-ink-3">已废弃 {summary.deprecated}</li>
            )}
          </ul>
        </div>
      )}
      <button
        type="button"
        data-testid={`home-systems-toggle-${workspace.id}`}
        aria-expanded={expanded}
        onClick={onToggleSystems}
        className="mt-3 text-xs text-ink-2 hover:text-accent focus-visible:outline-2 focus-visible:outline-accent"
      >
        {expanded ? '收起系统' : '展开系统'}
      </button>
      {expanded && summary !== undefined && (
        <ul data-testid={`home-systems-${workspace.id}`} className="mt-2 space-y-1 border-t border-hairline pt-2 text-xs">
          {systemRows(summary).map((item) => {
            const key = item.system_id ?? 'unassigned';
            return (
              <li
                key={key}
                data-testid={`home-system-${workspace.id}-${key}`}
                data-total={item.total}
                data-closed={item.closed}
                data-deprecated={item.deprecated}
                className="flex items-center justify-between gap-2 text-ink-2"
              >
                <span className="truncate">{item.name}</span>
                <span className="shrink-0">
                  {item.closed} / {item.total}
                  {item.deprecated > 0 ? ` · 废弃 ${item.deprecated}` : ''}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {active && summary !== undefined && (
        <HomeSystemPanel
          workspaceId={workspace.id}
          summary={summary}
          canManage={workspace.can_manage === true}
          onOpenIssue={(issueId) => {
            useAppStore.getState().selectWorkspace(workspace.id);
            useNavStore.getState().focusIssue(issueId);
          }}
        />
      )}
    </article>
  );
}

export function HomeView() {
  const [activeId, setActiveId] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set<string>());

  const workspacesQuery = useQuery({
    queryKey: ['home', 'workspaces'],
    queryFn: () => api.get<Workspace[]>('/api/workspaces'),
  });
  const workspaces = useMemo(
    () => (workspacesQuery.data ?? [])
      .filter((item) => item.archived_at == null)
      .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0)),
    [workspacesQuery.data],
  );
  const idsKey = workspaces.map((item) => item.id).join(',');
  const summariesQuery = useQuery({
    queryKey: ['home', 'system-summaries', idsKey],
    queryFn: () => api.get<{ items: WorkspaceSystemSummary[] }>(
      `/api/systems/summary?workspace_ids=${encodeURIComponent(idsKey)}`,
    ),
    enabled: idsKey !== '',
  });

  useEffect(() => {
    if (workspaces.length === 0) {
      if (activeId !== null) setActiveId(null);
      return;
    }
    if (workspaces.some((item) => item.id === activeId)) return;
    const currentId = useAppStore.getState().workspaceId;
    setActiveId(workspaces.find((item) => item.id === currentId)?.id ?? workspaces[0]!.id);
  }, [workspaces, activeId]);

  const summaries = useMemo(
    () => new Map((summariesQuery.data?.items ?? []).map((item) => [item.workspace_id, item])),
    [summariesQuery.data],
  );

  if (workspacesQuery.isPending || (idsKey !== '' && summariesQuery.isPending)) {
    return <Skeleton testId="home-loading" rows={3} className="m-4" />;
  }
  if (workspacesQuery.isError || summariesQuery.isError) {
    const retry = (): void => {
      void workspacesQuery.refetch();
      void summariesQuery.refetch();
    };
    return (
      <div className="m-4 space-y-3">
        <ErrorState testId="home-error" prefix="加载首页总览" error={workspacesQuery.error ?? summariesQuery.error} />
        <button
          type="button"
          data-testid="home-retry"
          onClick={retry}
          className="rounded border border-hairline px-3 py-1.5 text-sm text-ink hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-accent"
        >
          重试
        </button>
      </div>
    );
  }

  const openStatus = (workspaceId: string, status: string): void => {
    useAppStore.getState().selectWorkspace(workspaceId);
    writeStatusFilter(status);
    useNavStore.getState().setView('board');
  };
  const toggleSystems = (workspaceId: string): void => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(workspaceId)) next.delete(workspaceId);
      else next.add(workspaceId);
      return next;
    });
  };

  return (
    <section data-testid="home-view" className="mx-auto max-w-6xl p-4">
      <header className="mb-3 flex items-baseline gap-2">
        <h1 className="text-base font-semibold text-ink">首页</h1>
        <span data-testid="home-workspace-count" className="text-xs text-ink-3">活跃工作区 {workspaces.length}</span>
      </header>
      <HomeFocusSections activeWorkspaceId={activeId} summary={activeId === null ? undefined : summaries.get(activeId)} />
      {workspaces.length === 0 ? (
        <EmptyState testId="home-empty" title="暂无可访问的工作区" hint="创建或加入一个工作区后再来看总览" />
      ) : (
        <div className="grid gap-3 max-[920px]:grid-cols-1 md:grid-cols-2 xl:grid-cols-3">
          {workspaces.map((workspace) => (
            <WorkspaceCard
              key={workspace.id}
              workspace={workspace}
              summary={summaries.get(workspace.id)}
              active={workspace.id === activeId}
              expanded={expandedIds.has(workspace.id)}
              onActivate={() => setActiveId(workspace.id)}
              onToggleSystems={() => toggleSystems(workspace.id)}
              onOpenStatus={(status) => openStatus(workspace.id, status)}
            />
          ))}
        </div>
      )}
    </section>
  );
}
