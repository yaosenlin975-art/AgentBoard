/**
 * Task 9：REST 路由（Pinned Contracts REST 全表 + 契约修订）。
 *
 * CR-10：端点按域纯搬迁至 routes/<域>Routes.ts（issue/workspace/settings/systemMisc），
 * 本文件只留 RouterDeps 契约、STORE-1/4a 解析上下文装配、各域挂载与统一错误处理。
 * RETIRE-CHAT：会话/派发/persona/专家团域已下线（历史库表保留，运行时删除）。
 */
import { Router } from 'express';
import { createKnowledgeRouter } from './knowledgeRoutes.js';
import { createKnowledgeExportRouter } from './knowledgeExportRoutes.js';
import { createSystemRouter, type RestartDeps } from './systemRoutes.js';
import { createArchivedChangelogRouter } from './changelogRoutes.js';
import { createStatusesAggregateRouter } from './workspaceStatusRoutes.js';
import { createChatRouter } from './routes/chatRoutes.js';
import { createIssueRouter } from './routes/issueRoutes.js';
import { createWorkspaceRouter } from './routes/workspaceRoutes.js';
import { createSettingsRouter } from './routes/settingsRoutes.js';
import { createSystemMiscRouter } from './routes/systemMiscRoutes.js';
import { createMcpSetupRouter, type McpSetupRouterDeps } from './routes/mcpSetupRoutes.js';
import { createVoiceRouter, type VoiceRouterOptions } from './voiceRoutes.js';
import { createDecisionRouter } from './decisionRoutes.js';
import { createHomeFocusRouter } from './homeFocusRoutes.js';
import type { DraftRunner } from '../services/smartCreateDraft.js';
import type { ReadCliSnapshot } from '../services/cliSnapshot.js';
import { createTaskQueue, type TaskQueue } from '../services/taskQueue.js';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { AgentAdapter } from '@agentboard/adapters';
import type { ServerWsEvent } from '@agentboard/shared';
import type { Db } from '../db/connection.js';
import { AttachmentStore } from '../services/attachments.js';
import { getWorkspace } from '../db/repos/workspace.js';
import { getIssue } from '../db/repos/issue.js';
import { ApiError, NotFoundError } from '../errors.js';
import { WORKSPACE_DB_MODES, getDbForWorkspace, isWorkspaceDbDisabled, locateDbForEntity, readWorkspaceMetaCached, type EntityLocation, type WorkspaceDbMode, type WorkspaceLike } from '../db/resolver.js';
// STORE-4b：entity_locator 定位索引维护（repos 挂钩的中心库句柄绑定与创建/删除写入、删表重建路径）
import { bindEntityLocatorCenter, entityLocatorNeedsBackfill, rebuildEntityLocator } from '../db/repos/entityLocator.js';
import { requireIssueInWorkspace } from '../services/claim.js';
import { httpMutation } from '../services/idempotency.js';
import { attachmentsDirFor, readSettings } from '../config.js';
import type { SkillsSyncOptions } from '../services/skillsSync.js';
// P2-01：知识路由的 legacy 图片存储与旧库只读探测
import { createScopedKnowledgeImageStore } from '../services/knowledgeImages.js';
import { findKnowledgePageOwner } from '../services/knowledgeResolve.js';
import { knowledgeDocsStore } from '../knowledge/store.js';
import { resolveDocsDir, type DocsDirOverrides } from '../knowledge/paths.js';

export interface RouterDeps {
  db: Db;
  attachments: AttachmentStore;
  getAdapter: (cliId: string) => AgentAdapter;
  /** CLI TTL 快照读取器（createApp 装配；直接路由测试可省略） */
  readClis?: ReadCliSnapshot;
  /** WS 广播钩子（index.ts 装配 hub.broadcast） */
  broadcast: (event: ServerWsEvent) => void;
  /** KB-GRAPH 页面加载上限（仅测试注入；生产用 GRAPH_MAX_PAGES） */
  knowledgeGraphPageLimit?: number;
  /** P2-01：知识 Docs 目录覆盖（仅测试注入；生产用默认 <工作区>/.agentboard/Docs 与 ~/.agentboard/Docs） */
  knowledgeDocsPaths?: DocsDirOverrides;
  /** 已安装技能根目录（仅测试注入；生产固定 ~/.agents/skills） */
  skillsRoot?: string;
  /** SYSTEM-RESTART：服务自重启依赖（生产 main() 注入；测试可注入 fake） */
  restart?: RestartDeps;
  /** SMART-CREATE：一次性适配器调用（仅测试注入；生产用 getAdapter().runTurn） */
  draftRunner?: DraftRunner;
  /** SMART-CREATE：草稿生成超时（ms，仅测试注入；生产 120s） */
  draftTimeoutMs?: number;
  /** STORE-1：按工作区选库的解析层（缺省自动装配：中心库=当前 db、instanceId 取 instance、port 取设置） */
  workspaceDbResolver?: boolean;
  /** SERVER-SINGLETON：实例标识（`/api/version` 输出；测试可注入） */
  instance?: { instanceId: string; dbPath: string; startedAt: number };
  /** DB-2B：当前进程实际使用的库路径（缺省 db.name；测试注入） */
  dbPath?: string;
  /** DB-2B：当前进程的附件目录（缺省 attachmentsDirFor(dbPath)） */
  attachmentStorageDir?: string;
  /** VOICE-1：语音模型管理依赖（仅测试注入 catalog/fetch/freeBytes/rootDir；生产用默认值） */
  voice?: VoiceRouterOptions;
  /** SKILLS-SYNC：home / 技能来源 / 记录目录（仅测试注入；生产用默认探测） */
  skillsSync?: SkillsSyncOptions;
  /** RUN-QUEUE：常驻执行器（缺省自动装配：getAdapter + broadcast）；测试可注入共享实例 */
  taskQueue?: TaskQueue;
  /** MCP-HARNESS：Harness MCP 快速配置依赖（home/entry/port 仅测试注入；生产 os.homedir + 仓库布局解析） */
  mcpSetup?: McpSetupRouterDeps;
}

export function createRouter(deps: RouterDeps): Router {
  const { db, getAdapter, broadcast, attachments } = deps;
  const router = Router();

  // STORE-1（M1）：解析层装配（中心库=当前 db；每工作区锁用与 server.lock 同一实现）
  // STORE-4a：openWorkspaceDbs 翻 true——STORE-2 搬库已落地，生产读写真正切到工作区库；
  // 判定仍由 resolver 决定（未下沉区返回中心库，行为与切库前一致）。
  // STORE-3a：disabled 紧急开关在装配期解析一次（生产改 env 必然伴随重启重建路由，无需逐请求读）
  // PERF-1（F2）：判定读 meta 走常驻只读句柄（readWorkspaceMetaCached）——列表/取库/写闸门不再每请求重开库
  const workspaceResolverDeps = {
    centerDb: db,
    openWorkspaceDbs: true,
    instanceId: deps.instance?.instanceId ?? 'inst-unset',
    port: readSettings().port,
    readMeta: readWorkspaceMetaCached,
    ...(isWorkspaceDbDisabled() ? { disabled: true } : {}),
  };
  /** 读中心库 workspace.db_mode（缺列为老库 → center，行为与现状一致） */
  const workspaceRowMode = (workspaceId: string): WorkspaceDbMode => {
    try {
      const row = db.prepare('SELECT db_mode FROM workspace WHERE id = ?').get(workspaceId) as { db_mode?: string } | undefined;
      const raw = row?.db_mode ?? 'center';
      return (WORKSPACE_DB_MODES as readonly string[]).includes(raw) ? (raw as WorkspaceDbMode) : 'center';
    } catch {
      return 'center';
    }
  };
  /**
   * STORE-2a（D7）：写闸门与 localize 端点共用的工作区行取用。
   * 未知工作区显式 404——不得用 `path ?? ''` 进判定：'' 拼 `.agentboard/agentboard.db`
   * 会落到进程 cwd 相对路径，读错文件比报错更糟。
   * PERF-1（F3）：单条预编译语句一次取齐 path+db_mode（替代 getWorkspace + workspaceRowMode
   * 两次查询）；prepare 失败（老库缺 db_mode 列）时回退两段式，口径与 workspaceRowMode 一致。
   */
  let workspaceRowStmt: ReturnType<Db['prepare']> | null | undefined; // undefined=未尝试，null=不可用（缺列回退）
  const requireWorkspaceRow = (workspaceId: string): { id: string; path: string; dbMode: WorkspaceDbMode } => {
    if (workspaceRowStmt === undefined) {
      try {
        workspaceRowStmt = db.prepare('SELECT id, path, db_mode FROM workspace WHERE id = ?');
      } catch {
        workspaceRowStmt = null;
      }
    }
    if (workspaceRowStmt !== null) {
      const row = workspaceRowStmt.get(workspaceId) as { id: string; path: string; db_mode?: string | null } | undefined;
      if (row === undefined) throw new NotFoundError('工作空间不存在');
      const rawMode = row.db_mode ?? 'center';
      return { id: row.id, path: row.path, dbMode: (WORKSPACE_DB_MODES as readonly string[]).includes(rawMode) ? (rawMode as WorkspaceDbMode) : 'center' };
    }
    const row = getWorkspace(db, workspaceId);
    if (row === null) throw new NotFoundError('工作空间不存在');
    return { id: row.id, path: row.path, dbMode: workspaceRowMode(workspaceId) };
  };
  // ---- STORE-4a：按请求取库 ----
  /** 已下沉工作区清单（fan-out 定位候选；workspace 行与 db_mode 都是中心库的注册事实） */
  const listLocalizedWorkspaces = (): Array<{ id: string; path: string; dbMode: WorkspaceDbMode }> => {
    try {
      return (db.prepare("SELECT id, path FROM workspace WHERE db_mode = 'localized'").all() as Array<{ id: string; path: string }>)
        .map((row) => ({ id: row.id, path: row.path, dbMode: 'localized' as const }));
    } catch {
      return [];
    }
  };
  /**
   * 全部已注册工作区（含未下沉与中心行 db_mode 漂移的区）：决策定位候选用这份清单，
   * 逐区实际归属仍由 getDbForWorkspace 按文件+meta 判定——中心行漂移为 center 但文件已下沉的区
   * （meta.localized=1）也能被扫到，与 decisions 列表的 dbForWorkspace 口径同源。
   */
  const listRegisteredWorkspaces = (): Array<{ id: string; path: string; dbMode: WorkspaceDbMode }> => {
    try {
      return (db.prepare("SELECT id, path FROM workspace WHERE path IS NOT NULL AND path != ''").all() as Array<{ id: string; path: string }>)
        .map((row) => ({ id: row.id, path: row.path, dbMode: workspaceRowMode(row.id) }));
    } catch {
      return [];
    }
  };
  /** workspace_id 已知时的取库：走 resolver 判定（localized→工作区库，未下沉/localizing/disabled→中心库），未知工作区 404 */
  const dbForWorkspace = (workspaceId: string): Db => getDbForWorkspace(workspaceResolverDeps, requireWorkspaceRow(workspaceId)).db;
  // ---- STORE-4b：定位索引 ----
  // repos 层维护索引需要知道中心库句柄：中心句柄自绑；知识路由的工作区句柄在 getWorkspaceDb 出口逐个绑
  bindEntityLocatorCenter(db, db);
  /** 索引用的工作区行解析（未知/已删返回 null，读侧对该情形回退 fan-out 兜底，不猜） */
  const findWorkspaceRow = (workspaceId: string): WorkspaceLike | null => {
    const row = getWorkspace(db, workspaceId);
    return row === null ? null : { id: row.id, path: row.path, dbMode: workspaceRowMode(workspaceId) };
  };
  /** 按 id 定位 issue 所在库（先查 entity_locator 索引，未命中/过期回退 fan-out 已下沉区） */
  const locateIssueRouted = (issueId: string): EntityLocation<NonNullable<ReturnType<typeof getIssue>>> | null =>
    locateDbForEntity(workspaceResolverDeps, listLocalizedWorkspaces(), 'issue', issueId, (rdb) => getIssue(rdb, issueId), findWorkspaceRow);
  const requireIssueRouted = (issueId: string): EntityLocation<NonNullable<ReturnType<typeof getIssue>>> => {
    const hit = locateIssueRouted(issueId);
    if (hit === null) throw new NotFoundError('任务不存在');
    return hit;
  };
  /**
   * CR2-1：按 id 定位决策所在库。issue_decision 无 entity_locator 索引（历史表，未接入定位索引），
   * 用一次主键探针按「中心库 → 全部已注册工作区」扫描（实际归属逐区由 getDbForWorkspace 按文件+meta
   * 判定，中心行 db_mode 漂移的已下沉区不漏）；区数量有限，决策详情类请求可接受。
   */
  const locateDecisionDb = (decisionId: string): Db | null => {
    const hasDecision = (candidate: Db): boolean =>
      candidate.prepare('SELECT 1 AS hit FROM issue_decision WHERE id = ?').get(decisionId) !== undefined;
    try {
      if (hasDecision(db)) return db;
    } catch {
      /* 中心库异常不阻断，继续扫已注册区 */
    }
    for (const wsRow of listRegisteredWorkspaces()) {
      try {
        const rdb = getDbForWorkspace(workspaceResolverDeps, wsRow).db;
        if (hasDecision(rdb)) return rdb;
      } catch {
        /* 该区库打不开：跳过 */
      }
    }
    return null;
  };
  // STORE-4b：删表重建路径——索引空而中心库已有实体（存量数据首启 / 索引被删后的下一启）时回填中心库部分；
  // 只扫中心库不开工作区库（已下沉区缺行由读侧兜底），任何失败不阻断启动。
  try {
    if (entityLocatorNeedsBackfill(db)) rebuildEntityLocator(db, [db]);
  } catch {
    /* 索引可重建，不是事实来源 */
  }
  /** 端点内统一解析本请求的业务库：workspace_id 优先，其次按路由参数 id 定位实体；都拿不到回中心库（调用方自行 404） */
  const resolveRequestDb = (req: Request, entityId?: string): Db => {
    const workspace = effectiveWorkspace(req);
    if (workspace !== undefined) return dbForWorkspace(String(workspace));
    if (entityId !== undefined) {
      const issueHit = locateIssueRouted(entityId);
      if (issueHit !== null) return issueHit.db;
    }
    return db;
  };

  // ---- 装配上下文：库路径 / 附件目录 / 工作区解析 ----
  // db 可能是最小装配的替身（无 name）：此时 currentDbPath 为 null（下游自行判空）。
  const currentDbPath: string | null = deps.dbPath ?? (typeof db.name === 'string' && db.name !== '' ? db.name : null);
  const attachmentsDirOf = (dbPath: string): string => deps.attachmentStorageDir ?? attachmentsDirFor(dbPath);
  const effectiveWorkspace = (req: Request): string | undefined => req.body?.workspace_id ?? req.query.workspace_id;
  // STORE-4a：mutation 的业务写与幂等记录都落「本请求解析出的库」（幂等表随库走，重放在同一库命中）
  function mutation<T>(rdb: Db, req: Request, perform: (routedDb: Db) => T) {
    return httpMutation(rdb, req, () => {
      const workspace = effectiveWorkspace(req);
      if (workspace && req.params.id) requireIssueInWorkspace(rdb, String(req.params.id), workspace);
      return perform(rdb);
    });
  }
  // ---- system 杂域（CR-10d 自本文件纯搬迁到 routes/systemMiscRoutes.ts）----
  // version / skills / clis / center-snapshot / pick-folder；挂载位置即原 /version 端点处
  // （此前位于本挂载点之前的路由均无 /version、/skills、/clis、/system/* 业务路径；
  // /system/restart 属 ../systemRoutes.ts 且在挂载点之后，两文件无同路径）。
  router.use(createSystemMiscRouter({
    db,
    getAdapter,
    currentDbPath,
    ...(deps.readClis === undefined ? {} : { readClis: deps.readClis }),
    ...(deps.instance === undefined ? {} : { instance: deps.instance }),
    ...(deps.skillsRoot === undefined ? {} : { skillsRoot: deps.skillsRoot }),
  }));

  // MCP-HARNESS：Harness MCP 快速配置（/system/mcp-targets 读状态，install/uninstall 写 4 个 Harness 配置）
  // 路径一律 os.homedir() 动态解析；备份 <file>.bak-agentboard；已配置则覆盖 agentboard 条目并保留其余内容。
  router.use(createMcpSetupRouter(deps.mcpSetup ?? {}));

  // P2-01（方向 B）：知识路由换文件仓储——不再注入 getWorkspaceDb/listWorkspaceDbs（知识数据不走 SQLite）。
  // 保留的注入：工作区注册表（M13 中心库只存注册表）、legacy 图片兼容存储（P2-03 接管前）、
  // 写幂等记录库（idempotency 表属服务基础设施）、旧库只读探测（图片可见性 403/404 区分）。
  router.use('/knowledge', createKnowledgeRouter({
    maxGraphPages: deps.knowledgeGraphPageLimit,
    broadcast: deps.broadcast,
    getWorkspaceRow: (workspaceId) => {
      const row = getWorkspace(deps.db, workspaceId);
      return row === null ? null : { id: row.id, name: row.name, path: row.path };
    },
    listWorkspaceRows: () => (db.prepare('SELECT id, path FROM workspace WHERE path IS NOT NULL AND path != \'\'').all() as Array<{ id: string; path: string }>),
    imageStore: createScopedKnowledgeImageStore({
      center: db,
      getWorkspaceDb: (workspaceId) => dbForWorkspace(workspaceId),
      listWorkspaceDbs: () => listLocalizedWorkspaces().flatMap((wsRow) => {
        try {
          return [getDbForWorkspace(workspaceResolverDeps, wsRow).db];
        } catch {
          return [];
        }
      }),
    }),
    legacyPageOwner: (pageId) => {
      // 文件事实源：页不在当前范围时扫**全部已注册工作区**的 Docs 判归属（403 不回显标题）；
      // 文件索引没有再退旧库只读行（未导出的 legacy 页）。
      const allWorkspaces = (db.prepare('SELECT id, path FROM workspace').all() as Array<{ id: string; path: string }>)
        .filter(row => row.path !== '');
      for (const wsRow of allWorkspaces) {
        try {
          const wsDir = resolveDocsDir(undefined, 'workspace', wsRow.path);
          const index = knowledgeDocsStore.indexFor(wsDir, { scope: 'workspace', workspace_id: wsRow.id });
          index.ensureFresh();
          const entry = index.getByIdAny(pageId);
          if (entry !== null && entry.meta !== undefined) {
            return { scope: 'workspace', workspace_id: wsRow.id };
          }
        } catch { /* 单区失败跳过 */ }
      }
      // 旧库只读兜底（未导出的 legacy 页）；新库无知识表 → 探测自然落空
      const hasLegacyKnowledge = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='knowledge_page'").get() !== undefined;
      if (hasLegacyKnowledge) {
        const inCenter = findKnowledgePageOwner(db, pageId);
        if (inCenter !== null) return inCenter;
        for (const wsRow of listLocalizedWorkspaces()) {
          try {
            const owner = findKnowledgePageOwner(getDbForWorkspace(workspaceResolverDeps, wsRow).db, pageId);
            if (owner !== null) return owner;
          } catch { /* 该区库打不开：跳过 */ }
        }
      }
      return null;
    },
    mutationDb: db,
    ...(deps.instance === undefined ? {} : { instanceId: deps.instance.instanceId }),
    ...(deps.knowledgeDocsPaths === undefined ? {} : { docsPaths: deps.knowledgeDocsPaths }),
  }));

  // P2-02：export-legacy 一次性迁移端点（fan-out 中心库 + localized 工作区库 → Docs/*.md；旧库只读）
  router.use('/knowledge', createKnowledgeExportRouter({
    db,
    listWorkspaceDbs: () => listLocalizedWorkspaces().flatMap((wsRow) => {
      try {
        return [getDbForWorkspace(workspaceResolverDeps, wsRow).db];
      } catch {
        return [];
      }
    }),
    getWorkspaceRow: (workspaceId) => {
      const row = getWorkspace(deps.db, workspaceId);
      return row === null ? null : { id: row.id, path: row.path };
    },
    ...(deps.knowledgeDocsPaths === undefined ? {} : { docsPaths: deps.knowledgeDocsPaths }),
  }));

  // ---- workspaces 域（CR-10b 自本文件纯搬迁到 routes/workspaceRoutes.ts）----
  // 含 per-workspace changelog / statuses 子挂载与 CRUD/删除归档/release-running/附件/
  // localize/snapshot/approval-rules 全域端点；挂载位置即原 changelog 子挂载处。
  // 此前位于本挂载点之前的路由均无 /workspaces/* 业务路径（决策路由的
  // /workspaces/:workspaceId/decisions/* 在其后注册且本域无 'decisions' 字面路径，不受影响）。
  router.use(createWorkspaceRouter({
    db,
    broadcast,
    attachments,
    workspaceResolverDeps,
    requireWorkspaceRow,
    dbForWorkspace,
    currentDbPath,
    attachmentsDirOf,
  }));
  // KB-CLI-4：多工作区状态字典聚合（list-tasks --all 一次取全）
  router.use('/statuses', createStatusesAggregateRouter(deps.db));
  router.use('/changelog', createArchivedChangelogRouter(deps.db));
  router.use('/voice', createVoiceRouter(deps.db, deps.voice ?? {}));
  router.use(createSystemRouter({ restart: deps.restart }));
  // DEC-WIRE：决策 REST（DEC-3 定稿）必须在 '/issues/:id' 中间件之前注册，否则 /issues/:id/ask 与 /issues/:id/stop 会被当作 issue 子路由
  router.use(createDecisionRouter({
    db,
    broadcast,
    // CR2-1：决策/轮次/审批规则随区下沉 → 业务读写按实体或工作区解析到实际库；权限仍用中心库 db
    dbForWorkspace,
    locateIssueDb: (issueId) => locateIssueRouted(issueId)?.db ?? null,
    locateDecisionDb,
  }));
  // HOME-FOCUS：跨区个人重点（焦点关系在中心库，任务投影按实体定位；必须在 /issues/:id 之前挂载）
  router.use('/home/focus', createHomeFocusRouter({
    db,
    dbForWorkspace,
    locateIssue: (issueId) => locateIssueRouted(issueId),
  }));

  // ---- issues 域（CR-10a 自本文件纯搬迁到 routes/issueRoutes.ts）----
  // 挂载点保持在决策路由之后（DEC-WIRE 顺序不变）；域内相对顺序不变：
  // draft 先于 /issues/:id 中间件（'draft' 不被当成卡 id），/issues/counts 先于 GET /issues/:id。
  // RUN-QUEUE：执行器缺省装配（getAdapter + broadcast 同一注入）；测试可注入共享实例
  const taskQueue = deps.taskQueue ?? createTaskQueue({ getAdapter, broadcast });
  router.use(createIssueRouter({
    db,
    broadcast,
    getAdapter,
    attachments,
    taskQueue,
    ...(deps.draftRunner === undefined ? {} : { draftRunner: deps.draftRunner }),
    ...(deps.draftTimeoutMs === undefined ? {} : { draftTimeoutMs: deps.draftTimeoutMs }),
    workspaceResolverDeps,
    requireWorkspaceRow,
    dbForWorkspace,
    locateIssueRouted,
    requireIssueRouted,
    resolveRequestDb,
    effectiveWorkspace,
    mutation,
  }));

  // ---- chat 私聊域（卡 3699c9e5）：/chat 前缀，与 issue 会话域隔离；issue 路由无 chat 字面路径，挂载顺序不受影响 ----
  router.use('/chat', createChatRouter({
    db,
    broadcast,
    getAdapter,
    requireWorkspaceRow,
    dbForWorkspace,
    attachments,
  }));

  // ---- settings 域（CR-10d 自本文件纯搬迁到 routes/settingsRoutes.ts）----
  // GET/PATCH /settings 与 SKILLS-SYNC；P1-02：storage 只读汇总、db-path 迁移编排端点已下线。
  router.use(createSettingsRouter({
    db,
    attachments,
    currentDbPath,
    attachmentsDirOf,
    ...(deps.restart === undefined ? {} : { restart: deps.restart }),
    ...(deps.skillsSync === undefined ? {} : { skillsSync: deps.skillsSync }),
  }));

  // ---- sessions / personas / teams / expert-packages 域已下线（RETIRE-CHAT）----
  // 专属 API、启动恢复与 WS 投递全部移除；历史库表与读写兼容保留（migrations 不动）。
  return router;
}

/** 统一错误响应 {error:{code,message}}（ValidationError→400/NotFoundError→404/ConflictError→409/其余→500） */
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof ApiError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) } });
    return;
  }
  if (err instanceof SyntaxError && (err as { status?: number }).status === 400) {
    res.status(400).json({ error: { code: 'INVALID_JSON', message: '请求体不是合法 JSON' } });
    return;
  }
  if (typeof err === 'object' && err !== null && (err as { type?: string }).type === 'entity.too.large') {
    // KBIMP-1B：导入端点的上限是 2 MiB 请求体，文案不能套用「单张图片」
    if (req.path.startsWith('/api/knowledge/pages/import')) {
      res.status(413).json({ error: { code: 'IMPORT_TOO_LARGE', message: '导入请求体过大（上限 12 MiB）；单文件上限 10MB、单页正文上限 2,000,000 字符' } });
      return;
    }
    res.status(413).json({ error: { code: 'ATTACHMENT_TOO_LARGE', message: '单个附件不能超过 10 MiB' } });
    return;
  }
  // CLAIM-RACE：SQLite 忙等超时（busy_timeout=5000）不是内部错误——而是「别的进程/请求正握着写锁」，
  // 映射成 409 让调用方（agent / kb CLI）知道「重试即可」，而不是当成 500 崩掉。
  if (typeof err === 'object' && err !== null && (err as { code?: string }).code === 'SQLITE_BUSY') {
    res.status(409).json({ error: { code: 'DB_BUSY', message: '数据库正被其它操作占用（写锁等待超时），请稍后重试' } });
    return;
  }
  // CR-7：仓储层的 CHECK / UNIQUE / FK / NOT NULL / PK 违例漏到这里说明请求数据不合法，不是服务故障——
  // 映射成 400，且 message 只带约束类别（不把 SQL 语句、表名、列值回显给调用方）。
  // better-sqlite3 的 code 是扩展码（SQLITE_CONSTRAINT_CHECK / _UNIQUE / _FOREIGNKEY …），按前缀归并。
  // TRIGGER 例外要按 RAISE(ABORT) 的消息分流（CR3-04）：
  //   issue parent/dependency workspace mismatch → 400 WORKSPACE_MISMATCH（调用方传错工作区）
  //   issue parent/dependency cycle → 409 DEPENDENCY_CYCLE（与仓储层预检同口径）
  //   Knowledge history is immutable → 500（服务端不变量，不是调用方错误）
  const sqliteCode = typeof err === 'object' && err !== null ? (err as { code?: unknown }).code : undefined;
  if (typeof sqliteCode === 'string' && sqliteCode.startsWith('SQLITE_CONSTRAINT')) {
    const kind = sqliteCode.slice('SQLITE_CONSTRAINT'.length).replace(/^_/, '') || 'UNKNOWN';
    if (kind !== 'TRIGGER') {
      res.status(400).json({ error: { code: 'CONSTRAINT_VIOLATION', message: `请求违反数据库约束（${kind}）` } });
      return;
    }
    const message = (err as { message?: unknown }).message;
    const text = typeof message === 'string' ? message.toLowerCase() : '';
    if (text.includes('workspace mismatch')) {
      res.status(400).json({ error: { code: 'WORKSPACE_MISMATCH', message: '目标卡不属于同一工作区，无法建立该关系' } });
      return;
    }
    if (text.includes('cycle')) {
      res.status(409).json({ error: { code: 'DEPENDENCY_CYCLE', message: '该关系会形成环路，已拒绝' } });
      return;
    }
  }
  // CR-7：只读库（快照归档、权限受限、磁盘降级）上写失败是服务端可用性问题，不是调用方参数错误 → 503。
  if (typeof sqliteCode === 'string' && sqliteCode.startsWith('SQLITE_READONLY')) {
    res.status(503).json({ error: { code: 'DB_READONLY', message: '数据库当前为只读模式，写入被拒绝' } });
    return;
  }
  console.error('[agentboard] 未处理错误:', err);
  res.status(500).json({ error: { code: 'INTERNAL', message: '内部错误' } });
}

/** 未匹配的 /api 路由 → 404 JSON（避免落到静态托管） */
export const apiNotFound: RequestHandler = (req, res) => {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: `接口不存在: ${req.method} ${req.path}` } });
};
