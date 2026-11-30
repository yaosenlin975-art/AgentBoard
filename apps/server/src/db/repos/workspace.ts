import { randomUUID } from 'node:crypto';
import type { Workspace } from '@agentboard/shared';
import type { Db } from '../connection.js';
import { ApiError, NotFoundError, ValidationError } from '../../errors.js';
import type { PageResult } from '@agentboard/shared';
import { pageResult, validatePage } from '../pagination.js';
import { seedWorkspaceStatus } from '../migrations/workspaceStatus.js';
import { DEFAULT_OWNER_ACTOR, ensureOwner } from './workspaceMember.js';

export interface CreateWorkspaceInput {
  name: string;
  path: string;
}

/** 移除空间前的阻塞项统计：保留历史 / 父子依赖（RETIRE-CHAT：运行中会话不再阻断） */
export interface WorkspaceDeleteBlockers {
  knowledgePages: number;
  knowledgeRevisions: number;
  childIssues: number;
}

/** workspace.path 有 UNIQUE 约束：同路径重复创建必须 409，不能让 SQLite 约束异常冒泡成 500 */
function isDuplicatePathError(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code ?? '';
  const message = (error as { message?: string } | null)?.message ?? '';
  return code.startsWith('SQLITE_CONSTRAINT') && /UNIQUE/i.test(message) && /workspace\.path/.test(message);
}

export function createWorkspace(db: Db, input: CreateWorkspaceInput): Workspace {
  const id = randomUUID();
  const created_at = Date.now();
  try {
    return insertWorkspace(db, id, created_at, input);
  } catch (error) {
    if (!isDuplicatePathError(error)) throw error;
    const existing = db.prepare('SELECT id,name,path FROM workspace WHERE path=?').get(input.path) as Pick<Workspace, 'id' | 'name' | 'path'> | undefined;
    throw new ApiError(
      409,
      'WORKSPACE_PATH_EXISTS',
      existing ? `该路径已存在工作空间：${existing.name}` : '该路径已存在工作空间',
      existing ? { id: existing.id, name: existing.name, path: existing.path } : { path: input.path },
    );
  }
}

function insertWorkspace(db: Db, id: string, created_at: number, input: CreateWorkspaceInput): Workspace {
  return db.transaction(() => {
    // 新空间追加到末尾（与既有「新空间排最后」的观感一致）
    const next = (db.prepare('SELECT COALESCE(MAX(sort_order) + 1, 0) AS next FROM workspace').get() as { next: number }).next;
    db.prepare('INSERT INTO workspace (id, name, path, created_at, sort_order) VALUES (?, ?, ?, ?, ?)').run(
      id,
      input.name,
      input.path,
      created_at,
      next,
    );
    // STATUS-1：新工作区在同一事务内种入 5 条内置状态，保证状态字典恒非空
    seedWorkspaceStatus(db, id, created_at);
    // PERM-1：新工作区同步写 owner（与迁移回填共用同一个 repo 函数）
    ensureOwner(db, id, DEFAULT_OWNER_ACTOR, created_at);
    return { id, name: input.name, path: input.path, created_at, sort_order: next, archived_at: null };
  }).immediate();
}

export function updateWorkspace(db: Db, id: string, change: { name: string } | { archived: boolean; reason?: string }): Workspace {
  const updated = 'name' in change
    ? db.prepare('UPDATE workspace SET name = ? WHERE id = ? RETURNING *').get(change.name, id)
    : db.prepare(`UPDATE workspace
         SET archived_at = CASE WHEN ? THEN COALESCE(archived_at, ?) ELSE NULL END,
             archived_reason = CASE WHEN ? THEN COALESCE(archived_reason, ?) ELSE NULL END
         WHERE id = ? RETURNING *`)
      .get(Number(change.archived), Date.now(), Number(change.archived), change.reason?.trim() || null, id);
  if (!updated) throw new NotFoundError('工作空间不存在');
  return updated as Workspace;
}

/**
 * 批量重排活跃工作区，归档项保留排序位置。同一活跃集合以后写顺序为准。
 */
export function reorderWorkspaces(db: Db, orderedIds: string[]): Workspace[] {
  return db.transaction(() => {
    const all = listWorkspaces(db, true);
    const registered = new Set(all.map(row => row.id));
    const unknown = orderedIds.filter(id => !registered.has(id));
    if (unknown.length > 0) throw new ValidationError(`工作空间不存在: ${unknown.join(', ')}`);
    const active = all.filter(row => row.archived_at == null);
    const current = new Set(active.map(row => row.id));
    const supplied = new Set(orderedIds);
    const missing = active.filter(row => !supplied.has(row.id)).map(row => row.id);
    const extra = orderedIds.filter(id => !current.has(id));
    if (missing.length > 0 || extra.length > 0) {
      throw new ApiError(409, 'WORKSPACE_SET_CHANGED', '工作区集合已变化，请刷新后重试', { missing, extra });
    }
    const archivedPositions = new Set(all.filter(row => row.archived_at != null).map(row => row.sort_order));
    const update = db.prepare('UPDATE workspace SET sort_order = ? WHERE id = ?');
    let position = 0;
    for (const id of orderedIds) {
      while (archivedPositions.has(position)) position++;
      update.run(position++, id);
    }
    return listWorkspaces(db);
  }).immediate();
}

/** 展示顺序：sort_order → created_at → id（与 `listWorkspacesPage` 必须一致，MCP 分页与 web 全量同序） */
function workspaceListing(includeArchived: boolean): string {
  return `SELECT * FROM workspace ${includeArchived ? '' : 'WHERE archived_at IS NULL'} ORDER BY sort_order, created_at, id`;
}

export function listWorkspaces(db: Db, includeArchived = false): Workspace[] {
  return db.prepare(workspaceListing(includeArchived)).all() as Workspace[];
}

export function listWorkspacesPage(db: Db, limit: number, offset: number, includeArchived = false): PageResult<Workspace> {
  validatePage(limit, offset);
  return pageResult(db.prepare(`${workspaceListing(includeArchived)} LIMIT ? OFFSET ?`).all(limit + 1, offset) as Workspace[], limit, offset);
}

export function getWorkspace(db: Db, id: string): Workspace | null {
  return (db.prepare('SELECT * FROM workspace WHERE id = ?').get(id) as Workspace | undefined) ?? null;
}

/** 只读统计；不含改写，供删除路由在动数据前给出可操作拒绝原因。
 * P2-01：新库不再建 knowledge_page/revision（权威数据已迁 Docs/*.md）——缺表按 0 计，不阻断删空间 */
export function getWorkspaceDeleteBlockers(db: Db, id: string): WorkspaceDeleteBlockers {
  const knowledgeTablesPresent = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='knowledge_page'").get() !== undefined
    && db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='knowledge_revision'").get() !== undefined;
  const count = (sql: string): number => (db.prepare(sql).get(id) as { n: number }).n;
  return {
    knowledgePages: knowledgeTablesPresent ? count('SELECT COUNT(*) AS n FROM knowledge_page WHERE workspace_id = ?') : 0,
    knowledgeRevisions: knowledgeTablesPresent ? count(
      'SELECT COUNT(*) AS n FROM knowledge_revision r JOIN knowledge_page p ON p.id = r.page_id WHERE p.workspace_id = ?',
    ) : 0,
    childIssues: count('SELECT COUNT(*) AS n FROM issue WHERE workspace_id = ? AND parent_issue_id IS NOT NULL'),
  };
}

/** 删空间行；issue/comment/session/message/attachment 由 FK CASCADE 连带（父子任务由路由前置拒绝，不改写层级） */
export function deleteWorkspace(db: Db, id: string): void {
  db.transaction(() => {
    const row = db.prepare('DELETE FROM workspace WHERE id = ?').run(id);
    if (row.changes !== 1) throw new NotFoundError('工作空间不存在');
  }).immediate();
}
