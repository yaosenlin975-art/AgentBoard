import type { Issue, IssueComment } from '@agentboard/shared';
import { writeAgentRecord } from '../agentOutput.js';
import { request } from '../api.js';
import { clearClaimedFence, loadClaimedFence } from '../claimStore.js';
import type { Ctx } from '../io.js';
import { normalizeIssueRef } from '../issueRef.js';

export interface ReleaseArgs {
  /** 幂等请求 id：与 workspace_id 一起才能命中服务端的 owner 幂等包装；重试必须复用同一 uuid */
  requestId?: string;
  /** 显式 fence：优先于本地 claim 文件（非负整数） */
  fence?: number;
}

/**
 * REL-3：释放当前占用（退回「待规划」，不是失败）。
 * 必须带 workspace_id：服务端据此走「占用者释放」语义（非当前占用者 409 NOT_TASK_OWNER）；
 * 不带 workspace_id 会退化成用户强制释放，绕过占用者校验。
 * BULK-OPS：单条实现不打印，批量模式据此逐条汇总（`release` 只负责回执）。
 */
export async function releaseIssue(ctx: Ctx, id: string, args: ReleaseArgs): Promise<Issue> {
  const target = await normalizeIssueRef(ctx, id);
  const issueId = target.id;
  const body: { agent_id: string; workspace_id: string; fence?: number } = {
    agent_id: ctx.agentId,
    workspace_id: target.issue?.workspace_id
      ?? (await request<Issue>(ctx.base, 'GET', `/api/issues/${encodeURIComponent(issueId)}`)).workspace_id,
  };
  // BORROW-0.3：本地有 claim 记录就自动带 fence（软模式：无记录不带，服务端放行）
  const storedFence = await loadClaimedFence(ctx.base, issueId, ctx.agentId);
  const fence = args.fence ?? storedFence;
  if (fence !== undefined) body.fence = fence;
  const issue = await request<Issue & { comment?: IssueComment | null }>(
    ctx.base, 'POST', `/api/issues/${encodeURIComponent(issueId)}/release`, body, args.requestId,
  );
  await clearClaimedFence(ctx.base, issueId);
  return issue;
}

export async function release(ctx: Ctx, id: string, args: ReleaseArgs): Promise<void> {
  const issue = await releaseIssue(ctx, id, args);
  if (ctx.json) {
    ctx.io.write(`${JSON.stringify(issue, null, 2)}\n`);
    return;
  }
  if (ctx.outputMode === 'agent-v1') {
    writeAgentRecord(ctx, [
      `OK release id=${issue.id}`,
      `status=${issue.status}`,
      `owner=${issue.claimed_by ?? '-'}`,
      `decision_id=${issue.open_decision_id ?? '-'}`,
    ]);
    return;
  }
  ctx.io.write(`已释放: ${issue.id}\n状态: ${issue.status}（占用已清空，退回待规划，不是失败）\n`);
}
