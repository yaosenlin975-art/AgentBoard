import type { Workspace } from '@agentboard/shared';
import { writeAgentRecord } from '../agentOutput.js';
import { request } from '../api.js';
import type { Ctx } from '../io.js';
import { resolveWorkspaceRef } from '../workspace.js';

export interface ArchiveSpaceArgs {
  reason?: string;
}

/** PATCH /api/workspaces/:id {archived:true}；保护冲突由服务端返回并原样透传。 */
export async function archiveSpace(ctx: Ctx, workspace: string, args: ArchiveSpaceArgs = {}): Promise<void> {
  const reason = args.reason?.trim();
  if (args.reason !== undefined && reason === '') throw new Error('--reason 不能为空；省略表示普通归档，填写表示强制归档');
  const resolved = await resolveWorkspaceRef(ctx.base, workspace);
  if (resolved.hint !== undefined) ctx.io.writeErr(`提示：${resolved.hint}\n`);
  const updated = await request<Workspace & { archived_reason?: string | null }>(
    ctx.base,
    'PATCH',
    `/api/workspaces/${encodeURIComponent(resolved.id)}`,
    { archived: true, ...(reason === undefined ? {} : { reason }) },
  );
  if (ctx.json) {
    ctx.io.write(`${JSON.stringify(updated, null, 2)}\n`);
    return;
  }
  if (ctx.outputMode === 'agent-v1') {
    writeAgentRecord(ctx, ['OK archive-space', `id=${updated.id}`, `archived_at=${updated.archived_at ?? '-'}`, `reason=${updated.archived_reason ?? '-'}`]);
    return;
  }
  ctx.io.write(`已归档工作空间: ${updated.id} ${updated.name}（${updated.path}）\n`);
}
