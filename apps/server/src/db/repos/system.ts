/**
 * HOME-SYS（卡 c698b9ca）：工作区「系统」的持久化与当前系统切换（设计 §4.1 / §5）。
 *
 * - 同区名称唯一（ux_system_workspace_name）→ 409 `SYSTEM_EXISTS`；
 * - 系统只属于一个工作区：跨区引用一律 409 `SYSTEM_WORKSPACE_MISMATCH`（任务归类与当前系统共用）；
 * - 删除系统在一个事务内完成：任务置未分（system_id=NULL）、当前系统清空、删行。
 *
 * 库选择：system 行与 issue 行同库（下沉后在工作区库），调用方传工作区解析库。
 */
import { randomUUID } from 'node:crypto';
import type { Db } from '../connection.js';
import { ApiError, NotFoundError, ValidationError } from '../../errors.js';

export interface SystemRow {
  id: string;
  workspace_id: string;
  name: string;
  sort_order: number;
  created_at: number;
  updated_at: number;
}

const SYSTEM_COLUMNS = 'id, workspace_id, name, sort_order, created_at, updated_at';

export function listSystems(db: Db, workspaceId: string): SystemRow[] {
  return db.prepare(`SELECT ${SYSTEM_COLUMNS} FROM system WHERE workspace_id=? ORDER BY sort_order, name, id`)
    .all(workspaceId) as SystemRow[];
}

export function getSystem(db: Db, id: string): SystemRow | null {
  return (db.prepare(`SELECT ${SYSTEM_COLUMNS} FROM system WHERE id=?`).get(id) as SystemRow | undefined) ?? null;
}

export interface CreateSystemInput {
  workspace_id: string;
  name: string;
  sort_order?: number;
  now?: number;
}

/** 新建系统；默认 sort_order 取当前最大值 +10（与状态字典同口径） */
export function createSystem(db: Db, input: CreateSystemInput): SystemRow {
  const name = input.name.trim();
  if (name === '') throw new ValidationError('系统名不能为空');
  const now = input.now ?? Date.now();
  return db.transaction(() => {
    const exists = db.prepare('SELECT 1 FROM system WHERE workspace_id=? AND name=?').get(input.workspace_id, name);
    if (exists) throw new ApiError(409, 'SYSTEM_EXISTS', `该工作区已存在同名系统：${name}`);
    const sortOrder = input.sort_order
      ?? (db.prepare('SELECT COALESCE(MAX(sort_order), 0) + 10 AS next FROM system WHERE workspace_id=?')
        .get(input.workspace_id) as { next: number }).next;
    const id = randomUUID();
    db.prepare('INSERT INTO system (id, workspace_id, name, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, input.workspace_id, name, sortOrder, now, now);
    return getSystem(db, id)!;
  }).immediate();
}

export interface UpdateSystemInput {
  name?: string;
  sort_order?: number;
  now?: number;
}

export function updateSystem(db: Db, id: string, patch: UpdateSystemInput): SystemRow {
  const current = getSystem(db, id);
  if (!current) throw new NotFoundError('系统不存在');
  const name = patch.name === undefined ? current.name : patch.name.trim();
  if (name === '') throw new ValidationError('系统名不能为空');
  return db.transaction(() => {
    if (name !== current.name) {
      const dup = db.prepare('SELECT 1 FROM system WHERE workspace_id=? AND name=? AND id<>?').get(current.workspace_id, name, id);
      if (dup) throw new ApiError(409, 'SYSTEM_EXISTS', `该工作区已存在同名系统：${name}`);
    }
    db.prepare('UPDATE system SET name=?, sort_order=?, updated_at=? WHERE id=?')
      .run(name, patch.sort_order ?? current.sort_order, patch.now ?? Date.now(), id);
    return getSystem(db, id)!;
  }).immediate();
}

export interface DeleteSystemResult {
  id: string;
  /** 被置为未分系统的任务数 */
  unassigned_issues: number;
}

/** 删系统：同事务把该系统的任务置未分、当前系统清空，再删行（幂等：不存在 → 404） */
export function deleteSystem(db: Db, id: string): DeleteSystemResult {
  const system = getSystem(db, id);
  if (!system) throw new NotFoundError('系统不存在');
  return db.transaction(() => {
    const unassigned = db.prepare('UPDATE issue SET system_id=NULL WHERE system_id=?').run(id).changes;
    db.prepare('UPDATE workspace SET current_system_id=NULL WHERE id=? AND current_system_id=?')
      .run(system.workspace_id, id);
    db.prepare('DELETE FROM system WHERE id=?').run(id);
    return { id, unassigned_issues: Number(unassigned) };
  }).immediate();
}

/** 系统必须存在且属于该工作区（跨区引用 409，避免把 A 区任务归到 B 区系统） */
export function requireSystemInWorkspace(db: Db, workspaceId: string, systemId: string): SystemRow {
  const system = getSystem(db, systemId);
  if (!system) throw new NotFoundError('系统不存在');
  if (system.workspace_id !== workspaceId) {
    throw new ApiError(409, 'SYSTEM_WORKSPACE_MISMATCH', `系统 ${systemId} 不属于工作区 ${workspaceId}`);
  }
  return system;
}

export interface CurrentSystemResult {
  workspace_id: string;
  current_system_id: string | null;
}

/** 切换当前系统；null = 清空。只能指向本区系统（跨区 409，缺失 404） */
export function setCurrentSystem(db: Db, workspaceId: string, systemId: string | null): CurrentSystemResult {
  if (systemId !== null) requireSystemInWorkspace(db, workspaceId, systemId);
  const changed = db.prepare('UPDATE workspace SET current_system_id=? WHERE id=?').run(systemId, workspaceId).changes;
  if (changed === 0) throw new NotFoundError('工作空间不存在');
  return { workspace_id: workspaceId, current_system_id: systemId };
}
