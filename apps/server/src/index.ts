/**
 * Task 9：服务装配与启动。
 *
 * createApp(deps)：supertest 测试注入临时库与 FakeAdapter；
 * main()：真实 bootstrap——initSchema → 租约过期周期扫描（listen 时启动即扫一轮）→
 * refreshClis → express 路由 + 静态托管 → listen。
 * RETIRE-CHAT：sessionManager/派发模板/awaiting sweeper 装配已下线（历史库表保留）。
 */
import { createServer } from 'node:http';
import { existsSync, mkdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { attachmentsDirFor, configDir, loadConfig, readSettings, type AgentBoardRuntimeConfig, type DbPathSource } from './config.js';
import type { DraftRunner } from './services/smartCreateDraft.js';
import { spawnDetached, type RestartDeps } from './api/systemRoutes.js';
import { attachVoiceWebSocket, type VoiceRouterOptions } from './api/voiceRoutes.js';
import type { SkillsSyncOptions } from './services/skillsSync.js';
import { appendServerLog, resolveServerLogPath } from './services/serverLog.js';
import { createKnowledgeDeepLinkRoutes } from './api/knowledgeDeepLinkRoutes.js';
import { fileURLToPath, pathToFileURL } from 'node:url';
import express, { type Express } from 'express';
import { ADAPTERS, getAdapter as defaultGetAdapter, type AgentAdapter } from '@agentboard/adapters';
import type { Db } from './db/connection.js';
import { openDb } from './db/connection.js';
import { closeWorkspaceDbs, createWorkspaceDbRouting, isWorkspaceDbDisabled, type WorkspaceDbRouting } from './db/resolver.js';
import { recoverLocalizeGates } from './services/workspaceDbOps.js';
import { acquireServerLock, describeLockHolder, releaseServerLock } from './services/serverLock.js';
import { initSchema } from './db/schema.js';
import { inspectIssueLabels } from './services/labelIntegrity.js';
import { getCachedClis, refreshClis } from './services/cliDetect.js';
import { createCliSnapshotReader } from './services/cliSnapshot.js';
import { apiNotFound, createRouter, errorHandler } from './api/routes.js';
import type { DocsDirOverrides } from './knowledge/paths.js';
import { createWsHub, type WsHub } from './ws/hub.js';
import { startDecisionReminderTicker } from './services/decisionReminder.js';
import { startDecisionGraceTicker } from './services/decisionGrace.js';
import { startOrphanCleanup } from './services/orphanCleanup.js';
import { startLeaseExpirySweep } from './services/leaseExpirySweep.js';
import type { TaskQueue } from './services/taskQueue.js';
import { SERVER_VERSION } from './version.js';
import {
  AttachmentStore,
  DEFAULT_ATTACHMENT_CLEANUP_INTERVAL_MS,
  DEFAULT_ATTACHMENT_QUOTA_BYTES,
  DEFAULT_ATTACHMENT_STAGED_TTL_MS,
} from './services/attachments.js';
// P2-01：知识文件索引启动预热与 reconcile 只读报告
import { warmKnowledgeIndexes } from './knowledge/store.js';

export interface CreateAppOptions {
  db: Db;
  /** 适配器解析器；默认 @agentboard/adapters 的 getAdapter */
  getAdapter?: (cliId: string) => AgentAdapter;
  /** 历史设置字段（RETIRE-CHAT：sessionManager 已下线，不再消费；保留兼容注入） */
  maxConcurrentTurns?: number;
  /** detect 探测注入（测试传 FakeAdapter 数组）；默认 ADAPTERS 四家 */
  adapters?: AgentAdapter[];
  /** false 跳过启动探测（测试）；默认 true */
  refreshClisOnBoot?: boolean;
  /** 静态托管目录（apps/web/dist）；提供且存在时启用 SPA fallback；默认不托管 */
  webDist?: string | null;
  /** SYSTEM-RESTART：生产在 main() 注入真实 spawn/close/exit；测试注入 fake */
  restart?: RestartDeps;
  /** KB-GRAPH 单次页面加载上限（仅测试注入；生产默认 GRAPH_MAX_PAGES=5000） */
  knowledgeGraphPageLimit?: number;
  /** P2-01：知识 Docs 目录覆盖（仅测试注入；生产用默认 <工作区>/.agentboard/Docs 与 ~/.agentboard/Docs） */
  knowledgeDocsPaths?: DocsDirOverrides;
  /** 已安装技能根目录（仅测试注入；生产固定 ~/.agents/skills） */
  skillsRoot?: string;
  /** SMART-CREATE 草稿生成的一次性适配器调用（仅测试注入；生产用 getAdapter().runTurn） */
  draftRunner?: DraftRunner;
  /** SMART-CREATE 草稿生成超时（仅测试注入；生产 120s） */
  draftTimeoutMs?: number;
  /** VOICE-1：语音模型管理依赖（仅测试注入；生产走默认 catalog/目录/fetch） */
  voice?: VoiceRouterOptions;
  /** SERVER-SINGLETON：实例标识（`/api/version` 的 instance_id / db_path / started_at） */
  instance?: { instanceId: string; dbPath: string; startedAt: number };
  /** 启动期解析出的 db 路径来源（不在请求期重新解析；供启动日志 db_source= 排障） */
  dbPathSource?: DbPathSource;
  /** Private image storage directory; production defaults under AgentBoard config dir. */
  attachmentStorageDir?: string;
  attachmentQuotaBytes?: number;
  attachmentStagedTtlMs?: number;
  attachmentCleanupIntervalMs?: number;
  /**
   * STORE-4d：按库路由（生产 main() 传入与启动恢复同一实例；缺省在 createApp 内按中心库自建
   * ——测试/最小装配的单库行为不变）。
   */
  workspaceRouting?: WorkspaceDbRouting;
  /** SKILLS-SYNC：home / 技能来源 / 记录目录（仅测试注入；生产按仓库与 ~/.agents/skills 探测） */
  skillsSync?: SkillsSyncOptions;
  /** RUN-QUEUE：常驻执行器（缺省在 createRouter 内按 getAdapter+broadcast 自建；测试可注入共享实例） */
  taskQueue?: TaskQueue;
}

export interface CreatedApp {
  app: Express;
  hub: WsHub;
  attachments: AttachmentStore;
}

/** 装配 express app 与 WS hub（重复调用即重建 manager/装配，测试隔离安全） */
export async function createApp(options: CreateAppOptions): Promise<CreatedApp> {
  const db = options.db;
  // STORE-4d：按库路由（生产由 main() 传入与启动恢复同一实例；缺省自建——未下沉区全部回中心库）
  const workspaceRouting = options.workspaceRouting ?? createWorkspaceDbRouting(db, {
    instanceId: options.instance?.instanceId ?? 'inst-unset',
    port: readSettings().port,
    ...(isWorkspaceDbDisabled() ? { disabled: true } : {}),
  });
  // STORE-4d：AttachmentStore 带按库路由（workspace 维度落工作区当前库，行/文件按库隔离）
  const attachments = new AttachmentStore(db, options.attachmentStorageDir ?? resolve(dirname(db.name), 'attachments'), {
    attachmentQuotaBytes: options.attachmentQuotaBytes ?? DEFAULT_ATTACHMENT_QUOTA_BYTES,
    attachmentStagedTtlMs: options.attachmentStagedTtlMs ?? DEFAULT_ATTACHMENT_STAGED_TTL_MS,
    attachmentCleanupIntervalMs: options.attachmentCleanupIntervalMs ?? DEFAULT_ATTACHMENT_CLEANUP_INTERVAL_MS,
  }, {
    getDbForWorkspace: workspaceRouting.getDbForWorkspace,
    listWorkspaceDbs: workspaceRouting.listWorkspaceDbs,
  });
  // STORE-3a：启动塌缩——上次进程死在迁移中的 localizing 一律落 failed（写闸门生命周期跨进程兜底）；
  // job 表只在内存，启动时不可能有活任务，塌缩恒安全。恢复路径：resume / cleanup。
  recoverLocalizeGates(db);
  const getAdapter: (cliId: string) => AgentAdapter =
    options.getAdapter ?? ((id) => defaultGetAdapter(id as AgentAdapter['id']));

  const hub = createWsHub();

  if (options.refreshClisOnBoot !== false) {
    await refreshClis(options.adapters ?? ADAPTERS);
    hub.broadcast({ type: 'clis.changed', clis: getCachedClis() });
  }

  const readClis = createCliSnapshotReader({
    adapters: options.adapters ?? ADAPTERS,
    onChange: (clis) => hub.broadcast({ type: 'clis.changed', clis }),
    onError: (error) => appendServerLog(`[clis] refresh failed: ${String(error)}`),
  });

  const app = express();
  // KB-IMG-1：启动后后台回收没有行引用的孤儿图片文件（失败不影响启动）。
  // STORE-4d：走 scoped store——common 页扫中心目录，workspace 页扫各工作区库目录（行按库比对）
  void (async () => {
    try {
      const { createScopedKnowledgeImageStore } = await import('./services/knowledgeImages.js');
      await createScopedKnowledgeImageStore({
        center: db,
        getWorkspaceDb: workspaceRouting.getDbForWorkspace,
        listWorkspaceDbs: workspaceRouting.listWorkspaceDbs,
      }).sweepOrphans();
    } catch { /* 回收失败不影响服务 */ }
  })();
  // KBIMP-1B：导入端点单独放宽请求体上限。全局 parser 在路由之前执行，100kb 会先把
  // 「单次 ≤1MB / 单页 ≤100000 字符」的导入判成 413，路由级 parser 永远拿不到 body。
  // IMPORT-LIMIT-S：单文件上限 10MB，JSON 转义膨胀约 1.1–1.4 倍 → 请求体上限 12MB（其余端点仍 100kb）
  app.use('/api/knowledge/pages/import', express.json({ limit: '12mb' }));
  // DAILY-GOAL-BODY-LIMIT：今日目标契约允许 2000 条、每条 text ≤2000 字符，最坏 JSON 体积约
  // 12.3MB（2000 × (2000 中文字符 UTF-8 3 字节约 6000B + 单条结构约 140B)），会先被全局
  // 100kb parser 判成 413，路由级 zod 拿不到 body。此路径单独放宽到 16mb，其余端点仍 100kb。
  app.use('/api/daily-goals', express.json({ limit: '16mb' }));
  app.use(express.json());
  // 所有 /api 响应带版本头（含后续抛错路径——setHeader 在响应发出前始终生效），供 CLI 零额外请求比对
  app.use('/api', (_req, res, next) => {
    res.setHeader('x-agentboard-version', SERVER_VERSION);
    next();
  });
  app.use('/api', createRouter({ db, getAdapter, attachments, readClis, broadcast: (event) => hub.broadcast(event), knowledgeGraphPageLimit: options.knowledgeGraphPageLimit, ...(options.knowledgeDocsPaths === undefined ? {} : { knowledgeDocsPaths: options.knowledgeDocsPaths }), skillsRoot: options.skillsRoot, restart: options.restart, draftRunner: options.draftRunner, draftTimeoutMs: options.draftTimeoutMs, voice: options.voice, ...(options.skillsSync === undefined ? {} : { skillsSync: options.skillsSync }), ...(options.taskQueue === undefined ? {} : { taskQueue: options.taskQueue }), ...(options.instance === undefined ? {} : { instance: options.instance }), ...(options.attachmentStorageDir === undefined ? {} : { attachmentStorageDir: options.attachmentStorageDir }) }));
  app.use('/api', apiNotFound);

  // P2-01（方向 B §7.3）：启动扫两目录建内存索引 + reconcile 只读报告（fire-and-forget，失败不阻断启动）。
  // vitest 进程跳过：测试夹具的公共 Docs 指向真实用户目录，预热会拖慢每个用例并产生真实目录副作用
  if (process.env.VITEST === undefined) {
    void warmKnowledgeIndexes({ centerDb: db });
  }

  const webDist = options.webDist ?? null;
  if (webDist && existsSync(webDist)) {
    // CHUNK-CACHE：带 hash 的构建产物（chunk/字体/图标）可长缓存；HTML 必须 no-cache，
    // 否则旧页面会继续引用已被重建替换掉的旧 hash chunk（浏览器报 Failed to fetch dynamically imported module）。
    const HASHED_ASSET = /-[A-Za-z0-9_-]{8,}\.(?:js|css|mjs|woff2?|ttf|png|jpe?g|gif|svg|webp|avif|ico)$/;
    const assetsDir = join(webDist, 'assets');
    if (existsSync(assetsDir)) {
      app.use('/assets', express.static(assetsDir, { index: false, immutable: true, maxAge: '365d', fallthrough: true }));
      // 未命中的 /assets/* 必须真 404（text/plain），不能被下面的 SPA fallback 兜成 HTML 200：
      // 浏览器把 HTML 当 JS 解析时报的是语法/模块错误，掩盖「chunk 不存在」这个真实原因。
      app.use('/assets', (_req, res) => {
        res.status(404).type('text/plain').send('Asset not found');
      });
    }
    app.use(express.static(webDist, {
      index: false,
      setHeaders: (res, filePath) => {
        res.setHeader('Cache-Control', HASHED_ASSET.test(basename(filePath)) ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    }));
    // BORROW-3.2：知识深链（/k/:id/:slug 与 /k/:id）——uuid 预检三态（404/410/回壳），先于 SPA fallback
    app.use(createKnowledgeDeepLinkRoutes(db, webDist));
    // SPA fallback：非 /api 的 GET 落 index.html（HTML 一律 no-cache，允许 304）
    // 根路径显式给 index.html：serve-static 关掉 index 后 `/` 不进 fallback（实测 404），这里补一条
    // D8：sendFile 的 dotfiles 默认 'ignore'，webDist 路径里只要有一段以点开头（便携包解压到 .tmp/.local/隐藏目录）
    // 就被判成隐藏文件 → 首页 404 / 深路由 500。只对 SPA 入口这一个文件显式放开，
    // express.static 保持默认（隐藏文件不可下载）。
    app.get('/', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(join(webDist, 'index.html'), { dotfiles: 'allow' }, (err) => {
        if (err) res.status(404).type('text/plain').send('index.html missing');
      });
    });
    app.use((req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/api')) {
        next();
        return;
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(join(webDist, 'index.html'), { dotfiles: 'allow' }, (err) => {
        if (err) next(err);
      });
    });
  }

  app.use(errorHandler);
  return { app, hub, attachments };
}

export interface StartedServer {
  server: ReturnType<typeof createServer>;
  hub: WsHub;
  config: AgentBoardRuntimeConfig;
  db: Db;
}

/**
 * STORE-2a（D6）：进程退出前关掉全部工作区库句柄（wal checkpoint + close + 释放每工作区锁）。
 * 生产挂 process 'exit'（SIGINT/SIGTERM 的 process.exit 也会触发该钩子）；测试注入 register 捕获钩子验证。
 */
export function wireWorkspaceDbCloseOnExit(
  instanceId: string,
  register: (hook: () => void) => void = (hook) => { process.on('exit', hook); },
): void {
  register(() => { closeWorkspaceDbs(instanceId); });
}

/** 真实启动：返回运行句柄（冒烟/后续管理用） */
export async function main(): Promise<StartedServer> {
  const config = loadConfig();
  // SERVER-SINGLETON：单例锁**必须先于 openDb**——同一个 DB 被两个进程打开会互相踩 WAL：
  // 迁移是「先 PRAGMA table_info 再 ALTER」的非原子模式（db/schema.ts、db/migrations/*），
  // 双开时两边都读到「列不存在」，后到者抛 duplicate column name；两边还会同时跑租约过期扫描
  // 互清对方刚写入的租约。锁只用 configDir / dbPath / port，不依赖 DB，可以安全前置。
  // 锁覆盖的启动步骤：openDb → initSchema（全部迁移）→ 租约过期扫描 ticker
  // → createApp → listen；被拒绝的后到进程不碰库、不清租约。
  // `POST /api/system/restart` 的接班进程带 AGENTBOARD_RESTART_FROM（前任 pid），
  // 允许受让「前任还活着但正在退出」的那把锁；普通 `server:ensure` 不带，仍然拒绝双开。
  const instanceId = `inst-${process.pid.toString(36)}-${Date.now().toString(36)}`;
  const startedAt = Date.now();
  // STORE-2a（D6）：退出钩子关全部工作区库句柄（SIGINT/SIGTERM 的 process.exit 同样会触发 exit 钩子）。
  // STORE-4d：先于启动恢复注册——恢复路径打开的工作区库在启动失败退出时也必须释放锁。
  // exit 钩子按注册顺序执行：先关工作区库、再放单例锁，退场时不能先让新实例接手同一批库。
  wireWorkspaceDbCloseOnExit(instanceId);
  const restartFrom = Number(process.env.AGENTBOARD_RESTART_FROM ?? '');
  const lock = acquireServerLock({
    configDir: configDir(),
    dbPath: config.dbPath,
    port: config.port,
    instanceId,
    now: () => startedAt,
    ...(Number.isInteger(restartFrom) && restartFrom > 0 ? { takeoverFrom: [restartFrom] } : {}),
  });
  if (!lock.ok) {
    const holderText = lock.holder === null ? '未知持有者' : describeLockHolder(lock.holder);
    const reasonText = lock.reason === 'held-by-live'
      ? '同一 configDir 已有活着的看板实例'
      : '无法写入单例锁文件（检查目录权限）';
    console.error(`[agentboard] 拒绝启动：${reasonText}。持有者：${holderText}`);
    console.error('[agentboard] 单例口径：同 DB / 同 configDir 只能有一个实例；需要多开请换 APPDATA（configDir）与 AGENTBOARD_DB 并监听不同端口');
    process.exit(4);
  }
  if (lock.tookOver !== null) {
    appendServerLog(`单例锁接管：旧持有者 ${describeLockHolder(lock.tookOver)} 已不存在，由 pid ${process.pid} 接管`);
  }
  process.on('exit', () => { releaseServerLock(configDir(), { instanceId }); });
  // SIGINT/SIGTERM 是能捕获的退出（Windows 的 Stop-Process -Force 走 TerminateProcess，捕获不到 →
  // 靠下一次启动时「陈旧锁接管」兜底）。
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      releaseServerLock(configDir(), { instanceId });
      process.exit(0);
    });
  }

  mkdirSync(dirname(config.dbPath), { recursive: true });
  const db = openDb(config.dbPath);
  initSchema(db);
  // LEASE-EXPIRY：启动清租已由常驻 ticker 接管（startLeaseExpirySweep 启动即扫一轮，
  // 覆盖中心库 + 全部已下沉工作区库；过期判定 = 租约到期 + 15 分钟宽限期，释放走 releaseRunning 内核）。
  // 旧的 sweepExpiredLeases（只启动一次、只扫中心库、只清占用不动状态）不再被启动路径调用。
  // CR-5：labels 是 TEXT 无 JSON 约束，读取侧已按 [] 兜底；启动时只读体检一次，把脏行数与本卡 id 落日志，不改写数据
  const labelIntegrity = inspectIssueLabels(db);
  if (labelIntegrity.invalid.length > 0) {
    const sample = labelIntegrity.invalid.slice(0, 10).map(row => row.id).join(',');
    appendServerLog(
      `启动体检：${labelIntegrity.invalid.length}/${labelIntegrity.scanned} 个任务的 labels 不是合法 JSON 字符串数组（读取时按 [] 处理，未改写数据）：${sample}${labelIntegrity.invalid.length > 10 ? '…' : ''}`,
    );
  }
  // STORE-4d：按库路由（AttachmentStore、知识图片回收共用一套判定与句柄缓存）
  const workspaceRouting = createWorkspaceDbRouting(db, {
    instanceId,
    port: readSettings().port,
    ...(isWorkspaceDbDisabled() ? { disabled: true } : {}),
  });

  // apps/server/{src,dist}/../../web/dist
  const here = dirname(fileURLToPath(import.meta.url));
  const webDist = join(here, '..', '..', 'web', 'dist');

  // DOCKER-2：附件目录与 DB 同目录派生（容器里只挂 /data 即可）；目录不存在则创建，不可写直接报错退出
  const attachmentStorageDir = attachmentsDirFor(config.dbPath);
  try {
    mkdirSync(attachmentStorageDir, { recursive: true });
  } catch (error) {
    throw new Error(
      `附件目录不可用：${attachmentStorageDir}（${error instanceof Error ? error.message : String(error)}）`,
      { cause: error },
    );
  }

  // （SERVER-SINGLETON 单例锁已提前到 openDb 之前；退出钩子与信号处理也随之上移）

  let stopOrphanCleanup: (() => void) | undefined;
  let stopLeaseSweep: (() => void) | undefined;
  const { app, hub, attachments } = await createApp({
    db,
    workspaceRouting,
    dbPathSource: config.dbPathSource,
    instance: { instanceId, dbPath: config.dbPath, startedAt },
    maxConcurrentTurns: config.maxConcurrentTurns,
    webDist: existsSync(webDist) ? webDist : null,
    attachmentStorageDir,
    attachmentQuotaBytes: config.attachmentQuotaBytes,
    attachmentStagedTtlMs: config.attachmentStagedTtlMs,
    attachmentCleanupIntervalMs: config.attachmentCleanupIntervalMs,
    restart: {
      // SERVER-SINGLETON：接班进程带上前任 pid，才允许受让「前任还活着但正在退出」的锁
      spawnChild: (command, args) => spawnDetached(command, args, undefined, { AGENTBOARD_RESTART_FROM: String(process.pid) }),
      // ACC-SRV-RESTART：回退成功后旧进程重新持有单例锁（交棒期间锁已归子进程；子进程被终止后
      // 锁文件挂着死 pid，不拿回来「同库双开检测」对仍在服务的旧进程失效）。
      reacquireLock: (takeoverFromPid: number) => acquireServerLock({
        configDir: configDir(),
        dbPath: config.dbPath,
        port: config.port,
        instanceId,
        takeoverFrom: [takeoverFromPid],
      }).ok,
      closeServer: () => new Promise<void>(resolve => {
        stopOrphanCleanup?.();
        stopLeaseSweep?.();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
      // RESTART-HARDENING：新进程没接管就回退旧监听，旧进程不退出
      reopenServer: () => new Promise<void>((resolve, reject) => {
        const onError = (error: Error): void => { server.off('listening', onListening); reject(error); };
        const onListening = (): void => { server.off('error', onError); resolve(); };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(config.port, config.host);
      }),
      // 交接完成后延迟一拍退出：closeAllConnections 之后立刻 process.exit 会在 libuv 关闭
      // async handle 的过程中触发 `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)`
      // （日志里看起来像崩溃，实际是主动退出）。100ms 让关闭回调先跑完。
      exit: code => { setTimeout(() => process.exit(code), 100); },
      // 前置检查的目标端口 = 子进程将绑定的端口（env 覆盖优先，其次 config.json 现值）：
      // 设置页改过端口但还没重启时，子进程会去绑新端口，此时若新端口被别人占着就该 409，
      // 而不是先关掉自己再失败。
      port: () => Number(process.env.AGENTBOARD_PORT ?? readSettings().port),
      logPath: () => resolveServerLogPath(),
      log: (line: string) => appendServerLog(line),
    },
  });

  // DEC-WIRE：宽限计时器（2 秒级；内部先做一次启动补算，grace_until 已过的立即落锁）
  startDecisionGraceTicker(db, { broadcast: event => hub.broadcast(event) });
  // DEC-8：锁后分级提醒（4h/24h/72h，档位只前进不重复；不改决策状态、不自动解锁）
  startDecisionReminderTicker(db, {
    broadcast: event => hub.broadcast(event),
    onRemind: entry => appendServerLog(`decision-reminder ${entry.decision_id} level=${entry.to_level}(${entry.label}) issue=${entry.issue_id}`),
  });

  const server = createServer(app);
  // LEASE-EXPIRY：租约过期自动释放（周期扫描；启动即跑一轮，等价于原「启动清租」但覆盖全部库）
  server.on('listening', () => {
    stopLeaseSweep = startLeaseExpirySweep({
      centerDb: db,
      listWorkspaceDbs: workspaceRouting.listWorkspaceDbs,
      broadcast: event => hub.broadcast(event),
      log: appendServerLog,
    });
  });
  server.on('close', () => stopLeaseSweep?.());
  if (config.orphanCleanupWorkspaceIds.length > 0) {
    server.on('listening', () => {
      stopOrphanCleanup = startOrphanCleanup({
        workspaceIds: config.orphanCleanupWorkspaceIds,
        getWritableDb: workspaceRouting.getWritableDbForWorkspace,
        broadcast: event => hub.broadcast(event),
        log: appendServerLog,
      });
    });
    server.on('close', () => stopOrphanCleanup?.());
  }
  // VOICE-2：语音会话 WS 必须先于 hub 注册（hub 会 destroy 非 /ws 的 upgrade）
  attachVoiceWebSocket(server, db);
  hub.attach(server);
  // SYSTEM-RESTART：新进程可能比旧进程先起来，遇到 EADDRINUSE 时重试等端口让出。
  // ACC-SRV-RESTART 交棒契约（接班进程侧，编排方见 systemRoutes.performRestart 文件头注）：
  // 旧进程 spawn 后 ~200ms 才关监听，接班进程首次 bind 撞上「旧进程尚未让出」属正常瞬时态；
  // 交班子进程（带 AGENTBOARD_RESTART_FROM）的重试窗口与旧进程的总接管窗口对齐（60s、每 500ms），
  // 高 IO 下接班进程可能远晚于旧进程首段 15s 才走到 bind；普通启动保持 5s 快速失败
  // （端口被占是配置错误，不该拖 60s）。旧进程回退前会先终止本进程，因此不存在
  // 「与回退后的旧监听抢端口」的死路径。
  const restartTakeover = Number.isInteger(restartFrom) && restartFrom > 0;
  const bindRetryWindowMs = restartTakeover ? 60_000 : 5_000;
  const bindRetryGapMs = restartTakeover ? 500 : 250;
  const bindDeadline = Date.now() + bindRetryWindowMs;
  for (;;) {
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: NodeJS.ErrnoException): void => { server.off('listening', onListening); reject(error); };
        const onListening = (): void => { server.off('error', onError); resolve(); };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(config.port, config.host);
      });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE' || Date.now() >= bindDeadline) throw error;
      await new Promise(resolve => setTimeout(resolve, bindRetryGapMs));
    }
  }
  attachments.startCleanupWorker();
  // RESTART-HARDENING：启动首行必落固定日志（stdout 在 detached/端点启动时会被丢弃）
  // DB-1：首行必须打印「实际生效的库路径 + 来源」，否则「为什么用的是这个库」无从判断
  const listeningLine = `listening http://${config.host}:${config.port} pid=${process.pid} db=${config.dbPath} db_source=${config.dbPathSource} attachments=${attachmentStorageDir}`;
  appendServerLog(listeningLine);
  console.log(`AgentBoard listening on http://${config.host}:${config.port} (db: ${config.dbPath}, attachments: ${attachmentStorageDir})`);
  return { server, hub, config, db };
}

// 直接运行（node dist/index.js）时启动；被 import 时不产生副作用
const invoked = process.argv[1];
if (invoked && import.meta.url === pathToFileURL(invoked).href) {
  main().catch((err) => {
    // 启动失败同样落盘：此前只有被丢弃的 stderr，事后无法归因
    appendServerLog(`启动失败 pid=${process.pid}：${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
    console.error(err);
    process.exit(1);
  });
}
