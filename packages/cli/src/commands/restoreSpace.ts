import type { Workspace } from '@agentboard/shared';
import { writeAgentRecord } from '../agentOutput.js';
import { request } from '../api.js';
import type { Ctx } from '../io.js';
import { resolveWorkspaceRef } from '../workspace.js';

/** PATCH /api/workspaces/:id {archived:false}；解析范围包含归档工作区。 */
export async function restoreSpace(ctx: Ctx, workspace: string): Promise<void> {
  const resolved = await resolveWorkspaceRef(ctx.base, workspace);
  if (resolved.hint !== undefined) ctx.io.writeErr(`提示：${resolved.hint}\n`);
  const updated = await request<Workspace>(ctx.base, 'PATCH', `/api/workspaces/${encodeURIComponent(resolved.id)}`, { archived: false });
  if (ctx.json) {
    ctx.io.write(`${JSON.stringify(updated, null, 2)}\n`);
    return;
  }
  if (ctx.outputMode === 'agent-v1') {
    writeAgentRecord(ctx, ['OK restore-space', `id=${updated.id}`, `archived_at=${updated.archived_at ?? '-'}`]);
    return;
  }
  ctx.io.write(`已恢复工作空间: ${updated.id} ${updated.name}（${updated.path}）\n`);
}
