/** P2-10（卡 5b7e70e9）：Runs dialog——全史只在打开时拉取（network 验收②的唯一取数点）。 */
import { useQuery } from '@tanstack/react-query';
import { runsQueryOptions, type AgentRunRow } from '../../api/runs';
import { listIssueRuns } from '../../api/endpoints';
import { RUN_STATUS_LABEL } from '../../lib/commentRuns';
import { Modal } from '../ui/Modal';

export function RunsDialog({
  issueId,
  open,
  onClose,
}: {
  issueId: string;
  open: boolean;
  onClose: () => void;
}) {
  const { data: runs, isLoading, error } = useQuery({
    ...runsQueryOptions(issueId, () => listIssueRuns(issueId)),
    enabled: open,
  });

  return (
    <Modal open={open} title="运行记录" onClose={onClose} size="lg">
      <div data-testid="runs-dialog">
        {isLoading && <p data-testid="runs-dialog-loading" className="text-sm text-ink-3">加载中…</p>}
        {error !== null && (
          <p role="alert" data-testid="runs-dialog-error" className="text-sm text-red-600 dark:text-red-400">
            加载失败：{error instanceof Error ? error.message : '未知错误'}
          </p>
        )}
        {!isLoading && error === null && (
          <ul data-testid="runs-dialog-list" className="space-y-1.5">
            {(runs ?? []).map((run: AgentRunRow) => (
              <li
                key={run.id}
                data-testid={`runs-dialog-row-${run.id}`}
                className="flex flex-wrap items-center gap-2 rounded border border-hairline px-2 py-1.5 text-xs"
              >
                <span className="font-medium">{RUN_STATUS_LABEL[run.status]}</span>
                <span className="text-ink-2">{run.cli || 'agent'}</span>
                {run.model !== null && <span className="text-ink-3">{run.model}</span>}
                <span className="text-ink-3">{new Date(run.created_at).toLocaleString()}</span>
              </li>
            ))}
            {(runs ?? []).length === 0 && (
              <li data-testid="runs-dialog-empty" className="text-sm text-ink-3">暂无运行记录</li>
            )}
          </ul>
        )}
      </div>
    </Modal>
  );
}
