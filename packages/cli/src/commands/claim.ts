import type { Issue, IssueComment, TaskKnowledge } from '@agentboard/shared';
import { formatAgentList, writeAgentRecord } from '../agentOutput.js';
import { request } from '../api.js';
import { saveClaimedFence, workspaceRootForIssue } from '../claimStore.js';
import type { Ctx } from '../io.js';
import { normalizeIssueRef, type ResolvedIssueRef } from '../issueRef.js';
import { COMMENT_DEFAULT_LIMIT, COMMENT_PREVIEW_CHARS, commentLines, issueLines, selectRecentComments } from '../render.js';

const KB_AGENT_WARNING = '警告：未设置 KB_AGENT，占用与评论记在公共身份 kb-cli 名下；并行 agent 请各设唯一 KB_AGENT\n';

/** 原子领取；409（已被占用）由 index.ts 统一映射退出码 2 */
export interface ClaimArgs {
  knowledge?: boolean;
  knowledgeQuery?: string;
  requestId?: string;
  comments?: number | 'all';
}

export interface ClaimOutcome {
  issue: Issue & { knowledge?: TaskKnowledge; claim_fence?: number };
  fence: number | undefined;
  workspacePath: string | undefined;
}

/** claim / work 共用原子领取请求和 fence 落盘 */
export async function claimIssue(ctx: Ctx, target: ResolvedIssueRef, opts: ClaimArgs = {}): Promise<ClaimOutcome> {
  const issueId = target.id;
  const body: { agent_id: string; knowledge_enabled?: false; knowledge_query?: string; workspace_id?: string } = {
    agent_id: ctx.agentId,
  };
  if (opts.knowledge === false) body.knowledge_enabled = false;
  if (opts.knowledgeQuery) body.knowledge_query = opts.knowledgeQuery;
  if (opts.requestId !== undefined) {
    body.workspace_id = target.issue?.workspace_id
      ?? (await request<Issue>(ctx.base, 'GET', `/api/issues/${encodeURIComponent(issueId)}`)).workspace_id;
  }
  const issue = await request<Issue & { knowledge?: TaskKnowledge; claim_fence?: number }>(
    ctx.base, 'POST', `/api/issues/${encodeURIComponent(issueId)}/claim`, body, opts.requestId,
  );
  if (issue.status !== '进行中') {
    throw new Error(`领取后状态异常：期望「进行中」，服务端返回「${issue.status}」（任务 ${issue.id}）`);
  }
  const workspacePath = typeof issue.claim_fence === 'number' || !ctx.json
    ? await workspaceRootForIssue(ctx.base, issue.workspace_id)
    : undefined;
  if (typeof issue.claim_fence === 'number') {
    try {
      saveClaimedFence(workspacePath ?? process.cwd(), { issue_id: issue.id, fence: issue.claim_fence, agent_id: ctx.agentId, claimed_at: issue.claimed_at, base: ctx.base });
    } catch (error) {
      ctx.io.writeErr(`警告：fence 本地持久化失败（${error instanceof Error ? error.message : String(error)}）；done/fail 将按软模式不带 fence\n`);
    }
  }
  if (issue.knowledge?.warning) ctx.io.writeErr('警告：知识检索不可用，任务领取已成功。\n');
  return { issue, fence: issue.claim_fence, workspacePath };
}

export async function claim(ctx: Ctx, id: string, opts: ClaimArgs = {}): Promise<void> {
  if (process.env.KB_AGENT === undefined) ctx.io.writeErr(KB_AGENT_WARNING);
  const { issue, fence, workspacePath } = await claimIssue(ctx, await normalizeIssueRef(ctx, id), opts);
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
      `fence=${fence ?? '-'}`,
      `workspace=${issue.workspace_id}`,
      `path=${workspacePath ?? process.cwd()}`,
    ]);
    if (opts.knowledge !== false && issue.knowledge?.items.length) {
      ctx.io.write(formatAgentList('KNOWLEDGE', issue.knowledge.items.map((item) => [item.id, item.scope, `v${item.revision}`, item.title])));
    }
    ctx.io.write(`NEXT kb work ${issue.id}\n`);
    return;
  }
  const comments = await request<IssueComment[]>(
    ctx.base,
    'GET',
    `/api/issues/${encodeURIComponent(issue.id)}/comments`,
  );
  const limit = opts.comments ?? COMMENT_DEFAULT_LIMIT;
  const selection = selectRecentComments(comments, limit);
  ctx.io.write(`领取成功（agent: ${ctx.agentId}）\n`);
  ctx.io.write(`${issueLines(issue).join('\n')}\n`);
  ctx.io.write(`工作空间路径: ${workspacePath ?? '（未知）'}\n`);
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
