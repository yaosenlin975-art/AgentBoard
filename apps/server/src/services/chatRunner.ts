/**
 * chat 私聊域执行器（卡 3699c9e5）：按 chat_session 串行的人机私聊 run。
 *
 * 与 taskQueue（卡 08c3cc81）同模式瘦身为私聊语义：
 * - 无 issue / 评论 / 追评 / 租约心跳 / 自动重试 / 降级重跑——私聊轮由用户逐轮驱动；
 * - 串行：同 chat_session 同时只允许一个 run。路由层先调 `reclaim` 再按 DB 计数守卫；
 *   内存 Map 是活跃集的权威，DB 里不在 Map 的 queued/running 是重启遗留，reclaim 置 failed；
 * - 续接：chat_session.session_id → session.adapter_session_id 传 CLI；终态回填两处；
 * - 消息：user（prompt）先行落库，终态落 assistant（聚合文本）/ error；全部带 run_id
 *   供前端 live/落库共享 key `task:<run_id>`；
 * - 退款：cancelled 且零文本输出 → 删除本轮 user message（前端把 prompt 回填输入框）；
 * - WS：流式 `chat:message`（透传适配器事件）+ 终态 `chat:status`；不落 session_event
 *   （回放走 REST 消息列表）。
 */
import { randomUUID } from 'node:crypto';
import { bindAttachmentsToSession } from '../db/repos/attachment.js';
import type { TurnHandle, TurnResult, UnifiedEvent } from '@agentboard/adapters';
import type { ServerWsEvent, TaskEventMessage } from '@agentboard/shared';
import type { Db } from '../db/connection.js';
import { ConflictError, NotFoundError } from '../errors.js';

/** UnifiedEvent → 前端可序列化的 TaskEventMessage（ask/end 不透传：私聊流不展示提问卡片） */
function toTaskEventMessage(event: UnifiedEvent): TaskEventMessage | null {
  if (event.type === 'text' || event.type === 'thinking' || event.type === 'error') {
    return event;
  }
  if (event.type === 'tool') {
    return { type: 'tool', name: event.name, input: event.input, call_id: event.call_id, phase: event.phase, output: event.output };
  }
  return null;
}

export interface ChatRunnerDeps {
  getAdapter: (cliId: string) => import('@agentboard/adapters').AgentAdapter;
  broadcast: (event: ServerWsEvent) => void;
}

export interface ChatStartInput {
  rdb: Db;
  chatSessionId: string;
  workspaceId: string;
  prompt: string;
  cli: string;
  model?: string;
  cwd: string;
  /** 卡 78654cab：本轮携带的图片附件（已由路由校验并绑定到工作区） */
  attachments?: ChatImageAttachment[];
}

export type ChatImageMime = 'image/png' | 'image/jpeg' | 'image/webp';

export interface ChatImageAttachment {
  id: string;
  path: string;
  mimeType: ChatImageMime;
}

interface ChatEntry {
  rdb: Db;
  runId: string;
  chatSessionId: string;
  workspaceId: string;
  sessionId: string;
  handle: TurnHandle | null;
  killRequested: boolean;
  text: string;
  /** 适配器 error 事件最新一条（stderr 为空时兜底进终态错误，避免裸「退出码 1」掩盖真实原因） */
  lastErrorEvent: string | null;
}

export interface ChatRunner {
  /** 建 chat_run（queued）+ user message 并异步起 turn；串行由调用方先 reclaim + 计数守卫 */
  start(input: ChatStartInput): { runId: string };
  /** 重启遗留回收：把不在内存活跃集的 queued/running run 置 failed */
  reclaim(rdb: Db, chatSessionId: string): void;
  /** 取消：杀子进程，终态由 finalize 落列 */
  stop(rdb: Db, runId: string): void;
}

export function createChatRunner(deps: ChatRunnerDeps): ChatRunner {
  const running = new Map<string, ChatEntry>();

  function reclaim(rdb: Db, chatSessionId: string): void {
    const rows = rdb.prepare(
      `SELECT id FROM chat_run WHERE chat_session_id = ? AND status IN ('queued','running')`,
    ).all(chatSessionId) as Array<{ id: string }>;
    const stale = rows.filter((row) => !running.has(row.id));
    if (stale.length === 0) return;
    const now = Date.now();
    rdb.transaction(() => {
      for (const row of stale) {
        rdb.prepare(
          `UPDATE chat_run SET status = 'failed', error = '服务重启中断', completed_at = ? WHERE id = ? AND status IN ('queued','running')`,
        ).run(now, row.id);
      }
    }).immediate();
  }

  function start(input: ChatStartInput): { runId: string } {
    const now = Date.now();
    const runId = randomUUID();
    const entry: ChatEntry = {
      rdb: input.rdb, runId, chatSessionId: input.chatSessionId, workspaceId: input.workspaceId,
      sessionId: '', handle: null, killRequested: false, text: '', lastErrorEvent: null,
    };
    input.rdb.transaction(() => {
      // 懒建/复用 session（issue_id=NULL）：chat_session.session_id 指向的行被删时重建
      const link = input.rdb.prepare(
        `SELECT s.id AS sid FROM chat_session c JOIN session s ON s.id = c.session_id WHERE c.id = ?`,
      ).get(input.chatSessionId) as { sid: string } | undefined;
      if (link) {
        entry.sessionId = link.sid;
      } else {
        entry.sessionId = randomUUID();
        input.rdb.prepare(
          `INSERT INTO session (id, workspace_id, issue_id, cli, model, status, created_at) VALUES (?, ?, NULL, ?, ?, '运行中', ?)`,
        ).run(entry.sessionId, input.workspaceId, input.cli, input.model ?? null, now);
      input.rdb.prepare(`UPDATE chat_session SET session_id = ? WHERE id = ?`).run(entry.sessionId, input.chatSessionId);
      }
      if (input.attachments !== undefined && input.attachments.length > 0) {
        bindAttachmentsToSession(input.rdb, input.workspaceId, entry.sessionId, input.attachments.map((item) => item.id), now);
      }
      input.rdb.prepare(
        `INSERT INTO chat_run (id, chat_session_id, prompt, status, created_at) VALUES (?, ?, ?, 'queued', ?)`,
      ).run(runId, input.chatSessionId, input.prompt, now);
      input.rdb.prepare(
        `INSERT INTO message (id, session_id, role, content, ts, run_id) VALUES (?, ?, 'user', ?, ?, ?)`,
      ).run(randomUUID(), entry.sessionId, input.prompt, now, runId);
    }).immediate();
    running.set(runId, entry);
    void launch(entry, input);
    return { runId };
  }

  async function launch(entry: ChatEntry, input: ChatStartInput): Promise<void> {
    // 续接：chat_session.session_id → session.adapter_session_id（start 后 chat_session 已指向有效行）
    const link = entry.rdb.prepare(
      `SELECT s.adapter_session_id FROM chat_session c JOIN session s ON s.id = c.session_id WHERE c.id = ?`,
    ).get(entry.chatSessionId) as { adapter_session_id: string | null } | undefined;
    const adapterSessionId = link?.adapter_session_id ?? undefined;
    entry.rdb.prepare(`UPDATE chat_run SET status = 'running' WHERE id = ? AND status = 'queued'`).run(entry.runId);
    try {
      entry.handle = deps.getAdapter(input.cli).runTurn({
        cwd: input.cwd,
        prompt: input.prompt,
        model: input.model,
        adapterSessionId,
        attachments: input.attachments?.map(({ path, mimeType }) => ({ path, mimeType })),
      });
    } catch (err) {
      finalize(entry, { exitCode: 1, adapterSessionId: null }, err instanceof Error ? err.message : String(err));
      return;
    }
    entry.handle.onEvent((event: UnifiedEvent) => {
      if (event.type === 'text') entry.text += event.delta;
      if (event.type === 'error') entry.lastErrorEvent = event.message;
      const message = toTaskEventMessage(event);
      if (message !== null) {
        deps.broadcast({
          type: 'chat:message',
          workspace_id: entry.workspaceId,
          chat_session_id: entry.chatSessionId,
          run_id: entry.runId,
          message,
        });
      }
    });
    entry.handle.result.then(
      (result) => finalize(entry, result),
      (err: unknown) => finalize(entry, { exitCode: 1, adapterSessionId: null }, err instanceof Error ? err.message : String(err)),
    );
  }

  function finalize(entry: ChatEntry, result: TurnResult, executorError?: string): void {
    const now = Date.now();
    const cancelled = entry.killRequested;
    const failed = !cancelled && (executorError !== undefined || result.exitCode !== 0);
    const errorText = executorError
      ?? ((result.stderrTail ?? []).join('\n').trim() || entry.lastErrorEvent || (failed ? `退出码 ${result.exitCode}` : ''));
    const status = cancelled ? 'cancelled' : failed ? 'failed' : 'completed';
    entry.rdb.transaction(() => {
      entry.rdb.prepare(
        `UPDATE chat_run SET status = ?, error = ?, completed_at = ? WHERE id = ?`,
      ).run(status, status === 'completed' ? null : errorText || null, now, entry.runId);
      if (result.adapterSessionId && entry.sessionId !== '') {
        entry.rdb.prepare(`UPDATE session SET adapter_session_id = ? WHERE id = ?`).run(result.adapterSessionId, entry.sessionId);
      }
      if (entry.text.trim().length > 0) {
        entry.rdb.prepare(
          `INSERT INTO message (id, session_id, role, content, ts, run_id) VALUES (?, ?, 'assistant', ?, ?, ?)`,
        ).run(randomUUID(), entry.sessionId, entry.text, now, entry.runId);
      }
      if (failed && errorText !== '') {
        entry.rdb.prepare(
          `INSERT INTO message (id, session_id, role, content, ts, run_id) VALUES (?, ?, 'error', ?, ?, ?)`,
        ).run(randomUUID(), entry.sessionId, errorText, now, entry.runId);
      }
      // 退款：取消且零输出 → 删除本轮 user message（前端把 prompt 回填输入框，链路无痕）
      if (cancelled && entry.text.trim().length === 0) {
        entry.rdb.prepare(`DELETE FROM message WHERE run_id = ? AND role = 'user'`).run(entry.runId);
      }
    }).immediate();
    running.delete(entry.runId);
    deps.broadcast({
      type: 'chat:status',
      workspace_id: entry.workspaceId,
      chat_session_id: entry.chatSessionId,
      run_id: entry.runId,
      status,
      ...(status === 'completed' || errorText === '' ? {} : { error: errorText }),
    });
  }

  function stop(rdb: Db, runId: string): void {
    const row = rdb.prepare(`SELECT status FROM chat_run WHERE id = ?`).get(runId) as { status: string } | undefined;
    if (!row) throw new NotFoundError(`chat run 不存在：${runId}`);
    if (row.status === 'completed' || row.status === 'failed' || row.status === 'cancelled') {
      throw new ConflictError(`chat run 已结束（${row.status}），无法取消`);
    }
    const entry = running.get(runId);
    if (!entry || !entry.handle) throw new ConflictError('chat run 正在收尾，请稍后确认状态');
    entry.killRequested = true;
    void entry.handle.kill();
  }

  return { start, reclaim, stop };
}
