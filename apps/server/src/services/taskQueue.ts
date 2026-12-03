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
 * - 会话复用四件套（P0-2，抄 multica GetLastTaskSession / resumeUnsafeFailureReason /
 *   shouldRetryWithFreshSession / retired_session_id）：
 *   1) 续接查询 lastResumableSession：每 (issue, cli) 取最新终态 run 所在会话的 adapter_session_id；
 *   2) 毒化：最新终态 run 的 failure_reason 命中 RESUME_UNSAFE_REASONS 时不复用（会话行保留，换新 adapter 会话）；
 *   3) 降级重跑：续接被拒且零工具输出 → 清 session 重跑一次并评论「上下文已断」；
 *   4) 退役：取消且零输出的会话 session.retired_at 置位，后续派发新建会话行；
 *   5) 派发默认续接；fresh 仅显式参数（dispatch.fresh）或上述降级重跑。
 *
 * 进程内单例语义：一个 createApp 一个执行器实例；重启后 queued run 不自动续跑
 * （单机进程内执行器，重启即视为中断，与 multica waiting_local_directory 语义不同源）。
 */
import { randomUUID } from 'node:crypto';
import type { TurnHandle, TurnResult, UnifiedEvent } from '@agentboard/adapters';
import type { IssueComment, RunSupplementReceipt, ServerWsEvent } from '@agentboard/shared';
import type { Db } from '../db/connection.js';
import { getIssue } from '../db/repos/issue.js';
import { addComment as insertCommentRow } from '../db/repos/comment.js';
import { ConflictError, NotFoundError } from '../errors.js';
import { storeComment } from './comments.js';
import { classifySessionError, type SessionErrorSignal } from './messageSignals.js';
import { createRunEventSink } from './runEvents.js';

/**
 * 续接不安全词表（multica resumeUnsafeFailureReason 等价）：最新终态 run 以这些 reason 失败的会话
 * 不再续接——迭代上限/上下文溢出/续接体过大的会话状态只会原样重放；续接被拒且未能降级重跑的会话同样不再续接。
 * 额度/鉴权/限流是账号或瞬态问题，会话仍可续接。
 */
export const RESUME_UNSAFE_REASONS: ReadonlySet<string> = new Set(['ITERATION_LIMIT', 'CONTEXT_OVERFLOW', 'RESUME_OVERSIZED', 'RESUME_REJECTED']);

/**
 * GetLastTaskSession 等价：返回可续接的 adapter_session_id，无则 null。
 * 只看每会话最新终态 run（旧的健康 run 不能复活已被毒化的会话）；跳过归档与退役（retired_at）会话。
 */
export function lastResumableSession(rdb: Db, issueId: string, cli: string): string | null {
  const row = rdb.prepare(`
    SELECT s.adapter_session_id FROM session s
    WHERE s.issue_id = ? AND s.cli = ? AND s.archived_at IS NULL AND s.retired_at IS NULL
      AND s.adapter_session_id IS NOT NULL
      AND COALESCE((SELECT r.failure_reason FROM agent_run r
                    WHERE r.session_id = s.id AND r.status IN ('completed','failed','cancelled')
                    ORDER BY COALESCE(r.completed_at, r.started_at, r.dispatched_at, r.created_at) DESC LIMIT 1), '')
          NOT IN (${[...RESUME_UNSAFE_REASONS].map(() => '?').join(',')})
    ORDER BY s.created_at DESC, s.id DESC LIMIT 1`).get(issueId, cli, ...RESUME_UNSAFE_REASONS) as { adapter_session_id: string | null } | undefined;
  return row?.adapter_session_id ?? null;
}

/** 降级重跑判定（multica shouldRetryWithFreshSession）：带续接会话、零工具输出、且续接被拒（含续接体过大） */
export function shouldRetryWithFreshSession(priorSessionId: string | undefined, tools: number, errorText: string): boolean {
  if (priorSessionId === undefined || tools > 0) return false;
  const code = classifySessionError(errorText)?.code;
  return code === 'RESUME_REJECTED' || code === 'RESUME_OVERSIZED';
}

export const CONTEXT_BROKEN_COMMENT = '上下文已断：续接会话被拒绝，已改用新会话重跑一次（历史对话未带入）。';

/**
 * P0-3 自动重试白名单（multica retryableReasons 等价）：只有瞬态基础设施失败才自动重试，
 * 鉴权/额度/配置/上下文溢出等终局失败不重试。UNKNOWN_ERROR（裸 Error:/5xx 前缀，语义不明）不在白名单，
 * 保持终局由用户处置。
 */
export const AUTO_RETRY_REASONS: ReadonlySet<string> = new Set(['PROCESS_CRASH', 'PROVIDER_NETWORK', 'RATE_LIMITED']);

/** 信号终止/崩溃的典型退出码（SIGABRT/SIGKILL/SIGSEGV）；负数 = turnRunner 对信号终止的归一 */
const CRASH_EXIT_CODES = new Set([134, 137, 139]);

/** P0-3 #2：进程退出码归类。文本归类未命中时按退出码判进程崩溃（瞬态）；其余退出码视为 agent 终局错误 */
export function classifyProcessExit(exitCode: number): SessionErrorSignal | null {
  if (exitCode < 0 || CRASH_EXIT_CODES.has(exitCode)) return { code: 'PROCESS_CRASH', retryable: true };
  return null;
}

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
  /** 显式新会话：不续接该 (issue, cli) 的上次 adapter 会话 */
  fresh?: boolean;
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
  /** P1-5（卡 ae77b31b）：触发本 run 的评论 id（评论触发路由写入；手动派发为 NULL） */
  trigger_comment_id: string | null;
  /** P1-5：活跃 run 期间合并的追评 id（JSON 数组文本；无追评为 NULL） */
  coalesced_comment_ids: string | null;
  /** P1-7（卡 77a8bc15）：steer 投递能力探测（'steer'=TurnHandle.supplement 可用 / 'after_run'=不支持已降级；未启动为 NULL） */
  supplement_capability: string | null;
  created_at: number;
  dispatched_at: number | null;
  started_at: number | null;
  completed_at: number | null;
}

const RUN_COLUMNS = 'id, issue_id, session_id, cli, model, prompt, cwd, status, attempt, max_attempts, failure_reason, error, result, lease_expires_at, last_heartbeat_at, trigger_comment_id, coalesced_comment_ids, supplement_capability, created_at, dispatched_at, started_at, completed_at';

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
  fresh: boolean;
  /** 本次 runTurn 实际传入的续接会话；undefined = 新会话 */
  adapterSessionId?: string;
  tools: number;
  errorEvents: string[];
  killRequested: boolean;
  text: string;
  handle: TurnHandle | null;
}

export interface TaskQueue {
  /** 建 run（queued）并异步入泵；返回插入快照（status=queued） */
  dispatch(rdb: Db, input: DispatchInput): AgentRunRow;
  /** 取消：queued/dispatched 直接置 cancelled；running 杀子进程，终态由 finalize 落列 */
  kill(rdb: Db, runId: string): { id: string; status: string };
  /** P1-5（卡 ae77b31b）：活跃 run 合并追评（multica comment.go:2182 coalesce 的简化版） */
  coalesce(rdb: Db, runId: string, commentId: string, content: string): void;
  /** P1-7（卡 77a8bc15）：运行中 run 收追加输入（steer）；适配器不支持 → pending 排队下一轮 */
  supplement(rdb: Db, runId: string, commentId: string | null, content: string): RunSupplementReceipt;
  /** P1-7：失败回执重投 */
  retrySupplement(rdb: Db, issueId: string, supplementId: string): RunSupplementReceipt;
  /** P1-7：按 issue 列回执（徽标/重投定位） */
  listSupplements(rdb: Db, issueId: string): RunSupplementReceipt[];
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
    // 同 (issue, cli) 复用最近未归档、未退役会话行；续接哪个 adapter 会话由 start 时按终态 run 决定
    const sessionRow = rdb.transaction((): { sessionId: string; workspaceId: string } => {
      const existing = rdb.prepare(
        `SELECT id, workspace_id FROM session WHERE issue_id = ? AND cli = ? AND archived_at IS NULL AND retired_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1`,
      ).get(input.issueId, input.cli) as { id: string; workspace_id: string } | undefined;
      if (existing) return { sessionId: existing.id, workspaceId: existing.workspace_id };
      const issue = rdb.prepare('SELECT workspace_id FROM issue WHERE id = ?').get(input.issueId) as { workspace_id: string } | undefined;
      if (!issue) throw new Error(`任务不存在：${input.issueId}`);
      const sessionId = randomUUID();
      rdb.prepare(
        `INSERT INTO session (id, workspace_id, issue_id, cli, model, status, created_at) VALUES (?, ?, ?, ?, ?, '运行中', ?)`,
      ).run(sessionId, issue.workspace_id, input.issueId, input.cli, input.model ?? null, now);
      return { sessionId, workspaceId: issue.workspace_id };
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
      prompt: input.prompt, cwd: input.cwd, sessionId: sessionRow.sessionId, fresh: input.fresh === true,
      tools: 0, errorEvents: [], killRequested: false, text: '', handle: null,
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
    // 同链续接：start 时按终态 run 决定续接哪个 adapter 会话（前一 run 可能在排队期间完成并回写；
    // 毒化/退役会话由 lastResumableSession 过滤）
    if (!entry.fresh) entry.adapterSessionId = lastResumableSession(entry.rdb, entry.issueId, entry.cli) ?? undefined;
    const claimed = entry.rdb.prepare(
      `UPDATE agent_run SET status = 'dispatched', dispatched_at = ?, lease_expires_at = ?, last_heartbeat_at = ? WHERE id = ? AND status = 'queued'`,
    ).run(now, now + leaseMs, now, entry.runId);
    if (claimed.changes !== 1) return; // 已被 kill 或终态：跳过
    entry.rdb.prepare(`UPDATE agent_run SET status = 'running', started_at = ?, last_heartbeat_at = ? WHERE id = ?`).run(now, now, entry.runId);
    sink.append(entry.rdb, { type: 'task:running', workspace_id: entry.workspaceId, issue_id: entry.issueId, run_id: entry.runId, session_id: entry.sessionId });
    // P1-7：after_run 排队的补充输入并入本轮 prompt（run 启动即视为投递成功）
    const queuedSupplements = entry.rdb.prepare(
      `SELECT s.id, s.content, s.comment_id FROM run_supplement s JOIN agent_run r ON r.id = s.run_id
       WHERE r.issue_id = ? AND r.cli = ? AND s.status = 'pending' ORDER BY s.created_at, s.id`,
    ).all(entry.issueId, entry.cli) as Array<{ id: string; content: string; comment_id: string | null }>;
    if (queuedSupplements.length > 0) {
      entry.prompt = `${entry.prompt}${queuedSupplements.map((row) => `\n\n---\n后续评论：\n${row.content}`).join('')}`;
      entry.rdb.prepare(`UPDATE agent_run SET prompt = ? WHERE id = ?`).run(entry.prompt, entry.runId);
      entry.rdb.prepare(
        `UPDATE run_supplement SET status = 'delivered', delivered_at = ?, updated_at = ? WHERE status = 'pending' AND id IN (${queuedSupplements.map(() => '?').join(',')})`,
      ).run(now, now, ...queuedSupplements.map((row) => row.id));
      broadcastSupplementChanged(entry.issueId, queuedSupplements.map((row) => row.comment_id));
    }
    running.set(entry.runId, entry);
    launch(entry);
    ensureHeartbeat();
  }

  /** 起一次 adapter turn 并挂事件/结果回调（首次 start 与降级重跑共用） */
  function launch(entry: QueueEntry): void {
    try {
      entry.handle = deps.getAdapter(entry.cli).runTurn({
        cwd: entry.cwd,
        prompt: entry.prompt,
        model: entry.model,
        adapterSessionId: entry.adapterSessionId,
      });
    } catch (err) {
      finalize(entry, { exitCode: 1, adapterSessionId: null }, err instanceof Error ? err.message : String(err));
      return;
    }
    // P1-7：能力探测结果落 run 行（'steer'=可注入 / 'after_run'=不支持已降级）
    entry.rdb.prepare(`UPDATE agent_run SET supplement_capability = ? WHERE id = ?`)
      .run(entry.handle!.supplement !== undefined ? 'steer' : 'after_run', entry.runId);
    entry.handle!.onEvent((event: UnifiedEvent) => {
      if (event.type === 'text') entry.text += event.delta;
      // 只有发起阶段计入工具输出数；结果事件是同一调用的回执，计入会污染降级重跑判定
      if (event.type === 'tool' && event.phase !== 'result') entry.tools++;
      if (event.type === 'error') entry.errorEvents.push(event.message);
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
  }

  function finalize(entry: QueueEntry, result: TurnResult, executorError?: string): void {
    const now = Date.now();
    const cancelled = entry.killRequested;
    const failed = !cancelled && (executorError !== undefined || result.exitCode !== 0);
    const errorText = failed ? errorTextOf(result, executorError) : null;
    if (errorText !== null && shouldRetryWithFreshSession(entry.adapterSessionId, entry.tools, [errorText, ...entry.errorEvents].join('\n'))) {
      retryFresh(entry, errorText);
      return;
    }
    const status = cancelled ? 'cancelled' : failed ? 'failed' : 'completed';
    // P0-3 失败归类：先按文本词表，未命中再按退出码判进程崩溃；都没有落 agent_error（终局）
    const failureSignal = failed
      ? classifySessionError([errorText, ...entry.errorEvents].join('\n')) ?? classifyProcessExit(result.exitCode)
      : null;
    // P0-3 自动重试：白名单瞬态失败且未达 max_attempts → 同 run attempt+1 重试（保留会话，multica MaybeRetryFailedTask）
    if (failureSignal && AUTO_RETRY_REASONS.has(failureSignal.code)) {
      const run = getRun(entry.rdb, entry.runId);
      if (run && run.attempt < run.max_attempts) {
        retryTransient(entry, result, errorText ?? '');
        return;
      }
    }
    // 失败归类：命中词表落码（RESUME_UNSAFE_REASONS 成员供续接查询过滤），否则 agent_error
    const failureReason = cancelled ? 'manual' : failed
      ? failureSignal?.code ?? 'agent_error'
      : null;
    const resultJson = JSON.stringify({ text: entry.text, exit_code: result.exitCode, adapter_session_id: result.adapterSessionId });
    // P1-7（multica settle_terminal_task_supplements 等价）：run 终态时正在注入的回执无法再完成 → failed turn_ended；
    // pending（after_run 排队）保留，等下一轮 run start 并入 prompt。
    const unsettled = entry.rdb.prepare(
      `UPDATE run_supplement SET status = 'failed', failure_reason = 'turn_ended', updated_at = ? WHERE run_id = ? AND status = 'delivering' RETURNING comment_id`,
    ).all(now, entry.runId) as Array<{ comment_id: string | null }>;
    broadcastSupplementChanged(entry.issueId, unsettled.map((row) => row.comment_id));
    let comment: IssueComment | undefined;
    try {
      entry.rdb.transaction(() => {
        entry.rdb.prepare(
          `UPDATE agent_run SET status = ?, completed_at = ?, last_heartbeat_at = ?, failure_reason = ?, error = ?, result = ? WHERE id = ?`,
        ).run(status, now, now, failureReason, errorText, resultJson, entry.runId);
        if (result.adapterSessionId) {
          entry.rdb.prepare(`UPDATE session SET adapter_session_id = ? WHERE id = ?`).run(result.adapterSessionId, entry.sessionId);
        }
        // 退役：取消且零输出（无文本、无工具）的会话永久退役，后续派发不再复用
        if (cancelled && entry.text.trim().length === 0 && entry.tools === 0) {
          entry.rdb.prepare(`UPDATE session SET retired_at = ? WHERE id = ?`).run(now, entry.sessionId);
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
    if (status === 'failed') rollbackIssueOnFailure(entry, failureReason ?? 'agent_error');
    if (comment) {
      deps.broadcast({ type: 'comment.added', comment });
      const issue = getIssue(entry.rdb, entry.issueId);
      if (issue) deps.broadcast({ type: 'issue.changed', issue });
    }
    pump();
  }

  /**
   * 降级重跑（P0-2 #3）：续接被拒且零工具输出 → 清 session 的 adapter 会话，同一 run 行 attempt+1 重跑一次，
   * 并落评论告知上下文已断。重跑后 entry.adapterSessionId 为空，finalize 不会再次降级。
   */
  function retryFresh(entry: QueueEntry, errorText: string): void {
    const now = Date.now();
    entry.rdb.prepare(
      `UPDATE agent_run SET attempt = attempt + 1, last_heartbeat_at = ?, lease_expires_at = ? WHERE id = ?`,
    ).run(now, now + leaseMs, entry.runId);
    entry.rdb.prepare(`UPDATE session SET adapter_session_id = NULL WHERE id = ?`).run(entry.sessionId);
    sink.append(entry.rdb, {
      type: 'task:message', workspace_id: entry.workspaceId, issue_id: entry.issueId,
      run_id: entry.runId, session_id: entry.sessionId, message: { type: 'error', message: errorText },
    });
    sink.append(entry.rdb, { type: 'task:running', workspace_id: entry.workspaceId, issue_id: entry.issueId, run_id: entry.runId, session_id: entry.sessionId });
    try {
      const comment = storeComment(entry.rdb, entry.issueId, `agent:${entry.cli}`, CONTEXT_BROKEN_COMMENT).comment;
      deps.broadcast({ type: 'comment.added', comment });
    } catch {
      // 任务已删除：评论跳过，重跑继续
    }
    entry.adapterSessionId = undefined;
    entry.text = '';
    entry.tools = 0;
    entry.errorEvents = [];
    launch(entry);
  }

  /**
   * P0-3 瞬态自动重试（multica MaybeRetryFailedTask）：白名单瞬态失败 → 同 run attempt+1 重跑，
   * 保留 adapter 会话（崩溃/断流/限流不改写会话状态，续接安全，与降级重跑 retryFresh 相反）。
   * 无退避延迟：进程内执行器立即重排（multica retryDelayForAttempt 暂缓，P0 不需要）。
   */
  function retryTransient(entry: QueueEntry, result: TurnResult, errorText: string): void {
    const now = Date.now();
    entry.rdb.prepare(
      `UPDATE agent_run SET attempt = attempt + 1, last_heartbeat_at = ?, lease_expires_at = ? WHERE id = ?`,
    ).run(now, now + leaseMs, entry.runId);
    // 失败轮已产出的 adapter 会话照常落行（终态写本来会做），供本次重试续接与后续派发查询
    if (result.adapterSessionId) {
      entry.adapterSessionId = result.adapterSessionId;
      entry.rdb.prepare(`UPDATE session SET adapter_session_id = ? WHERE id = ?`).run(result.adapterSessionId, entry.sessionId);
    }
    sink.append(entry.rdb, {
      type: 'task:message', workspace_id: entry.workspaceId, issue_id: entry.issueId,
      run_id: entry.runId, session_id: entry.sessionId, message: { type: 'error', message: errorText },
    });
    sink.append(entry.rdb, { type: 'task:running', workspace_id: entry.workspaceId, issue_id: entry.issueId, run_id: entry.runId, session_id: entry.sessionId });
    sink.flush();
    entry.text = '';
    entry.tools = 0;
    entry.errorEvents = [];
    launch(entry);
  }

  /**
   * P0-3 #3：终局失败且无活跃 run 时，无主「进行中」卡退回待规划（对齐 multica 失败回滚 issue 状态；
   * 语义协调：被占用的卡不动——占用者的 claim/fail 流程管状态，自动回滚不抢占用者的卡）。
   */
  function rollbackIssueOnFailure(entry: QueueEntry, reason: string): void {
    let comment: IssueComment | undefined;
    try {
      comment = entry.rdb.transaction(() => {
        const active = entry.rdb.prepare(
          `SELECT COUNT(*) AS n FROM agent_run WHERE issue_id = ? AND status IN ('queued','dispatched','running')`,
        ).get(entry.issueId) as { n: number };
        if (active.n > 0) return undefined;
        const issue = getIssue(entry.rdb, entry.issueId);
        if (!issue || issue.status !== '进行中' || issue.claimed_by !== null) return undefined;
        entry.rdb.prepare(
          `UPDATE issue SET status = '待规划', session_id = NULL, last_seen_comment_id = NULL,
             updated_at = MAX(?, updated_at + 1) WHERE id = ? AND status = '进行中' AND claimed_by IS NULL`,
        ).run(Date.now(), entry.issueId);
        const inserted = insertCommentRow(entry.rdb, {
          issue_id: entry.issueId, author: 'system',
          content: `run 终局失败（${reason}）且无活跃 run：自动退回待规划。`,
        });
        return inserted;
      }).immediate();
    } catch {
      // 任务已删除：回滚跳过
    }
    if (comment) {
      deps.broadcast({ type: 'comment.added', comment });
      const issue = getIssue(entry.rdb, entry.issueId);
      if (issue) deps.broadcast({ type: 'issue.changed', issue });
    }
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

  /**
   * P1-5（卡 ae77b31b）：活跃 run 合并追评（multica comment.go:2182 resolveCommentTriggerEnqueue 的简化版）。
   * queued：追评并入 prompt（run 启动前 agent 可见）；dispatched/running：只记 coalesced_comment_ids，
   * 追评投递归 P1-7 supplement（卡 77a8bc15，routeCommentTriggers 分流）。// ponytail: 无 maxAttempts 重试循环——
   * 进程内单线程写路径无并发翻状态；coalesced_comment_ids 无上限，追评速率受人工输入限制；thread 级桶（multica 452）待执行器按线程并行时再补。
   */
  function coalesce(rdb: Db, runId: string, commentId: string, content: string): void {
    const row = rdb.prepare('SELECT prompt, status, coalesced_comment_ids FROM agent_run WHERE id = ?')
      .get(runId) as { prompt: string; status: string; coalesced_comment_ids: string | null } | undefined;
    if (!row) return; // run 已被删除：追评记账跳过
    const ids: string[] = JSON.parse(row.coalesced_comment_ids ?? '[]');
    ids.push(commentId);
    const prompt = row.status === 'queued' ? `${row.prompt}\n\n---\n后续评论：\n${content}` : row.prompt;
    rdb.prepare('UPDATE agent_run SET prompt = ?, coalesced_comment_ids = ? WHERE id = ?').run(prompt, JSON.stringify(ids), runId);
    // 仍在 pending 队列的 run：同步内存 prompt（entry.prompt 在 start→launch 时才生效）
    const entry = pending.find((p) => p.runId === runId);
    if (entry && row.status === 'queued') entry.prompt = prompt;
  }

  /** P1-7：回执变化 → 失效前端 supplements 查询（过滤 null，空列表不广播） */
  function broadcastSupplementChanged(issueId: string, commentIds: Array<string | null>): void {
    const ids = commentIds.filter((id): id is string => id !== null);
    if (ids.length > 0) deps.broadcast({ type: 'supplement.changed', issue_id: issueId, comment_ids: ids });
  }

  /** run_supplement 行 → 回执（agent/cli 从承接 run 行带出） */
  function receiptOf(row: { id: string; run_id: string; comment_id: string | null; cli: string; status: string; failure_reason: string | null; delivered_at: number | null }): RunSupplementReceipt {
    return { id: row.id, comment_id: row.comment_id, task_id: row.run_id, agent: row.cli, status: row.status as RunSupplementReceipt['status'], failure_reason: row.failure_reason, delivered_at: row.delivered_at };
  }

  function listSupplements(rdb: Db, issueId: string): RunSupplementReceipt[] {
    return (rdb.prepare(
      `SELECT s.id, s.run_id, s.comment_id, r.cli, s.status, s.failure_reason, s.delivered_at
       FROM run_supplement s JOIN agent_run r ON r.id = s.run_id
       WHERE s.issue_id = ? ORDER BY s.created_at, s.id`,
    ).all(issueId) as Array<Parameters<typeof receiptOf>[0]>).map(receiptOf);
  }

  /** P1-7（卡 77a8bc15）：运行中 run 收追加输入（steer）。可注入 → delivering 并异步投递（httpMutation
   * 要求 mutate 同步返回，异步续体只落库 + 广播）；不支持 → pending 排队下一轮（multica 538 receipt 语义） */
  function supplement(rdb: Db, runId: string, commentId: string | null, content: string): RunSupplementReceipt {
    const run = getRun(rdb, runId);
    if (!run) throw new NotFoundError(`run 不存在：${runId}`);
    if (run.status !== 'running' && run.status !== 'dispatched') {
      throw new ConflictError(`run 已结束（${run.status}），无法追加`);
    }
    const entry = running.get(runId);
    const inject = entry?.handle?.supplement !== undefined ? entry.handle.supplement.bind(entry.handle) : null;
    const now = Date.now();
    const id = randomUUID();
    // 能力落 run 行（'steer'=可注入 / 'after_run'=不支持已降级）
    rdb.prepare(`UPDATE agent_run SET supplement_capability = ? WHERE id = ?`).run(inject === null ? 'after_run' : 'steer', runId);
    rdb.prepare(
      `INSERT INTO run_supplement (id, run_id, issue_id, comment_id, content, status, attempt_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'delivering', 1, ?, ?)`,
    ).run(id, runId, run.issue_id, commentId, content, now, now);
    if (inject === null) {
      // after_run 降级：停在 pending，下一轮 run start 时并入 prompt 并置 delivered
      rdb.prepare(`UPDATE run_supplement SET status = 'pending', updated_at = ? WHERE id = ?`).run(now, id);
      broadcastSupplementChanged(run.issue_id, [commentId]);
      return { id, comment_id: commentId, task_id: runId, agent: run.cli, status: 'pending', failure_reason: null, delivered_at: null };
    }
    broadcastSupplementChanged(run.issue_id, [commentId]);
    void inject(content).then(
      () => settleSupplement(rdb, id, 'delivered', null),
      (err: unknown) => settleSupplement(rdb, id, 'failed', err instanceof Error ? err.message : String(err)),
    );
    return { id, comment_id: commentId, task_id: runId, agent: run.cli, status: 'delivering', failure_reason: null, delivered_at: null };
  }

  /** 投递结算：只收敛 delivering 行（run 终态先落 turn_ended 时迟到投递不覆盖 failed） */
  function settleSupplement(rdb: Db, id: string, status: 'delivered' | 'failed', reason: string | null): void {
    const now = Date.now();
    const row = rdb.prepare(
      `UPDATE run_supplement SET status = ?, failure_reason = ?, updated_at = ?, delivered_at = ? WHERE id = ? AND status = 'delivering' RETURNING issue_id, comment_id`,
    ).get(status, reason, now, status === 'delivered' ? now : null, id) as { issue_id: string; comment_id: string | null } | undefined;
    if (row) broadcastSupplementChanged(row.issue_id, [row.comment_id]);
  }

  /** P1-7：失败回执重投；run 已结束则拒绝（重投无承接轮） */
  function retrySupplement(rdb: Db, issueId: string, supplementId: string): RunSupplementReceipt {
    const row = rdb.prepare(
      `SELECT s.*, r.cli FROM run_supplement s JOIN agent_run r ON r.id = s.run_id WHERE s.id = ? AND s.issue_id = ?`,
    ).get(supplementId, issueId) as (Parameters<typeof receiptOf>[0] & { content: string }) | undefined;
    if (!row) throw new NotFoundError(`回执不存在：${supplementId}`);
    if (row.status !== 'failed') throw new ConflictError(`回执状态 ${row.status} 不可重投`);
    const run = getRun(rdb, row.run_id);
    if (!run || (run.status !== 'running' && run.status !== 'dispatched')) {
      throw new ConflictError('run 已结束，无法重投');
    }
    const entry = running.get(row.run_id);
    const inject = entry?.handle?.supplement !== undefined ? entry.handle.supplement.bind(entry.handle) : null;
    const now = Date.now();
    if (inject === null) {
      rdb.prepare(`UPDATE run_supplement SET status = 'pending', failure_reason = NULL, attempt_count = attempt_count + 1, updated_at = ? WHERE id = ?`).run(now, row.id);
      broadcastSupplementChanged(run.issue_id, [row.comment_id]);
      return receiptOf({ ...row, status: 'pending', failure_reason: null, delivered_at: null });
    }
    rdb.prepare(`UPDATE run_supplement SET status = 'delivering', failure_reason = NULL, attempt_count = attempt_count + 1, updated_at = ? WHERE id = ?`).run(now, row.id);
    broadcastSupplementChanged(run.issue_id, [row.comment_id]);
    void inject(row.content).then(
      () => settleSupplement(rdb, row.id, 'delivered', null),
      (err: unknown) => settleSupplement(rdb, row.id, 'failed', err instanceof Error ? err.message : String(err)),
    );
    return receiptOf({ ...row, status: 'delivering', failure_reason: null, delivered_at: null });
  }

  return { dispatch, kill, coalesce, supplement, retrySupplement, listSupplements, getRun, listRuns };
}

function errorTextOf(result: TurnResult, executorError?: string): string | null {
  return executorError ?? ((result.stderrTail ?? []).join('\n').trim() || `退出码 ${result.exitCode}`);
}

function runComment(status: AgentRunRow['status'], text: string, errorText: string | null): string {
  const body = text.trim().length > 0 ? text : '(无文本输出)';
  if (status === 'completed') return body;
  if (status === 'cancelled') return `${body}\n\nrun 已取消`;
  return `${body}\n\nrun 失败：${errorText ?? '未知错误'}`;
}
