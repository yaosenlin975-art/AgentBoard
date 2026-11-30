import type { Db } from '../db/connection.js';

export interface WorkspaceArchiveBlockers {
  db_mode: string;
  localizing: boolean;
  unfinished: number;
  in_progress: number;
  blocked: boolean;
}

/** 归档前只读检查：localizing 或任一未完成任务都视为活跃工作区。 */
export function inspectWorkspaceArchiveBlockers(
  db: Db,
  workspaceId: string,
  dbMode: string | null | undefined,
): WorkspaceArchiveBlockers {
  const row = db.prepare(`SELECT
      COALESCE(SUM(CASE WHEN s.kind IN ('open','started','review','blocked') THEN 1 ELSE 0 END), 0) AS unfinished,
      COALESCE(SUM(CASE WHEN s.kind = 'started' THEN 1 ELSE 0 END), 0) AS in_progress
    FROM issue i
    JOIN workspace_status s ON s.workspace_id = i.workspace_id AND s.name = i.status
    WHERE i.workspace_id = ?`).get(workspaceId) as { unfinished: number; in_progress: number };
  const mode = dbMode ?? 'center';
  const localizing = mode === 'localizing';
  return {
    db_mode: mode,
    localizing,
    unfinished: row.unfinished,
    in_progress: row.in_progress,
    blocked: localizing || row.unfinished > 0,
  };
}
