/** P2-10（卡 5b7e70e9）：评论时间线里的 working run 卡（thinking 预览先 redact 再截断）。 */
import { useQuery } from '@tanstack/react-query';
import { runEventsQueryOptions, type AgentRunRow } from '../../api/runs';
import { listIssueRunEvents } from '../../api/endpoints';
import { redactSecrets } from '../../lib/redact';
import { RUN_STATUS_LABEL, isActiveRun } from '../../lib/commentRuns';

/** thinking 预览截断长度 */
const PREVIEW_CHARS = 120;

function formatElapsed(run: AgentRunRow): string {
  const start = run.started_at ?? run.created_at;
  const end = run.completed_at ?? Date.now();
  const seconds = Math.max(0, Math.round((end - start) / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m${seconds % 60}s`;
}

export function InlineRunCard({ issueId, run }: { issueId: string; run: AgentRunRow }) {
  const active = isActiveRun(run);
  const { data: events } = useQuery({
    ...runEventsQueryOptions(issueId, run.id, () => listIssueRunEvents(issueId, run.id)),
    enabled: active,
    staleTime: Infinity,
  });

  // thinking 预览：先 redactSecrets 再截断——截断劈开的是已脱敏文本，不会切开凭据片段
  let thinking = '';
  for (const event of events ?? []) {
    if (event.message?.type === 'thinking' && event.message.delta) thinking += event.message.delta;
  }
  const safe = redactSecrets(thinking);
  const preview = safe.length > PREVIEW_CHARS ? `${safe.slice(0, PREVIEW_CHARS)}…` : safe;

  return (
    <div
      data-testid={`run-card-${run.id}`}
      className="rounded border border-neutral-200 bg-surface-raised px-2.5 py-2 text-sm dark:border-neutral-800"
    >
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span data-testid={`run-status-${run.id}`} className="font-medium">{RUN_STATUS_LABEL[run.status]}</span>
        <span className="text-ink-2">{run.cli || 'agent'}</span>
        {run.model !== null && <span className="text-ink-3">{run.model}</span>}
        <span className="text-ink-3">已运行 {formatElapsed(run)}</span>
      </div>
      {preview !== '' && (
        <p
          data-testid={`run-thinking-${run.id}`}
          className="mt-1 line-clamp-2 text-[11px] text-ink-3"
        >
          {preview}
        </p>
      )}
    </div>
  );
}
