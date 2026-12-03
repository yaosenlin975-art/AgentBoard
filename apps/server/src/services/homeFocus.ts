/**
 * HOME-FOCUS（卡 014e3dc3）：跨工作区「个人重点」的读写与投影。
 *
 * 身份：`user_key` 就是 `resolveActor` 归一后的身份；同一任务可被不同身份分别关注。
 * 事实边界：焦点关系存中心库；任务标题/状态/系统在读侧按 issue 定位解析；
 * 只投影调用者仍是成员的活跃区任务，关闭类（kind=done/deprecated）不展示。
 * 「重点」不改 issue.priority：本服务不写 issue 表。
 */
import type { Db } from '../db/connection.js';
import type { HomeFocusCandidate, HomeFocusItem, Issue, Priority } from '@agentboard/shared';
import { getWorkspace } from '../db/repos/workspace.js';
import { getRole, listWorkspacesForActor } from '../db/repos/workspaceMember.js';
import { assertWorkspaceRole } from './permission.js';
import { ApiError, NotFoundError } from '../errors.js';

export interface HomeFocusDeps {
  /** 中心库：焦点关系与成员/工作区注册表 */
  db: Db;
  /** 按 id 定位任务所在库（中心/已下沉工作区库） */
  locateIssue: (issueId: string) => { db: Db; value: Issue } | null;
  /** 工作区 id 已知时的解析库 */
  dbForWorkspace: (workspaceId: string) => Db;
}

interface FocusRow {
  user_key: string;
  issue_id: string;
  sort_order: number;
  created_at: number;
  updated_at: number;
}

const ACTIVE_KINDS_SQL = "(ws.kind IS NULL OR ws.kind NOT IN ('done','deprecated'))";

function statusKind(db: Db, issue: Issue): string | null {
  return ((db.prepare('SELECT kind FROM workspace_status WHERE workspace_id=? AND name=?')
    .get(issue.workspace_id, issue.status) as { kind?: string } | undefined)?.kind ?? null);
}

function systemName(db: Db, systemId: string | null): string | null {
  if (systemId === null) return null;
  return ((db.prepare('SELECT name FROM system WHERE id=?').get(systemId) as { name?: string } | undefined)?.name ?? null);
}

function accessibleWorkspace(db: Db, workspaceId: string, actorId: string): { name: string } | null {
  const workspace = getWorkspace(db, workspaceId);
  if (workspace === null || workspace.archived_at != null) return null;
  return getRole(db, workspaceId, actorId) === null ? null : workspace;
}

function listFocusRows(db: Db, actorId: string): FocusRow[] {
  return db.prepare(
    `SELECT * FROM user_focus_issue WHERE user_key=?
      ORDER BY sort_order, created_at, issue_id`,
  ).all(actorId) as FocusRow[];
}

function toFocusItem(deps: HomeFocusDeps, actorId: string, row: FocusRow): HomeFocusItem | null {
  const hit = deps.locateIssue(row.issue_id);
  if (hit === null) return null;
  const issue = hit.value;
  const workspace = accessibleWorkspace(deps.db, issue.workspace_id, actorId);
  if (workspace === null) return null;
  if (['done', 'deprecated'].includes(statusKind(hit.db, issue) ?? '')) return null;
  return {
    issue_id: issue.id,
    workspace_id: issue.workspace_id,
    workspace_name: workspace.name,
    title: issue.title,
    status: issue.status,
    system_id: issue.system_id ?? null,
    system_name: systemName(hit.db, issue.system_id ?? null),
    priority: issue.priority,
    sort_order: row.sort_order,
    created_at: row.created_at,
  };
}

export function listHomeFocus(deps: HomeFocusDeps, actorId: string): HomeFocusItem[] {
  return listFocusRows(deps.db, actorId)
    .map((row) => toFocusItem(deps, actorId, row))
    .filter((item): item is HomeFocusItem => item !== null);
}

export function addHomeFocus(deps: HomeFocusDeps, input: { actorId: string; issueId: string; now?: number }): HomeFocusItem {
  const now = input.now ?? Date.now();
  const hit = deps.locateIssue(input.issueId);
  if (hit === null) throw new NotFoundError('任务不存在');
  const issue = hit.value;
  const workspace = getWorkspace(deps.db, issue.workspace_id);
  if (workspace === null || workspace.archived_at != null) throw new NotFoundError('任务不存在');
  assertWorkspaceRole(deps.db, issue.workspace_id, input.actorId, 'viewer');
  if (['done', 'deprecated'].includes(statusKind(hit.db, issue) ?? '')) {
    throw new ApiError(409, 'FOCUS_ISSUE_CLOSED', `任务「${issue.title}」已关闭或废弃，不能加入重点`);
  }
  const next = (deps.db.prepare('SELECT COALESCE(MAX(sort_order),0)+1 AS n FROM user_focus_issue WHERE user_key=?')
    .get(input.actorId) as { n: number }).n;
  const result = deps.db.prepare(
    `INSERT OR IGNORE INTO user_focus_issue (user_key, issue_id, sort_order, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)`,
  ).run(input.actorId, issue.id, next, now, now);
  if (result.changes === 0) {
    const row = deps.db.prepare('SELECT * FROM user_focus_issue WHERE user_key=? AND issue_id=?')
      .get(input.actorId, issue.id) as FocusRow;
    const item = toFocusItem(deps, input.actorId, row);
    if (item === null) throw new NotFoundError('任务不存在');
    return item;
  }
  return {
    issue_id: issue.id,
    workspace_id: issue.workspace_id,
    workspace_name: workspace.name,
    title: issue.title,
    status: issue.status,
    system_id: issue.system_id ?? null,
    system_name: systemName(hit.db, issue.system_id ?? null),
    priority: issue.priority as Priority,
    sort_order: next,
    created_at: now,
  };
}

export function removeHomeFocus(db: Db, actorId: string, issueId: string): { issue_id: string } {
  const result = db.prepare('DELETE FROM user_focus_issue WHERE user_key=? AND issue_id=?')
    .run(actorId, issueId);
  if (result.changes === 0) throw new NotFoundError('重点不存在');
  return { issue_id: issueId };
}

/** 全量重排：传入当前清单的顺序；漏传项按既有顺序附在后面，其余顺序保留 */
export function reorderHomeFocus(
  db: Db,
  actorId: string,
  issueIds: readonly string[],
  now: number = Date.now(),
): void {
  const rows = listFocusRows(db, actorId);
  const byIssue = new Map(rows.map((row) => [row.issue_id, row]));
  const ordered: FocusRow[] = [];
  for (const issueId of issueIds) {
    const row = byIssue.get(issueId);
    if (row === undefined) continue;
    ordered.push(row);
    byIssue.delete(issueId);
  }
  ordered.push(...rows.filter((row) => byIssue.has(row.issue_id)));
  const update = db.prepare('UPDATE user_focus_issue SET sort_order=?, updated_at=? WHERE user_key=? AND issue_id=?');
  db.transaction(() => {
    ordered.forEach((row, index) => update.run(index + 1, now, actorId, row.issue_id));
  }).immediate();
}

export function listHomeFocusCandidates(deps: HomeFocusDeps, actorId: string): HomeFocusCandidate[] {
  const items: HomeFocusCandidate[] = [];
  for (const workspace of listWorkspacesForActor(deps.db, actorId)) {
    if (workspace.archived_at != null) continue;
    const rdb = deps.dbForWorkspace(workspace.id);
    const rows = rdb.prepare(
      `SELECT i.id AS issue_id, i.title, i.status, i.system_id, i.priority, s.name AS system_name
        FROM issue i
        LEFT JOIN workspace_status ws ON ws.workspace_id=i.workspace_id AND ws.name=i.status
        LEFT JOIN system s ON s.id=i.system_id
        WHERE i.workspace_id=? AND ${ACTIVE_KINDS_SQL}
        ORDER BY i.sort_order, i.created_at, i.id
        LIMIT 200`,
    ).all(workspace.id) as Array<{
      issue_id: string;
      title: string;
      status: string;
      system_id: string | null;
      system_name: string | null;
      priority: Priority;
    }>;
    for (const row of rows) {
      items.push({
        issue_id: row.issue_id,
        workspace_id: workspace.id,
        workspace_name: workspace.name,
        title: row.title,
        status: row.status,
        system_id: row.system_id,
        system_name: row.system_name,
        priority: row.priority,
      });
    }
  }
  return items;
}
