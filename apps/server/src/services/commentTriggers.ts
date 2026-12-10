/**
 * P1-5（卡 ae77b31b）评论 @mention 触发路由——替换已下线的「占用者唤醒」。
 *
 * 参考 multica（refs/multica）语义做单机简化：
 * - 解析层 util/mention.go:50 ParseMentions → 纯文本 @cli 等价（本仓评论无 mention:// 结构链接）；
 * - 路由层 handler/comment.go:2738 computeCommentAgentTriggers → 显式 @cli 优先，隐式回落
 *   assignee（本仓无 assignee 列，取 issue.claimed_by）/ thread-parent / conversation；
 * - 合并层 comment.go:2182 resolveCommentTriggerEnqueue → taskQueue.coalesce（活跃 run 即合并）。
 *
 * 契约决策：author !== 'user' 的评论（agent/system）一律不触发，含显式 @cli——agent 输出文本
 * 里的 @cli 是引述不是指令（防自激振荡；multica 的 agent 显式 mention 回路依赖 squads，本期后置）。
 */
import type { CommentTriggerRoute, IssueComment } from '@agentboard/shared';
import type { Db } from '../db/connection.js';
import { getIssue } from '../db/repos/issue.js';
import { getWorkspace } from '../db/repos/workspace.js';
import type { TaskQueue } from './taskQueue.js';

/** 可派发 run 的执行器 id（与 dispatchSchema.cli 枚举同源；新增 cli 时两处同步） */
const RUNNABLE_CLIS: ReadonlySet<string> = new Set(['dsh', 'codex', 'opencode', 'codebuddy', 'pi']);

/** multica isNoteComment（comment.go:2020）：首 token 等于 /note（大小写不敏感）→ 纯记录不触发 */
export function isNoteComment(content: string): boolean {
  const firstToken = content.trimStart().split(/\s/, 1)[0] ?? '';
  return firstToken.toLowerCase() === '/note';
}

/**
 * 显式 @cli mention（ParseMentions 的纯文本等价）：@开头词命中可执行 cli，去重保序。
 * 要求 @ 前是行首或非词字符：user@codebuddy 这类邮件形态不触发。
 */
export function parseMentionedClis(content: string): string[] {
  const seen = new Set<string>();
  for (const match of content.matchAll(/(^|[^\w@])@([A-Za-z][A-Za-z0-9_-]*)/g)) {
    const cli = match[2]!.toLowerCase();
    if (RUNNABLE_CLIS.has(cli)) seen.add(cli);
  }
  return [...seen];
}

/** author `agent:<cli>` → 可执行 cli；其余（user/system/非可执行 agent id）→ null */
function agentCliOf(author: string): string | null {
  if (!author.startsWith('agent:')) return null;
  const cli = author.slice('agent:'.length).toLowerCase();
  return RUNNABLE_CLIS.has(cli) ? cli : null;
}

/**
 * 路由判定（纯计算，不落库不派发）：返回命中的 cli 列表（去重保序）。
 * 判定顺序对齐 multica computeCommentAgentTriggers：
 * 1) /note → 不触发；2) 显式 @cli 优先（MUL-5411）；3) agent/system 作者 → 不触发（防自激）；
 * 4) 回复 agent 评论 → 父作者；5) 回复成员根 → 线程内 agent 参与者（conversation 回落），
 *    纯人对人回复不启动 assignee（comment.go:2839）；6) 顶层 → assignee（claimed_by）回落。
 */
export function computeCommentTriggers(rdb: Db, input: { issueId: string; author: string; content: string; parentCommentId?: string }): string[] {
  if (input.author !== 'user') return [];
  if (isNoteComment(input.content)) return [];
  const explicit = parseMentionedClis(input.content);
  if (explicit.length > 0) return explicit;

  if (input.parentCommentId !== undefined) {
    const parent = rdb.prepare('SELECT author, id, thread_root_comment_id FROM issue_comment WHERE id = ? AND issue_id = ?')
      .get(input.parentCommentId, input.issueId) as { author: string; id: string; thread_root_comment_id: string | null } | undefined;
    if (!parent) return [];
    const parentCli = agentCliOf(parent.author);
    if (parentCli) return [parentCli];
    const rootId = parent.thread_root_comment_id ?? parent.id;
    const rows = rdb.prepare(
      `SELECT DISTINCT author FROM issue_comment WHERE issue_id = ? AND (thread_root_comment_id = ? OR id = ?) AND author LIKE 'agent:%'`,
    ).all(input.issueId, rootId, rootId) as Array<{ author: string }>;
    return [...new Set(rows.map((row) => agentCliOf(row.author)).filter((cli): cli is string => cli !== null))];
  }

  const issue = getIssue(rdb, input.issueId);
  const assigneeCli = issue != null && issue.claimed_by !== null ? agentCliOf(`agent:${issue.claimed_by}`) : null;
  return assigneeCli === null ? [] : [assigneeCli];
}

/** 活跃 run 查询（preview 与写路径共用，防 MUL-3375 式漂移）：最新一条 queued/dispatched/running */
export function activeRunForCli(rdb: Db, issueId: string, cli: string): { id: string; status: string } | undefined {
  return rdb.prepare(
    `SELECT id, status FROM agent_run WHERE issue_id = ? AND cli = ? AND status IN ('queued','dispatched','running') ORDER BY created_at DESC, id DESC LIMIT 1`,
  ).get(issueId, cli) as { id: string; status: string } | undefined;
}

/**
 * 触发→入队（评论创建路径调用，须在评论落库后）：命中 cli 有活跃 run 则合并追评，否则新建 run。
 * 工作区未绑定本地路径时跳过触发（评论照常落库）——与手动派发的 WORKSPACE_PATH_MISSING 不同，
 * 评论是主操作，不应因执行器前置条件失败。
 * options.suppressClis：web 收件人菜单改选 skip 的 cli，本条评论不为其派发（P1-6 卡 4b436266）。
 */
export function routeCommentTriggers(rdb: Db, db: Db, taskQueue: TaskQueue, issueId: string, comment: IssueComment, options?: { suppressClis?: ReadonlySet<string> }): CommentTriggerRoute[] {
  const clis = computeCommentTriggers(rdb, { issueId, author: comment.author, content: comment.content, parentCommentId: comment.parent_comment_id ?? undefined })
    .filter((cli) => !options?.suppressClis?.has(cli));
  if (clis.length === 0) return [];
  const issue = getIssue(rdb, issueId);
  if (!issue) return [];
  const cwd = getWorkspace(db, issue.workspace_id)?.path ?? '';
  if (cwd === '') return [];
  const routes: CommentTriggerRoute[] = [];
  for (const cli of clis) {
    const active = activeRunForCli(rdb, issueId, cli);
    if (active) {
      if (active.status === 'queued') {
        taskQueue.coalesce(rdb, active.id, comment.id, comment.content);
      } else {
        // P1-7（卡 77a8bc15）：dispatched/running → steer 投递（适配器不支持时降级 after_run 排队）；
        // coalesce 仍记账追评 id（P1-5 契约不变），running 时不改 prompt
        taskQueue.coalesce(rdb, active.id, comment.id, comment.content);
        taskQueue.supplement(rdb, active.id, comment.id, comment.content);
      }
      routes.push({ cli, run_id: active.id, coalesced: true });
    } else {
      const run = taskQueue.dispatch(rdb, { issueId, cli, prompt: comment.content, cwd });
      rdb.prepare('UPDATE agent_run SET trigger_comment_id = ? WHERE id = ?').run(comment.id, run.id);
      routes.push({ cli, run_id: run.id, coalesced: false });
    }
  }
  return routes;
}
