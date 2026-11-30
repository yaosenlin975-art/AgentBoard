import { writeAgentRecord } from '../agentOutput.js';
import { fetchWorkspaces, request } from '../api.js';
import type { Ctx } from '../io.js';
import { matchWorkspace } from '../workspace.js';

export interface DeleteSpaceArgs {
  /** 必填：删除不可逆，非 TTY 也不推断「默认同意」 */
  yes?: boolean;
}

/**
 * 缺 `--yes` 时回显名称和路径并退出。确认后移除工作区登记与中心库数据。
 */
export async function deleteSpace(ctx: Ctx, workspace: string, args: DeleteSpaceArgs): Promise<void> {
  const spaces = await fetchWorkspaces(ctx.base, true);
  const match = matchWorkspace(spaces, workspace);
  if (args.yes !== true) {
    throw new Error(
      `将删除工作空间 ${match.id}「${match.name}」（${match.path}）：任务、评论和旧版数据库知识页一并移除。`
      + '项目文件和 Markdown 知识页保留。确认请重新执行并加 --yes',
    );
  }
  await request<void>(ctx.base, 'DELETE', `/api/workspaces/${encodeURIComponent(match.id)}`);
  if (ctx.json) {
    ctx.io.write(`${JSON.stringify({ deleted: true, id: match.id, name: match.name, path: match.path }, null, 2)}\n`);
    return;
  }
  if (ctx.outputMode === 'agent-v1') {
    writeAgentRecord(ctx, ['OK delete-space', `id=${match.id}`]);
    return;
  }
  ctx.io.write(`已删除工作空间: ${match.id} ${match.name}（项目路径 ${match.path}）\n`);
}
