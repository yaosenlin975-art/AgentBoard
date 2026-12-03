/**
 * HOME-SYS（卡 c698b9ca）：首页系统进度聚合（设计 §4.5 统计口径，单一事实源）。
 *
 * 口径：
 * - 只计叶子卡：独立任务（无父）与末级子任务各计一次，汇总父卡不计数（只用于导航）；
 * - 状态按 `workspace_status.kind` 分类，不按名字：`done` 计入 `closed`，`deprecated` 单列
 *   并从 `total` / `counts`（圆环与完成率分母）中排除；未知状态名按非关闭处理；
 * - 「未分系统」与各系统同一口径，且计入工作区总数：工作区 total = Σ systems.total + unassigned.total。
 *
 * 传入的 db 必须是该工作区的解析库（下沉后为工作区库，system / issue / workspace 行同库）。
 */
import type { Db } from '../db/connection.js';
import type { WorkspaceSystemProgress, WorkspaceSystemSummary } from '@agentboard/shared';
import { listSystems } from '../db/repos/system.js';

interface BucketRow {
  system_id: string | null;
  status: string;
  kind: string | null;
  n: number;
}

const UNASSIGNED_NAME = '未分系统';

function emptyProgress(systemId: string | null, name: string, sortOrder: number): WorkspaceSystemProgress {
  return { system_id: systemId, name, sort_order: sortOrder, total: 0, closed: 0, deprecated: 0, counts: {} };
}

export function computeSystemSummary(db: Db, workspaceId: string): WorkspaceSystemSummary {
  const systems = listSystems(db, workspaceId);
  const progress = new Map<string, WorkspaceSystemProgress>();
  for (const system of systems) progress.set(system.id, emptyProgress(system.id, system.name, system.sort_order));
  const unassigned = emptyProgress(null, UNASSIGNED_NAME, Number.MAX_SAFE_INTEGER);

  const rows = db.prepare(`SELECT i.system_id AS system_id, i.status AS status, ws.kind AS kind, COUNT(*) AS n
    FROM issue i
    LEFT JOIN workspace_status ws ON ws.workspace_id = i.workspace_id AND ws.name = i.status
    WHERE i.workspace_id = ?
      AND NOT EXISTS (SELECT 1 FROM issue c WHERE c.parent_issue_id = i.id)
    GROUP BY i.system_id, i.status, ws.kind`).all(workspaceId) as BucketRow[];

  for (const row of rows) {
    const bucket = row.system_id === null ? unassigned : (progress.get(row.system_id) ?? unassigned);
    const n = Number(row.n);
    if (row.kind === 'deprecated') {
      bucket.deprecated += n;
      continue;
    }
    bucket.counts[row.status] = (bucket.counts[row.status] ?? 0) + n;
    bucket.total += n;
    if (row.kind === 'done') bucket.closed += n;
  }

  const current = (db.prepare('SELECT current_system_id FROM workspace WHERE id=?').get(workspaceId) as
    | { current_system_id: string | null }
    | undefined)?.current_system_id ?? null;

  const items = [...progress.values()];
  if (unassigned.total > 0 || unassigned.deprecated > 0) items.push(unassigned);
  return {
    workspace_id: workspaceId,
    current_system_id: current,
    total: items.reduce((sum, item) => sum + item.total, 0),
    closed: items.reduce((sum, item) => sum + item.closed, 0),
    deprecated: items.reduce((sum, item) => sum + item.deprecated, 0),
    counts: items.reduce<Record<string, number>>((acc, item) => {
      for (const [status, n] of Object.entries(item.counts)) acc[status] = (acc[status] ?? 0) + n;
      return acc;
    }, {}),
    systems: [...progress.values()],
    unassigned,
  };
}
