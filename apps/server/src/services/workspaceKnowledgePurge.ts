import type { Db } from '../db/connection.js';
import { deleteWorkspace } from '../db/repos/workspace.js';

/** 历史不可变触发器名（与 db/migrations/knowledge.ts 一致） */
const IMMUTABLE_HISTORY_TRIGGERS = ['knowledge_revision_no_update', 'knowledge_revision_no_delete'] as const;

export interface PurgedKnowledgeCounts {
  pages: number;
  revisions: number;
}

const workspacePageIds = "SELECT id FROM knowledge_page WHERE scope='workspace' AND workspace_id=?";

/** 新库的知识页存于磁盘。这里只统计旧库数据。 */
function countLegacyKnowledgeForWorkspace(db: Db, workspaceId: string): PurgedKnowledgeCounts {
  const hasTables = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='knowledge_page'").get() !== undefined
    && db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='knowledge_revision'").get() !== undefined;
  if (!hasTables) return { pages: 0, revisions: 0 };
  const q = (sql: string): number => (db.prepare(sql).get(workspaceId) as { n: number }).n;
  return {
    pages: q(`SELECT COUNT(*) AS n FROM (${workspacePageIds})`),
    revisions: q(`SELECT COUNT(*) AS n FROM knowledge_revision WHERE page_id IN (${workspacePageIds})`),
  };
}

/** 按外键顺序清理旧库知识与 FTS 索引，随后删除工作区。触发器和数据变更同事务回滚。 */
export function deleteWorkspaceWithLegacyKnowledge(db: Db, workspaceId: string): PurgedKnowledgeCounts {
  const run = db.transaction((): PurgedKnowledgeCounts => {
    const counts = countLegacyKnowledgeForWorkspace(db, workspaceId);
    if (counts.pages > 0) {
      const originalSql = new Map<string, string | null>(IMMUTABLE_HISTORY_TRIGGERS.map(name => [
        name,
        (db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?").get(name) as { sql: string | null }).sql,
      ]));
      for (const name of IMMUTABLE_HISTORY_TRIGGERS) db.prepare(`DROP TRIGGER IF EXISTS ${name}`).run();
      try {
        db.prepare(`DELETE FROM knowledge_revision WHERE page_id IN (${workspacePageIds})`).run(workspaceId);
        db.prepare(`DELETE FROM knowledge_fts WHERE page_id IN (${workspacePageIds})`).run(workspaceId);
        db.prepare(`DELETE FROM knowledge_page WHERE id IN (${workspacePageIds})`).run(workspaceId);
      } finally {
        // 按 sqlite_master 原文建回；建不回来即抛错让事务整体回滚，绝不留「没有历史保护」的库
        for (const name of IMMUTABLE_HISTORY_TRIGGERS) {
          const sql = originalSql.get(name);
          if (sql !== undefined && sql !== null) db.exec(sql);
        }
      }
    }
    deleteWorkspace(db, workspaceId);
    return counts;
  });
  return run.immediate();
}
