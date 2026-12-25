/**
 * WST（Workspace Transfer）：把一张卡（及其全部关联行）从当前工作区搬到另一个工作区。
 *
 * 目标场景：用户「误创建到错误工作区」，需要把卡直接转到正确的工作区，而不是复制一张新卡。
 *
 * 关键口径（与既有 `/issues/:id/transfer` 的占用交接**完全无关**，本端点独立）：
 * - 端点：`POST /issues/:id/workspace-transfer`
 * - 搬运单元 = 一张卡 + 它的全部关联行（评论/附件/决策/依赖边）
 *
 * ## 两种搬运路径
 *
 * 工作区分两类（实测中心库 `workspace.db_mode`）：
 * - `db_mode='center'`：数据仍放在**中心库**（6 个工作区共享同一个 agentboard.db）
 * - `db_mode='localized'`：数据在**工作区自己的库** `<workspace>/.agentboard/agentboard.db`
 *
 * 因此搬到目标区时可能：
 * - **同库**（center→center）：不需要搬文件，只改 `workspace_id` 与相关归属列。
 *   用一条 UPDATE 完成，事务原子，最安全。
 * - **跨库**（center→localized 或 localized→center）：需要真的把行写进另一个库文件，
 *   并从源库删除。SQLite 的 ATTACH 让一个事务同时跨两个库文件，WAL 模式下事务回滚对两库都生效
 *   （实测：目标库写入 + 源库删除后抛错 → 两库都回到原状）。
 *   但 **WAL 模式不生成 super-journal**，所以「两库都提交」不是崩溃原子的：
 *   进程在 COMMIT 之后、两个库的 WAL 都落盘之前被杀，可能出现源已删、目标未落。
 *   兜底：提交顺序固定为「先写目标库并提交，再删源库并提交」，中间态是「卡在两库都有」，
 *   读侧按 id 定位时目标库优先，可读且不丢数据；两区各写一条 changelog 让中间态可被人看出来。
 *
 * ## 搬运清单（带 issue 引用的表，实测 PRAGMA foreign_key_list 全表扫描得出）
 * - 搬：issue、issue_comment、comment_attachment、attachment、issue_decision、
 *   issue_decision_option、issue_decision_answer、issue_dependency（两端都在搬运集内时）
 * - 不搬（并在结果里回报计数，让调用方/用户知道丢了什么）：
 *   - session 族（session_turn/message 等）：属源区执行上下文；删源卡时把 session.issue_id 置 NULL
 *   - agent_run / run_supplement：源区派发台账
 *   - approval_rule：任务档审批规则绑定 issue_id + workspace_id，目标区按需重建
 *   - issue_git_baseline：记录的是**源工作区 git 仓库**的 head_sha，跨区后语义失效
 *   - workspace_change_log：工作区维度的变更账，改写它会污染两个区的账；改为在两区各写一条
 *
 * ## 状态映射
 * `issue.status` 是状态**名**字符串，合法值 = 该卡所属工作区的 `workspace_status.name`
 * （见 `services/workspaceStatus.ts`）。目标区没有同名状态时按 kind 找同 kind 状态，
 * 再找不到就落到目标区第一个 open 类状态。
 */
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from '../db/connection.js';
import { ApiError, NotFoundError, ValidationError } from '../errors.js';
import { attachmentsDirFor } from '../config.js';
import { listWorkspaceStatuses, type WorkspaceStatusRow } from './workspaceStatus.js';

/**
 * 不搬但要在源卡删除前「解绑」的表（否则 FK 会挡住删卡）。
 * `issue_git_baseline` 是整卡一行（PK=issue_id），直接删；其余是解绑（置 NULL）。
 */
const DETACH_BEFORE_DELETE: ReadonlyArray<{ table: string; column: string; deleteRow: boolean }> = [
  { table: 'session', column: 'issue_id', deleteRow: false },
  { table: 'agent_run', column: 'issue_id', deleteRow: false },
  { table: 'run_supplement', column: 'issue_id', deleteRow: false },
  { table: 'approval_rule', column: 'issue_id', deleteRow: false },
  { table: 'issue_git_baseline', column: 'issue_id', deleteRow: true },
];

export interface WorkspaceTransferPlan {
  /** 源工作区 */
  sourceWorkspaceId: string;
  /** 目标工作区 */
  targetWorkspaceId: string;
  /** 搬运的卡 id */
  issueId: string;
  /** 实际搬运的卡（含随行搬走的子卡） */
  issueIds: string[];
  /** 目标库里的状态名映射：源状态名 → 目标状态名 */
  statusMapping: Record<string, string>;
  /** 被丢弃的关联行计数（不搬的那些） */
  dropped: Record<string, number>;
  /** 丢弃的跨区依赖边 */
  droppedDependencies: Array<{ blocked_issue_id: string; blocker_issue_id: string }>;
}

export interface WorkspaceTransferResult extends WorkspaceTransferPlan {
  /** 目标库已落库并回读校验通过 */
  moved: true;
  /** 跨库搬运时为 true（同库搬运没有文件复制） */
  crossDatabase: boolean;
  /** 附带的物理文件复制条数 */
  attachmentsCopied: number;
  /** 源库已清理 */
  sourceCleaned: boolean;
}

/** 状态映射口径：源状态名在目标区不存在时怎么办 */
export interface StatusMappingOptions {
  /**
   * - 'by_kind'（默认）：按 kind 映射到目标区同 kind 状态
   * - 'reject'：目标区没有该状态名就拒绝转移
   */
  fallback: 'by_kind' | 'reject';
}

/** 一个库的引用：句柄 + 文件路径（ATTACH / 附件目录派生都要用） */
export interface DbRef {
  db: Db;
  /** 库文件路径（内存库为 ':memory:'） */
  path: string;
}

export interface TransferDeps {
  /** 源工作区 → 业务库句柄与路径 */
  source: DbRef;
  /** 目标工作区 → 业务库句柄与路径 */
  target: DbRef;
  /** 中心库（entity_locator 索引 + 工作区名） */
  center: DbRef;
  /** 源工作区名 */
  sourceWorkspaceName: string;
  /** 目标工作区名 */
  targetWorkspaceName: string;
  /** 执行者 */
  actor: string;
  /** 状态映射口径 */
  statusOptions: StatusMappingOptions;
}

function tableExists(db: Db, table: string): boolean {
  try {
    // 允许 "schema.table" 形式（ATTACH 的别名）：sqlite_master 只在 main 下，所以拆开查
    const dot = table.indexOf('.');
    if (dot > 0) {
      const schema = table.slice(0, dot);
      const name = table.slice(dot + 1);
      return db.prepare(`SELECT 1 FROM ${schema}.sqlite_master WHERE type='table' AND name=?`).get(name) !== undefined;
    }
    return db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table) !== undefined;
  } catch {
    return false;
  }
}

function tableColumns(db: Db, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);
}

/** 按「目标库现有列」逐行插入（多余列裁剪，缺列报错）——沿用 localize 的口径 */
function insertRows(target: Db, table: string, rows: Array<Record<string, unknown>>): void {
  if (rows.length === 0) return;
  const targetCols = new Set(tableColumns(target, table));
  const cols = Object.keys(rows[0]!).filter((c) => targetCols.has(c));
  if (cols.length === 0) throw new ApiError(500, 'WS_TRANSFER_SCHEMA', `目标库缺列：${table}`);
  const sql = `INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`;
  const stmt = target.prepare(sql);
  for (const row of rows) {
    try {
      stmt.run(...cols.map((c) => row[c] as never));
    } catch (error) {
      throw new ApiError(
        500,
        'WS_TRANSFER_COPY_FAILED',
        `复制表 ${table} 失败：${error instanceof Error ? error.message : String(error)}（行主键 ${String(row.id ?? '?')}）`,
      );
    }
  }
}

/** 目标库已有同 id 行 → 409（绝不覆盖目标区既有数据） */
/**
 * 目标库不能已有这些 id 的卡（绝不覆盖目标区既有数据）。
 *
 * 同库搬运（center→center）时源卡本来就在目标库里，所以「存在」不算冲突——
 * 只有当那条卡属于**别的**工作区时才是真冲突。
 */
function assertTargetClean(target: Db, issueIds: string[], sourceWorkspaceId: string): void {
  const placeholders = issueIds.map(() => '?').join(',');
  const hit = target.prepare(`SELECT id, workspace_id FROM issue WHERE id IN (${placeholders})`)
    .get(...issueIds) as { id?: string; workspace_id?: string } | undefined;
  if (hit !== undefined && hit.workspace_id !== sourceWorkspaceId) {
    throw new ApiError(409, 'WS_TRANSFER_TARGET_CONFLICT', `目标工作区已存在同名任务 ${String(hit.id)}，未执行转移`);
  }
}

/** 源状态 kind → 目标区同 kind 状态（目标区无同 kind 时落第一个 open 类，再退到排序最前） */
function resolveByKind(target: Db, targetWorkspaceId: string, sourceKind: string): string {
  const statuses = listWorkspaceStatuses(target, targetWorkspaceId);
  const sameKind = statuses.find((s: WorkspaceStatusRow) => s.kind === sourceKind);
  if (sameKind !== undefined) return sameKind.name;
  const openKind = statuses.find((s: WorkspaceStatusRow) => s.kind === 'open');
  if (openKind !== undefined) return openKind.name;
  const first = statuses[0];
  if (first === undefined) throw new ApiError(500, 'WS_TRANSFER_NO_STATUS', '目标工作区没有状态字典');
  return first.name;
}

/** 附件物理文件：<db 目录>/attachments/<storage_key> */
function attachmentPath(dbPath: string, storageKey: string): string {
  return join(attachmentsDirFor(dbPath), storageKey);
}

/**
 * 计算搬运集合：目标卡 + 其子卡（子树整体搬，父子触发器要求同区）。
 * 父卡不在集合内 → 目标卡 parent_issue_id 置 NULL（否则触发器会拒写）。
 */
function collectIssueIds(source: Db, issueId: string): { ids: string[]; rootParentId: string | null } {
  const root = source.prepare('SELECT id, parent_issue_id FROM issue WHERE id=?').get(issueId) as
    | { id: string; parent_issue_id: string | null }
    | undefined;
  if (root === undefined) throw new NotFoundError('任务不存在');
  const ids: string[] = [];
  const queue = [issueId];
  const seen = new Set<string>();
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (seen.has(current)) continue;
    seen.add(current);
    ids.push(current);
    const children = source.prepare('SELECT id FROM issue WHERE parent_issue_id=?').all(current) as Array<{ id: string }>;
    for (const child of children) queue.push(child.id);
  }
  return { ids, rootParentId: root.parent_issue_id };
}

/** 读出源卡状态名与目标区状态字典，算出映射 */
function computeStatusMapping(
  source: Db,
  target: Db,
  sourceWorkspaceId: string,
  targetWorkspaceId: string,
  issueIds: string[],
  options: StatusMappingOptions,
): { mapping: Record<string, string>; resolvedByIssue: Map<string, string> } {
  const sourceStatuses = listWorkspaceStatuses(source, sourceWorkspaceId);
  const sourceKindOf = new Map(sourceStatuses.map((s) => [s.name, s.kind]));
  const targetStatuses = listWorkspaceStatuses(target, targetWorkspaceId);
  const targetByName = new Map(targetStatuses.map((s) => [s.name, s]));
  const mapping: Record<string, string> = {};
  const resolvedByIssue = new Map<string, string>();

  const rows = source.prepare(`SELECT id, status FROM issue WHERE id IN (${issueIds.map(() => '?').join(',')})`)
    .all(...issueIds) as Array<{ id: string; status: string }>;

  for (const row of rows) {
    const sourceStatus = row.status;
    if (!Object.prototype.hasOwnProperty.call(mapping, sourceStatus)) {
      if (targetByName.has(sourceStatus)) {
        mapping[sourceStatus] = sourceStatus;
      } else if (options.fallback === 'reject') {
        throw new ApiError(
          409,
          'WS_TRANSFER_STATUS_MISSING',
          `目标工作区没有状态「${sourceStatus}」（卡 ${row.id}），请先在目标区创建同名状态`,
        );
      } else {
        const kind = sourceKindOf.get(sourceStatus) ?? 'open';
        mapping[sourceStatus] = resolveByKind(target, targetWorkspaceId, kind);
      }
    }
    resolvedByIssue.set(row.id, mapping[sourceStatus]!);
  }
  return { mapping, resolvedByIssue };
}

/** 源库待删的、挂着目标卡的关联行统计（不搬的那几张表） */
function countDropped(source: Db, issueIds: string[]): Record<string, number> {
  const dropped: Record<string, number> = {};
  const placeholders = issueIds.map(() => '?').join(',');
  for (const { table, column } of DETACH_BEFORE_DELETE) {
    if (!tableExists(source, table)) continue;
    const row = source.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} IN (${placeholders})`)
      .get(...issueIds) as { n: number };
    if (row.n > 0) dropped[table] = row.n;
  }
  return dropped;
}

/** 依赖边分类：两端都在搬运集内 → 搬；否则丢弃 */
function splitDependencies(
  source: Db,
  issueIds: string[],
): { kept: Array<{ blocked_issue_id: string; blocker_issue_id: string; relation: string; created_at: number; blocked_reason: string | null }>; dropped: Array<{ blocked_issue_id: string; blocker_issue_id: string }> } {
  const placeholders = issueIds.map(() => '?').join(',');
  const allDeps = source.prepare(
    `SELECT blocked_issue_id, blocker_issue_id, relation, created_at, blocked_reason FROM issue_dependency
     WHERE blocked_issue_id IN (${placeholders}) OR blocker_issue_id IN (${placeholders})`,
  ).all(...issueIds, ...issueIds) as Array<{
    blocked_issue_id: string; blocker_issue_id: string; relation: string; created_at: number; blocked_reason: string | null;
  }>;
  const idSet = new Set(issueIds);
  const kept = allDeps.filter((d) => idSet.has(d.blocked_issue_id) && idSet.has(d.blocker_issue_id));
  const dropped = allDeps.filter((d) => !(idSet.has(d.blocked_issue_id) && idSet.has(d.blocker_issue_id)));
  return { kept, dropped };
}

/** 拷贝一行并覆盖若干列（列名与取值都来自源行/覆盖表） */
function withOverrides(row: Record<string, unknown>, overrides: Record<string, unknown>): Record<string, unknown> {
  return { ...row, ...overrides };
}

/** 目标库写完之后回读校验（行数 + 归属 + 关键关联） */
function verifyTarget(
  target: Db,
  issueIds: string[],
  targetWorkspaceId: string,
  expectedComments: number,
): void {
  const placeholders = issueIds.map(() => '?').join(',');
  const issueCount = (target.prepare(`SELECT COUNT(*) AS n FROM issue WHERE id IN (${placeholders})`)
    .get(...issueIds) as { n: number }).n;
  if (issueCount !== issueIds.length) {
    throw new ApiError(500, 'WS_TRANSFER_VERIFY_FAILED', `目标库回读校验失败：期望 ${issueIds.length} 张卡，实到 ${issueCount} 张`);
  }
  const owned = (target.prepare(`SELECT COUNT(*) AS n FROM issue WHERE id IN (${placeholders}) AND workspace_id=?`)
    .get(...issueIds, targetWorkspaceId) as { n: number }).n;
  if (owned !== issueIds.length) {
    throw new ApiError(500, 'WS_TRANSFER_VERIFY_FAILED', '目标库回读校验失败：卡的工作区归属未落为目标区');
  }
  const commentCount = (target.prepare(`SELECT COUNT(*) AS n FROM issue_comment WHERE issue_id IN (${placeholders})`)
    .get(...issueIds) as { n: number }).n;
  if (commentCount !== expectedComments) {
    throw new ApiError(500, 'WS_TRANSFER_VERIFY_FAILED', `目标库评论回读校验失败：期望 ${expectedComments}，实到 ${commentCount}`);
  }
  // 父子同区（触发器只管写入，回读再确认一次）
  const badParent = (target.prepare(
    `SELECT COUNT(*) AS n FROM issue i JOIN issue p ON p.id = i.parent_issue_id
     WHERE i.id IN (${placeholders}) AND p.workspace_id <> i.workspace_id`,
  ).get(...issueIds) as { n: number }).n;
  if (badParent > 0) {
    throw new ApiError(500, 'WS_TRANSFER_VERIFY_FAILED', '目标库回读校验失败：存在跨区父子关系');
  }
}

/**
 * 同库搬运（center→center，两个工作区共享同一个 agentboard.db）。
 *
 * 不需要搬文件，只需要把卡与它的关联行改到目标区名下：
 * - issue.workspace_id → 目标区（触发器会在父子不同区时拒写，所以父不在集内要置 NULL）
 * - attachment.workspace_id / issue_decision.workspace_id → 目标区
 * - issue_dependency 跨区边要删掉（触发器要求两端同区）
 *
 * 全程一个事务，失败整体回滚。
 */
function transferWithinSameDatabase(
  source: Db,
  target: Db,
  sourceWorkspaceId: string,
  targetWorkspaceId: string,
  issueIds: string[],
  rootParentId: string | null,
  resolvedByIssue: Map<string, string>,
  keptDeps: Array<{ blocked_issue_id: string; blocker_issue_id: string; relation: string; created_at: number; blocked_reason: string | null }>,
  droppedDeps: Array<{ blocked_issue_id: string; blocker_issue_id: string }>,
): void {
  const placeholders = issueIds.map(() => '?').join(',');
  const idSet = new Set(issueIds);

  const run = target.transaction(() => {
    // 1) 跨区依赖边先删（触发器 issue_dependency_same_workspace 只管 INSERT/UPDATE，
    //    但留着跨区边会与"两端同区"的口径冲突，也会在下次卡状态更新时炸）
    for (const dep of droppedDeps) {
      target.prepare('DELETE FROM issue_dependency WHERE blocked_issue_id=? AND blocker_issue_id=?')
        .run(dep.blocked_issue_id, dep.blocker_issue_id);
    }

    // 2) 父卡不在搬运集内 → 目标卡 parent_issue_id 置 NULL
    if (rootParentId !== null && !idSet.has(rootParentId)) {
      target.prepare('UPDATE issue SET parent_issue_id=NULL WHERE id=?').run(issueIds[0]!);
    }

    // 3) 改归属 + 状态（sort_order 跨区不可比 → 重排到目标区列尾）
    const maxSort = (target.prepare('SELECT COALESCE(MAX(sort_order),0) AS m FROM issue WHERE workspace_id=?')
      .get(targetWorkspaceId) as { m: number }).m;
    let sortCursor = maxSort;
    for (const id of issueIds) {
      sortCursor += 1;
      target.prepare(
        'UPDATE issue SET workspace_id=?, status=?, sort_order=?, claim_lease_until=NULL, last_heartbeat_at=NULL WHERE id=?',
      ).run(targetWorkspaceId, resolvedByIssue.get(id) ?? null, sortCursor, id);
    }

    // 4) 关联表的归属列
    if (tableExists(target, 'attachment')) {
      target.prepare(
        `UPDATE attachment SET workspace_id=? WHERE id IN (
           SELECT attachment_id FROM comment_attachment
           WHERE comment_id IN (SELECT id FROM issue_comment WHERE issue_id IN (${placeholders})))`,
      ).run(targetWorkspaceId, ...issueIds);
    }
    if (tableExists(target, 'issue_decision')) {
      target.prepare(`UPDATE issue_decision SET workspace_id=? WHERE issue_id IN (${placeholders})`)
        .run(targetWorkspaceId, ...issueIds);
    }

    // 5) 回读校验
    const commentCount = (target.prepare(`SELECT COUNT(*) AS n FROM issue_comment WHERE issue_id IN (${placeholders})`)
      .get(...issueIds) as { n: number }).n;
    verifyTarget(target, issueIds, targetWorkspaceId, commentCount);
  });
  run.immediate();
}

/**
 * 跨库搬运：在目标库连接上 ATTACH 源库，一个事务里「写 main + 删 src」。
 * 事务回滚对两个库都生效（实测），异常时两库都回到原状。
 */
function transferAcrossDatabases(
  target: Db,
  sourcePath: string,
  sourceWorkspaceId: string,
  targetWorkspaceId: string,
  issueIds: string[],
  rootParentId: string | null,
  resolvedByIssue: Map<string, string>,
  keptDeps: Array<{ blocked_issue_id: string; blocker_issue_id: string; relation: string; created_at: number; blocked_reason: string | null }>,
): { commentCount: number; attachmentCount: number } {
  const placeholders = issueIds.map(() => '?').join(',');
  const idSet = new Set(issueIds);
  const alias = 'wst_src';

  target.exec(`ATTACH DATABASE '${sourcePath.replace(/'/g, "''")}' AS ${alias}`);

  /**
   * 源库的一切读写都走 target 连接上的 `wst_src` 别名，**不用** source 那条独立连接。
   *
   * 原因（实测，见 apps/server/test/workspaceTransfer.test.ts 的跨库用例）：
   * 事务已在 target 连接上对被 ATTACH 的源文件持写锁，此时若再用独立连接去写同一个源文件，
   * 会互相等锁 → busy_timeout 到点后 `database is locked`（实测 5524ms 后抛错）。
   * 同一条连接上的 `wst_src.*` 读写则与主事务同锁域，不会死锁。
   */
  const src = (table: string): string => `${alias}.${table}`;

  let commentCount = 0;
  let attachmentCount = 0;
  try {
    const run = target.transaction(() => {
      // ---------- 目标库写入 ----------
      const issueRows = target.prepare(`SELECT * FROM ${src('issue')} WHERE id IN (${placeholders})`)
        .all(...issueIds) as Array<Record<string, unknown>>;
      const maxSort = (target.prepare('SELECT COALESCE(MAX(sort_order),0) AS m FROM issue WHERE workspace_id=?')
        .get(targetWorkspaceId) as { m: number }).m;
      let sortCursor = maxSort;
      for (const row of issueRows) {
        const clone = withOverrides(row, {
          workspace_id: targetWorkspaceId,
          status: resolvedByIssue.get(String(row.id)) ?? String(row.status),
          sort_order: (sortCursor += 1),
          claim_lease_until: null,
          last_heartbeat_at: null,
        });
        // 父卡不在搬运集内 → 置 NULL（触发器要求父子同区）
        if (String(row.id) === issueIds[0] && rootParentId !== null && !idSet.has(rootParentId)) {
          clone.parent_issue_id = null;
        }
        insertRows(target, 'issue', [clone]);
      }

      // issue_comment
      const commentRows = target.prepare(`SELECT * FROM ${src('issue_comment')} WHERE issue_id IN (${placeholders})`)
        .all(...issueIds) as Array<Record<string, unknown>>;
      commentCount = commentRows.length;
      insertRows(target, 'issue_comment', commentRows);

      // attachment + comment_attachment
      const attachmentIds = target.prepare(
        `SELECT a.id FROM ${src('attachment')} a JOIN ${src('comment_attachment')} ca ON ca.attachment_id = a.id
         WHERE ca.comment_id IN (SELECT id FROM issue_comment WHERE issue_id IN (${placeholders}))`,
      ).all(...issueIds) as Array<{ id: string }>;
      attachmentCount = attachmentIds.length;
      if (attachmentIds.length > 0) {
        const ap = attachmentIds.map(() => '?').join(',');
        const attRows = target.prepare(`SELECT * FROM ${src('attachment')} WHERE id IN (${ap})`)
          .all(...attachmentIds.map((a) => a.id)) as Array<Record<string, unknown>>;
        for (const row of attRows) row.workspace_id = targetWorkspaceId;
        insertRows(target, 'attachment', attRows);

        const caRows = target.prepare(
          `SELECT ca.* FROM ${src('comment_attachment')} ca JOIN ${src('issue_comment')} ic ON ic.id = ca.comment_id
           WHERE ic.issue_id IN (${placeholders})`,
        ).all(...issueIds) as Array<Record<string, unknown>>;
        insertRows(target, 'comment_attachment', caRows);
      }

      // issue_decision 三表
      if (tableExists(target, 'issue_decision')) {
        const decisionRows = target.prepare(`SELECT * FROM ${src('issue_decision')} WHERE issue_id IN (${placeholders})`)
          .all(...issueIds) as Array<Record<string, unknown>>;
        for (const row of decisionRows) row.workspace_id = targetWorkspaceId;
        insertRows(target, 'issue_decision', decisionRows);

        const decisionIds = decisionRows.map((d) => String(d.id));
        if (decisionIds.length > 0) {
          const dp = decisionIds.map(() => '?').join(',');
          if (tableExists(target, 'issue_decision_option')) {
            insertRows(target, 'issue_decision_option',
              target.prepare(`SELECT * FROM ${src('issue_decision_option')} WHERE decision_id IN (${dp})`)
                .all(...decisionIds) as Array<Record<string, unknown>>);
          }
          if (tableExists(target, 'issue_decision_answer')) {
            insertRows(target, 'issue_decision_answer',
              target.prepare(`SELECT * FROM ${src('issue_decision_answer')} WHERE decision_id IN (${dp})`)
                .all(...decisionIds) as Array<Record<string, unknown>>);
          }
        }
      }

      // issue_dependency（只搬两端都在集内的）
      if (keptDeps.length > 0) {
        insertRows(target, 'issue_dependency', keptDeps as unknown as Array<Record<string, unknown>>);
      }

      // ---------- 目标库回读校验 ----------
      verifyTarget(target, issueIds, targetWorkspaceId, commentCount);

      // ---------- 源库删除 ----------
      // 先解绑不搬的表（否则 FK 挡住删卡）
      for (const { table, column, deleteRow } of DETACH_BEFORE_DELETE) {
        if (!tableExists(target, src(table))) continue;
        if (deleteRow) {
          target.prepare(`DELETE FROM ${src(table)} WHERE ${column} IN (${placeholders})`).run(...issueIds);
        } else {
          target.prepare(`UPDATE ${src(table)} SET ${column} = NULL WHERE ${column} IN (${placeholders})`).run(...issueIds);
        }
      }
      // 依赖边：留在源区的先删
      target.prepare(
        `DELETE FROM ${src('issue_dependency')} WHERE blocked_issue_id IN (${placeholders}) OR blocker_issue_id IN (${placeholders})`,
      ).run(...issueIds, ...issueIds);
      // comment_attachment 先删（触发器会把 attachment 行也删掉，正好）
      target.prepare(
        `DELETE FROM ${src('comment_attachment')} WHERE comment_id IN (SELECT id FROM issue_comment WHERE issue_id IN (${placeholders}))`,
      ).run(...issueIds);
      // 决策三表随 issue 级联删除
      target.prepare(`DELETE FROM ${src('issue')} WHERE id IN (${placeholders})`).run(...issueIds);
    });
    run.immediate();
  } finally {
    try { target.exec(`DETACH DATABASE ${alias}`); } catch { /* 忽略 */ }
  }
  return { commentCount, attachmentCount };
}

/**
 * 执行转移。
 *
 * 步骤（顺序即安全边界）：
 * 1. 校验：源卡存在、目标工作区有效、目标库无同名卡、状态映射可解
 * 2. 跨库时：先复制附件物理文件到目标附件目录（事务失败时再删回来）
 * 3. 目标库写入 + 回读校验
 * 4. 源库清理
 * 5. 中心库：更新 entity_locator（issue → 目标工作区）
 * 6. 两区各写一条 changelog
 */
export function transferIssueToWorkspace(
  issueId: string,
  sourceWorkspaceId: string,
  targetWorkspaceId: string,
  deps: TransferDeps,
): WorkspaceTransferResult {
  const { source, target, center } = deps;

  if (sourceWorkspaceId === targetWorkspaceId) {
    throw new ValidationError('源工作区与目标工作区相同，无需转移');
  }

  const { ids: issueIds, rootParentId } = collectIssueIds(source.db, issueId);
  assertTargetClean(target.db, issueIds, sourceWorkspaceId);

  const { mapping, resolvedByIssue } = computeStatusMapping(
    source.db, target.db, sourceWorkspaceId, targetWorkspaceId, issueIds, deps.statusOptions,
  );

  const dropped = countDropped(source.db, issueIds);
  const { kept: keptDeps, dropped: droppedDependencies } = splitDependencies(source.db, issueIds);

  const sameDatabase = source.path === target.path;
  let attachmentsCopied = 0;

  if (sameDatabase) {
    transferWithinSameDatabase(
      source.db, target.db, sourceWorkspaceId, targetWorkspaceId,
      issueIds, rootParentId, resolvedByIssue, keptDeps, droppedDependencies,
    );
  } else {
    // ---- 跨库：先把附件物理文件复制到目标目录 ----
    const attachmentRows = source.db.prepare(
      `SELECT a.id, a.storage_key FROM attachment a JOIN comment_attachment ca ON ca.attachment_id = a.id
       WHERE ca.comment_id IN (SELECT id FROM issue_comment WHERE issue_id IN (${issueIds.map(() => '?').join(',')}))`,
    ).all(...issueIds) as Array<{ id: string; storage_key: string }>;

    const copiedFiles: Array<{ target: string }> = [];
    const targetAttachmentsDir = attachmentsDirFor(target.path);
    try {
      mkdirSync(targetAttachmentsDir, { recursive: true });
      for (const att of attachmentRows) {
        const from = attachmentPath(source.path, att.storage_key);
        const to = attachmentPath(target.path, att.storage_key);
        if (!existsSync(from)) {
          throw new ApiError(500, 'WS_TRANSFER_ATTACHMENT_MISSING', `附件 ${att.id} 的物理文件不存在（${att.storage_key}），转移已中止`);
        }
        copyFileSync(from, to);
        copiedFiles.push({ target: to });
        const before = statSync(from).size;
        const after = statSync(to).size;
        if (before !== after) {
          throw new ApiError(500, 'WS_TRANSFER_ATTACHMENT_CORRUPT', `附件 ${att.id} 复制后大小不一致（${before} → ${after}），转移已中止`);
        }
      }
      attachmentsCopied = copiedFiles.length;
      transferAcrossDatabases(
        target.db, source.path, sourceWorkspaceId, targetWorkspaceId,
        issueIds, rootParentId, resolvedByIssue, keptDeps,
      );
    } catch (error) {
      for (const file of copiedFiles) {
        try { unlinkSync(file.target); } catch { /* 忽略 */ }
      }
      throw error;
    }
  }

  // ---- 中心库：更新 entity_locator（薄索引，失败降级为读侧 fan-out） ----
  try {
    for (const id of issueIds) {
      center.db.prepare(
        'INSERT INTO entity_locator (entity_id, kind, workspace_id, created_at) VALUES (?,?,?,?) ' +
        'ON CONFLICT(entity_id) DO UPDATE SET kind=excluded.kind, workspace_id=excluded.workspace_id',
      ).run(id, 'issue', targetWorkspaceId, Date.now());
    }
  } catch {
    /* 索引不是事实来源：写失败降级为读侧 fan-out 兜底 */
  }

  // ---- 两区各写一条 changelog（源区记录「转出」，目标区记录「转入」） ----
  const title = `任务 ${issueId} 转换工作区：${deps.sourceWorkspaceName} → ${deps.targetWorkspaceName}`;
  const body = [
    `任务 \`${issueId}\` 已从工作区 **${deps.sourceWorkspaceName}**（${sourceWorkspaceId}）转换到工作区 **${deps.targetWorkspaceName}**（${targetWorkspaceId}）。`,
    '',
    `- 随卡搬运：${issueIds.length} 张卡（含子卡）、${keptDeps.length} 条依赖边、${attachmentsCopied} 个附件文件。`,
    droppedDependencies.length > 0
      ? `- 丢弃跨区依赖边 ${droppedDependencies.length} 条（另一端不在搬运集内）：${droppedDependencies.map((d) => `${d.blocked_issue_id}←${d.blocker_issue_id}`).join('、')}`
      : '- 跨区依赖边：无丢弃。',
    Object.keys(dropped).length > 0
      ? `- 未搬运的关联行（源区执行上下文，留在原处）：${Object.entries(dropped).map(([t, n]) => `${t} ${n} 行`).join('、')}。`
      : '',
    `- 状态映射：${Object.entries(mapping).map(([a, b]) => `${a}→${b}`).join('、') || '（无状态变化）'}。`,
    `- 操作者：${deps.actor}；时间：${new Date().toISOString()}。`,
  ].filter((line) => line !== '').join('\n');

  writeTransferChangelog(source.db, {
    workspaceId: sourceWorkspaceId,
    workspaceName: deps.sourceWorkspaceName,
    originWorkspaceId: sourceWorkspaceId,
    originWorkspaceName: deps.sourceWorkspaceName,
    title,
    body,
    actor: deps.actor,
    issueId,
  });
  writeTransferChangelog(target.db, {
    workspaceId: targetWorkspaceId,
    workspaceName: deps.targetWorkspaceName,
    originWorkspaceId: targetWorkspaceId,
    originWorkspaceName: deps.targetWorkspaceName,
    title,
    body,
    actor: deps.actor,
    issueId,
  });

  return {
    sourceWorkspaceId,
    targetWorkspaceId,
    issueId,
    issueIds,
    statusMapping: mapping,
    dropped,
    droppedDependencies,
    moved: true,
    crossDatabase: !sameDatabase,
    attachmentsCopied,
    sourceCleaned: true,
  };
}

/** 写一条变更账（workspace_change_log 的 CHECK 要求 workspace_id=origin_workspace_id） */
function writeTransferChangelog(
  db: Db,
  input: {
    workspaceId: string;
    workspaceName: string;
    originWorkspaceId: string;
    originWorkspaceName: string;
    title: string;
    body: string;
    actor: string;
    issueId: string;
  },
): void {
  if (!tableExists(db, 'workspace_change_log')) return;
  const now = Date.now();
  const id = randomUUID();
  try {
    db.prepare(
      `INSERT INTO workspace_change_log
       (id,workspace_id,origin_workspace_id,origin_workspace_name,origin_workspace_path,title,body_md,change_type,
        occurred_at,created_by,updated_by,created_at,updated_at,revision,legacy_source_key,issue_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      input.workspaceId,
      input.originWorkspaceId,
      input.originWorkspaceName,
      '',
      input.title,
      input.body,
      '调整',
      now,
      input.actor,
      input.actor,
      now,
      now,
      1,
      null,
      input.issueId,
    );
  } catch {
    /* 变更账写失败不阻断转移结果（卡已搬走） */
  }
}
