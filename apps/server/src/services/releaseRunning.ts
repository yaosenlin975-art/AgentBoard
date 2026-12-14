/**
 * REL-1：工作区级「批量退回待规划」。
 *
 * 契约：POST /api/workspaces/:workspaceId/release-running
 * body：`{ mode: 'expired' | 'all', issue_ids?: string[], dry_run?: boolean }`
 *
 * 语义（与卡面验收一一对应）：
 * - workspace 只从路径参数取；路由层先做存在性校验（404）。
 * - mode='expired'（默认）：无主卡 + 租约已过期的卡纳入；新鲜租约 → LEASE_ACTIVE；
 *   有主但无租约（无法判定）→ UNDETERMINED；老库无租约列 → 用
 *   `now - COALESCE(last_heartbeat_at, claimed_at) >= CLAIM_LEASE_MS` 退化判定。
 * - mode='all'：忽略上述过滤，本区全部「进行中」都退回。
 * - 写回与单卡强制释放同语义：回「待规划」、清空占用/会话/游标；额外 bump claim_fence，
 *   使旧代次的 done/release/heartbeat 立刻失效（否则旧 fence 与当前代次相等，校验形同虚设）。
 * - 单事务 IMMEDIATE：选卡与写回同一事务，任一失败整批回滚。
 * - dry_run 零写入（不落评论、不动行、不删基线）。
 * - DEC-2：批量退回**不得触碰**有在途决策的卡——`grace` 卡（宽限内 agent 还在等回答）
 *   与 `open` 卡（已落锁、占用已清）一律跳过并给出原因；mode='all' 也不例外。
 *   否则会清掉宽限期占用 / 让锁与占用语义错位（锁仍在，但 fence 与占用者被换掉）。
 */
import type { Issue } from '@agentboard/shared';
import { CLAIM_LEASE_MS } from '@agentboard/shared';
import type { Db } from '../db/connection.js';
import { getIssue } from '../db/repos/issue.js';
import { addComment } from '../db/repos/comment.js';
import { ConflictError } from '../errors.js';
import { dropIssueGitBaseline } from './gitBaseline.js';

export type ReleaseSkipReason =
  | 'LEASE_ACTIVE'
  | 'UNDETERMINED'
  | 'NOT_IN_WORKSPACE'
  | 'NOT_RUNNING'
  /** DEC-2：宽限期内的卡不参与批量退回 */
  | 'DECISION_GRACE'
  /** DEC-2：已被决策锁住的卡不参与批量退回 */
  | 'DECISION_LOCKED';

export interface ReleaseRunningInput {
  mode?: 'expired' | 'all';
  issue_ids?: string[];
  dry_run?: boolean;
}

export interface ReleaseRunningResult {
  released: Issue[];
  skipped: Array<{ id: string; reason: ReleaseSkipReason }>;
}

interface RunningRow {
  id: string;
  claimed_by: string | null;
  claimed_at: number | null;
  claim_lease_until: number | null;
  last_heartbeat_at: number | null;
  claim_fence: number | null;
  /** DEC-2：在途决策状态（grace/open），无则 NULL */
  decision_state: string | null;
}

function hasColumn(db: Db, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return rows.some((row) => row.name === column);
}

/** 静默分钟 = 距最近一次心跳（无心跳则领取时刻）的分钟数；无法判定写 0 */
function silentMinutes(row: RunningRow, now: number): number {
  const anchor = row.last_heartbeat_at ?? row.claimed_at ?? now;
  return Math.max(0, Math.round((now - anchor) / 60000));
}

function auditLine(row: RunningRow, mode: string, now: number): string {
  const holder = row.claimed_by ?? '无';
  const silent = row.claimed_by === null ? 0 : silentMinutes(row, now);
  return `批量退回待规划（操作者=user，原占用者=${holder}，静默=${silent}分钟，mode=${mode}）`;
}

/**
 * 判定单卡是否在 mode='expired' 下可退：
 * 返回 null=可退；否则返回跳过原因。
 */
function expiredSkipReason(
  row: RunningRow,
  now: number,
  leaseColumn: boolean,
  heartbeatColumn: boolean,
): ReleaseSkipReason | null {
  if (row.claimed_by === null) return null;
  if (leaseColumn && row.claim_lease_until !== null) {
    return row.claim_lease_until < now ? null : 'LEASE_ACTIVE';
  }
  // 老库 / 租约列为空：无法判定新旧 → 退化用「静默时长」阈值；仍无心跳列时保守跳过
  if (!heartbeatColumn) return 'UNDETERMINED';
  const anchor = row.last_heartbeat_at ?? row.claimed_at;
  if (anchor === null) return 'UNDETERMINED';
  return now - anchor >= CLAIM_LEASE_MS ? null : 'UNDETERMINED';
}

const ORPHAN_QUIET_MS = 30 * 60_000;

/**
 * LEASE-EXPIRY：租约到期后的固定宽限期（15 分钟，**不做配置项**）。
 * 判定口径：占用带租约（claim_lease_until 非空）且 `claim_lease_until + 宽限期 < now` 才算「死透了」。
 * 宽限期内的心跳照常续租；宽限期一到由周期扫描自动释放，不等下一次重启。
 */
export const LEASE_EXPIRY_GRACE_MS = 15 * 60_000;

type ReleaseMode = NonNullable<ReleaseRunningInput['mode']> | 'orphan' | 'lease-expired';

interface RequeueOptions {
  /** 仅 lease-expired 模式使用：租约到期后的宽限期（缺省 LEASE_EXPIRY_GRACE_MS） */
  graceMs?: number;
}

export function releaseRunning(db: Db, workspaceId: string, input: ReleaseRunningInput = {}): ReleaseRunningResult {
  return requeueRunning(db, workspaceId, input.mode ?? 'expired', Date.now(), input);
}

export function releaseOrphanRunning(db: Db, workspaceId: string, now: number): Issue[] {
  return requeueRunning(db, workspaceId, 'orphan', now).released;
}

/**
 * LEASE-EXPIRY：单工作区的租约过期自动释放（周期扫描内核）。
 *
 * 与 mode='expired' 的差别（都是**为了不误释放**）：
 * - 只动「带租约的占用」（claimed_by 非空 + claim_lease_until 非空）；无主卡、租约 NULL 的存量占用一律不碰；
 * - 过期线 = 租约到期 + 宽限期（缺省 15 分钟），宽限期内不释放；
 * - 沿用同一写回语义：回「待规划」、清占用/租约/心跳/会话/游标、`claim_fence+1`（旧代次立刻 STALE_FENCE）、
 *   落一条 system 评论；**保留 `issue_git_baseline`**（原代次/接手者仍能按基线判断改动范围）；
 * - grace/open 在途决策卡照旧跳过（DEC-2）。
 */
export function releaseExpiredLeases(
  db: Db,
  workspaceId: string,
  now: number,
  graceMs: number = LEASE_EXPIRY_GRACE_MS,
): Issue[] {
  return requeueRunning(db, workspaceId, 'lease-expired', now, {}, { graceMs }).released;
}

/**
 * LEASE-EXPIRY：扫整个库（中心库 / 单个工作区库都用它）——按库内 workspace 行逐区走同一内核。
 * 库不可用/无 workspace 表时返回空（调用方按库容错，不让一个坏库挡住其余库）。
 */
export function releaseExpiredLeasesInDb(db: Db, now: number, graceMs: number = LEASE_EXPIRY_GRACE_MS): Issue[] {
  let workspaceIds: string[];
  try {
    workspaceIds = (db.prepare('SELECT id FROM workspace').all() as Array<{ id: string }>).map((row) => row.id);
  } catch {
    return [];
  }
  const released: Issue[] = [];
  for (const workspaceId of workspaceIds) {
    released.push(...releaseExpiredLeases(db, workspaceId, now, graceMs));
  }
  return released;
}

function requeueRunning(
  db: Db,
  workspaceId: string,
  mode: ReleaseMode,
  now: number,
  input: Omit<ReleaseRunningInput, 'mode'> = {},
  options: RequeueOptions = {},
): ReleaseRunningResult {
  const dryRun = input.dry_run === true;
  const leaseColumn = hasColumn(db, 'issue', 'claim_lease_until');
  const heartbeatColumn = hasColumn(db, 'issue', 'last_heartbeat_at');
  const graceMs = options.graceMs ?? LEASE_EXPIRY_GRACE_MS;
  // 老库没有租约列：没有任何「带租约的占用」可判，直接零写入返回（不猜、不退化）
  if (mode === 'lease-expired' && !leaseColumn) return { released: [], skipped: [] };
  const orphanFilter = mode === 'orphan' ? 'AND claimed_by IS NULL AND updated_at <= ?' : '';
  const leaseExpiredFilter = mode === 'lease-expired' ? 'AND claimed_by IS NOT NULL AND claim_lease_until IS NOT NULL' : '';
  const selectSql = `SELECT id, claimed_by, claimed_at, claim_lease_until, last_heartbeat_at, claim_fence,
      (SELECT d.state FROM issue_decision d WHERE d.issue_id=issue.id AND d.state IN ('grace','open')
        ORDER BY d.created_at DESC, d.id DESC LIMIT 1) AS decision_state
    FROM issue WHERE workspace_id=? AND status='进行中' ${orphanFilter}${leaseExpiredFilter} ORDER BY created_at, id`;

  return db.transaction((): ReleaseRunningResult => {
    const params = mode === 'orphan' ? [workspaceId, now - ORPHAN_QUIET_MS] : [workspaceId];
    const running = db.prepare(selectSql).all(...params) as RunningRow[];
    const runningIds = new Set(running.map((row) => row.id));
    const skipped: Array<{ id: string; reason: ReleaseSkipReason }> = [];

    const requested = input.issue_ids;
    if (requested !== undefined) {
      for (const id of requested) {
        if (runningIds.has(id)) continue;
        const row = db.prepare('SELECT workspace_id FROM issue WHERE id=?').get(id) as
          | { workspace_id: string }
          | undefined;
        skipped.push({ id, reason: row === undefined || row.workspace_id !== workspaceId ? 'NOT_IN_WORKSPACE' : 'NOT_RUNNING' });
      }
    }

    const released: Issue[] = [];
    for (const row of running) {
      if (requested !== undefined && !requested.includes(row.id)) continue;
      // DEC-2：在途决策优先于 mode 过滤；只跳过、不改写、不落评论
      if (row.decision_state === 'grace') {
        skipped.push({ id: row.id, reason: 'DECISION_GRACE' });
        continue;
      }
      if (row.decision_state === 'open') {
        skipped.push({ id: row.id, reason: 'DECISION_LOCKED' });
        continue;
      }
      if (mode === 'expired') {
        const reason = expiredSkipReason(row, now, leaseColumn, heartbeatColumn);
        if (reason !== null) {
          skipped.push({ id: row.id, reason });
          continue;
        }
      }
      if (mode === 'lease-expired') {
        // 二次防线：SQL 已只选带租约的占用；这里按「到期 + 宽限期」严格判定（等于边界不算过期）
        if (row.claim_lease_until === null || row.claim_lease_until + graceMs >= now) {
          skipped.push({ id: row.id, reason: 'LEASE_ACTIVE' });
          continue;
        }
      }
      if (!dryRun) {
        const setLease = leaseColumn ? 'claim_lease_until=NULL, ' : '';
        const setHeartbeat = heartbeatColumn ? 'last_heartbeat_at=NULL, ' : '';
        const fenceSet = hasColumn(db, 'issue', 'claim_fence') ? 'claim_fence=COALESCE(claim_fence,0)+1, ' : '';
        // 选卡与写回持有同一 IMMEDIATE 事务；更新不到选中的卡时整批回滚。
        const changed = db.prepare(
          `UPDATE issue SET status='待规划', claimed_by=NULL, claimed_at=NULL, ${setLease}${setHeartbeat}
             session_id=NULL, last_seen_comment_id=NULL, ${fenceSet}updated_at=MAX(?,updated_at+1)
           WHERE id=? AND workspace_id=? AND status='进行中'`,
        ).run(now, row.id, workspaceId);
        if (changed.changes !== 1) throw new ConflictError(`批量退回冲突：任务 ${row.id} 状态已变化，整批回滚`);
        const content = mode === 'orphan'
          ? '定时清理：无主进行中任务静默满 30 分钟，自动退回待规划'
          : mode === 'lease-expired'
            ? `占用租约过期超过宽限期（租约到期后 ${Math.round(graceMs / 60000)} 分钟仍无心跳），系统自动释放并退回待规划（原占用者=${row.claimed_by ?? '无'}，静默=${silentMinutes(row, now)}分钟）`
          : auditLine(row, mode, now);
        addComment(db, { issue_id: row.id, author: 'system', content });
        // LEASE-EXPIRY：自动释放**保留基线**（其余模式沿用「退回即基线作废」）
        if (mode !== 'lease-expired') dropIssueGitBaseline(db, row.id);
      }
      released.push(getIssue(db, row.id)!);
    }

    return { released, skipped };
  }).immediate();
}
