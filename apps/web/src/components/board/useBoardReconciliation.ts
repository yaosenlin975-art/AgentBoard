import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Issue } from '@agentboard/shared';
import { listIssueCounts } from '../../api/endpoints';
import { refreshIssueList } from '../../api/ws-updaters';

export const BOARD_COUNTS_REFRESH_MS = 15_000;
type Counts = Record<string, Record<string, number>>;

/** Compare the entire unfiltered workspace, including children and custom statuses. */
export function issueCountsMatch(issues: Issue[], expected: Record<string, number>): boolean {
  const actual: Record<string, number> = {};
  for (const issue of issues) actual[issue.status] = (actual[issue.status] ?? 0) + 1;
  return [...new Set([...Object.keys(actual), ...Object.keys(expected)])]
    .every(status => (actual[status] ?? 0) === (expected[status] ?? 0));
}

/** Counts are a cheap independent witness, not a full-list polling loop.
 * Only network fetch-success is authoritative: WS setQueryData is a projection of
 * the possibly stale list and must never be mistaken for an independent witness.
 */
export function useBoardReconciliation(workspaceId: string | null): void {
  const qc = useQueryClient();
  useEffect(() => qc.getQueryCache().subscribe(event => {
    if (workspaceId === null || event.type !== 'updated' || event.action.type !== 'success' || event.action.manual) return;
    const key = event.query.queryKey;
    if (key[0] !== 'issues' || key[1] !== 'counts') return;
    const expected = (event.query.state.data as Counts | undefined)?.[workspaceId];
    const issues = qc.getQueryData<Issue[]>(['issues', workspaceId]);
    if (expected && issues && !issueCountsMatch(issues, expected)) refreshIssueList(qc, workspaceId);
  }), [qc, workspaceId]);
  useQuery({
    queryKey: ['issues', 'counts', [workspaceId]],
    enabled: workspaceId !== null,
    queryFn: async (): Promise<Counts> => {
      const page = await listIssueCounts<{ items: { workspace_id: string; counts: Record<string, number> }[] }>([workspaceId!]);
      return Object.fromEntries(page.items.map(item => [item.workspace_id, item.counts]));
    },
    staleTime: 0,
    refetchInterval: BOARD_COUNTS_REFRESH_MS,
  });
}
