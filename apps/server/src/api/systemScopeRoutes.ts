/**
 * HOME-SYS（卡 c698b9ca）：系统 CRUD / 当前系统切换 / 首页系统进度（设计 §4.1 / §5 / §4.5）。
 *
 * | 方法 | 路径 | 语义 |
 * |---|---|---|
 * | GET | `/api/workspaces/:workspaceId/systems` | 系统列表（sort_order 升序） |
 * | POST | `/api/workspaces/:workspaceId/systems` | 新建系统（重名 409） |
 * | GET | `/api/workspaces/:workspaceId/systems/summary` | 系统进度 + 未分系统（统一计数口径） |
 * | PUT | `/api/workspaces/:workspaceId/systems/current` | 切当前系统 `{system_id: string|null}`（只能本区） |
 * | PATCH | `/api/workspaces/:workspaceId/systems/:systemId` | 改名 / 排序（重名 409） |
 * | DELETE | `/api/workspaces/:workspaceId/systems/:systemId` | 删系统：任务归未分 + 当前系统清空 |
 * | GET | `/api/systems/summary?workspace_ids=a,b` | 多工作区进度聚合（首页一次取全） |
 *
 * 写路径与其它工作区写操作同门禁（`assertWritable`）；system / issue / workspace 行都在该工作区解析库。
 */
import { Router } from 'express';
import type { Request } from 'express';
import { z } from 'zod';
import type { Db } from '../db/connection.js';
import type { WorkspaceSystemSummary } from '@agentboard/shared';
import { getWorkspace } from '../db/repos/workspace.js';
import {
  createSystem,
  deleteSystem,
  listSystems,
  setCurrentSystem,
  updateSystem,
} from '../db/repos/system.js';
import { computeSystemSummary } from '../services/systemSummary.js';
import { assertWorkspaceRole, resolveActor } from '../services/permission.js';
import { NotFoundError, ValidationError } from '../errors.js';

const MAX_SUMMARY_WORKSPACES = 200;

const createSystemSchema = z.object({
  name: z.string().trim().min(1, '系统名不能为空').max(100, '系统名超长：上限 100 字'),
  sort_order: z.number().int().optional(),
  workspace_id: z.string().trim().min(1).optional(),
}).strict();

const updateSystemSchema = z.object({
  name: z.string().trim().min(1, '系统名不能为空').max(100, '系统名超长：上限 100 字').optional(),
  sort_order: z.number().int().optional(),
  workspace_id: z.string().trim().min(1).optional(),
}).strict().refine(value => value.name !== undefined || value.sort_order !== undefined, { message: '至少提供一个更新字段' });

const currentSystemSchema = z.object({
  system_id: z.string().trim().min(1).nullable(),
  workspace_id: z.string().trim().min(1).optional(),
}).strict();

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) {
    throw new ValidationError(parsed.error.issues.map(issue => `${issue.path.join('.') || 'body'}: ${issue.message}`).join('; '));
  }
  return parsed.data;
}

/** 路径参数工作区必须存在；body/query 若另给 workspace_id，必须与路径一致 */
function requireWorkspace(db: Db, workspaceId: string, declared?: string): string {
  if (declared !== undefined && declared !== workspaceId) throw new ValidationError('workspace_id 与路径不一致');
  if (!getWorkspace(db, workspaceId)) throw new NotFoundError('工作空间不存在');
  return workspaceId;
}

/** 逗号串与重复参数两种写法都认；去重前后长度不等按重复项报 400（与 /statuses 聚合同口径） */
function parseWorkspaceIds(raw: unknown): string[] {
  const text = typeof raw === 'string' ? raw : Array.isArray(raw) ? raw.join(',') : '';
  const ids = text.split(',').map(item => item.trim()).filter(item => item !== '');
  if (ids.length === 0) throw new ValidationError('需要 workspace_ids=<id,id,…>（逗号分隔，至少一个）');
  if (ids.length > MAX_SUMMARY_WORKSPACES) throw new ValidationError(`workspace_ids 一次最多 ${MAX_SUMMARY_WORKSPACES} 个工作区`);
  if (new Set(ids).size !== ids.length) throw new ValidationError('workspace_ids 有重复项');
  return ids;
}

export interface SystemScopeRouterDeps {
  /** 中心库：工作区注册权威 */
  db: Db;
  /** workspace_id → 该工作区解析库（下沉后为工作区库） */
  dbForWorkspace: (workspaceId: string) => Db;
  /** 写闸门（下沉迁移中 / 只读库 → 409/503）；只读接口不调用 */
  assertWritable: (workspaceId: string) => void;
}

export function createSystemRouter(deps: SystemScopeRouterDeps): Router {
  const { db, dbForWorkspace, assertWritable } = deps;
  const router = Router({ mergeParams: true });
  const workspaceIdOf = (params: Record<string, string>) => String(params.workspaceId);
  // HOME-02：系统管理属工作区管理动作，owner-only（member/viewer → 403 ROLE_FORBIDDEN）
  const requireOwner = (workspaceId: string, req: Request): void => {
    assertWorkspaceRole(db, workspaceId, resolveActor(req), 'owner');
  };

  router.get('/', (req, res) => {
    const workspaceId = requireWorkspace(db, workspaceIdOf(req.params as Record<string, string>), typeof req.query.workspace_id === 'string' ? req.query.workspace_id : undefined);
    res.json(listSystems(dbForWorkspace(workspaceId), workspaceId));
  });

  router.post('/', (req, res) => {
    const body = parseBody(createSystemSchema, req.body);
    const workspaceId = requireWorkspace(db, workspaceIdOf(req.params as Record<string, string>), body.workspace_id);
    requireOwner(workspaceId, req);
    assertWritable(workspaceId);
    res.status(201).json(createSystem(dbForWorkspace(workspaceId), {
      workspace_id: workspaceId,
      name: body.name,
      sort_order: body.sort_order,
    }));
  });

  // 必须注册在 GET /:systemId 之前（现无该路由，保持顺序防御）
  router.get('/summary', (req, res) => {
    const workspaceId = requireWorkspace(db, workspaceIdOf(req.params as Record<string, string>), typeof req.query.workspace_id === 'string' ? req.query.workspace_id : undefined);
    res.json(computeSystemSummary(dbForWorkspace(workspaceId), workspaceId));
  });

  router.put('/current', (req, res) => {
    const body = parseBody(currentSystemSchema, req.body);
    const workspaceId = requireWorkspace(db, workspaceIdOf(req.params as Record<string, string>), body.workspace_id);
    requireOwner(workspaceId, req);
    assertWritable(workspaceId);
    res.json(setCurrentSystem(dbForWorkspace(workspaceId), workspaceId, body.system_id));
  });

  router.patch('/:systemId', (req, res) => {
    const body = parseBody(updateSystemSchema, req.body);
    const workspaceId = requireWorkspace(db, workspaceIdOf(req.params as Record<string, string>), body.workspace_id);
    requireOwner(workspaceId, req);
    assertWritable(workspaceId);
    res.json(updateSystem(dbForWorkspace(workspaceId), String((req.params as Record<string, string>).systemId), {
      name: body.name,
      sort_order: body.sort_order,
    }));
  });

  router.delete('/:systemId', (req, res) => {
    const workspaceId = requireWorkspace(db, workspaceIdOf(req.params as Record<string, string>), typeof req.query.workspace_id === 'string' ? req.query.workspace_id : undefined);
    requireOwner(workspaceId, req);
    assertWritable(workspaceId);
    res.json(deleteSystem(dbForWorkspace(workspaceId), String((req.params as Record<string, string>).systemId)));
  });

  return router;
}

/** KB 首页：多工作区系统进度一次取回（顺序与入参一致；未知工作区 404） */
export function createSystemSummariesAggregateRouter(deps: SystemScopeRouterDeps): Router {
  const router = Router();

  router.get('/', (req, res) => {
    const ids = parseWorkspaceIds(req.query.workspace_ids);
    const items: WorkspaceSystemSummary[] = ids.map((workspaceId) => {
      requireWorkspace(deps.db, workspaceId, undefined);
      return computeSystemSummary(deps.dbForWorkspace(workspaceId), workspaceId);
    });
    res.json({ items });
  });

  return router;
}
