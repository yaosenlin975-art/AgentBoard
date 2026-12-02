/**
 * RUN-QUEUE（卡 08c3cc81）：run 状态机 + 常驻执行器（进程内）。
 *
 * 参考 multica agent_task_queue（refs/multica migrations/001_init.up.sql:127、055 租约列、
 * agent.sql:877-942 ClaimAgentTask NOT EXISTS 语义）做单机等价实现：
 * - 生命周期 queued → dispatched → running → completed | failed | cancelled（派发与 running
 *   两个写入点相邻，保留 dispatched 仅对齐 multica 状态机，便于日志对账）；
 * - 并发两级：全局上限 + 单 cli 上限；同 (issue, cli) 串行、不同 cli 并行
 *   （ClaimAgentTask NOT EXISTS 的进程内等价：同 key 有 running 或更早 pending 时不派发）；
 * - 租约/心跳：lease_expires_at / last_heartbeat_at 落列，心跳 interval 续期（存证口径，
 *   跨进程抢占不需要）；attempt/max_attempts 默认 1/2，暂不自动重试。
 * - 完成回写：session.adapter_session_id 续接、message 落 user/assistant/error、
 *   issue 评论 author=agent:<cli>（复用 storeComment）+ WS 广播。
 *
 * 进程内单例语义：一个 createApp 一个执行器实例；重启后 queued run 不自动续跑
 * （单机进程内执行器，重启即视为中断，与 multica waiting_local_directory 语义不同源）。
 */
import { randomUUID } from 'node:crypto';
import type { TurnHandle, TurnResult, UnifiedEvent } from '@agentboard/adapters';
import type { IssueComment, ServerWsEvent } from '@agentboard/shared';
import type { Db } from '../db/connection.js';
import { getIssue } from '../db/repos/issue.js';
import { ConflictError, NotFoundError } from '../errors.js';
import { storeComment } from './comments.js';
import { createRunEventSink } from './runEvents.js';

export interface TaskQueueDeps {
  getAdapter: (cliId: string) => import('@agentboard/adapters').AgentAdapter;
  broadcast: (event: ServerWsEvent) => void;
  /** 全局并发上限（multica 默认 20；单机进程内取小值） */
  maxGlobal?: number;
  /** 单 cli 并发上限（multica 默认 6） */
  maxPerAgent?: number;
  /** 租约时长 ms；心跳按其一半续期 */
  leaseMs?: number;
}

export interface DispatchInput {
  issueId: string;
  cli: string;
  model?: string;
  prompt: string;
  /** 派发时快照的工作区本地路径（runTurn 的 cwd） */
  cwd: string;
}

/** agent_run 行（migrations/agentRun.ts 全列） */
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
  result: string | null;
  lease_expires_at: number | null;
  last_heartbeat_at: number | null;
  created_at: number;
  dispatched_at: number | null;
  started_at: number | null;
  completed_at: number | null;
}

const RUN_COLUMNS = 'id, issue_id, session_id, cli, model, prompt, cwd, status, attempt, max_attempts, failure_reason, error, result, lease_expires_at, last_heartbeat_at, created_at, dispatched_at, started_at, completed_at';

interface QueueEntry {
  rdb: Db;
  runId: string;
  issueId: string;
  workspaceId: string;
  cli: string;
  model?: string;
  prompt: string;
  cwd: string;
  sessionId: string;
  adapterSessionId?: string | null;
  killRequested: boolean;
  text: string;
  handle: TurnHandle | null;
}

export interface TaskQueue {
  /** 建 run（queued）并异步入泵；返回插入快照（status=queued） */
  dispatch(rdb: Db, input: DispatchInput): AgentRunRow;
  /** 取消：queued/dispatched 直接置 cancelled；running 杀子进程，终态由 finalize 落列 */
  kill(rdb: Db, runId: string): { id: string; status: string };
  getRun(rdb: Db, runId: string): AgentRunRow | undefined;
  listRuns(rdb: Db, issueId: string): AgentRunRow[];
}

export function createTaskQueue(deps: TaskQueueDeps): TaskQueue {
  const maxGlobal = deps.maxGlobal ?? 4;
  const maxPerAgent = deps.maxPerAgent ?? 2;
  const leaseMs = deps.leaseMs ?? 600_000;
  const heartbeatMs = Math.max(1_000, Math.floor(leaseMs / 2));

  const pending: QueueEntry[] = [];
  const running = new Map<string, QueueEntry>();
  let heartbeatTimer: NodeJS.Timeout | null = null;
  // P0-4（卡 f905a47e）：task:* 事件族写入器（session_event + WS 广播）
  const sink = createRunEventSink(deps.broadcast);

  function rowToRun(row: Record<string, unknown>): AgentRunRow {
    return row as unknown as AgentRunRow;
  }

  function getRun(rdb: Db, runId: string): AgentRunRow | undefined {
    const row = rdb.prepare(`SELECT ${RUN_COLUMNS} FROM agent_run WHERE id = ?`).get(runId) as Record<string, unknown> | undefined;
    return row ? rowToRun(row) : undefined;
  }

  function listRuns(rdb: Db, issueId: string): AgentRunRow[] {
    return (rdb.prepare(`SELECT ${RUN_COLUMNS} FROM agent_run WHERE issue_id = ? ORDER BY created_at DESC, id`).all(issueId) as Array<Record<string, unknown>>).map(rowToRun);
  }

  function dispatch(rdb: Db, input: DispatchInput): AgentRunRow {
    const now = Date.now();
    const runId = randomUUID();
    // 同 (issue, cli) 复用最近未归档会话（续接 adapter_session_id），无则新建
    const sessionRow = rdb.transaction((): { sessionId: string; adapterSessionId: string | null; workspaceId: string } => {
      const existing = rdb.prepare(
        `SELECT id, adapter_session_id, workspace_id FROM session WHERE issue_id = ? AND cli = ? AND archived_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1`,
      ).get(input.issueId, input.cli) as { id: string; adapter_session_id: string | null; workspace_id: string } | undefined;
      if (existing) return { sessionId: existing.id, adapterSessionId: existing.adapter_session_id, workspaceId: existing.workspace_id };
      const issue = rdb.prepare('SELECT workspace_id FROM issue WHERE id = ?').get(input.issueId) as { workspace_id: string } | undefined;
      if (!issue) throw new Error(`任务不存在：${input.issueId}`);
      const sessionId = randomUUID();
      rdb.prepare(
        `INSERT INTO session (id, workspace_id, issue_id, cli, model, status, created_at) VALUES (?, ?, ?, ?, ?, '运行中', ?)`,
      ).run(sessionId, issue.workspace_id, input.issueId, input.cli, input.model ?? null, now);
      return { sessionId, adapterSessionId: null, workspaceId: issue.workspace_id };
    }).immediate();

    rdb.transaction(() => {
      rdb.prepare(
        `INSERT INTO agent_run (id, issue_id, session_id, cli, model, prompt, cwd, status, attempt, max_attempts, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', 1, 2, ?)`,
      ).run(runId, input.issueId, sessionRow.sessionId, input.cli, input.model ?? null, input.prompt, input.cwd, now);
    }).immediate();

    sink.append(rdb, { type: 'task:queued', workspace_id: sessionRow.workspaceId, issue_id: input.issueId, run_id: runId, session_id: sessionRow.sessionId });
    pending.push({
      rdb, runId, issueId: input.issueId, workspaceId: sessionRow.workspaceId, cli: input.cli, model: input.model,
      prompt: input.prompt, cwd: input.cwd, sessionId: sessionRow.sessionId,
      adapterSessionId: sessionRow.adapterSessionId, killRequested: false, text: '', handle: null,
    });
    // 下一微任务泵：HTTP 响应仍携带 queued 快照，观察者能看到 queued→running 流转
    queueMicrotask(() => pump());
    return getRun(rdb, runId)!;
  }

  function pump(): void {
    for (let i = 0; i < pending.length && running.size < maxGlobal; ) {
      const entry = pending[i]!;
      if (perAgentRunning(entry.cli) >= maxPerAgent || keyBusy(entry, i)) { i++; continue; }
      pending.splice(i, 1);
      start(entry);
    }
  }

  function perAgentRunning(cli: string): number {
    let n = 0;
    for (const entry of running.values()) if (entry.cli === cli) n++;
    return n;
  }

  /** ClaimAgentTask NOT EXISTS 语义：同 (issue, cli) 已有 running，或同 key 更早的 pending 未跑完时不派发 */
  function keyBusy(entry: QueueEntry, index: number): boolean {
    const key = `${entry.issueId}:${entry.cli}`;
    for (const active of running.values()) if (`${active.issueId}:${active.cli}` === key) return true;
    for (let j = 0; j < index; j++) {
      const earlier = pending[j]!;
      if (`${earlier.issueId}:${earlier.cli}` === key) return true;
    }
    return false;
  }

  function start(entry: QueueEntry): void {
    const now = Date.now();
    // 同链续接：start 时重读 session 的 adapter_session_id（前一 run 可能在排队期间完成并回写）
    const latest = entry.rdb.prepare('SELECT adapter_session_id FROM session WHERE id = ?').get(entry.sessionId) as { adapter_session_id: string | null } | undefined;
    if (latest && latest.adapter_session_id) entry.adapterSessionId = latest.adapter_session_id;
    const claimed = entry.rdb.prepare(
      `UPDATE agent_run SET status = 'dispatched', dispatched_at = ?, lease_expires_at = ?, last_heartbeat_at = ? WHERE id = ? AND status = 'queued'`,
    ).run(now, now + leaseMs, now, entry.runId);
    if (claimed.changes !== 1) return; // 已被 kill 或终态：跳过
    entry.rdb.prepare(`UPDATE agent_run SET status = 'running', started_at = ?, last_heartbeat_at = ? WHERE id = ?`).run(now, now, entry.runId);
    sink.append(entry.rdb, { type: 'task:running', workspace_id: entry.workspaceId, issue_id: entry.issueId, run_id: entry.runId, session_id: entry.sessionId });
    running.set(entry.runId, entry);
    try {
      entry.handle = deps.getAdapter(entry.cli).runTurn({
        cwd: entry.cwd,
        prompt: entry.prompt,
        model: entry.model,
        adapterSessionId: entry.adapterSessionId ?? undefined,
      });
    } catch (err) {
      finalize(entry, { exitCode: 1, adapterSessionId: null }, err instanceof Error ? err.message : String(err));
      return;
    }
    entry.handle!.onEvent((event: UnifiedEvent) => {
      if (event.type === 'text') entry.text += event.delta;
      // P0-4：流式事件 → task:message（text/thinking/tool/error 四类可序列化事件）
      if (event.type === 'text' || event.type === 'thinking' || event.type === 'tool' || event.type === 'error') {
        sink.append(entry.rdb, {
          type: 'task:message', workspace_id: entry.workspaceId, issue_id: entry.issueId,
          run_id: entry.runId, session_id: entry.sessionId, message: event,
        });
      }
    });
    entry.handle!.result.then(
      (result) => { running.delete(entry.runId); finalize(entry, result); },
      (err: unknown) => { running.delete(entry.runId); finalize(entry, { exitCode: 1, adapterSessionId: null }, err instanceof Error ? err.message : String(err)); },
    );
    ensureHeartbeat();
  }

  function finalize(entry: QueueEntry, result: TurnResult, executorError?: string): void {
    const now = Date.now();
    const cancelled = entry.killRequested;
    const failed = !cancelled && (executorError !== undefined || result.exitCode !== 0);
    const status = cancelled ? 'cancelled' : failed ? 'failed' : 'completed';
    const errorText = failed ? executorError ?? ((result.stderrTail ?? []).join('\n').trim() || `退出码 ${result.exitCode}`) : null;
    const failureReason = cancelled ? 'manual' : failed ? 'agent_error' : null;
    const resultJson = JSON.stringify({ text: entry.text, exit_code: result.exitCode, adapter_session_id: result.adapterSessionId });
    let comment: IssueComment | undefined;
    try {
      entry.rdb.transaction(() => {
        entry.rdb.prepare(
          `UPDATE agent_run SET status = ?, completed_at = ?, last_heartbeat_at = ?, failure_reason = ?, error = ?, result = ? WHERE id = ?`,
        ).run(status, now, now, failureReason, errorText, resultJson, entry.runId);
        if (result.adapterSessionId) {
          entry.rdb.prepare(`UPDATE session SET adapter_session_id = ? WHERE id = ?`).run(result.adapterSessionId, entry.sessionId);
        }
        entry.rdb.prepare(`INSERT INTO message (id, session_id, role, content, ts) VALUES (?, ?, 'user', ?, ?)`)
          .run(randomUUID(), entry.sessionId, entry.prompt, now);
        if (entry.text.trim().length > 0) {
          entry.rdb.prepare(`INSERT INTO message (id, session_id, role, content, ts) VALUES (?, ?, 'assistant', ?, ?)`)
            .run(randomUUID(), entry.sessionId, entry.text, now);
        }
        if (errorText) {
          entry.rdb.prepare(`INSERT INTO message (id, session_id, role, content, ts) VALUES (?, ?, 'error', ?, ?)`)
            .run(randomUUID(), entry.sessionId, errorText, now);
        }
      }).immediate();
      comment = storeComment(entry.rdb, entry.issueId, `agent:${entry.cli}`, runComment(status, entry.text, errorText)).comment;
    } catch {
      // 任务/会话行已被删除：run 状态尽力写回（事务内已回滚则保持 running 之外的状态不保证），评论跳过
    }
    // P0-4：终态事件 append 后立即写尽缓冲（REST 回放不落后于 WS 帧）
    sink.append(entry.rdb, {
      type: status === 'completed' ? 'task:completed' : status === 'failed' ? 'task:failed' : 'task:cancelled',
      workspace_id: entry.workspaceId, issue_id: entry.issueId, run_id: entry.runId, session_id: entry.sessionId,
    });
    sink.flush();
    if (comment) {
      deps.broadcast({ type: 'comment.added', comment });
      const issue = getIssue(entry.rdb, entry.issueId);
      if (issue) deps.broadcast({ type: 'issue.changed', issue });
    }
    pump();
  }

  function kill(rdb: Db, runId: string): { id: string; status: string } {
    const row = rdb.prepare('SELECT status FROM agent_run WHERE id = ?').get(runId) as { status: AgentRunRow['status'] } | undefined;
    if (!row) throw new NotFoundError(`run 不存在：${runId}`);
    if (row.status === 'completed' || row.status === 'failed' || row.status === 'cancelled') {
      throw new ConflictError(`run 已结束（${row.status}），无法取消`);
    }
    if (row.status === 'queued' || row.status === 'dispatched') {
      const index = pending.findIndex((p) => p.runId === runId);
      if (index >= 0) {
        const entry = pending.splice(index, 1)[0]!;
        entry.killRequested = true;
        const now = Date.now();
        rdb.prepare(
          `UPDATE agent_run SET status = 'cancelled', completed_at = ?, last_heartbeat_at = ?, lease_expires_at = ?, failure_reason = 'manual' WHERE id = ? AND status IN ('queued','dispatched')`,
        ).run(now, now, now, runId);
        sink.append(rdb, { type: 'task:cancelled', workspace_id: entry.workspaceId, issue_id: entry.issueId, run_id: runId, session_id: entry.sessionId });
        sink.flush();
        pump();
        return { id: runId, status: 'cancelled' };
      }
    }
    const entry = running.get(runId);
    if (!entry || !entry.handle) throw new ConflictError('run 正在收尾，请稍后确认状态');
    entry.killRequested = true;
    void entry.handle.kill();
    return { id: runId, status: 'running' };
  }

  function ensureHeartbeat(): void {
    if (heartbeatTimer) return;
    heartbeatTimer = setInterval(() => {
      const now = Date.now();
      for (const entry of running.values()) {
        entry.rdb.prepare(
          `UPDATE agent_run SET last_heartbeat_at = ?, lease_expires_at = ? WHERE id = ? AND status IN ('dispatched','running')`,
        ).run(now, now + leaseMs, entry.runId);
      }
    }, heartbeatMs);
    heartbeatTimer.unref();
  }

  return { dispatch, kill, getRun, listRuns };
}

function runComment(status: AgentRunRow['status'], text: string, errorText: string | null): string {
  const body = text.trim().length > 0 ? text : '(无文本输出)';
  if (status === 'completed') return body;
  if (status === 'cancelled') return `${body}\n\nrun 已取消`;
  return `${body}\n\nrun 失败：${errorText ?? '未知错误'}`;
}
