import type { Issue, IssueComment, TaskKnowledge } from '@agentboard/shared';
import { escapeAgentField, formatAgentList, writeAgentBlock, writeAgentRecord } from '../agentOutput.js';
import { request } from '../api.js';
import { loadClaimedFence, workspaceRootForIssue } from '../claimStore.js';
import type { Ctx } from '../io.js';
import { resolveIssueByRef } from '../issueRef.js';
import {
  agentCommentContent, COMMENT_DEFAULT_LIMIT, COMMENT_PREVIEW_CHARS, formatDateTime, selectRecentComments,
} from '../render.js';
import { claimIssue } from './claim.js';

interface DependencyRef {
  issue_id: string;
  title: string;
  status: string;
  resolved: boolean;
}

interface DependencyView {
  blockers: DependencyRef[];
  blocked: DependencyRef[];
}

type WorkIssue = Issue & {
  description_truncated?: boolean;
  next_description_offset_chars?: number | null;
};

const KB_AGENT_WARNING = '警告：未设置 KB_AGENT，占用与评论记在公共身份 kb-cli 名下；并行 agent 请各设唯一 KB_AGENT\n';

function windowText(value: string): { content: string; truncated: boolean; nextOffset: number | null } {
  const characters = Array.from(value);
  if (characters.length <= 12000) return { content: value, truncated: false, nextOffset: null };
  return { content: characters.slice(0, 12000).join(''), truncated: true, nextOffset: 12000 };
}

function depRefs(refs: DependencyRef[]): string {
  return refs.length > 0 ? refs.map((ref) => `${ref.issue_id.slice(0, 8)}:${ref.status}`).join(' ') : '-';
}

export interface WorkArgs {
  knowledge?: boolean;
  knowledgeQuery?: string;
  requestId?: string;
  comments?: number | 'all';
}

/**
 * `kb work`：一次命令给齐开工所需的工作包（卡面 + fence + 依赖 + 知识 + 评论预览）。
 * 已被同一 KB_AGENT 占用且进行中时不重复 claim（resumed=1），只续本地 fence。
 */
export async function work(ctx: Ctx, id: string, args: WorkArgs = {}): Promise<void> {
  if (process.env.KB_AGENT === undefined) ctx.io.writeErr(KB_AGENT_WARNING);
  const description = !ctx.json ? 'description_offset_chars=0&description_max_chars=12000' : undefined;
  const initialIssue = await resolveIssueByRef(ctx, id, description) as WorkIssue;
  const resumed = initialIssue.claimed_by === ctx.agentId && initialIssue.status === '进行中';
  let issue = initialIssue;
  let fence: number | undefined;
  let workspacePath: string | undefined;
  if (resumed) {
    fence = await loadClaimedFence(ctx.base, issue.id, ctx.agentId);
  } else {
    const claimed = await claimIssue(ctx, { id: initialIssue.id, issue: initialIssue }, args);
    issue = claimed.issue as WorkIssue;
    fence = claimed.fence;
    workspacePath = claimed.workspacePath;
  }
  const deps = await request<DependencyView>(
    ctx.base,
    'GET',
    `/api/issues/${encodeURIComponent(issue.id)}/dependencies?workspace_id=${encodeURIComponent(issue.workspace_id)}`,
  );
  const wantComments = ctx.json || ctx.outputMode === 'agent-v1';
  const allComments: Array<IssueComment & { is_new?: boolean }> = wantComments
    ? await request<Array<IssueComment & { is_new?: boolean }>>(ctx.base, 'GET', `/api/issues/${encodeURIComponent(issue.id)}/comments`)
    : [];
  const limit = args.comments ?? COMMENT_DEFAULT_LIMIT;
  const selection = selectRecentComments(allComments, limit);

  if (ctx.json) {
    ctx.io.write(`${JSON.stringify({
      issue,
      fence: fence ?? null,
      blockers: deps.blockers,
      blocked: deps.blocked,
      comments: allComments,
      ...(typeof issue.description === 'string' ? {
        description: issue.description,
        description_truncated: Boolean(issue.description_truncated),
        next_description_offset_chars: issue.next_description_offset_chars ?? null,
      } : {}),
    }, null, 2)}\n`);
    return;
  }
  if (ctx.outputMode === 'agent-v1') {
    writeAgentRecord(ctx, [`OK work id=${issue.id}`, `resumed=${resumed ? 1 : 0}`]);
    writeAgentRecord(ctx, [`TITLE ${issue.title}`]);
    const labels = issue.labels.length > 0 ? issue.labels.join(',') : '-';
    const due = issue.due_date == null ? '-' : `${issue.due_date}${issue.due_time == null ? '' : ` ${issue.due_time}`}`;
    writeAgentRecord(ctx, [`META priority=${issue.priority}`, `labels=${labels}`, `parent=${issue.parent_issue_id ?? '-'}`, `due=${due}`]);
    const descriptionWindow = windowText(issue.description);
    writeAgentBlock(ctx, 'DESC', descriptionWindow.content);
    if (descriptionWindow.truncated) {
      writeAgentRecord(ctx, [`DESC_NEXT ${descriptionWindow.nextOffset}`]);
    } else if (issue.description_truncated === true) {
      writeAgentRecord(ctx, [`DESC_NEXT ${issue.next_description_offset_chars ?? 12000}`]);
    }
    const knowledge = (issue as { knowledge?: TaskKnowledge }).knowledge;
    const path = resumed ? await workspaceRootForIssue(ctx.base, issue.workspace_id) : workspacePath;
    writeAgentRecord(ctx, [
      `STATE status=${issue.status}`,
      `owner=${issue.claimed_by ?? '-'}`,
      `fence=${fence ?? '-'}`,
      `workspace=${issue.workspace_id}`,
      `path=${path ?? process.cwd()}`,
      `comments=${issue.comment_count}`,
      `updated_at=${formatDateTime(issue.updated_at).slice(0, 16)}`,
      `updated_ms=${issue.updated_at}`,
    ]);
    writeAgentRecord(ctx, [`DEPS blockers=${depRefs(deps.blockers)}`, `blocked=${depRefs(deps.blocked)}`]);
    if (args.knowledge !== false && knowledge?.items.length) {
      ctx.io.write(formatAgentList('KNOWLEDGE', knowledge.items.map((item) => [item.id, item.scope, `v${item.revision}`, item.title])));
    }
    if (selection.total > 0) {
      writeAgentRecord(ctx, [`COMMENTS ${selection.visible.length}/${selection.total}`]);
      for (const comment of selection.visible) {
        const content = agentCommentContent(comment.content, issue.id, comment.id, limit);
        writeAgentBlock(ctx, `COMMENT ${escapeAgentField(comment.id)} ${escapeAgentField(comment.author)} ${comment.ts} new=${comment.is_new === true}`, content);
      }
      if (selection.hidden > 0) {
        ctx.io.write(`NEXT kb show ${issue.id} --comments all\n`);
      } else if (limit !== 'all') {
        const truncated = selection.visible.find((comment) => Array.from(comment.content).length > COMMENT_PREVIEW_CHARS);
        if (truncated) ctx.io.write(`NEXT kb show ${issue.id} --comment ${truncated.id} --offset ${COMMENT_PREVIEW_CHARS}\n`);
      }
    }
    return;
  }
  ctx.io.write(`工作包: ${issue.id}\n`);
  ctx.io.write(`状态: ${issue.status}\n占用者: ${issue.claimed_by ?? '（未占用）'}\n`);
  ctx.io.write(`标题: ${issue.title}\n优先级: ${issue.priority}\n`);
  if (issue.parent_issue_id) ctx.io.write(`父卡: ${issue.parent_issue_id}\n`);
  if (issue.description) {
    ctx.io.write(`描述:\n${issue.description}\n`);
    if (issue.description_truncated === true) {
      ctx.io.write(`描述已截断；续读：kb show ${issue.id} --description-offset ${issue.next_description_offset_chars ?? 12000}\n`);
    }
  }
  if (deps.blockers.length > 0) {
    ctx.io.write(`前置（${deps.blockers.length}）：${deps.blockers.map(ref => `${ref.issue_id.slice(0, 8)} ${ref.status}`).join('；')}\n`);
  }
  ctx.io.write('下一步：按卡面实施；收尾使用 kb finish 或 kb done。\n');
}
