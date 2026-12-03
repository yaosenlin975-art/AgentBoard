/** P2-10（卡 5b7e70e9）：执行日志侧栏——LIST_ROWS=3，活跃 run 永不截断；全史走 RunsDialog。 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AgentRunRow } from '../../api/runs';
import { RUN_STATUS_LABEL, runsSidebarRows, type SidebarRow } from '../../lib/commentRuns';
import { RunsDialog } from './RunsDialog';

function SidebarRunRow({ run }: { run: AgentRunRow }) {
  return (
    <li
      data-testid={`runs-sidebar-row-${run.id}`}
      className="flex flex-wrap items-center gap-2 text-xs"
    >
      <span data-testid={`runs-sidebar-status-${run.id}`} className="font-medium">{RUN_STATUS_LABEL[run.status]}</span>
      <span className="truncate text-ink-2">{run.cli || 'agent'}</span>
      <span className="ml-auto shrink-0 text-ink-3">{new Date(run.created_at).toLocaleTimeString()}</span>
    </li>
  );
}

export function RunsSidebar({ issueId }: { issueId: string }) {
  const [dialogOpen, setDialogOpen] = useState(false);
  // cache-only：侧栏只消费 WS patch 进来的 runs；全史请求只由 RunsDialog 打开时发出
  const { data: runs } = useQuery<AgentRunRow[]>({
    queryKey: ['runs', issueId] as const,
    queryFn: () => [],
    enabled: false,
  });
  const rows = runsSidebarRows(runs ?? []);

  return (
    <section data-testid="runs-sidebar" aria-label="执行日志" className="rounded border border-hairline px-2.5 py-2">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-ink-2">执行日志</span>
        <button
          type="button"
          data-testid="runs-open"
          onClick={() => setDialogOpen(true)}
          className="text-xs text-accent underline"
        >
          运行记录
        </button>
      </div>
      {(runs ?? []).length === 0 ? (
        <p data-testid="runs-sidebar-empty" className="mt-1 text-[11px] text-ink-3">暂无执行记录</p>
      ) : (
        <ul className="mt-1.5 space-y-1">
          {rows.map((row: SidebarRow) =>
            row.kind === 'run' ? (
              <SidebarRunRow key={row.run.id} run={row.run} />
            ) : (
              <li key="queued-group" data-testid="runs-sidebar-queued-collapsed" className="text-xs text-ink-3">
                {row.count} 个排队任务已折叠
              </li>
            ),
          )}
        </ul>
      )}
      <RunsDialog issueId={issueId} open={dialogOpen} onClose={() => setDialogOpen(false)} />
    </section>
  );
}
