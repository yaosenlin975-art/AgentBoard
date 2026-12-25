/**
 * CR-9：API 端点注册表（issues 域先行，其余域渐进迁移）。
 * 所有 /api/issues* 路径只在这里拼接；组件只调函数，不再自拼路径。
 * URL 与查询参数与迁移前逐字一致（id 为服务端 UUID，encodeURIComponent 前后恒等）。
 */
import { api, type IssueAttachmentListPage } from './client';
import type { Issue, IssueComment, IssueTreePage, Priority, RunSupplementReceipt, TaskEvent, TriggerPreviewRecipient } from '@agentboard/shared';
import type { AgentRunRow, RunEventsResponse, RunListResponse } from './runs';
import type { DependencyView } from '../lib/dependency';

/** 智能创建草稿端点（smartDraft 用原生 fetch + 可注入 endpoint，故导出路径常量而非函数） */
export const ISSUE_DRAFT_PATH = '/api/issues/draft';

/** 创建任务入参：服务端 createIssueSchema 的字段裁剪版，未列字段按服务端默认 */
export interface CreateIssueInput {
  workspace_id: string;
  title: string;
  description?: string;
  priority?: Priority;
  labels?: string[];
  attachment_ids?: string[];
  parent_issue_id?: string | null;
  /** 空描述逃生口（服务端 createIssueSchema.allow_empty）：描述留空时置 true 跳过服务端空面校验 */
  allow_empty?: boolean;
}

/** 评论入参：content 必填；带附件时附 workspace_id + attachment_ids（服务端投递图片用）；
 * suppress_agent_ids：收件人菜单改选 skip 的 cli，本条评论不为其派发（P1-6） */
export interface IssueCommentInput {
  content: string;
  workspace_id?: string;
  attachment_ids?: string[];
  suppress_agent_ids?: string[];
}

/** 全量拉取 workspace 的 issue（不带分页参数 = 覆盖整个 workspace） */
export function listIssues(workspaceId: string | null | undefined): Promise<Issue[]> {
  return api.get<Issue[]>(`/api/issues?workspace=${encodeURIComponent(workspaceId ?? '')}`);
}

export function getIssue(issueId: string): Promise<Issue> {
  return api.get<Issue>(`/api/issues/${issueId}`);
}

export function createIssue(body: CreateIssueInput, options?: { idempotencyKey?: string }): Promise<Issue> {
  return api.post<Issue>(
    '/api/issues',
    body,
    options?.idempotencyKey !== undefined ? { headers: { 'Idempotency-Key': options.idempotencyKey } } : undefined,
  );
}

/** 字段级 PATCH（CAS / 状态 / 排序 / 挂靠均走这里）；body 形状由服务端 patchIssueSchema 把关 */
export function patchIssue(issueId: string, body: Record<string, unknown>): Promise<Issue> {
  return api.patch<Issue>(`/api/issues/${issueId}`, body);
}

export function deleteIssue(issueId: string): Promise<void> {
  return api.del<void>(`/api/issues/${issueId}`);
}

/** WST：把卡转到另一个工作区（误建到错误工作区时的纠正动作） */
export interface WorkspaceTransferResult {
  moved: true;
  issueId: string;
  sourceWorkspaceId: string;
  targetWorkspaceId: string;
  /** 实际搬运的卡（含随行搬走的子卡） */
  issueIds: string[];
  /** 是否跨库搬运（false = 两个区共享同一个库） */
  crossDatabase: boolean;
  /** 复制到目标区的附件文件数 */
  attachmentsCopied: number;
  /** 状态名映射：源状态名 → 目标状态名 */
  statusMapping: Record<string, string>;
  /** 未搬运的关联行计数（源区执行上下文等） */
  dropped: Record<string, number>;
  /** 被丢弃的跨区依赖边 */
  droppedDependencies: Array<{ blocked_issue_id: string; blocker_issue_id: string }>;
}

export function transferIssueWorkspace(
  issueId: string,
  body: { target_workspace_id: string; status_fallback?: 'by_kind' | 'reject' },
): Promise<WorkspaceTransferResult> {
  return api.post<WorkspaceTransferResult>(`/api/issues/${issueId}/workspace-transfer`, body);
}

/** SMART-CREATE-PANEL：创建并派发时逐张触发 agent run（服务端契约见 Docs/api.md） */
export function dispatchIssue(
  issueId: string,
  body: { cli: string; prompt: string; model?: string; workspace_id?: string; fresh?: boolean },
): Promise<{ run: unknown }> {
  return api.post<{ run: unknown }>(`/api/issues/${issueId}/dispatch`, body);
}

/** 释放占用（响应体为 { ...issue, comment }，调用方自行剥离 comment） */
export function releaseIssue(issueId: string): Promise<Issue> {
  return api.post<Issue>(`/api/issues/${issueId}/release`);
}

/** 标记待验收（agent_id='user' 时服务端释放占用） */
export function markIssueDone(issueId: string, body: { agent_id: string }): Promise<Issue> {
  return api.post<Issue>(`/api/issues/${issueId}/done`, body);
}

/** 任务树分页拉取；query 为已组装好的 URLSearchParams（workspace/limit/parent_issue_id/cursor） */
export function listIssueTree(query: URLSearchParams): Promise<IssueTreePage> {
  return api.get<IssueTreePage>(`/api/issues/tree?${query.toString()}`);
}

/** PERF-4b：工作区状态计数聚合（响应类型组件私有，泛型透传） */
export function listIssueCounts<T>(workspaceIds: string[]): Promise<T> {
  return api.get<T>(`/api/issues/counts?workspace_ids=${encodeURIComponent(workspaceIds.join(','))}`);
}

/** 依赖视图；depth 传入时置于 workspace_id 之前（与既有契约顺序一致） */
export function getIssueDependencies(issueId: string, workspaceId: string, depth?: number): Promise<DependencyView> {
  const depthQuery = depth === undefined ? '' : `depth=${depth}&`;
  return api.get<DependencyView>(
    `/api/issues/${encodeURIComponent(issueId)}/dependencies?${depthQuery}workspace_id=${encodeURIComponent(workspaceId)}`,
  );
}

export function addIssueDependencies(
  issueId: string,
  body: { workspace_id: string; blocker_issue_id: string },
): Promise<DependencyView> {
  return api.post<DependencyView>(`/api/issues/${issueId}/dependencies`, body);
}

export function removeIssueDependency(issueId: string, blockerId: string, workspaceId: string): Promise<void> {
  return api.del<void>(
    `/api/issues/${issueId}/dependencies/${blockerId}?workspace_id=${encodeURIComponent(workspaceId)}`,
  );
}

export function listIssueComments(issueId: string): Promise<IssueComment[]> {
  return api.get<IssueComment[]>(`/api/issues/${issueId}/comments`);
}

export function addIssueComment(
  issueId: string,
  body: IssueCommentInput,
): Promise<{ comment: IssueComment; woke: boolean; warning?: string }> {
  return api.post<{ comment: IssueComment; woke: boolean; warning?: string }>(`/api/issues/${issueId}/comments`, body);
}

/** P1-6（卡 4b436266）：发送前 trigger preview（与写路径同一判定函数，服务端实现） */
export function previewIssueCommentTriggers(
  issueId: string,
  body: { content: string; agent_id?: string; parent_comment_id?: string },
): Promise<{ recipients: TriggerPreviewRecipient[] }> {
  return api.post<{ recipients: TriggerPreviewRecipient[] }>(`/api/issues/${issueId}/comments/trigger-preview`, body);
}

/** P1-7（卡 77a8bc15）：steer 回执列表（前端 SteerBadge 挂评论用） */
export function listIssueSupplements(issueId: string): Promise<RunSupplementReceipt[]> {
  return api.get<{ supplements: RunSupplementReceipt[] }>(`/api/issues/${issueId}/supplements`)
    .then((res) => res.supplements);
}

/** P2-10（卡 5b7e70e9）：该卡全部 run（服务端创建倒序） */
export function listIssueRuns(issueId: string): Promise<AgentRunRow[]> {
  return api.get<RunListResponse>(`/api/issues/${issueId}/runs`).then((res) => res.runs);
}

/** P2-10：单个 run 的事件（payload 为完整 TaskEvent，seq 升序） */
export function listIssueRunEvents(issueId: string, runId: string): Promise<TaskEvent[]> {
  return api.get<RunEventsResponse>(`/api/issues/${issueId}/runs/${encodeURIComponent(runId)}/events`)
    .then((res) => res.events.map((frame) => frame.payload));
}

/** P1-7：失败回执重投 */
export function retryIssueSupplement(issueId: string, supplementId: string): Promise<RunSupplementReceipt> {
  return api.post<RunSupplementReceipt>(
    `/api/issues/${issueId}/supplements/${encodeURIComponent(supplementId)}/retry`,
  );
}

/** 该卡全部 attached 附件（评论/会话关联去重、新附件在前） */
export function listIssueAttachments(issueId: string, limit: number): Promise<IssueAttachmentListPage> {
  return api.get<IssueAttachmentListPage>(`/api/issues/${issueId}/attachments?limit=${limit}`);
}

/** 派发候选附件分页（响应类型组件私有，泛型透传） */
export function listIssuePendingAttachments<T>(issueId: string, limit: number, offset: number): Promise<T> {
  return api.get<T>(
    `/api/issues/${encodeURIComponent(issueId)}/pending-attachments?limit=${limit}&offset=${offset}`,
  );
}
