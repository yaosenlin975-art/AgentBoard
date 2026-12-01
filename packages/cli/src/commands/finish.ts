import type { Ctx } from '../io.js';
import { writeAgentList, writeAgentRecord } from '../agentOutput.js';
import { request } from '../api.js';
import { normalizeIssueIdArg } from '../issueRef.js';
import { done, type DoneArgs } from './done.js';

export type FinishArgs = DoneArgs & { preview?: boolean };

/**
 * `kb finish` 是 `done --close-record` 的短入口。
 * 默认复用 done 的全部参数、门禁、fence 与自动提交；只有显式 --no-changelog
 * 才走无变更出口。这里不增加新的业务状态。
 */
export async function finish(ctx: Ctx, id: string, args: FinishArgs): Promise<void> {
  if (args.preview === true) {
    if (!args.scope?.length || args.boardOnly === true) throw new Error('--preview 需要显式 --scope，且不能与 --board-only 同用');
    const issueId = await normalizeIssueIdArg(ctx, id);
    const preview = await request<{ paths: string[]; pending: string[]; reason: string | null }>(
      ctx.base, 'POST', `/api/issues/${encodeURIComponent(issueId)}/finish-preview`, { scope_paths: args.scope },
    );
    if (ctx.json) {
      ctx.io.write(`${JSON.stringify(preview, null, 2)}\n`);
    } else {
      writeAgentRecord(ctx, ['PREVIEW', `reason=${preview.reason ?? '-'}`]);
      writeAgentList(ctx, 'CANDIDATES', preview.paths.map(path => [path]));
      writeAgentList(ctx, 'PENDING', preview.pending.map(path => [path]));
    }
    return;
  }
  await done(ctx, id, {
    ...args,
    closeRecord: args.noChangelog === true ? false : true,
  }, 'finish');
}
