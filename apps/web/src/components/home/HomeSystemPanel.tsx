/**
 * HOME-02（卡 12aa03a4）：当前系统推进与系统管理。
 * 数据源：`GET /api/issues` + `GET /api/decisions` + `GET /api/workspaces/:id/statuses`；
 * 系统管理走 HOME-SYS REST。owner 才能管理系统与切换当前系统；member/viewer 只读。
 */
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Issue, WorkspaceSystemProgress, WorkspaceSystemSummary } from '@agentboard/shared';
import { api } from '../../api/client';
import { listIssues } from '../../api/endpoints';
import { useDecisionLists } from '../decisions/useDecisions';
import type { DecisionListItemDto } from '../decisions/types';
import { useWorkspaceStatuses, isClosed } from '../../lib/workspaceStatuses';

interface HomeSystemPanelProps {
  workspaceId: string;
  summary: WorkspaceSystemSummary;
  canManage: boolean;
  onOpenIssue: (issueId: string) => void;
}

interface ActionRow {
  id: string;
  issueId: string;
  title: string;
  status: string;
  blocked: boolean;
  childPending: boolean;
}

const inputClass = 'h-8 rounded-lg border border-hairline bg-surface-card px-2 text-xs text-ink outline-none placeholder:text-ink-3 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent';
const buttonClass = 'h-8 shrink-0 rounded-lg border border-hairline px-2 text-xs text-ink-2 hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-accent';
const listClass = 'mt-1 space-y-1 text-xs text-ink-2';

function statusKind(issue: Issue, byName: Map<string, { kind: 'open' | 'started' | 'review' | 'done' | 'deprecated' | 'blocked' }>): 'open' | 'started' | 'review' | 'done' | 'deprecated' | 'blocked' {
  const kind = byName.get(issue.status)?.kind;
  if (kind !== undefined) return kind;
  if (issue.status === '已关闭') return 'done';
  return 'open';
}

/** 待验收卡有未关闭子卡时用于标注；不改变它进待验收组的规则。 */
function openChildCount(issue: Issue, issues: Issue[]): number {
  return issues.filter((item) => item.parent_issue_id === issue.id && !isClosed(item.status, undefined)).length;
}

function toRows(items: Issue[], issues: Issue[]): ActionRow[] {
  return items.map((item) => ({
    id: item.id,
    issueId: item.id,
    title: item.title,
    status: item.status,
    blocked: (item.blocked_by_open_count ?? 0) > 0,
    childPending: openChildCount(item, issues) > 0,
  }));
}

function actionList(rows: ActionRow[], onOpenIssue: (issueId: string) => void): React.ReactNode {
  if (rows.length === 0) return <li className="text-ink-3">暂无</li>;
  return rows.map((row) => (
    <li key={row.id} data-testid={`home-action-${row.id}`} className="flex items-center gap-1.5">
      <button
        type="button"
        onClick={() => onOpenIssue(row.issueId)}
        className="truncate text-left text-ink hover:text-accent focus-visible:outline-2 focus-visible:outline-accent"
      >
        {row.title}
      </button>
      {row.blocked && <span className="shrink-0 text-ink-3">阻塞</span>}
      {row.childPending && <span className="shrink-0 text-ink-3">子任务未全部关闭</span>}
    </li>
  ));
}

export function HomeSystemPanel({ workspaceId, summary, canManage, onOpenIssue }: HomeSystemPanelProps) {
  const queryClient = useQueryClient();
  const [newSystemName, setNewSystemName] = useState('');
  const [renames, setRenames] = useState<Record<string, string>>({});
  const [assignments, setAssignments] = useState<Record<string, string>>({});
  const [deleteNotice, setDeleteNotice] = useState<string | null>(null);
  const { byName } = useWorkspaceStatuses(workspaceId);
  const issuesQuery = useQuery({
    queryKey: ['issues', workspaceId],
    queryFn: () => listIssues(workspaceId),
  });
  const { active: activeDecisions } = useDecisionLists(workspaceId);
  const issues = issuesQuery.data ?? [];

  const systems = useMemo(
    () => summary.systems.filter((item): item is WorkspaceSystemProgress & { system_id: string } => item.system_id !== null).sort((a, b) => a.sort_order - b.sort_order),
    [summary.systems],
  );
  const currentSystemId = summary.current_system_id;
  const currentSystem = systems.find((item) => item.system_id === currentSystemId) ?? null;
  const currentTasks = useMemo(
    () => issues.filter((item) => item.system_id === currentSystemId),
    [issues, currentSystemId],
  );
  const currentDecisionIds = useMemo(() => new Set(currentTasks.map((item) => item.id)), [currentTasks]);
  const currentDecisions = useMemo(
    () => activeDecisions.filter((item) => currentDecisionIds.has(item.issue_id)),
    [activeDecisions, currentDecisionIds],
  );
  const grouped = useMemo(() => {
    const byKind = { open: [] as Issue[], started: [] as Issue[], review: [] as Issue[], blocked: [] as Issue[] };
    for (const item of currentTasks) {
      switch (statusKind(item, byName)) {
        case 'open': byKind.open.push(item); break;
        case 'started': byKind.started.push(item); break;
        case 'review': byKind.review.push(item); break;
        case 'blocked': byKind.blocked.push(item); break;
        default: break;
      }
    }
    return byKind;
  }, [currentTasks, byName]);
  const unassignedIssues = useMemo(
    () => issues.filter((item) => (item.system_id ?? null) === null),
    [issues],
  );

  const refresh = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: ['home'] });
    await queryClient.invalidateQueries({ queryKey: ['issues', workspaceId] });
  };

  const setCurrent = useMutation({
    mutationFn: (systemId: string | null) =>
      api.put(`/api/workspaces/${encodeURIComponent(workspaceId)}/systems/current`, { system_id: systemId }),
    onSuccess: () => void refresh(),
  });
  const createSystem = useMutation({
    mutationFn: (name: string) =>
      api.post(`/api/workspaces/${encodeURIComponent(workspaceId)}/systems`, { name }),
    onSuccess: () => {
      setNewSystemName('');
      void refresh();
    },
  });
  const renameSystem = useMutation({
    mutationFn: (input: { systemId: string; name: string }) =>
      api.patch(`/api/workspaces/${encodeURIComponent(workspaceId)}/systems/${encodeURIComponent(input.systemId)}`, { name: input.name }),
    onSuccess: () => void refresh(),
  });
  const deleteSystem = useMutation({
    mutationFn: (systemId: string) =>
      api.del(`/api/workspaces/${encodeURIComponent(workspaceId)}/systems/${encodeURIComponent(systemId)}`),
    onSuccess: (_data, systemId) => {
      if (systemId === summary.current_system_id) setDeleteNotice('当前系统已删除，请重新选择');
      void refresh();
    },
  });
  const reorderSystem = useMutation({
    mutationFn: async (direction: 'up' | 'down') => {
      const index = systems.findIndex((item) => item.system_id === currentSystemId);
      const targetIndex = direction === 'up' ? index - 1 : index + 1;
      if (index < 0 || targetIndex < 0 || targetIndex >= systems.length) return null;
      const a = systems[index]!;
      const b = systems[targetIndex]!;
      const base = `/api/workspaces/${encodeURIComponent(workspaceId)}/systems`;
      await api.patch(`${base}/${encodeURIComponent(a.system_id)}`, { sort_order: b.sort_order });
      await api.patch(`${base}/${encodeURIComponent(b.system_id)}`, { sort_order: a.sort_order });
      return true;
    },
    onSuccess: () => void refresh(),
  });
  const assignIssue = useMutation({
    mutationFn: (input: { issueId: string; systemId: string | null }) => api.patch(`/api/issues/${encodeURIComponent(input.issueId)}`, { system_id: input.systemId }),
    onSuccess: () => void refresh(),
  });

  const allClosed = currentSystem !== null && currentSystem.total > 0 && currentSystem.closed === currentSystem.total;
  const currentName = currentSystem?.name ?? '未设置当前系统';
  const decisionRows = currentDecisions.map((item: DecisionListItemDto) => ({
    id: item.id,
    issueId: item.issue_id,
    title: `${item.issue_title} · ${item.question}`,
    status: item.state,
    blocked: true,
    childPending: false,
  }));

  return (
    <section
      data-testid={`home-system-panel-${workspaceId}`}
      className="mt-3 space-y-2 rounded-lg border border-hairline bg-surface-card p-2 text-xs"
    >
      <div className="flex items-center gap-2">
        <span className="font-medium text-ink">当前系统</span>
        {canManage ? (
          <select
            data-testid={`home-system-select-${workspaceId}`}
            aria-label="选择当前系统"
            value={currentSystemId ?? ''}
            onChange={(event) => setCurrent.mutate(event.target.value === '' ? null : event.target.value)}
            className={inputClass}
          >
            <option value="">选择当前系统</option>
            {systems.map((item) => (
              <option key={item.system_id} value={item.system_id}>{item.name}</option>
            ))}
          </select>
        ) : (
          <span>{currentName}</span>
        )}
        {canManage && currentSystemId !== null && (
          <button
            type="button"
            data-testid={`home-clear-system-${workspaceId}`}
            onClick={() => setCurrent.mutate(null)}
            className={buttonClass}
          >
            清除
          </button>
        )}
      </div>
      {currentSystemId === null && canManage && (
        <p data-testid={`home-system-prompt-${workspaceId}`} className="text-ink-3">请选择当前系统</p>
      )}
      {deleteNotice !== null && (
        <p data-testid={`home-system-delete-notice-${workspaceId}`} className="text-ink-3">{deleteNotice}</p>
      )}
      {allClosed && (
        <p data-testid={`home-system-complete-${workspaceId}`} className="text-ink-3">本系统任务已全部关闭</p>
      )}

      {currentSystemId !== null && (
        <div className="space-y-1">
          <div data-testid={`home-action-group-${workspaceId}-decisions`} className="rounded border border-hairline p-2">
            <div className="font-medium text-ink">待决策</div>
            <ul className={listClass}>{actionList(decisionRows, onOpenIssue)}</ul>
          </div>
          <div data-testid={`home-action-group-${workspaceId}-review`} className="rounded border border-hairline p-2">
            <div className="font-medium text-ink">待验收</div>
            <ul className={listClass}>{actionList(toRows(grouped.review, issues), onOpenIssue)}</ul>
          </div>
          <div data-testid={`home-action-group-${workspaceId}-started`} className="rounded border border-hairline p-2">
            <div className="font-medium text-ink">进行中</div>
            <ul className={listClass}>{actionList(toRows(grouped.started, issues), onOpenIssue)}</ul>
          </div>
          <div data-testid={`home-action-group-${workspaceId}-open`} className="rounded border border-hairline p-2">
            <div className="font-medium text-ink">可开工</div>
            <ul className={listClass}>{actionList(toRows([...grouped.blocked, ...grouped.open], issues), onOpenIssue)}</ul>
          </div>
        </div>
      )}

      {canManage && (
        <div data-testid={`home-system-manage-${workspaceId}`} className="space-y-2 rounded border border-hairline p-2">
          <div className="flex items-center gap-2">
            <input
              data-testid={`home-system-name-${workspaceId}`}
              aria-label="新系统名称"
              value={newSystemName}
              onChange={(event) => setNewSystemName(event.target.value)}
              placeholder="系统名称"
              className={inputClass}
            />
            <button
              type="button"
              data-testid={`home-system-create-${workspaceId}`}
              onClick={() => {
                const name = newSystemName.trim();
                if (name !== '') createSystem.mutate(name);
              }}
              className={buttonClass}
            >
              新建系统
            </button>
          </div>
          <ul className="space-y-1">
            {systems.map((item, index) => (
              <li key={item.system_id} className="flex items-center gap-1">
                <input
                  data-testid={`home-system-rename-${workspaceId}-${item.system_id}`}
                  aria-label={`重命名系统 ${item.name}`}
                  value={renames[item.system_id] ?? item.name}
                  onChange={(event) => setRenames((prev) => ({ ...prev, [item.system_id]: event.target.value }))}
                  className={inputClass}
                />
                <button
                  type="button"
                  data-testid={`home-system-save-${workspaceId}-${item.system_id}`}
                  onClick={() => {
                    const name = (renames[item.system_id] ?? item.name).trim();
                    if (name !== '' && name !== item.name) renameSystem.mutate({ systemId: item.system_id, name });
                  }}
                  className={buttonClass}
                >
                  保存
                </button>
                <button
                  type="button"
                  data-testid={`home-system-up-${workspaceId}-${item.system_id}`}
                  disabled={index === 0}
                  onClick={() => reorderSystem.mutate('up')}
                  className={buttonClass}
                >
                  上移
                </button>
                <button
                  type="button"
                  data-testid={`home-system-down-${workspaceId}-${item.system_id}`}
                  disabled={index === systems.length - 1}
                  onClick={() => reorderSystem.mutate('down')}
                  className={buttonClass}
                >
                  下移
                </button>
                <button
                  type="button"
                  data-testid={`home-system-delete-${workspaceId}-${item.system_id}`}
                  onClick={() => {
                    setDeleteNotice(null);
                    deleteSystem.mutate(item.system_id);
                  }}
                  className={buttonClass}
                >
                  删除
                </button>
              </li>
            ))}
          </ul>
          {unassignedIssues.length > 0 && (
            <div className="space-y-1">
              <div className="font-medium text-ink">未分系统</div>
              <ul className="space-y-1">
                {unassignedIssues.map((item) => (
                  <li key={item.id} className="flex items-center gap-1">
                    <span className="truncate">{item.title}</span>
                    <select
                      data-testid={`home-assign-${workspaceId}-${item.id}`}
                      aria-label={`归类 ${item.title}`}
                      value={assignments[item.id] ?? ''}
                      onChange={(event) => {
                        const systemId = event.target.value === '' ? null : event.target.value;
                        setAssignments((prev) => ({ ...prev, [item.id]: event.target.value }));
                        assignIssue.mutate({ issueId: item.id, systemId });
                      }}
                      className={inputClass}
                    >
                      <option value="">未分系统</option>
                      {systems.map((system) => (
                        <option key={system.system_id} value={system.system_id}>{system.name}</option>
                      ))}
                    </select>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
