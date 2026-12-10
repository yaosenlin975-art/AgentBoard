/**
 * HOME-FOCUS（卡 014e3dc3）：首页「待决策」与「我的重点」。
 *
 * - 待决策直接复用 useDecisions 的 accessible 查询与失效；本组件不回答、不撤回，
 *   只做跨区常驻展示和「阻塞当前系统优先」的前端排序。
 * - 个人重点走 /api/home/focus；服务端按调用者隔离，并在关闭/废弃/失权后静默退出。
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { HomeFocusCandidate, HomeFocusItem, WorkspaceSystemSummary } from '@agentboard/shared';
import { api } from '../../api/client';
import { HOME_FOCUS_QUERY_KEYS } from '../../api/homeFocusKeys';
import { useNavStore } from '../../state/navStore';
import { useDecisionLists } from '../decisions/useDecisions';
import type { DecisionListItemDto } from '../decisions/types';
import { ErrorState } from '../ui/ErrorState';

interface SectionProps {
  activeWorkspaceId: string | null;
  summary: WorkspaceSystemSummary | undefined;
}

function decisionSorter(currentSystemId: string | null) {
  return (a: DecisionListItemDto, b: DecisionListItemDto): number => {
    const aCurrent = a.issue_system_id != null && a.issue_system_id === currentSystemId ? 0 : 1;
    const bCurrent = b.issue_system_id != null && b.issue_system_id === currentSystemId ? 0 : 1;
    return aCurrent - bCurrent || a.created_at - b.created_at || a.id.localeCompare(b.id);
  };
}

function DecisionRow({ decision, currentSystemId }: { decision: DecisionListItemDto; currentSystemId: string | null }) {
  const blocked = decision.issue_system_id != null && decision.issue_system_id === currentSystemId;
  return (
    <li>
      <button
        type="button"
        data-testid={`home-decision-${decision.id}`}
        data-workspace-id={decision.workspace_id}
        data-state={decision.state}
        data-blocks-current-system={blocked ? 'true' : 'false'}
        onClick={() => useNavStore.getState().focusDecision(decision.id)}
        className="w-full rounded border border-hairline px-2 py-1.5 text-left text-xs hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-accent"
      >
        <span className="flex items-center gap-2">
          {blocked && <span className="shrink-0 rounded bg-accent px-1 py-0.5 text-[10px] text-accent-ink">阻塞当前系统</span>}
          <span className="truncate font-medium text-ink">{decision.issue_title}</span>
          <span className="ml-auto shrink-0 text-ink-3">{decision.workspace_name ?? ''}</span>
        </span>
        <span className="mt-0.5 line-clamp-1 text-ink-2">{decision.question}</span>
      </button>
    </li>
  );
}

export function HomeFocusSections({ activeWorkspaceId, summary }: SectionProps) {
  const queryClient = useQueryClient();
  const decisions = useDecisionLists(null, 'all');
  const focusQuery = useQuery({
    queryKey: HOME_FOCUS_QUERY_KEYS.focus,
    queryFn: () => api.get<{ items: HomeFocusItem[] }>('/api/home/focus'),
  });
  const candidatesQuery = useQuery({
    queryKey: HOME_FOCUS_QUERY_KEYS.candidates,
    queryFn: () => api.get<{ items: HomeFocusCandidate[] }>('/api/home/focus/candidates'),
  });

  // 焦点清单不是事件源；任务变化由 ws.ts 的 issue.changed 失效链统一重读。
  const invalidateFocus = (): void => {
    void queryClient.invalidateQueries({ queryKey: HOME_FOCUS_QUERY_KEYS.focus });
    void queryClient.invalidateQueries({ queryKey: HOME_FOCUS_QUERY_KEYS.candidates });
  };
  const addFocus = useMutation({
    mutationFn: (issueId: string) => api.post('/api/home/focus', { issue_id: issueId }),
    onSuccess: invalidateFocus,
  });
  const removeFocus = useMutation({
    mutationFn: (issueId: string) => api.del(`/api/home/focus/${encodeURIComponent(issueId)}`),
    onSuccess: invalidateFocus,
  });
  const reorderFocus = useMutation({
    mutationFn: (issueIds: string[]) => api.put('/api/home/focus/order', { issue_ids: issueIds }),
    onSuccess: invalidateFocus,
  });

  const focus = focusQuery.data?.items ?? [];
  const candidates = candidatesQuery.data?.items ?? [];
  const focused = new Set(focus.map((item) => item.issue_id));
  const selectable = candidates.filter((item) => !focused.has(item.issue_id));
  // 卡 8b1994a4：active 查询不带 state 参数，会混入 answered/withdrawn（侧栏徽标走 groupDecisions 分组所以
  // 数字正确，主页直接渲染原始列表导致「实际没有待决策仍显示」）。只保留真正在途的 grace/open。
  const sortedDecisions = decisions.active
    .filter((decision) => decision.state === 'grace' || decision.state === 'open')
    .sort(decisionSorter(summary?.current_system_id ?? null));
  const currentSystemName = summary?.systems.find((item) => item.system_id === summary.current_system_id)?.name;

  const move = (issueId: string, offset: -1 | 1): void => {
    const index = focus.findIndex((item) => item.issue_id === issueId);
    const next = index + offset;
    if (index < 0 || next < 0 || next >= focus.length) return;
    const ids = focus.map((item) => item.issue_id);
    [ids[index], ids[next]] = [ids[next]!, ids[index]!];
    reorderFocus.mutate(ids);
  };

  return (
    <div className="mb-4 grid gap-3 lg:grid-cols-2">
      <section data-testid="home-decisions" aria-label="待决策" className="rounded-xl border border-hairline bg-surface-card p-3">
        <header className="flex items-baseline gap-2">
          <h2 className="text-sm font-semibold text-ink">待决策</h2>
          <span data-testid="home-decision-count" className="text-xs text-ink-3">{sortedDecisions.length}</span>
          {currentSystemName && <span className="ml-auto text-xs text-ink-3">当前系统：{currentSystemName}</span>}
        </header>
        {decisions.error != null ? (
          <ErrorState testId="home-decisions-error" prefix="加载待决策" error={decisions.error} />
        ) : sortedDecisions.length === 0 ? (
          <p data-testid="home-decisions-empty" className="mt-2 text-xs text-ink-2">暂无待决策</p>
        ) : (
          <ul data-testid="home-decision-list" className="mt-2 space-y-1.5">
            {sortedDecisions.map((decision) => (
              <DecisionRow key={decision.id} decision={decision} currentSystemId={summary?.current_system_id ?? null} />
            ))}
          </ul>
        )}
      </section>

      <section data-testid="home-focus" aria-label="我的重点" className="rounded-xl border border-hairline bg-surface-card p-3">
        <header className="flex items-baseline gap-2">
          <h2 className="shrink-0 text-sm font-semibold text-ink">我的重点</h2>
          <span data-testid="home-focus-count" className="shrink-0 text-xs text-ink-3">{focus.length}</span>
          <label className="ml-auto flex items-center gap-1 text-xs text-ink-2">
            <span className="sr-only">添加重点任务</span>
            <select
              data-testid="home-focus-add-select"
              value=""
              disabled={selectable.length === 0}
              onChange={(event) => {
                const issueId = event.target.value;
                if (issueId !== '') addFocus.mutate(issueId);
              }}
              className="rounded border border-hairline bg-surface px-1.5 py-1 text-xs text-ink focus-visible:outline-2 focus-visible:outline-accent"
            >
              <option value="">添加重点…</option>
              {selectable.map((item) => (
                <option key={item.issue_id} value={item.issue_id}>
                  {item.workspace_name} · {item.title}
                </option>
              ))}
            </select>
          </label>
        </header>
        {focusQuery.error != null ? (
          <ErrorState testId="home-focus-error" prefix="加载我的重点" error={focusQuery.error} />
        ) : focus.length === 0 ? (
          <p data-testid="home-focus-empty" className="mt-2 text-xs text-ink-2">
            {candidatesQuery.isLoading ? '加载候选任务…' : '还没有重点任务'}
          </p>
        ) : (
          <ol data-testid="home-focus-list" className="mt-2 space-y-1.5">
            {focus.map((item, index) => (
              <li
                key={item.issue_id}
                data-testid={`home-focus-item-${item.issue_id}`}
                data-workspace-id={item.workspace_id}
                data-system-id={item.system_id ?? ''}
                className="rounded border border-hairline px-2 py-1.5 text-xs"
              >
                <span className="flex items-center gap-2">
                  <span className="truncate font-medium text-ink">{item.title}</span>
                  <span className="ml-auto shrink-0 text-ink-3">{item.workspace_name}</span>
                </span>
                <span className="mt-0.5 flex items-center gap-1 text-ink-2">
                  <span className="truncate">{item.system_name ?? '未分系统'} · {item.status}</span>
                  <span className="ml-auto flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      data-testid={`home-focus-up-${item.issue_id}`}
                      aria-label={`上移 ${item.title}`}
                      disabled={index === 0 || reorderFocus.isPending}
                      onClick={() => move(item.issue_id, -1)}
                      className="rounded border border-hairline px-1 hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40"
                    >↑</button>
                    <button
                      type="button"
                      data-testid={`home-focus-down-${item.issue_id}`}
                      aria-label={`下移 ${item.title}`}
                      disabled={index === focus.length - 1 || reorderFocus.isPending}
                      onClick={() => move(item.issue_id, 1)}
                      className="rounded border border-hairline px-1 hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40"
                    >↓</button>
                    <button
                      type="button"
                      data-testid={`home-focus-remove-${item.issue_id}`}
                      aria-label={`移除 ${item.title}`}
                      disabled={removeFocus.isPending}
                      onClick={() => removeFocus.mutate(item.issue_id)}
                      className="rounded border border-hairline px-1 hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40"
                    >移除</button>
                  </span>
                </span>
              </li>
            ))}
          </ol>
        )}
        {activeWorkspaceId === null && (
          <p className="mt-2 text-xs text-ink-3">选择工作区后，阻塞当前系统的决策会排在前面。</p>
        )}
      </section>
    </div>
  );
}
