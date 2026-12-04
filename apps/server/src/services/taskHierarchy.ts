import type { Issue, IssueTreePage } from '@agentboard/shared';
import type { Db } from '../db/connection.js';
import {
  createIssue,
  decisionLockedError,
  findOpenDecisionId,
  getIssue,
  listIssueTreePage,
  updateIssue,
  type CreateIssueInput,
  type IssuePatch,
} from '../db/repos/issue.js';
import { addComment } from '../db/repos/comment.js';
import { bindAttachmentsToComment } from '../db/repos/attachment.js';
import { ApiError, NotFoundError, ValidationError } from '../errors.js';
import { requireWorkspaceStatus, workspaceStatusKind } from './workspaceStatus.js';
import { requireSystemInWorkspace } from '../db/repos/system.js';

/** 新建任务附图：staged 附件在创建事务内绑定到该任务的「附件评论」，失败整体回滚 */
export interface CreateIssueWithAttachmentsInput extends CreateIssueInput {
  attachment_ids?: string[];
  /** agent 路径标记：CLI/MCP 建「子任务挂在终态父卡下」时由服务端把父卡拉回待规划 */
  agent_id?: string;
}

/** agent 给终态父卡（待验收/已关闭/已废弃）挂子任务 → 父卡自动回到待规划 */
const PARENT_REOPEN_KINDS = ['review', 'done', 'deprecated'] as const;

export function createIssueInHierarchy(db: Db, input: CreateIssueWithAttachmentsInput): Issue {
  const { attachment_ids: attachmentIds, agent_id: agentId, ...issueInput } = input;
  return db
    .transaction(() => {
      if (issueInput.parent_issue_id) {
        const parent = requireParentInWorkspace(db, issueInput.parent_issue_id, issueInput.workspace_id);
        const kind = workspaceStatusKind(db, parent.workspace_id, parent.status);
        if (agentId !== undefined && (PARENT_REOPEN_KINDS as readonly string[]).includes(kind ?? '')) {
          updateIssueInHierarchy(db, parent.id, { status: '待规划' });
        }
      }
      // HOME-SYS：归类目标必须是本区系统（跨区 409 / 不存在 404）；null 不校验
      if (issueInput.system_id) requireSystemInWorkspace(db, issueInput.workspace_id, issueInput.system_id);
      const issue = createIssue(db, issueInput);
      if (attachmentIds !== undefined && attachmentIds.length > 0) {
        // 复用评论附件通道：附件只属于该 workspace/该任务，成功后 status=attached，可经 /api/issues/:id/attachments/:aid 私有下载
        const comment = addComment(db, { issue_id: issue.id, author: 'user', content: '' });
        bindAttachmentsToComment(db, issue.workspace_id, comment.id, attachmentIds, Date.now());
        return getIssue(db, issue.id)!;
      }
      return issue;
    })
    .immediate();
}

export function updateIssueInHierarchy(
  db: Db,
  issueId: string,
  patch: IssuePatch,
  guard?: { workspaceId: string; expectedUpdatedAt: number },
): Issue {
  return db
    .transaction(() => {
      const current = getIssue(db, issueId, guard?.workspaceId);
      if (!current) throw new NotFoundError('任务不存在');
      if (guard && current.updated_at !== guard.expectedUpdatedAt) {
        throw new ApiError(409, 'TASK_REVISION_CONFLICT', '任务已更新，请重新读取', {
          current_updated_at: current.updated_at,
        });
      }
      if (patch.parent_issue_id !== undefined && patch.parent_issue_id !== null) {
        requireParentInWorkspace(db, patch.parent_issue_id, current.workspace_id);
        if (patch.parent_issue_id === issueId || isIssueDescendant(db, issueId, patch.parent_issue_id)) {
          throw new ValidationError('父任务不能是自身或其后代');
        }
      }
      // HOME-SYS：归类目标必须是本区系统（跨区 409 / 不存在 404）；null=取消归类不校验
      if (patch.system_id !== undefined && patch.system_id !== null) {
        requireSystemInWorkspace(db, current.workspace_id, patch.system_id);
      }
      // DEC-2：open 决策 = 锁，统一门禁在此（claim 之外的 PATCH/拖拽/状态流转都必经这里）。
      // 只锁 status；标题/描述/标签/截止/排序等非状态字段照常放行。grace 不是锁。
      if (patch.status !== undefined) {
        const lockedDecisionId = findOpenDecisionId(db, issueId);
        if (lockedDecisionId) throw decisionLockedError(db, issueId, lockedDecisionId, '修改状态');
      }
      // STATUS-1：status 已无 DDL CHECK，写入前必须命中本工作区状态字典（非法值 → 400 且列出可用状态）
      if (patch.status !== undefined) requireWorkspaceStatus(db, current.workspace_id, patch.status);
      return updateIssue(db, issueId, patch, guard);
    })
    .immediate();
}

export function getIssueTreeChildren(
  db: Db,
  input: {
    workspace_id: string;
    parent_issue_id: string | null;
    limit: number;
    /** CLI-LIST-GUARD：任意工作区状态名 */
    status?: string;
    cursor?: string;
  },
): IssueTreePage {
  return listIssueTreePage(db, input);
}

function requireParentInWorkspace(db: Db, parentId: string, workspaceId: string): Issue {
  const parent = getIssue(db, parentId);
  if (!parent) throw new NotFoundError('父任务不存在');
  if (parent.workspace_id !== workspaceId) throw new ValidationError('父任务必须属于同一工作空间');
  return parent;
}

/**
 * 候选是否是 issue 的子孙（同一条递归 CTE，父链/依赖环两处共用）。
 * DEP-GUARD：`dependency.ts` 也用它判「子卡依赖祖卡」的流程死锁。
 */
export function isIssueDescendant(db: Db, issueId: string, candidateId: string): boolean {
  const row = db
    .prepare(
      `WITH RECURSIVE descendants(id) AS (
      SELECT id FROM issue WHERE parent_issue_id=?
      UNION
      SELECT child.id FROM issue child JOIN descendants parent ON child.parent_issue_id=parent.id
    )
    SELECT EXISTS(SELECT 1 FROM descendants WHERE id=?) AS found`,
    )
    .get(issueId, candidateId) as { found: number };
  return row.found !== 0;
}
