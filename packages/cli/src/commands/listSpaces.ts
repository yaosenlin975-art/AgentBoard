import type { Workspace } from '@agentboard/shared';
import { fetchWorkspaces } from '../api.js';
import { writeAgentList } from '../agentOutput.js';
import { writeListJson } from '../json.js';
import type { Ctx } from '../io.js';
import { table } from '../render.js';
import { findCurrentWorkspace, matchCurrentWorkspace } from '../workspace.js';

export interface ListSpacesArgs {
  /** A：只输出 cwd 解析到的当前工作区（JSON 仍为单元素数组） */
  current?: boolean;
  /** 显式包含已归档工作区；文本与 agent-v1 输出附带 archived_at 列 */
  includeArchived?: boolean;
}

export async function listSpaces(ctx: Ctx, args: ListSpacesArgs = {}): Promise<void> {
  const includeArchived = args.includeArchived === true;
  const listed = await fetchWorkspaces(ctx.base, includeArchived);
  let spaces: Workspace[];
  if (args.current === true) {
    try {
      spaces = [matchCurrentWorkspace(listed)];
    } catch (error) {
      if (!includeArchived) {
        const all = await fetchWorkspaces(ctx.base, true);
        const archived = findCurrentWorkspace(all);
        if (archived?.archived_at != null) {
          throw new Error(`当前目录对应工作区已归档：${archived.name}（${archived.id}）；使用 --include-archived 查看`);
        }
      }
      throw error;
    }
  } else {
    spaces = listed;
  }

  if (ctx.json) {
    writeListJson(ctx, spaces);
    return;
  }
  if (ctx.outputMode === 'agent-v1') {
    writeAgentList(ctx, 'SPACES', spaces.map(space => includeArchived
      ? [space.id, space.name, space.path, space.archived_at?.toString() ?? '-']
      : [space.id, space.name, space.path]));
    return;
  }
  if (spaces.length === 0) {
    ctx.io.write('（无工作空间）\n');
    return;
  }
  // SK-10：工作区 id 是卡面/依赖/提交要抄的坐标，文本模式也给全长（任务列表的 id 列仍短 ID）
  const headers = includeArchived ? ['id', 'name', 'path', 'archived_at'] : ['id', 'name', 'path'];
  ctx.io.write(table(headers, spaces.map((space) => includeArchived
    ? [space.id, space.name, space.path, space.archived_at?.toString() ?? '-']
    : [space.id, space.name, space.path])));
}
