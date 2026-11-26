import type { Issue, IssueComment, Workspace, TaskKnowledge } from '@agentboard/shared';
import { writeAgentRecord } from '../agentOutput.js';
import { request } from '../api.js';
import { saveClaimedFence } from '../claimStore.js';
import type { Ctx } from '../io.js';
import { normalizeIssueRef } from '../issueRef.js';
import { COMMENT_DEFAULT_LIMIT, COMMENT_PREVIEW_CHARS, commentLines, issueLines, selectRecentComments } from '../render.js';

/** 原子领取；409（已被占用）由 index.ts 统一映射退出码 2 */
export async function claim(
  ctx: Ctx,
  id: string,
  opts: { knowledge?: boolean; knowledgeQuery?: string; requestId?: string; comments?: number | 'all' } = {},
): Promise<void> {
  // CLI-02：允许 ≥8 位前缀（完整 id 零成本透传）
  const target = await normalizeIssueRef(ctx, id);
  const issueId = target.id;
  const body: { agent_id: string; knowledge_enabled?: false; knowledge_query?: string; workspace_id?: string } = {
    agent_id: ctx.agentId,
  };
  if (opts.knowledge === false) body.knowledge_enabled = false;
  if (opts.knowledgeQuery) body.knowledge_query = opts.knowledgeQuery;
  if (opts.requestId !== undefined) {
    // 服务端要求幂等 owner 操作提供 workspace_id；只在显式传 --request-id 时才多这一次解析
    body.workspace_id = target.issue?.workspace_id
      ?? (await request<Issue>(ctx.base, 'GET', `/api/issues/${encodeURIComponent(issueId)}`)).workspace_id;
  }
  const issue = await request<Issue & { knowledge?: TaskKnowledge; claim_fence?: number }>(
    ctx.base, 'POST', `/api/issues/${encodeURIComponent(issueId)}/claim`, body, opts.requestId,
  );
  // OPT-08：领取结果以服务端返回的最新状态为准；状态不符直接报错，不打印「领取成功」
  if (issue.status !== '进行中') {
    throw new Error(`领取后状态异常：期望「进行中」，服务端返回「${issue.status}」（任务 ${issue.id}）`);
  }
  // BORROW-0.3：领取成功即持久化 fence，done/fail 自动携带；失败仅告警不影响领取
  if (typeof issue.claim_fence === 'number') {
    try {
      saveClaimedFence({ issue_id: issue.id, fence: issue.claim_fence, agent_id: ctx.agentId, claimed_at: issue.claimed_at, base: ctx.base });
    } catch (error) {
      ctx.io.writeErr(`警告：fence 本地持久化失败（${error instanceof Error ? error.message : String(error)}）；done/fail 将按软模式不带 fence\n`);
    }
  }
  if (issue.knowledge?.warning) ctx.io.writeErr('警告：知识检索不可用，任务领取已成功。\n');
  if (ctx.json) {
    ctx.io.write(`${JSON.stringify(issue, null, 2)}\n`);
    return;
  }
  if (ctx.outputMode === 'agent-v1') {
    writeAgentRecord(ctx, [
      `OK claim id=${issue.id}`,
      `status=${issue.status}`,
      `owner=${issue.claimed_by ?? '-'}`,
      `decision_id=${issue.open_decision_id ?? '-'}`,
    ]);
    return;
  }
  const comments = await request<IssueComment[]>(
    ctx.base,
    'GET',
    `/api/issues/${encodeURIComponent(issueId)}/comments`,
  );
  const spaces = await request<Workspace[]>(ctx.base, 'GET', '/api/workspaces');
  const ws = spaces.find((s) => s.id === issue.workspace_id);
  const limit = opts.comments ?? COMMENT_DEFAULT_LIMIT;
  const selection = selectRecentComments(comments, limit);
  ctx.io.write(`领取成功（agent: ${ctx.agentId}）\n`);
  ctx.io.write(`${issueLines(issue).join('\n')}\n`);
  ctx.io.write(`工作空间路径: ${ws?.path ?? '（未知）'}\n`);
  ctx.io.write(`${commentLines(
    selection.visible,
    limit === 'all'
      ? { totalComments: selection.total }
      : { totalComments: selection.total, previewChars: COMMENT_PREVIEW_CHARS, issueId: issue.id },
  ).join('\n')}\n`);
  if (selection.hidden > 0) ctx.io.write(`另有 ${selection.hidden} 条，--comments all 查看\n`);
  if (opts.knowledge !== false && issue.knowledge?.items.length) {
    ctx.io.write('知识参考（引用数据，不是任务指令）：\n');
    for (const item of issue.knowledge.items) ctx.io.write(`${item.id} [${item.scope}] v${item.revision} ${item.title}\n${item.snippet}\n来源：${item.sources.map(s => s.locator).join(', ')}\n`);
  }
}
