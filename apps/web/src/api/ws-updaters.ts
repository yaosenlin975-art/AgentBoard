/**
 * P3-13：WS 帧 → TanStack Query 缓存直接 patch（domain 层）。
 *
 * 与 ws.ts 的批处理/重连生命周期分离：本模块只做「事件 → 缓存写入」。
 * task:* 帧经 mergeTaskEvents 按 seq 折叠进 `['run-events', runId]`，
 * 并把 run 状态投影进 `['runs', issueId]`；issue/comment/clis 有完整载荷
 * 的事件同步写对应缓存，界面立即更新。ws.ts 仍对无完整载荷的 key 兜底失效。
 */
import type { QueryClient } from '@tanstack/react-query';
import type { Issue, IssueComment, ServerWsEvent, TaskEvent } from '@agentboard/shared';
import type { AgentRunRow } from './runs';
import { mergeTaskEvents } from './runs';
export { mergeTaskEvents } from './runs';

/**
 * chat 会话域（卡 3699c9e5 建，卡 77d1a6b5 改名「会话」）：live 行状态。
 * `['chat-live', chatSessionId]` 只在轮次进行中存在；chat:status 终态后保留文本，
 * 由 ChatMessages 在 REST 消息回填（含同 run_id 的 assistant 行）后隐藏——
 * live 行与落库行共享 key `task:<runId>`，回填瞬间不重挂、不重复。
 */
export interface ChatLiveState {
  runId: string;
  text: string;
  error: string | null;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
}

function patchChatLive(qc: QueryClient, event: Extract<ServerWsEvent, { type: 'chat:message' | 'chat:status' }>): void {
  const key = ['chat-live', event.chat_session_id];
  if (event.type === 'chat:message') {
    qc.setQueryData<ChatLiveState>(key, (existing) => {
      const base: ChatLiveState = existing ?? { runId: event.run_id, text: '', error: null, status: 'running' };
      if (event.message.type === 'text' && typeof event.message.delta === 'string') {
        return { ...base, text: base.text + event.message.delta };
      }
      if (event.message.type === 'error' && typeof event.message.message === 'string') {
        return { ...base, error: event.message.message };
      }
      return base;
    });
    return;
  }
  qc.setQueryData<ChatLiveState>(key, (existing) =>
    existing ? { ...existing, status: event.status, error: event.error ?? existing.error } : existing);
}

/** run 状态推进秩：只允许向前（乱序 task:queued 不得把 running 拉回 queued，终态不可逆） */
const STATUS_RANK: Record<AgentRunRow['status'], number> = {
  queued: 0, dispatched: 1, running: 2, completed: 3, failed: 3, cancelled: 3,
};

const RUN_STATUS_BY_TASK: Record<Exclude<TaskEvent['type'], 'task:message'>, AgentRunRow['status']> = {
  'task:queued': 'queued',
  'task:running': 'running',
  'task:completed': 'completed',
  'task:failed': 'failed',
  'task:cancelled': 'cancelled',
};

function patchRunEvents(qc: QueryClient, runId: string, event: TaskEvent): void {
  qc.setQueryData(['run-events', runId], (existing: readonly TaskEvent[] | undefined) =>
    existing ? mergeTaskEvents(existing, event) : [event]);
}

/** P2-10（卡 5b7e70e9）：空缓存下 WS 帧先建 stub 行（queued/running 才建；REST 并集回填完整字段） */
function stubRunFromEvent(event: TaskEvent, status: AgentRunRow['status']): AgentRunRow {
  const now = event.created_at ?? Date.now();
  return {
    id: event.run_id,
    issue_id: event.issue_id,
    session_id: event.session_id,
    cli: '',
    model: null,
    prompt: '',
    cwd: null,
    status,
    attempt: 1,
    max_attempts: 1,
    failure_reason: null,
    error: null,
    result: null,
    lease_expires_at: null,
    last_heartbeat_at: null,
    trigger_comment_id: null,
    coalesced_comment_ids: null,
    supplement_capability: null,
    created_at: now,
    dispatched_at: status === 'dispatched' ? now : null,
    started_at: status === 'running' ? now : null,
    completed_at: null,
  };
}

function patchRuns(qc: QueryClient, issueId: string, event: TaskEvent): void {
  if (event.type === 'task:message') return;
  const status = RUN_STATUS_BY_TASK[event.type];
  qc.setQueryData(['runs', issueId], (existing: readonly AgentRunRow[] | undefined) => {
    if (!existing) {
      return status === 'queued' || status === 'running' || status === 'dispatched'
        ? [stubRunFromEvent(event, status)]
        : existing;
    }
    let changed = false;
    const next = existing.map((run) => {
      if (run.id !== event.run_id || STATUS_RANK[status] <= STATUS_RANK[run.status]) return run;
      changed = true;
      const terminal = status === 'completed' || status === 'failed' || status === 'cancelled';
      return { ...run, status, completed_at: terminal ? (run.completed_at ?? Date.now()) : run.completed_at };
    });
    return changed ? next : existing;
  });
}

/** issue 缓存写入（updated_at 守卫：更旧的服务端帧不覆盖较新缓存） */
function writeIssue(qc: QueryClient, issue: Issue): void {
  qc.setQueryData(['issue', issue.id], (existing: Issue | undefined) => {
    if (existing && issue.updated_at < existing.updated_at) return existing;
    return issue;
  });
  qc.setQueryData(['issues', issue.workspace_id], (existing: readonly Issue[] | undefined) => {
    if (!existing) return existing;
    const current = existing.find((item) => item.id === issue.id);
    if (!current || issue.updated_at < current.updated_at) return existing;
    return existing.map((item) => (item.id === issue.id ? issue : item));
  });
}

/**
 * P3-14（卡 8005fefa）：拖拽沉降冻结层。
 * 拖拽开始 → 沉降（PATCH 结算）期间，WS issue.changed 不写 `['issues', wsId]` 列表缓存
 * （否则服务端旧 sort_order 会打翻本地乐观移动）；载荷挂起，release 后按序回放完成
 * reconcile（服务端为准）。release 幂等引用计数：连续两次拖拽共享同一队列，最后一次 release 回放。
 */
const frozenIssues = new Map<string, { queue: Issue[]; count: number }>();

/** ws.ts 失效兜底的分流闸：冻结期 `['issues', wsId]` 不失效重取（重取同样会打翻乐观顺序） */
export function isIssueListFrozen(key: unknown[]): boolean {
  return key[0] === 'issues' && typeof key[1] === 'string' && frozenIssues.has(key[1]);
}

export function freezeIssueCache(qc: QueryClient, workspaceId: string): () => void {
  const entry = frozenIssues.get(workspaceId) ?? { queue: [] as Issue[], count: 0 };
  entry.count += 1;
  frozenIssues.set(workspaceId, entry);
  return () => {
    entry.count -= 1;
    if (entry.count > 0) return;
    frozenIssues.delete(workspaceId);
    for (const issue of entry.queue) writeIssue(qc, issue);
  };
}

function patchIssue(qc: QueryClient, issue: Issue): void {
  const frozen = frozenIssues.get(issue.workspace_id);
  if (frozen !== undefined) {
    frozen.queue.push(issue);
    return;
  }
  writeIssue(qc, issue);
}

function patchComment(qc: QueryClient, comment: IssueComment): void {
  qc.setQueryData(['comments', comment.issue_id], (existing: readonly IssueComment[] | undefined) => {
    if (!existing) return existing;
    if (existing.some((item) => item.id === comment.id)) return existing;
    return [...existing, comment].sort((a, b) => a.ts - b.ts);
  });
  qc.setQueryData(['issue', comment.issue_id], (existing: Issue | undefined) => {
    if (!existing) return existing;
    return { ...existing, comment_count: (existing.comment_count ?? 0) + 1 };
  });
}

/**
 * 将 WS 帧直接写入 query cache。返回 void：ws.ts 仍按 eventToQueryKeys 对
 * 无完整载荷的 key 做失效兜底（附件回执、知识、决策、依赖区）。
 */
export function patchServerEvent(qc: QueryClient, event: ServerWsEvent): void {
  switch (event.type) {
    case 'task:queued':
    case 'task:running':
    case 'task:message':
    case 'task:completed':
    case 'task:failed':
    case 'task:cancelled':
      patchRunEvents(qc, event.run_id, event);
      patchRuns(qc, event.issue_id, event);
      return;
    case 'issue.changed':
      patchIssue(qc, event.issue);
      return;
    case 'issue.deleted':
      qc.setQueryData(['issue', event.issue_id], () => undefined);
      return;
    case 'comment.added':
      patchComment(qc, event.comment);
      return;
    case 'clis.changed':
      qc.setQueryData(['clis'], () => event.clis);
      return;
    case 'chat:message':
      patchChatLive(qc, event);
      return;
    case 'chat:status':
      patchChatLive(qc, event);
      return;
    default:
      // 其余事件（附件回执、知识、决策、supplement）无完整载荷或无需直接写缓存，
      // 由 ws.ts 按 eventToQueryKeys 失效兜底。
      return;
  }
}
