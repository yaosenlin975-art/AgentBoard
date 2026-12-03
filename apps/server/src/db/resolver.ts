/**
 * STORE-1（M1）：按工作区选库的**解析层与判定**。
 *
 * 本阶段只做「这个请求该用哪个库」的纯逻辑与门禁，**不建库、不搬数据、不改业务数据**：
 * - 检测在服务端做（设计 §5.1 补充约束），`GET /api/workspaces` 只回显结果；
 * - 未下沉时行为与现状完全一致 → 中心库；
 * - 期望状态（中心 `workspace.db_mode`）与实际状态（文件 + 库内 `meta`）不一致时**报错收场**，不静默回退。
 *
 * 设计依据：知识页 `9548444c-3356-4af6-9221-7581dd2b2063` §5.1–§5.4。
 */
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { Db } from './connection.js';
import { openDb } from './connection.js';
import { initSchema } from './schema.js';
import { acquireServerLock, describeLockHolder, releaseServerLock } from '../services/serverLock.js';
import { ApiError, NotFoundError } from '../errors.js';
import { findEntityLocator, type EntityLocatorKind } from './repos/entityLocator.js';
import { getWorkspace } from './repos/workspace.js';

/** 中心库 workspace 行的期望状态（设计 §5.1 状态机） */
export type WorkspaceDbMode = 'center' | 'localizing' | 'localized' | 'failed';

export const WORKSPACE_DB_MODES: readonly WorkspaceDbMode[] = ['center', 'localizing', 'localized', 'failed'];

/**
 * 判定错误码与 HTTP 语义（设计 §5.1 表）。
 * `MIGRATING` 是 409：读继续走中心库，写被阻断；另外两条是「不可打开」。
 */
export const WORKSPACE_DB_ERRORS = {
  WORKSPACE_DB_MIGRATING: { status: 409, message: '该工作区数据库正在迁移（中间态），暂不接受写入；请等迁移完成或执行恢复流程' },
  WORKSPACE_DB_MISSING: { status: 500, message: '中心库标记该工作区已下沉，但工作区库文件缺失；不回退中心库，请检查或恢复该文件' },
  WORKSPACE_DB_UNREADABLE: { status: 500, message: '工作区库文件存在但打不开（损坏或非 SQLite 文件）；不回退中心库，请检查或恢复该文件' },
  WORKSPACE_DB_ID_MISMATCH: { status: 409, message: '工作区库内的 workspace_id 与目录绑定不一致（可能拷了别人的 .agentboard），拒绝打开' },
  WORKSPACE_DB_LOCKED: { status: 409, message: '该工作区库已被另一个活实例打开（一个工作区库同时只允许一个进程）' },
} as const;

export type WorkspaceDbErrorCode = keyof typeof WORKSPACE_DB_ERRORS;

/** 工作区库与锁的固定位置（设计 §5.1 / §5.4） */
export function workspaceStateDir(workspacePath: string): string {
  return join(workspacePath, '.agentboard');
}

export function workspaceDbPath(workspacePath: string): string {
  return join(workspaceStateDir(workspacePath), 'agentboard.db');
}

/**
 * STORE-3a：紧急开关 `AGENTBOARD_WORKSPACE_DB=disabled`。
 * 生效时已下沉工作区直接回中心库（不打开工作区库、不自动搬回）；已下沉与否由 status 显式暴露。
 */
export function isWorkspaceDbDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AGENTBOARD_WORKSPACE_DB === 'disabled';
}

/**
 * STORE-3a（目标 5）：读 localize.json 里迁移前中心库快照路径，拼进 UNREADABLE 的排障话术。
 * 刻意不 import workspaceLocalize（那里 import 了本文件的 workspaceStateDir，反向依赖会成环）；
 * 解析失败静默返回 null——提示只是排障增强，不影响 D3 判定本身。
 */
function localizeBackupHint(workspacePath: string): string | null {
  try {
    const raw = JSON.parse(readFileSync(join(workspaceStateDir(workspacePath), 'localize.json'), 'utf8')) as { backup_path?: unknown };
    return typeof raw.backup_path === 'string' && raw.backup_path !== '' ? raw.backup_path : null;
  } catch {
    return null;
  }
}

/** 工作区库内 `meta` 的只读快照（`null` = 打不开或没有该表） */
export interface WorkspaceDbMeta {
  localized: boolean;
  workspaceId: string | null;
}

export interface DecideWorkspaceDbInput {
  workspaceId: string;
  workspacePath: string;
  /** 中心 `workspace.db_mode`（缺省/老数据按 center） */
  centerDbMode: WorkspaceDbMode;
  centerDbPath: string;
  /** STORE-3a：AGENTBOARD_WORKSPACE_DB=disabled 紧急开关生效（缺省 false） */
  disabled?: boolean;
  /** 文件存在性探测（缺省走 fs；测试注入） */
  fileExists?: (path: string) => boolean;
  /** 读工作区库 meta（缺省真实只读打开；测试注入） */
  readMeta?: (dbPath: string) => WorkspaceDbMeta | null;
}

export interface WorkspaceDbDecision {
  /** 本次请求该用哪个库 */
  target: 'center' | 'workspace';
  dbPath: string;
  /** 非 null 表示这一档必须报错（写入阻断 / 不可打开） */
  error: WorkspaceDbErrorCode | null;
  /** 日志与 `/api/version` 用的一句话依据 */
  reason: string;
}

const defaultFileExists = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/**
 * 纯判定：把「中心期望 + 文件实际」映射到「用哪个库 / 是否报错」。
 * 判定顺序：中心 localizing/failed → 迁移态（读中心库、写阻断，绝不打开工作区库）；
 * disabled 紧急开关 + 已下沉 → 直接回中心库（error=null，靠 status 显式暴露）；
 * 中心说已下沉但文件没了 → 缺失；文件在但打不开 → UNREADABLE（不静默回退中心库）；
 * 未下沉 → 中间态；id 不一致/缺失 → 拒绝打开；`meta.localized=1` 且自洽 → 用工作区库；无文件 → 中心库（现状）。
 */
export function decideWorkspaceDb(input: DecideWorkspaceDbInput): WorkspaceDbDecision {
  const targetPath = workspaceDbPath(input.workspacePath);
  const fileExists = input.fileExists ?? defaultFileExists;
  const readMeta = input.readMeta ?? readWorkspaceMeta;
  const exists = fileExists(targetPath);

  // STORE-2a（D4）：中心 failed = 迁移失败待恢复，库内容未定——meta.localized=1 也不放行工作区库
  if (input.centerDbMode === 'failed') {
    return { target: 'center', dbPath: input.centerDbPath, error: 'WORKSPACE_DB_MIGRATING', reason: '中心 db_mode=failed（迁移失败待恢复）：读走中心库、写被阻断，不打开工作区库' };
  }
  // STORE-2a：中心 localizing = 迁移进行中。目标库没建好时也必须冻结该区写
  //（copy/switch 之间的中心写入会在切换时丢），读继续走中心库（switch 前中心行仍在）。
  if (input.centerDbMode === 'localizing') {
    return { target: 'center', dbPath: input.centerDbPath, error: 'WORKSPACE_DB_MIGRATING', reason: '中心 db_mode=localizing（迁移进行中）：读走中心库、写被阻断' };
  }
  if (input.centerDbMode === 'localized' && !exists) {
    return { target: 'center', dbPath: input.centerDbPath, error: 'WORKSPACE_DB_MISSING', reason: '中心=localized 但工作区库文件不存在（不回退中心库）' };
  }
  // STORE-3a：紧急开关。已下沉区临时回中心库（读、写都放中心），但必须显式暴露——
  // status 的 disabled/needsRevert 让「已 localized 但当前被 disabled」可见，不静默回退。
  // 放在 localizing/failed 之后：迁移中间态的写冻结优先于紧急开关（否则 disabled 期间的
  // 中心写入会被 switch 事务删掉）。
  if (input.disabled === true && input.centerDbMode === 'localized') {
    return { target: 'center', dbPath: input.centerDbPath, error: null, reason: 'AGENTBOARD_WORKSPACE_DB=disabled：已下沉工作区临时回中心库（不打开工作区库、不自动搬回；恢复请执行 revert）' };
  }
  if (!exists) {
    return { target: 'center', dbPath: input.centerDbPath, error: null, reason: `未下沉（无 .agentboard/agentboard.db，中心 db_mode=${input.centerDbMode}）` };
  }
  const meta = readMeta(targetPath);
  if (meta === null) {
    // STORE-2a（D3）：打不开 ≠ 迁移中间态。损坏库报 UNREADABLE；getDbForWorkspace 对非
    // MIGRATING 错误直接抛——读路径不得静默回退中心库（中心数据可能已过期或缺失）。
    // STORE-3a（目标 5）：switch 后打开失败时话术指向迁移前中心库快照（localize.json backup_path）。
    const hint = localizeBackupHint(input.workspacePath);
    return {
      target: 'center',
      dbPath: input.centerDbPath,
      error: 'WORKSPACE_DB_UNREADABLE',
      reason: '工作区库存在但打不开（损坏或非 SQLite 文件）：不回退中心库，请修复或恢复该文件'
        + (hint === null ? '' : `；迁移前中心库快照可用于恢复：${hint}`),
    };
  }
  if (!meta.localized) {
    return { target: 'center', dbPath: input.centerDbPath, error: 'WORKSPACE_DB_MIGRATING', reason: 'meta.localized=0（迁移中间态：读走中心库、写被阻断）' };
  }
  // STORE-2a（D5）：放行前先判定自洽——库内 workspace_id 缺失（null）与不一致同等处理，
  // 身份不明的库（可能拷错 .agentboard）绝不打开。
  if (meta.workspaceId !== input.workspaceId) {
    return { target: 'center', dbPath: input.centerDbPath, error: 'WORKSPACE_DB_ID_MISMATCH', reason: `库内 workspace_id=${meta.workspaceId ?? '（缺失）'} 与目录工作区 ${input.workspaceId} 不一致` };
  }
  return { target: 'workspace', dbPath: targetPath, error: null, reason: `已下沉（meta.localized=1，中心 db_mode=${input.centerDbMode}）` };
}

/** 判定错误 → HTTP 错误（写入门禁与打开路径共用） */
export function workspaceDbError(code: WorkspaceDbErrorCode): ApiError {
  const spec = WORKSPACE_DB_ERRORS[code];
  return new ApiError(spec.status, code, spec.message);
}

/** 真实读取工作区库 meta（只读打开；任何失败返回 null，不抛） */
export function readWorkspaceMeta(dbPath: string): WorkspaceDbMeta | null {
  let db: Database.Database | null = null;
  try {
    db = new Database(dbPath, { readonly: true, fileMustExist: true });
    const hasMeta = db.prepare("SELECT 1 AS hit FROM sqlite_master WHERE type='table' AND name='meta'").get();
    if (hasMeta === undefined) return { localized: false, workspaceId: null };
    const localized = db.prepare("SELECT value FROM meta WHERE key='localized'").get() as { value?: unknown } | undefined;
    const idRow = db.prepare("SELECT value FROM meta WHERE key='workspace_id'").get() as { value?: unknown } | undefined;
    return {
      localized: String(localized?.value ?? '0') === '1',
      workspaceId: typeof idRow?.value === 'string' ? idRow.value : null,
    };
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      /* 忽略 */
    }
  }
}

/**
 * PERF-1（F2）：meta 只读句柄缓存——列表判定 / 写闸门每请求不再重开工作区库（改造前每工作区
 * 每请求一次 readonly open + 3 查询 + close，20 区 ≈ 22.9ms）。
 *
 * 缓存范围：**meta.localized=1 的活库**（与 resolver 主句柄同策略，设计 §5.3：常驻、不做淘汰；
 * closeWorkspaceDbs 进程退出统一关，localize/revert/cleanup 挪删文件前 closeWorkspaceDb 先收）。
 * localized=0 的库（迁移半成品/中间态）**不缓存**：读频低且文件随时会被作业建/换，每次冷开
 * （现状口径）——作业外的文件替换不命中旧句柄；localized=1 活库的 meta 不再原地变更
 *（localize/revert 改 meta 前都先收句柄），故常驻句柄读到的恒为当前 meta，无需逐读 statSync 校验
 *（实测 Windows 上 mtime 随句柄开合漂移，mtime 校验会持续误失效，反而打掉缓存收益）。
 * 读失败自愈：丢句柄重开。判定语义与 readWorkspaceMeta 同口径：打不开 → null（→ UNREADABLE）；
 * 无 meta 表 → localized=false。
 */
interface MetaHandleEntry {
  db: Database.Database;
  /** 单条预编译语句（缓存前提是 meta 表就绪且 localized=1） */
  stmt: Database.Statement;
}

const metaHandles = new Map<string, MetaHandleEntry>();

function closeMetaHandle(dbPath: string): void {
  const entry = metaHandles.get(dbPath);
  if (entry === undefined) return;
  metaHandles.delete(dbPath);
  try {
    entry.db.close();
  } catch {
    /* 忽略 */
  }
}

/** meta 两行 → 判定快照（口径与 readWorkspaceMeta 一致） */
function readMetaRows(rows: Array<{ key?: unknown; value?: unknown }>): WorkspaceDbMeta {
  let localized = false;
  let workspaceId: string | null = null;
  for (const row of rows) {
    if (row.key === 'localized') localized = String(row.value ?? '0') === '1';
    else if (row.key === 'workspace_id') workspaceId = typeof row.value === 'string' ? row.value : null;
  }
  return { localized, workspaceId };
}

/** 关临时句柄（失败忽略：只读句柄关闭失败不影响判定） */
function closeQuietly(db: Database.Database): void {
  try {
    db.close();
  } catch {
    /* 忽略 */
  }
}

/** PERF-1（F2）：readWorkspaceMeta 的常驻句柄版（供 routes 判定路径注入 readMeta；缓存策略见上） */
export function readWorkspaceMetaCached(dbPath: string): WorkspaceDbMeta | null {
  const cached = metaHandles.get(dbPath);
  if (cached !== undefined) {
    try {
      return readMetaRows(cached.stmt.all() as Array<{ key?: unknown; value?: unknown }>);
    } catch {
      // 句柄读失败（文件被换/损坏等）：丢句柄，本次按打不开处理（与 readWorkspaceMeta 同口径）
      closeMetaHandle(dbPath);
      return null;
    }
  }
  let db: Database.Database;
  try {
    db = new Database(dbPath, { readonly: true, fileMustExist: true });
  } catch {
    return null;
  }
  try {
    if (db.prepare("SELECT 1 AS hit FROM sqlite_master WHERE type='table' AND name='meta'").get() === undefined) {
      // 无 meta 表：不缓存（库可能后续被建/换）——本次临时句柄必须关，否则每请求泄漏一个
      closeQuietly(db);
      return { localized: false, workspaceId: null };
    }
    const stmt = db.prepare("SELECT key, value FROM meta WHERE key IN ('localized','workspace_id')");
    const meta = readMetaRows(stmt.all() as Array<{ key?: unknown; value?: unknown }>);
    if (!meta.localized) {
      // 中间态/半成品：不缓存（见上）——同上，临时句柄立即关，不留句柄
      closeQuietly(db);
      return meta;
    }
    metaHandles.set(dbPath, { db, stmt });
    return meta;
  } catch {
    // 打开成功但探测失败（损坏库）：不留句柄，按打不开口径返回
    closeQuietly(db);
    return null;
  }
}

/** 句柄缓存：常驻（工作区数量级个位数到几十，设计 §5.3 明确不做淘汰） */
const handles = new Map<string, Db>();
/** 已持有的每工作区锁目录（workspaceId → `.agentboard`） */
const heldLocks = new Map<string, string>();
/** STORE-2a：打开缘由（db_scope.localized_open[] 排障字段） */
export type WorkspaceDbOpenReason = 'first-write' | 'read' | 'migrate' | 'recovery';

export interface OpenWorkspaceDbInfo {
  workspaceId: string;
  dbPath: string;
  /** 打开时间（epoch ms） */
  openedAt: number;
  /** first-write=写闸门放行时首开；read=读路径首开；migrate/recovery 供迁移/恢复路径使用 */
  openReason: WorkspaceDbOpenReason;
  /** M2 只记录不回收：恒 false，字段留给后续回收策略 */
  reclaimable: boolean;
}

const handleMeta = new Map<string, { openedAt: number; reason: WorkspaceDbOpenReason }>();

export interface ResolverDeps {
  centerDb: Db;
  /**
   * M1 固定 false：**不打开工作区库**——STORE-1 只做判定与门禁，数据仍在中心库；
   * 提前打开一个还没搬数据的空库，只会让后续 SQL 撞「no such table」。STORE-2 落地搬库后翻 true。
   */
  openWorkspaceDbs?: boolean;
  /** 实例标识：每工作区锁与 `server.lock` 用同一实现（pid + instanceId + O_EXCL） */
  instanceId: string;
  port: number;
  /** STORE-3a：AGENTBOARD_WORKSPACE_DB=disabled 紧急开关生效（缺省按 false） */
  disabled?: boolean;
  /** 测试注入 */
  fileExists?: (path: string) => boolean;
  readMeta?: (dbPath: string) => WorkspaceDbMeta | null;
  open?: (dbPath: string) => Db;
}

export interface WorkspaceLike {
  id: string;
  path: string;
  dbMode: WorkspaceDbMode;
}

export interface WorkspaceResolution {
  db: Db;
  decision: WorkspaceDbDecision;
}

/**
 * 取某工作区该用的库：已下沉 → 打开/复用工作区库（并持有该工作区 `.agentboard/server.lock`）；
 * 否则返回中心库。**本阶段不写工作区库**（`meta` 镜像与数据搬迁属 STORE-2）。
 * `opts.openReason`：记录进 `db_scope.localized_open[]`（缺省 read；写闸门传 first-write）。
 */
export function getDbForWorkspace(
  deps: ResolverDeps,
  workspace: WorkspaceLike,
  opts: { openReason?: WorkspaceDbOpenReason; requireRegisteredTarget?: boolean } = {},
): WorkspaceResolution {
  const decision = decideWorkspaceDb({
    workspaceId: workspace.id,
    workspacePath: workspace.path,
    centerDbMode: workspace.dbMode,
    centerDbPath: deps.centerDb.name,
    ...(deps.disabled === true ? { disabled: true } : {}),
    ...(deps.fileExists !== undefined ? { fileExists: deps.fileExists } : {}),
    ...(deps.readMeta !== undefined ? { readMeta: deps.readMeta } : {}),
  });
  // 中间态：读走中心库（返回），写由 assertWorkspaceDbWritable 拦
  if (decision.error !== null && decision.error !== 'WORKSPACE_DB_MIGRATING') {
    const error = workspaceDbError(decision.error);
    // STORE-3a（目标 5）：switch 后打开失败，错误话术指向迁移前中心库快照（localize.json backup_path）
    if (decision.error === 'WORKSPACE_DB_UNREADABLE') {
      const hint = localizeBackupHint(workspace.path);
      if (hint !== null) {
        throw new ApiError(error.status, error.code, `${error.message}；迁移前中心库快照可用于恢复：${hint}（或执行 revert/cleanup 恢复流程）`, { backupPath: hint });
      }
    }
    throw error;
  }
  if (opts.requireRegisteredTarget === true && decision.error === null) {
    const registeredTarget = workspace.dbMode === 'localized' ? 'workspace' : 'center';
    if (decision.target !== registeredTarget) throw new Error('工作区数据库与登记模式不一致');
  }
  if (decision.target === 'center') return { db: deps.centerDb, decision };
  // M1：判定为「已下沉」也不切库（数据未搬），返回中心库并把判定带出去
  if (deps.openWorkspaceDbs !== true) return { db: deps.centerDb, decision };

  const cached = handles.get(workspace.id);
  if (cached !== undefined) return { db: cached, decision };

  const stateDir = workspaceStateDir(workspace.path);
  const lock = acquireServerLock({ configDir: stateDir, dbPath: decision.dbPath, port: deps.port, instanceId: deps.instanceId });
  if (!lock.ok) {
    const holder = lock.holder === null ? '未知持有者' : describeLockHolder(lock.holder);
    throw new ApiError(409, 'WORKSPACE_DB_LOCKED', `${WORKSPACE_DB_ERRORS.WORKSPACE_DB_LOCKED.message}：${holder}`);
  }
  heldLocks.set(workspace.id, stateDir);
  const db = (deps.open ?? openDb)(decision.dbPath);
  // 工作区库可能落后于当前 schema（服务端升级后新增列/表）：打开即补齐（initSchema 全幂等；
  // localize 建库时也跑 initSchema，这里重跑收敛同一结构）
  try {
    initSchema(db);
  } catch (error) {
    // 迁移失败：不留半初始化句柄与孤儿锁，错误原样抛给调用方
    try {
      db.close();
    } catch {
      /* 忽略 */
    }
    heldLocks.delete(workspace.id);
    releaseServerLock(stateDir, { instanceId: deps.instanceId });
    throw error;
  }
  handles.set(workspace.id, db);
  handleMeta.set(workspace.id, { openedAt: Date.now(), reason: opts.openReason ?? 'read' });
  return { db, decision };
}

/**
 * 写入门禁：中间态 / 缺失 / 打不开 / id 不匹配 / 被锁 一律按判定报错。
 * 返回判定（调用方需要 `target` 时用），失败即抛。
 */
export function assertWorkspaceDbWritable(deps: ResolverDeps, workspace: WorkspaceLike): WorkspaceDbDecision {
  return resolveWritableWorkspaceDb(deps, workspace).decision;
}

function resolveWritableWorkspaceDb(deps: ResolverDeps, workspace: WorkspaceLike, requireRegisteredTarget = false): WorkspaceResolution {
  const resolved = getDbForWorkspace(deps, workspace, { openReason: 'first-write', requireRegisteredTarget });
  if (resolved.decision.error !== null) throw workspaceDbError(resolved.decision.error);
  return resolved;
}

export interface EntityLocation<T> {
  db: Db;
  /** 命中库上的探测结果（调用方避免二次查询） */
  value: T;
}

/**
 * STORE-4a（M3）：按 id 定位实体所在库——entity_locator（STORE-4b）落地前的**扫描实现**。
 *
 * 中心库命中即中心（switch 事务保证已下沉区的中心行已删，中心命中不可能是已下沉区的旧数据）；
 * 未命中则逐个候选工作区探测（getDbForWorkspace 打开/复用句柄）。全部未中返回 null。
 * 扫描中某区打不开（MISSING/UNREADABLE/LOCKED…）：记录第一个错误，扫完无命中时原样抛出
 * ——目标区被锁/损坏时不许伪装成 404；有命中则忽略扫描错误（命中即事实）。
 */
export function locateDbByScan<T>(
  deps: ResolverDeps,
  candidates: readonly WorkspaceLike[],
  probe: (db: Db) => T | null,
): EntityLocation<T> | null {
  const inCenter = probe(deps.centerDb);
  if (inCenter !== null) return { db: deps.centerDb, value: inCenter };
  let firstError: unknown = null;
  for (const workspace of candidates) {
    let routed: Db;
    try {
      routed = getDbForWorkspace(deps, workspace).db;
      const value = probe(routed);
      if (value !== null) return { db: routed, value };
    } catch (error) {
      if (firstError === null) firstError = error;
    }
  }
  if (firstError !== null) throw firstError;
  return null;
}

/**
 * STORE-4b（M3）：按 id 定位实体所在库——**先查中心库 entity_locator 索引，未命中再 fan-out 扫描兜底**。
 *
 * 索引行回答「实体归哪个工作区」（`workspace_id` NULL = 中心 common），不直接存库路径：
 * 非空时解析该工作区（再由 getDbForWorkspace 按 db_mode 决定中心/工作区库——工作区 localize/revert
 * 前后索引行都不用改）。索引行缺失、工作区已删（resolveWorkspace 回 null）、解析或探测抛错、
 * 探测未命中（索引过期）——一律回退 locateDbByScan，fan-out 语义（含「目标区打不开不伪装 404」）
 * 原样保留；索引行过期只多一次探测，不影响正确性。索引不是事实来源。
 */
export function locateDbForEntity<T>(
  deps: ResolverDeps,
  candidates: readonly WorkspaceLike[],
  kind: EntityLocatorKind,
  entityId: string,
  probe: (db: Db) => T | null,
  resolveWorkspace: (workspaceId: string) => WorkspaceLike | null,
): EntityLocation<T> | null {
  try {
    const row = findEntityLocator(deps.centerDb, kind, entityId);
    if (row !== undefined) {
      // workspace_id NULL = 中心 common；非空但工作区行已删（移除工作区后的索引残留）→ 不猜，走兜底
      const indexedWorkspace = row.workspace_id === null ? null : resolveWorkspace(row.workspace_id);
      if (row.workspace_id !== null && indexedWorkspace === null) {
        return locateDbByScan(deps, candidates, probe);
      }
      const routed = indexedWorkspace === null ? deps.centerDb : getDbForWorkspace(deps, indexedWorkspace).db;
      const value = probe(routed);
      if (value !== null) return { db: routed, value };
    }
  } catch {
    /* 索引路径任何异常（表被删/工作区库打不开）降级为扫描兜底 */
  }
  return locateDbByScan(deps, candidates, probe);
}

/** 关闭所有工作区库句柄并释放锁（进程退出时调用；退出前先 checkpoint） */
export function closeWorkspaceDbs(instanceId: string): void {
  for (const [workspaceId, db] of handles) {
    try {
      db.pragma('wal_checkpoint(TRUNCATE)');
    } catch {
      /* 忽略 */
    }
    try {
      db.close();
    } catch {
      /* 忽略 */
    }
    const dir = heldLocks.get(workspaceId);
    if (dir !== undefined) releaseServerLock(dir, { instanceId });
  }
  // PERF-1（F2）：meta 只读句柄一并关闭（resolver 内部自建自管，别处关不了）
  for (const entry of metaHandles.values()) {
    try {
      entry.db.close();
    } catch {
      /* 忽略 */
    }
  }
  metaHandles.clear();
  handles.clear();
  heldLocks.clear();
  handleMeta.clear();
}

/**
 * STORE-4a：关闭单个工作区库句柄并释放其每工作区锁。
 * localize/cleanup/revert 作业要挪走或删除工作区库文件——Windows 上打开中的句柄会让 rename/unlink 报 EBUSY，
 * 起作业前先收句柄；后续请求按判定懒重开。锁释放用 resolver 装配时的 instanceId。
 * PERF-1（F2）：meta 只读句柄一并回收——主句柄在则用其库路径，不在则用调用方传入的路径
 *（未下沉半成品库可能只有 meta 句柄；不收会让作业的 rm/rename 报 EPERM/EBUSY）。
 */
export function closeWorkspaceDb(workspaceId: string, instanceId: string, dbPath?: string): void {
  const db = handles.get(workspaceId);
  const metaPath = db?.name ?? dbPath;
  if (metaPath !== undefined) closeMetaHandle(metaPath);
  if (db === undefined) return;
  handles.delete(workspaceId);
  handleMeta.delete(workspaceId);
  try {
    db.pragma('wal_checkpoint(TRUNCATE)');
  } catch {
    /* 忽略 */
  }
  try {
    db.close();
  } catch {
    /* 忽略 */
  }
  const dir = heldLocks.get(workspaceId);
  if (dir !== undefined) {
    heldLocks.delete(workspaceId);
    releaseServerLock(dir, { instanceId });
  }
}

/** 当前已打开的工作区库（可观测：`/api/version` 的 db_scope.localized_open[]；M2 只记录不回收） */
export function listOpenWorkspaceDbs(): OpenWorkspaceDbInfo[] {
  return [...handles.entries()].map(([workspaceId, db]) => {
    const meta = handleMeta.get(workspaceId);
    return {
      workspaceId,
      dbPath: db.name,
      openedAt: meta?.openedAt ?? 0,
      openReason: meta?.reason ?? 'read',
      reclaimable: false,
    };
  });
}

/** 测试用：清空句柄与锁记录（主句柄不关，调用方自己管；meta 只读句柄为 resolver 内部自建，一并关闭） */
export function resetResolverState(): void {
  handles.clear();
  heldLocks.clear();
  handleMeta.clear();
  for (const entry of metaHandles.values()) {
    try {
      entry.db.close();
    } catch {
      /* 忽略 */
    }
  }
  metaHandles.clear();
}

/**
 * STORE-4d：sessionManager / AttachmentStore / 启动恢复共用的**按库路由出口**。
 * 判定与请求路径同源（decideWorkspaceDb + resolver 句柄缓存）：localized → 工作区库，
 * 未下沉/localizing/disabled → 中心库；句柄由 resolver 统一懒开与换新，路由方不自持句柄。
 */
export interface WorkspaceDbRouting {
  centerDb: Db;
  /** workspace_id → 该工作区当前库；未知工作区抛 NotFoundError，判定错误（LOCKED/MISSING/…）原样向上抛 */
  getDbForWorkspace: (workspaceId: string) => Db;
  /** 全部 db_mode=localized 工作区库（单个打不开跳过，不中断遍历；清单查询失败按空处理） */
  listWorkspaceDbs: () => Db[];
}

export interface WorkspaceDbRoutingOptions {
  /** 每工作区锁与 server.lock 用同一实现（pid + instanceId + O_EXCL） */
  instanceId: string;
  port: number;
  /** STORE-3a：AGENTBOARD_WORKSPACE_DB=disabled 紧急开关生效（缺省按 false） */
  disabled?: boolean;
}

/** STORE-4d：按中心库自建路由出口（index.ts 装配用；routes.ts 的请求路径装配维持原状） */
export function createWorkspaceDbRouting(centerDb: Db, options: WorkspaceDbRoutingOptions): WorkspaceDbRouting & {
  getWritableDbForWorkspace: (workspaceId: string) => Db;
} {
  const deps: ResolverDeps = {
    centerDb,
    openWorkspaceDbs: true,
    instanceId: options.instanceId,
    port: options.port,
    ...(options.disabled === true ? { disabled: true } : {}),
  };
  /** 读中心库 workspace.db_mode（缺列为老库 → center，行为与现状一致） */
  const rowMode = (workspaceId: string): WorkspaceDbMode => {
    try {
      const row = centerDb.prepare('SELECT db_mode FROM workspace WHERE id = ?').get(workspaceId) as { db_mode?: string } | undefined;
      const raw = row?.db_mode ?? 'center';
      return (WORKSPACE_DB_MODES as readonly string[]).includes(raw) ? (raw as WorkspaceDbMode) : 'center';
    } catch {
      return 'center';
    }
  };
  return {
    centerDb,
    getDbForWorkspace: (workspaceId: string): Db => {
      const row = getWorkspace(centerDb, workspaceId);
      if (row === null) throw new NotFoundError('工作空间不存在');
      return getDbForWorkspace(deps, { id: row.id, path: row.path, dbMode: rowMode(workspaceId) }).db;
    },
    getWritableDbForWorkspace: (workspaceId: string): Db => {
      const row = getWorkspace(centerDb, workspaceId);
      if (row === null) throw new NotFoundError('工作空间不存在');
      const dbMode = row.db_mode as WorkspaceDbMode;
      if (!WORKSPACE_DB_MODES.includes(dbMode)) throw new Error('工作区数据库模式未知');
      return resolveWritableWorkspaceDb(deps, { id: row.id, path: row.path, dbMode }, true).db;
    },
    listWorkspaceDbs: (): Db[] => {
      try {
        return (centerDb.prepare("SELECT id, path FROM workspace WHERE db_mode = 'localized'").all() as Array<{ id: string; path: string }>)
          .flatMap((row) => {
            try {
              return [getDbForWorkspace(deps, { id: row.id, path: row.path, dbMode: 'localized' }).db];
            } catch {
              return [];
            }
          });
      } catch {
        return [];
      }
    },
  };
}
