/**
 * chat 私聊域路由（卡 3699c9e5）：挂 `/chat`。与 issue 绑定会话域（sessionRoutes 等）完全隔离。
 * 卡 30827ee1/f57aac5a：PATCH /sessions/:id（title/archived/pinned/model 局部更新）；GET 列表响应补 meta（archived/pinned → boolean）。
 *
 * - `chat_session` 每用户 × 每 CLI 一个（UNIQUE 收敛），upsert 幂等；
 * - POST /:id/messages：reclaim 重启遗留 → DB 串行守卫（queued/running 计数）→ runner.start；
 * - POST /runs/:id/stop：取消；若 run 尚无 assistant/error 落库 → `{refunded:true, content}`
 *   （user message 由 runner.finalize 退款删除，前端把 content 回填输入框）；
 * - 身份固定 user（DEFAULT_ACTOR）；cwd 派发时快照工作区本地路径。
 */
import { randomUUID } from 'node:crypto';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { getWorkspace, listWorkspaces } from '../../db/repos/workspace.js';
import type { Db } from '../../db/connection.js';
import { ApiError, ConflictError, NotFoundError, ValidationError } from '../../errors.js';
import { getCachedClis } from '../../services/cliDetect.js';
import { createChatRunner, type ChatRunner } from '../../services/chatRunner.js';
import { getWorkspaceAttachment } from '../../db/repos/attachment.js';
import type { AttachmentStore } from '../../services/attachments.js';
import { zhZodIssue } from '../zod.js';

export interface ChatRouterDeps {
  /** 中心库（workspace 行解析） */
  db: Db;
  broadcast: (event: import('@agentboard/shared').ServerWsEvent) => void;
  getAdapter: (cliId: string) => import('@agentboard/adapters').AgentAdapter;
  /** 未知工作区 404；归档 409 */
  requireWorkspaceRow: (workspaceId: string) => { id: string; path: string; dbMode: string };
  dbForWorkspace: (workspaceId: string) => Db;
  /** 卡 78654cab：聊天图片附件的文件路径解析 */
  attachments: AttachmentStore;
}

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new ValidationError(zhZodIssue(result.error.issues[0] ?? {}));
  }
  return result.data;
}

function requireWorkspaceId(req: Request): string {
  const value = req.body?.workspace_id ?? req.query.workspace ?? req.query.workspace_id;
  if (typeof value !== 'string' || value === '') {
    throw new ValidationError('缺少 workspace_id');
  }
  return value;
}

/** chat_session 行（含列表 meta；archived/pinned 为 SQLite INTEGER 0/1） */
interface ChatSessionDbRow {
  id: string;
  workspace_id: string;
  agent_cli: string;
  model: string | null;
  title: string | null;
  archived: number;
  pinned: number;
  created_at: number;
}

/** GET/PATCH 响应行：meta 转前端语义（archived/pinned → boolean；卡 30827ee1/f57aac5a） */
function toChatSessionJson(row: ChatSessionDbRow): Omit<ChatSessionDbRow, 'archived' | 'pinned'> & { archived: boolean; pinned: boolean } {
  return { ...row, archived: row.archived === 1, pinned: row.pinned === 1 };
}

/** 会话存在性 + 工作区一致性：chat_session.workspace_id 必须与请求工作区一致（防跨库读） */
function requireChatSession(rdb: Db, chatSessionId: string, workspaceId: string): ChatSessionDbRow {
  const row = rdb.prepare(
    `SELECT id, workspace_id, session_id, agent_cli, model, title, archived, pinned, created_at FROM chat_session WHERE id = ?`,
  ).get(chatSessionId) as ChatSessionDbRow | undefined;
  if (!row || row.workspace_id !== workspaceId) throw new NotFoundError('会话不存在');
  return row;
}

/** 派发 cwd 快照：工作区未绑定本地路径无法起 run（与 issueRoutes dispatch 同口径 409） */
function requireCwd(deps: ChatRouterDeps, workspaceId: string): string {
  const workspace = getWorkspace(deps.db, workspaceId);
  const cwd = workspace?.path ?? '';
  if (cwd === '') throw new ApiError(409, 'WORKSPACE_PATH_MISSING', '工作区未绑定本地路径，无法发起对话');
  return cwd;
}

export function createChatRouter(deps: ChatRouterDeps): Router {
  const router = Router();
  const runner: ChatRunner = createChatRunner({ getAdapter: deps.getAdapter, broadcast: deps.broadcast });

  const upsertSchema = z.object({
    workspace_id: z.string().min(1),
    agent_cli: z.string().min(1),
    model: z.string().min(1).optional(),
  });
  const messageSchema = z.object({
    workspace_id: z.string().min(1),
    content: z.string().min(1).max(8_000),
    model: z.string().min(1).optional(),
    attachment_ids: z.array(z.string().min(1)).max(5).optional(),
  });
  const stopSchema = z.object({ workspace_id: z.string().min(1) });
  /** 卡 30827ee1/f57aac5a：会话 meta 局部更新（重命名/归档/置顶/换模型）；部分更新语义，全空 400 */
  const patchSchema = z.object({
    workspace_id: z.string().min(1),
    title: z.string().trim().min(1).max(200).optional(),
    archived: z.boolean().optional(),
    pinned: z.boolean().optional(),
    model: z.string().trim().min(1).max(200).optional(),
  });

  router.post('/sessions', (req, res, next) => {
    void (async () => {
      const body = parseBody(upsertSchema, req.body);
      const workspaceId = body.workspace_id;
      deps.requireWorkspaceRow(workspaceId);
      await requireCliInstalled(body.agent_cli);
      const rdb = deps.dbForWorkspace(workspaceId);
      const id = rdb.transaction((): string => {
        const existing = rdb.prepare(
          `SELECT id FROM chat_session WHERE workspace_id = ? AND user_id = 'user' AND agent_cli = ?`,
        ).get(workspaceId, body.agent_cli) as { id: string } | undefined;
        if (existing) return existing.id;
        const id = randomUUID();
        rdb.prepare(
          `INSERT INTO chat_session (id, workspace_id, user_id, agent_cli, model, created_at) VALUES (?, ?, 'user', ?, ?, ?)`,
        ).run(id, workspaceId, body.agent_cli, body.model ?? null, Date.now());
        return id;
      }).immediate();
      res.status(201).json(toChatSessionJson(requireChatSession(rdb, id, workspaceId)));
    })().catch(next);
  });

  router.get('/sessions', (req, res) => {
    const workspaceId = req.query.workspace_id ?? req.query.workspace;
    if (typeof workspaceId !== 'string' || workspaceId === '') throw new ValidationError('缺少 workspace_id 查询参数');
    const rdb = deps.dbForWorkspace(workspaceId);
    const rows = rdb.prepare(
      `SELECT id, workspace_id, agent_cli, model, title, archived, pinned, created_at FROM chat_session WHERE workspace_id = ? AND user_id = 'user' ORDER BY created_at DESC, id`,
    ).all(workspaceId) as ChatSessionDbRow[];
    res.json({ sessions: rows.map(toChatSessionJson) });
  });
  /** 卡 77d1a6b5：左栏会话抽屉跨工作区清单——遍历全部未归档工作区查 chat_session（每库一小查询）。
   * 中心库模式/禁用回退下多个工作区解析到同一个库，按库实例去重只查一次，否则会话按工作区数重复计数。 */
  router.get('/sessions/all', (req, res) => {
    const sessions: ChatSessionDbRow[] = [];
    const seenDbs = new Set<Db>();
    for (const ws of listWorkspaces(deps.db)) {
      const wdb = deps.dbForWorkspace(ws.id);
      if (seenDbs.has(wdb)) continue;
      seenDbs.add(wdb);
      const rows = wdb.prepare(
        `SELECT id, workspace_id, agent_cli, model, title, archived, pinned, created_at FROM chat_session WHERE user_id = 'user'`,
      ).all() as ChatSessionDbRow[];
      sessions.push(...rows);
    }
    sessions.sort((a, b) => b.created_at - a.created_at || (a.id < b.id ? -1 : 1));
    res.json({ sessions: sessions.map(toChatSessionJson) });
  });

  /** 卡 30827ee1/f57aac5a：会话 meta 局部更新——重命名/归档/置顶/换模型（item③ 模型切换持久化）。 */
  router.patch('/sessions/:id', (req, res) => {
    const body = parseBody(patchSchema, req.body);
    const workspaceId = body.workspace_id;
    deps.requireWorkspaceRow(workspaceId);
    const rdb = deps.dbForWorkspace(workspaceId);
    requireChatSession(rdb, String(req.params.id), workspaceId);
    const sets: string[] = [];
    const args: Array<string | number> = [];
    if (body.title !== undefined) { sets.push('title = ?'); args.push(body.title); }
    if (body.archived !== undefined) { sets.push('archived = ?'); args.push(body.archived ? 1 : 0); }
    if (body.pinned !== undefined) { sets.push('pinned = ?'); args.push(body.pinned ? 1 : 0); }
    if (body.model !== undefined) { sets.push('model = ?'); args.push(body.model); }
    if (sets.length === 0) throw new ValidationError('PATCH 需要至少一个字段：title / archived / pinned / model');
    args.push(String(req.params.id));
    rdb.prepare(`UPDATE chat_session SET ${sets.join(', ')} WHERE id = ?`).run(...args);
    res.json(toChatSessionJson(requireChatSession(rdb, String(req.params.id), workspaceId)));
  });

  router.get('/sessions/:id/messages', (req, res) => {
    const workspaceId = requireWorkspaceId(req);
    const rdb = deps.dbForWorkspace(workspaceId);
    requireChatSession(rdb, String(req.params.id), workspaceId);
    const rows = rdb.prepare(
      `SELECT id, session_id, role, content, ts, run_id FROM message
       WHERE session_id = (SELECT session_id FROM chat_session WHERE id = ?) AND role IN ('user','assistant','error')
       ORDER BY ts ASC, id ASC`,
    ).all(String(req.params.id));
    res.json({ messages: rows });
  });

  router.post('/sessions/:id/messages', (req, res, next) => {
    void (async () => {
      const body = parseBody(messageSchema, req.body);
      const workspaceId = body.workspace_id;
      deps.requireWorkspaceRow(workspaceId);
      const rdb = deps.dbForWorkspace(workspaceId);
      const chat = requireChatSession(rdb, String(req.params.id), workspaceId);
      await requireCliInstalled(chat.agent_cli);
      runner.reclaim(rdb, chat.id);
      const busy = rdb.prepare(
        `SELECT COUNT(*) AS n FROM chat_run WHERE chat_session_id = ? AND status IN ('queued','running')`,
      ).get(chat.id) as { n: number };
      if (busy.n > 0) throw new ConflictError('上一轮对话还在进行，请等待完成或停止后再发送');
      const cwd = requireCwd(deps, workspaceId);
      const imageMimes = new Set(['image/png', 'image/jpeg', 'image/webp']);
      const attachments = (body.attachment_ids ?? []).map((id) => {
        const row = getWorkspaceAttachment(rdb, workspaceId, id);
        if (!imageMimes.has(row.mime_type)) throw new ValidationError('聊天只支持图片附件（PNG/JPEG/WebP）');
        return {
          id: row.id,
          path: deps.attachments.workspacePath(workspaceId, row.id),
          mimeType: row.mime_type as 'image/png' | 'image/jpeg' | 'image/webp',
        };
      });
      const { runId } = runner.start({
        rdb,
        chatSessionId: chat.id,
        workspaceId,
        prompt: body.content,
        cli: chat.agent_cli,
        model: body.model ?? chat.model ?? undefined,
        cwd,
        attachments,
      });
      res.status(201).json({ run_id: runId });
    })().catch(next);
  });

  router.post('/runs/:id/stop', (req, res) => {
    const body = parseBody(stopSchema, req.body);
    const workspaceId = body.workspace_id;
    const rdb = deps.dbForWorkspace(workspaceId);
    const row = rdb.prepare(
      `SELECT r.id, r.chat_session_id, r.prompt, r.status, c.workspace_id
       FROM chat_run r JOIN chat_session c ON c.id = r.chat_session_id WHERE r.id = ?`,
    ).get(String(req.params.id)) as { id: string; chat_session_id: string; prompt: string; status: string; workspace_id: string } | undefined;
    if (!row || row.workspace_id !== workspaceId) throw new NotFoundError('chat run 不存在');
    const produced = rdb.prepare(
      `SELECT COUNT(*) AS n FROM message WHERE run_id = ? AND role IN ('assistant','error')`,
    ).get(row.id) as { n: number };
    runner.stop(rdb, row.id);
    res.json({ refunded: produced.n === 0, content: produced.n === 0 ? row.prompt : undefined });
  });

  /** CLI 安装探测（issueRoutes dispatch 同口径）：缓存命中即装；未命中同步 detect 一次（覆盖刚装好的 CLI） */
  async function requireCliInstalled(cliId: string): Promise<void> {
    const cached = getCachedClis().some((cli) => cli.id === cliId && cli.installed);
    if (cached) return;
    const detected = await deps.getAdapter(cliId).detect();
    if (!detected.installed) throw new ApiError(400, 'CLI_NOT_INSTALLED', `CLI 未安装或不可用：${cliId}`);
  }

  return router;
}
