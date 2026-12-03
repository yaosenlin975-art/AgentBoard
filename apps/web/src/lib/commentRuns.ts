/**
 * P2-10（卡 5b7e70e9）：评论时间线 × run 穿插（蓝图附录 B 语义的最小前端实现）。
 * 纯函数，无 React 依赖；组件侧（CommentThread / RunsSidebar / RunsDialog）只消费这里的结果。
 */
import type { IssueComment } from '@agentboard/shared';
import type { AgentRunRow } from '../api/runs';

/** 执行日志侧栏可见行数（蓝图 LIST_ROWS=3） */
export const LIST_ROWS = 3;
/** 活动块折叠上限（蓝图 LAST_ACTIVITY_BLOCK_VISIBLE_LIMIT=8） */
export const ACTIVITY_VISIBLE_LIMIT = 8;

const ACTIVE_STATUSES: readonly AgentRunRow['status'][] = ['queued', 'dispatched', 'running'];

export function isActiveRun(run: AgentRunRow): boolean {
  return ACTIVE_STATUSES.includes(run.status);
}

export const RUN_STATUS_LABEL: Record<AgentRunRow['status'], string> = {
  queued: '排队中',
  dispatched: '已派发',
  running: '执行中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

/** 时间线项判别联合（issue-detail.tsx:519 语义的子集：run | comment | activity-group） */
export type TimelineItem =
  | { kind: 'comment'; comment: IssueComment }
  | { kind: 'run'; run: AgentRunRow }
  | { kind: 'activity'; runs: AgentRunRow[] };

/**
 * 已发布 reply 让位：run 开始后，同一执行器的 agent 作者评论已发布时，
 * run 不再以卡形式内联（MUL-让位语义），归入末尾活动块。
 */
export function hasReplyAfter(run: AgentRunRow, comments: readonly IssueComment[]): boolean {
  return comments.some((comment) => comment.author === `agent:${run.cli}` && comment.ts > run.created_at);
}

/**
 * 时间线：评论按 ts 正序；working run 插在触发评论之后（comment-runs.ts:302 的插入语义），
 * 无可识别锚点则排在末尾；已让位 run 与终态 run 归入末尾活动块（新在前）。
 */
export function buildTimeline(
  comments: readonly IssueComment[],
  runs: readonly AgentRunRow[],
): TimelineItem[] {
  const inline: AgentRunRow[] = [];
  const grouped: AgentRunRow[] = [];
  for (const run of runs) {
    if (isActiveRun(run) && !hasReplyAfter(run, comments)) inline.push(run);
    else grouped.push(run);
  }
  inline.sort((a, b) => (a.created_at - b.created_at) || (a.id < b.id ? -1 : 1));
  grouped.sort((a, b) => (b.created_at - a.created_at) || (a.id < b.id ? -1 : 1));

  const byAnchor = new Map<string, AgentRunRow[]>();
  const tail: AgentRunRow[] = [];
  for (const run of inline) {
    const anchor = run.trigger_comment_id;
    if (anchor !== null && comments.some((comment) => comment.id === anchor)) {
      const list = byAnchor.get(anchor) ?? [];
      list.push(run);
      byAnchor.set(anchor, list);
    } else {
      tail.push(run);
    }
  }

  const items: TimelineItem[] = comments.flatMap((comment) => {
    const anchored = byAnchor.get(comment.id) ?? [];
    const runItems: TimelineItem[] = anchored.map((run) => ({ kind: 'run', run }));
    return [{ kind: 'comment', comment }, ...runItems];
  });
  items.push(...tail.map((run): TimelineItem => ({ kind: 'run', run })));
  if (grouped.length > 0) items.push({ kind: 'activity', runs: grouped });
  return items;
}

/** 执行日志侧栏行：活跃 run 永不截断；≥2 排队折叠一行；历史填满剩余行 */
export type SidebarRow =
  | { kind: 'run'; run: AgentRunRow }
  | { kind: 'queued-group'; count: number };

export function runsSidebarRows(
  runs: readonly AgentRunRow[],
  listRows: number = LIST_ROWS,
): SidebarRow[] {
  const active = runs.filter(isActiveRun);
  const history = runs
    .filter((run) => !isActiveRun(run))
    .sort((a, b) => (b.created_at - a.created_at) || (a.id < b.id ? -1 : 1));
  const running = active.filter((run) => run.status !== 'queued');
  const queued = active.filter((run) => run.status === 'queued');

  const rows: SidebarRow[] = running.map((run) => ({ kind: 'run' as const, run }));
  if (queued.length >= 2) rows.push({ kind: 'queued-group', count: queued.length });
  else rows.push(...queued.map((run) => ({ kind: 'run' as const, run })));

  const remaining = Math.max(0, listRows - rows.length);
  rows.push(...history.slice(0, remaining).map((run) => ({ kind: 'run' as const, run })));
  return rows;
}
