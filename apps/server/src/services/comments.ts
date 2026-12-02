import type { CommentAuthor, IssueComment } from '@agentboard/shared';
import type { Db } from '../db/connection.js';
import { addComment as insertCommentRow, listCommentsByIssue } from '../db/repos/comment.js';
import { getLastSeenCommentId, getIssue, setLastSeenCommentId } from '../db/repos/issue.js';
import { NotFoundError } from '../errors.js';
import { assertFenceCurrent } from './claim.js';
import { bindAttachmentsToComment, bindCommentAttachments, undeliveredCommentIds } from '../db/repos/attachment.js';

export interface AddCommentResult {
  comment: IssueComment;
  /** RETIRE-CHAT：评论唤醒已下线，恒为 false（返回结构保留，前端 CommentThread 兼容） */
  woke: boolean;
}

/**
 * 评论单一入口（设计 §5.8）：事务内插入 issue_comment 并触碰 issue.updated_at。
 * RETIRE-CHAT：会话唤醒已随聊天服务下线，评论只落库不投递。
 *
 * 所有 DB 操作同步完成，因此可安全嵌套在外层同步事务内
 * （claim.ts 的 done/fail/release 依赖此性质保持"状态流转 + 评论"原子性）。
 */
export async function addComment(
  db: Db,
  issueId: string,
  author: CommentAuthor,
  content: string,
): Promise<AddCommentResult> {
  const { comment } = storeComment(db, issueId, author, content);
  return { comment, woke: false };
}

export function storeComment(db: Db, issueId: string, author: CommentAuthor, content: string, attachmentIds: string[] = [], fence?: number, parentCommentId?: string): { comment: IssueComment } {
  let comment: IssueComment | undefined;
  db.transaction(() => {
    const issue = getIssue(db, issueId);
    if (!issue) throw new NotFoundError('任务不存在');
    // BORROW-0.3：fence 软校验（缺席放行）；断言先于任何写入，旧 fence 409 STALE_FENCE 零写入
    assertFenceCurrent(db, issueId, fence);
    const inserted = insertCommentRow(db, { issue_id: issueId, author, content, parent_comment_id: parentCommentId });
    if (attachmentIds.length > 0) bindAttachmentsToComment(db, issue.workspace_id, inserted.id, attachmentIds, Date.now());
    comment = bindCommentAttachments(db, issueId, inserted);
    db.prepare('UPDATE issue SET updated_at = ? WHERE id = ?').run(Date.now(), issueId);
  }).immediate();

  return { comment: comment! };
}

export interface ConsumeCommentsResult {
  comments: IssueComment[];
  /** 当前可交付的新评论 id（遇到未验证图片时停在其前面；不含占用者自身评论，见 consumeComments） */
  new_comment_ids: string[];
}

/**
 * 留言消费（kb 占用场景的恰好一次标注，§5.8）：事务内读取评论并推进游标。
 * 含图片评论在图片交付能力验证前阻断游标前进，避免只传递文字后误标已读。
 * COMMENT-UNREAD（839cf942）：占用者自身（`agent:<claimed_by>`）写的评论不进待读集合；
 * 游标推进与图片阻断扫描不变（未占用时不过滤，行为与过滤前一致）。
 */
export function consumeComments(db: Db, issueId: string): ConsumeCommentsResult {
  let comments: IssueComment[] = [];
  let newCommentIds: string[] = [];
  db.transaction(() => {
    const issue = getIssue(db, issueId);
    if (!issue) throw new NotFoundError('任务不存在');
    comments = listCommentsByIssue(db, issueId);
    const cursor = getLastSeenCommentId(db, issueId);
    const cursorIndex = cursor === null ? -1 : comments.findIndex((c) => c.id === cursor);
    const unread =
      cursor === null || cursorIndex === -1
        ? comments.map((c) => c.id)
        : comments.slice(cursorIndex + 1).map((c) => c.id);
    // COMMENT-UNREAD：自身作者评论不进待读集合；阻断扫描与游标仍按 unread 全集计算
    const selfAuthor = issue.claimed_by === null ? null : `agent:${issue.claimed_by}`;
    const authorOf = new Map(comments.map((c) => [c.id, c.author] as const));
    const notSelf = (ids: string[]): string[] =>
      selfAuthor === null ? ids : ids.filter((id) => authorOf.get(id) !== selfAuthor);
    // CR2-4：未交付图片评论一次查全（原逐条 EXISTS 是 N+1）
    const pendingImages = undeliveredCommentIds(db, issueId);
    const firstPendingImage = comments.findIndex(
      (comment) => unread.includes(comment.id) && pendingImages.has(comment.id),
    );
    if (firstPendingImage >= 0) {
      const imageId = comments[firstPendingImage]!.id;
      const beforeImage = unread.indexOf(imageId);
      newCommentIds = notSelf(unread.slice(0, beforeImage));
      setLastSeenCommentId(db, issueId, firstPendingImage > 0 ? comments[firstPendingImage - 1]!.id : null);
    } else {
      newCommentIds = notSelf(unread);
      setLastSeenCommentId(db, issueId, unread.length > 0 ? unread[unread.length - 1]! : cursor);
    }
  })();
  return { comments, new_comment_ids: newCommentIds };
}
