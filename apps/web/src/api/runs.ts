/**
 * P3-13：run / run-event 查询契约与防乱序合并（WS→query cache patch 体系的数据层）。
 *
 * 所有写入 `['runs', issueId]` / `['run-events', runId]` 缓存的路径都经过本文件：
 * - WS 帧（经 ws-updaters 的 patch）按 seq 折叠，防乱序回滚；
 * - REST 查询结果经 structuralSharing 与既有缓存做权威并集，防止在途响应
 *   覆盖 WS 已送达的新帧（staleTime: Infinity 下不会再有自动重取补回）。
 */
import { queryOptions } from '@tanstack/react-query';
import type { TaskEvent } from '@agentboard/shared';

/** run 行（与 server taskQueue 的 AgentRunRow 形状一致，result 为解析后的对象） */
export interface AgentRunRow {
  id: string;
  issue_id: string;
  session_id: string | null;
  cli: string;
  model: string | null;
  prompt: string;
  cwd: string | null;
  status: 'queued' | 'dispatched' | 'running' | 'completed' | 'failed' | 'cancelled';
  attempt: number;
  max_attempts: number;
  failure_reason: string | null;
  error: string | null;
  result: unknown;
  lease_expires_at: number | null;
  last_heartbeat_at: number | null;
  trigger_comment_id: string | null;
  coalesced_comment_ids: string | null;
  supplement_capability: string | null;
  created_at: number;
  dispatched_at: number | null;
  started_at: number | null;
  completed_at: number | null;
}

/** GET /api/issues/:id/runs 的响应信封 */
export interface RunListResponse { runs: AgentRunRow[] }

/** GET /api/issues/:id/runs/:runId/events 的单帧（payload 为完整 TaskEvent） */
export interface RunEventFrame { seq: number; type: string; payload: TaskEvent }
export interface RunEventsResponse { events: RunEventFrame[] }

/**
 * 单事件折叠：existing 保持原引用，只有当 incoming 的 seq 比 existing 中
 * 同 seq 项更新（existing 无此项或 incoming 更完整）才生成新数组。
 * seq 相等时 existing 优先（先到者赢，防乱序回滚）。
 */
export function mergeTaskEvents(
  existing: readonly TaskEvent[],
  incoming: TaskEvent,
): TaskEvent[] {
  const found = existing.find((item) => item.seq === incoming.seq);
  if (found) return existing as TaskEvent[];
  return [...existing, incoming].sort((a, b) => a.seq - b.seq);
}

/**
 * REST 权威并集：base 为缓存现值（可能含 WS 已送达的帧），authoritative 为
 * 服务端持久化快照。authoritative 同 seq 项获胜（持久化即权威），但响应未
 * 提及的帧保留——响应可能早于某帧落库，不能抹掉。无差异时返回 base 引用。
 */
export function unionTaskEvents(
  base: readonly TaskEvent[] | undefined,
  authoritative: readonly TaskEvent[],
): TaskEvent[] {
  if (!base || base.length === 0) return [...authoritative].sort((a, b) => a.seq - b.seq);
  const bySeq = new Map(base.map((item) => [item.seq, item]));
  let changed = false;
  for (const frame of authoritative) {
    if (bySeq.get(frame.seq) !== frame) {
      bySeq.set(frame.seq, frame);
      changed = true;
    }
  }
  if (!changed) return base as TaskEvent[];
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

/** run 列表并集：REST 权威 run 覆盖同 id 的旧值，但保留响应未提及的 run（防在途抹除） */
export function unionRuns(
  base: readonly AgentRunRow[] | undefined,
  authoritative: readonly AgentRunRow[],
): AgentRunRow[] {
  if (!base || base.length === 0) return [...authoritative];
  const byId = new Map(base.map((run) => [run.id, run]));
  let changed = false;
  for (const run of authoritative) {
    if (byId.get(run.id) !== run) {
      byId.set(run.id, run);
      changed = true;
    }
  }
  if (!changed) return base as AgentRunRow[];
  return [...byId.values()];
}

/** run 列表查询选项；fetchRuns 返回 REST 信封的 runs 数组 */
export function runsQueryOptions(
  issueId: string,
  fetchRuns: () => Promise<AgentRunRow[]>,
) {
  return queryOptions({
    queryKey: ['runs', issueId] as const,
    queryFn: fetchRuns,
    structuralSharing: (prev, next) => unionRuns(prev as AgentRunRow[] | undefined, next as AgentRunRow[]),
  });
}

/** run 事件查询选项；fetchEvents 返回 REST 信封的 events（payload 为 TaskEvent） */
export function runEventsQueryOptions(
  issueId: string,
  runId: string,
  fetchEvents: () => Promise<TaskEvent[]>,
) {
  return queryOptions({
    queryKey: ['run-events', runId] as const,
    queryFn: fetchEvents,
    structuralSharing: (prev, next) => unionTaskEvents(prev as TaskEvent[] | undefined, next as TaskEvent[]),
  });
}
