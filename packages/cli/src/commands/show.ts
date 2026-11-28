import type { Issue, IssueComment } from '@agentboard/shared';
import { escapeAgentField, writeAgentBlock, writeAgentList, writeAgentRecord } from '../agentOutput.js';
import { CliHttpError, request } from '../api.js';
import type { Ctx } from '../io.js';
import {
  agentCommentContent, COMMENT_DEFAULT_LIMIT, COMMENT_PREVIEW_CHARS, commentLines, formatDateTime, issueLines,
  selectRecentComments, singleLine,
} from '../render.js';
import { resolveIssueByRef } from '../issueRef.js';

interface ConsumeResponse {
  comments: IssueComment[];
  new_comment_ids: string[];
}

export interface ShowArgs {
  /** CLI-24：显式要求推进已读游标；缺省只读，不改别人的「新留言」可见性 */
  markRead?: boolean;
  /** OPT-04：评论渲染条数（缺省 5；`all` = 全量原文，与改造前逐字一致） */
  comments?: number | 'all';
  /** OPT-05：描述窗口大小（缺省 12000，与 MCP get_task 的 description_max_chars 口径一致） */
  descriptionMaxChars?: number;
  /** OPT-05：描述续读偏移（缺省 0） */
  descriptionOffset?: number;
  /** CLI-2：单条评论续读的评论 id（与多 id 同用为参数错误） */
  comment?: string;
  /** CLI-2：评论续读起点（缺省 0） */
  commentOffset?: number;
  /** CLI-2：评论续读窗口（缺省 4000） */
  commentMaxChars?: number;
  /** CLI-2：增量读游标；updated_at <= since 时只回 UNCHANGED */
  since?: number;
}

/** OPT-05：与 MCP `get_task` 的 `description_max_chars` 默认值一致；上限由服务端校验（1–40000） */
export const DESCRIPTION_WINDOW_CHARS = 12_000;

/** OPT-05：描述被窗口截断时给出续读命令（服务端 `next_description_offset_chars`） */
function descriptionHintLines(issue: Issue): string[] {
  const extra = issue as Issue & { description_truncated?: unknown; next_description_offset_chars?: unknown };
  if (extra.description_truncated !== true) return [];
  const next = typeof extra.next_description_offset_chars === 'number' ? extra.next_description_offset_chars : null;
  return [next === null ? '描述已截断' : `描述已截断，续读：kb show ${issue.id} --description-offset ${next}`];
}

/**
 * CLI-24：默认纯读（GET comments），`--mark-read` 才走 POST consume（服务端事务内标注 + 推进游标）。
 * 服务端无 consume 端点等 HTTP 层失败（旧版本兼容）→ 降级 GET comments 纯读，不标注。
 */
async function fetchComments(ctx: Ctx, id: string, markRead: boolean): Promise<Array<IssueComment & { is_new?: boolean }>> {
  const path = `/api/issues/${encodeURIComponent(id)}`;
  if (!markRead) return request<IssueComment[]>(ctx.base, 'GET', `${path}/comments`);
  try {
    const res = await request<ConsumeResponse>(ctx.base, 'POST', `${path}/comments/consume`);
    const fresh = new Set(res.new_comment_ids);
    return res.comments.map((c) => ({ ...c, is_new: fresh.has(c.id) }));
  } catch (err) {
    if (!(err instanceof CliHttpError)) throw err;
    return request<IssueComment[]>(ctx.base, 'GET', `${path}/comments`);
  }
}

/** DEC-4：卡面锁标识——grace 显示剩余秒数，open 显示已等待时长（DEC-2 只读投影） */
function decisionLines(issue: Issue): string[] {
  if (issue.open_decision_id != null && issue.decision_locked === true) {
    const waited = issue.decision_waiting_seconds;
    return [
      `决策: LOCKED decision=${issue.open_decision_id}${waited != null ? `（已等待 ${waited} 秒）` : ''}`,
      `  回答: kb answer ${issue.open_decision_id} --option <序号|label>；或 kb decisions --issue ${issue.id}`,
    ];
  }
  if (issue.decision_grace_until != null) {
    const remaining = Math.max(0, Math.ceil((issue.decision_grace_until - Date.now()) / 1000));
    return [
      `决策: grace decision=${issue.open_decision_id ?? '?'} 剩余 ${remaining} 秒（到期自动落锁）`,
    ];
  }
  return [];
}

/**
 * CHILD-PROGRESS：父卡的子卡进度行（无子卡返回 null）。
 * 总数和已关闭数来自详情投影；三态计数从未完成卡的结构字段计算。
 * 列表读取失败时降级成只显示 N/M，不让一条展示性请求打挂 `kb show`。
 */
async function childProgressLine(ctx: Ctx, issue: Issue): Promise<string | null> {
  const raw = issue as Issue & { children_total?: unknown; children_closed?: unknown };
  const total = typeof raw.children_total === 'number' ? raw.children_total : 0;
  if (total <= 0) return null;
  const closed = typeof raw.children_closed === 'number' ? raw.children_closed : 0;
  try {
    const issues = await request<Issue[]>(ctx.base, 'GET',
      `/api/issues?workspace=${encodeURIComponent(issue.workspace_id)}&kinds=open,started,review,blocked&fields=id,status,parent_issue_id`);
    const children = issues.filter(child => child.parent_issue_id === issue.id);
    const count = (status: string) => children.filter(child => child.status === status).length;
    return `子卡：${closed}/${total} 已完成（进行中 ${count('进行中')}，待验收 ${count('待验收')}，待规划 ${count('待规划')}）`;
  } catch {
    return `子卡：${closed}/${total} 已完成`;
  }
}

/**
 * OPT-06：多 id 摘要视图（每块只给 id/标题/状态/占用者/评论数，不渲染描述与评论）。
 * 任一 id 失败只标该块并继续其余，返回退出码 1；--json 走 `{ items: [...] }` 信封。
 */
async function showMany(ctx: Ctx, ids: string[]): Promise<number> {
  const results = await Promise.all(ids.map(async (ref) => {
    try {
      return { ref, issue: await resolveIssueByRef(ctx, ref) };
    } catch (err) {
      return { ref, error: err instanceof Error ? err.message : String(err) };
    }
  }));
  if (ctx.json) {
    const items = results.map((result) => result.issue === undefined
      ? { id: result.ref, error: result.error }
      : { id: result.ref, issue: result.issue });
    ctx.io.write(`${JSON.stringify({ items }, null, 2)}\n`);
  } else if (ctx.outputMode !== 'agent-v1') {
    const blocks = results.map((result, index) => {
      const head = `【${index + 1}/${results.length}】${result.ref}`;
      if (result.issue === undefined) return `${head}\n错误: ${result.error}`;
      const issue = result.issue;
      return [
        head,
        `id: ${issue.id}`,
        `标题: ${singleLine(issue.title)}`,
        `状态: ${issue.status}`,
        `占用者: ${issue.claimed_by ?? '（未占用）'}`,
        `评论数: ${issue.comment_count}`,
      ].join('\n');
    });
    ctx.io.write(`${blocks.join('\n\n')}\n`);
  } else {
    writeAgentList(ctx, 'ISSUES', results.map((result) => result.issue === undefined
      ? [`ERROR ref=${result.ref} message=${result.error}`]
      : [
        result.issue.id,
        `title=${result.issue.title}`,
        `status=${result.issue.status}`,
        `owner=${result.issue.claimed_by ?? '-'}`,
        `comments=${result.issue.comment_count}`,
      ]));
  }
  return results.some((result) => result.issue === undefined) ? 1 : 0;
}

interface CommentContentResponse {
  id: string;
  author: string;
  ts: number;
  content: string;
  truncated: boolean;
  next_content_offset_chars?: number | null;
  next_offset_chars?: number | null;
}

/** CLI-2：单条评论续读——走既有 REST 窗口端点，零新增服务端字段 */
async function showCommentContinuation(ctx: Ctx, ref: string, args: ShowArgs): Promise<number> {
  const issue = await resolveIssueByRef(ctx, ref);
  const commentId = args.comment!;
  const offset = args.commentOffset ?? 0;
  const maxChars = args.commentMaxChars ?? 4000;
  const query = `content_offset_chars=${offset}&content_max_chars=${maxChars}`;
  const payload = await request<CommentContentResponse>(
    ctx.base,
    'GET',
    `/api/issues/${encodeURIComponent(issue.id)}/comments/${encodeURIComponent(commentId)}?${query}`,
  );
  const nextOffset = payload.next_content_offset_chars ?? payload.next_offset_chars ?? null;
  const id = payload.id ?? commentId;
  if (ctx.json) {
    ctx.io.write(`${JSON.stringify(payload, null, 2)}\n`);
    return 0;
  }
  if (ctx.outputMode === 'agent-v1') {
    ctx.io.write(`COMMENT ${escapeAgentField(id)} ${escapeAgentField(payload.author)} ${payload.ts}\n`);
    writeAgentBlock(ctx, 'CONTENT', payload.content);
    if (nextOffset !== null && nextOffset !== undefined) ctx.io.write(`NEXT_OFFSET ${nextOffset}\n`);
    return 0;
  }
  ctx.io.write(`评论 ${id} ${payload.author} ${payload.ts}\n${payload.content}\n`);
  if (nextOffset !== null && nextOffset !== undefined) {
    ctx.io.write(`还有后续内容，续读：kb show ${issue.id} --comment ${id} --offset ${nextOffset}\n`);
  }
  return 0;
}

function writeAgentShow(
  ctx: Ctx,
  issue: Issue,
  comments: Array<IssueComment & { is_new?: boolean }>,
  limit: number | 'all',
  hidden: number,
  progress: string | null,
): void {
  writeAgentRecord(ctx, [`ISSUE ${issue.id}`]);
  writeAgentRecord(ctx, [`TITLE ${issue.title}`]);
  const due = issue.due_date == null ? '-' : `${issue.due_date}${issue.due_time == null ? '' : ` ${issue.due_time}`}`;
  writeAgentRecord(ctx, [`META priority=${issue.priority} labels=${issue.labels.join(',')} parent=${issue.parent_issue_id ?? '-'} due=${due} sort=${issue.sort_order}`]);
  writeAgentBlock(ctx, 'DESC', issue.description);
  writeAgentRecord(ctx, [
    `STATE status=${issue.status} owner=${issue.claimed_by ?? '-'} comments=${issue.comment_count} `
      + `updated_at=${formatDateTime(issue.updated_at).slice(0, 16)} updated_ms=${issue.updated_at}`,
  ]);
  for (const line of [...descriptionHintLines(issue), ...decisionLines(issue)]) ctx.io.write(`${line}\n`);
  if (progress !== null) ctx.io.write(`${progress}\n`);
  ctx.io.write(`评论（${comments.length}${hidden > 0 ? `/${comments.length + hidden}` : ''}）:\n`);
  if (hidden > 0) ctx.io.write(`另有 ${hidden} 条，--comments all 查看\n`);
  for (const comment of comments) {
    const content = agentCommentContent(comment.content, issue.id, comment.id, limit);
    writeAgentBlock(ctx, `COMMENT ${escapeAgentField(comment.id)} ${escapeAgentField(comment.author)} ${comment.ts} new=${comment.is_new === true}`, content);
    for (const attachment of comment.attachments ?? []) {
      writeAgentRecord(ctx, [
        'ATTACHMENT', `comment=${comment.id}`, `file=${attachment.file_name}`, `mime=${attachment.mime_type}`,
        `bytes=${attachment.size_bytes}`, `url=${attachment.url}`, 'delivery=unverified',
      ]);
    }
  }
}

export async function show(ctx: Ctx, id: string | string[], args: ShowArgs = {}): Promise<number> {
  const ids = Array.isArray(id) ? id : [id];
  if (args.comment !== undefined && ids.length > 1) {
    throw new Error('--comment 只支持单个任务；多 id 摘要视图请省略该选项');
  }
  if (ids.length > 1) return showMany(ctx, ids);
  const ref = ids[0]!;
  if (args.comment !== undefined) return showCommentContinuation(ctx, ref, args);
  // OPT-05：文本模式默认按窗口读描述；--json 路径保持全量（除非显式给了窗口参数），避免破坏脚本消费
  const windowed = !ctx.json || args.descriptionMaxChars !== undefined || args.descriptionOffset !== undefined;
  const query = windowed
    ? `description_offset_chars=${args.descriptionOffset ?? 0}&description_max_chars=${args.descriptionMaxChars ?? DESCRIPTION_WINDOW_CHARS}`
    : undefined;
  const issue = await resolveIssueByRef(ctx, ref, query);
  if (args.since !== undefined && issue.updated_at <= args.since) {
    const readable = formatDateTime(issue.updated_at).slice(0, 16);
    if (ctx.json) {
      ctx.io.write(`${JSON.stringify({ ...issue, unchanged: true, comments: [] }, null, 2)}\n`);
    } else if (ctx.outputMode === 'agent-v1') {
      ctx.io.write(`UNCHANGED ${issue.id} updated_at=${readable} updated_ms=${issue.updated_at}\n`);
    } else {
      ctx.io.write(`任务 ${issue.id} 无变化，最后更新 ${readable}（updated_ms=${issue.updated_at}）\n`);
    }
    return 0;
  }
  const comments = await fetchComments(ctx, issue.id, args.markRead === true);
  if (ctx.json) {
    ctx.io.write(`${JSON.stringify({ ...issue, comments }, null, 2)}\n`);
    return 0;
  }
  const limit = args.comments ?? COMMENT_DEFAULT_LIMIT;
  const selection = selectRecentComments(comments, limit);
  const progress = await childProgressLine(ctx, issue);
  if (ctx.outputMode === 'agent-v1') {
    writeAgentShow(ctx, issue, selection.visible, limit, selection.hidden, progress);
    return 0;
  }
  ctx.io.write(`${[
    ...issueLines(issue),
    ...descriptionHintLines(issue),
    ...(progress === null ? [] : [progress]),
    ...decisionLines(issue),
    ...commentLines(
      selection.visible,
      limit === 'all'
        ? { totalComments: selection.total }
        : { totalComments: selection.total, previewChars: COMMENT_PREVIEW_CHARS, issueId: issue.id },
    ),
    ...(selection.hidden > 0 ? [`另有 ${selection.hidden} 条，--comments all 查看`] : []),
  ].join('\n')}\n`);
  return 0;
}
