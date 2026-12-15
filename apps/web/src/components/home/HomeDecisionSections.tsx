/**
 * 首页常驻「待决策」区：跨工作区展示待决策列表。
 * 本组件不回答、不撤回，只做跨区常驻展示和「阻塞当前系统优先」的前端排序。
 */
import { useNavStore } from '../../state/navStore';
import { useDecisionLists } from '../decisions/useDecisions';
import type { DecisionListItemDto } from '../decisions/types';
import { ErrorState } from '../ui/ErrorState';
import type { WorkspaceSystemSummary } from '@agentboard/shared';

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

export function HomeDecisionSections({ activeWorkspaceId, summary }: SectionProps) {
  const decisions = useDecisionLists(null, 'all');
  const sortedDecisions = decisions.active
    .filter((decision) => decision.state === 'grace' || decision.state === 'open')
    .sort(decisionSorter(summary?.current_system_id ?? null));
  const currentSystemName = summary?.systems.find((item) => item.system_id === summary.current_system_id)?.name;

  return (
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
      {activeWorkspaceId === null && (
        <p className="mt-2 text-xs text-ink-3">选择工作区后，阻塞当前系统的决策会排在前面。</p>
      )}
    </section>
  );
}
