import { createHash } from 'node:crypto';
import { type Issue, type IssueComment, type IssueTreePage, type KnowledgeHint, type PageResult, type TaskPreview, type Workspace } from '@agentboard/shared';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod/v4';
import type { McpConfig } from '../config.js';
import { McpError, requireAgentId } from '../config.js';
import { AgentBoardApiClient } from '../apiClient.js';
import { startClaimHeartbeat, stopClaimHeartbeat } from '../claimHeartbeats.js';
import { registerBoardTool } from './register.js';
import { resolveTaskContext, resolveWorkspaceContext } from './context.js';
import {
  compactTask,
  dueDateField,
  dueTimeField,
  fenceField,
  pageFields,
  priorityField,
  requestIdField,
  taskIdField,
  taskStatusField,
  workspaceField,
} from './schemaText.js';

const prioritySchema = priorityField;
/**
 * C6：status 不做客户端枚举。工作区状态字典是动态的——`add_status` 能建自定义状态，
 * 服务端 `requireWorkspaceStatus`（`apps/server/src/services/workspaceStatus.ts:49-59`）
 * 会按本工作区已定义的状态校验，并在报错里列出合法值。MCP 层写死
 * `待规划/进行中/待验收/已关闭` 会拦掉「已废弃」与一切自定义状态。
 */
const statusSchema = taskStatusField;

/** 收尾固定提交的看板产物；与 server 的 WORKSPACE_SNAPSHOT_COMMIT_PATHS 同口径 */
const WORKSPACE_SNAPSHOT_COMMIT_PATHS = [
  '.agentboard/snapshot',
  '.agentboard/.gitignore',
  '.agentboard/README.md',
];

type DependencyRef = { issue_id: string; title: string; status: string; resolved: boolean };
type DependencyView = { blockers: DependencyRef[]; blocked: DependencyRef[] };
type GitCommitInfo = { status: string; reason: string | null; note: string | null; pending: string[] };
type CompletionResult = Issue & {
  comment: IssueComment | null;
  knowledge_hint: KnowledgeHint | null;
  git_commit?: GitCommitInfo | null;
};

/**
 * PERF-4d（用户拍板选项 A）：列表类出参不再包含正文，正文由 `get_task` 提供。
 * 这里请求服务端的 `fields=` 白名单与 CLI 同序（对齐 `rowToIssue` 键序），只是不含 `description`。
 */
const LIST_TASK_FIELDS = [
  'id', 'workspace_id', 'title', 'priority', 'labels', 'status', 'sort_order',
  'claimed_by', 'claimed_at', 'session_id', 'parent_issue_id', 'due_date', 'due_time',
  'comment_count', 'dependency_violation', 'decision_locked', 'open_decision_id',
  'decision_grace_until', 'decision_waiting_seconds',
  'blocked_by_count', 'blocked_by_open_count', 'resolved',
  'created_at', 'updated_at', 'children_total', 'children_closed',
].join(',');

/**
 * FETCHC-2：「未完成」kind 集合，与服务端 `STATUS_KINDS`（`apps/server/src/services/workspaceStatus.ts:31`）同值。
 * 缺省过滤即这个集合 + `unclaimed=1`，把「已关闭 / 已废弃」挡在首页之外。
 */
const UNFINISHED_KINDS = ['open', 'started', 'review', 'blocked'] as const;

/** 旧服务端不认 `fields`（400）或路由缺失（404）命中一次后，进程内不再尝试 */
let listFieldsUnsupported = false;

/** 单测复位回落标志 */
export function resetListFieldsFallback(): void {
  listFieldsUnsupported = false;
}

/** 列表出参统一剔除正文与其窗口标记（回落旧服务端时服务端仍会带正文） */
function omitTaskDescription<T extends object>(task: T): Record<string, unknown> {
  const copy = { ...(task as Record<string, unknown>) };
  delete copy.description;
  delete copy.description_truncated;
  delete copy.next_description_offset_chars;
  return copy;
}

/** 平铺列表：默认带 `fields=`；服务端不认时静默回落（回落结果同样会在调用处剔除正文） */
async function getTaskListPage<T>(api: AgentBoardApiClient, query: Record<string, string | number | undefined>): Promise<T> {
  if (listFieldsUnsupported) return api.get<T>('/issues', query);
  try {
    return await api.get<T>('/issues', { ...query, fields: LIST_TASK_FIELDS });
  } catch (error) {
    if (!(error instanceof McpError) || (error.code !== 'VALIDATION_ERROR' && error.code !== 'TASK_NOT_FOUND')) throw error;
    listFieldsUnsupported = true;
    return api.get<T>('/issues', query);
  }
}

/**
 * FETCHC-2：`list_tasks` 的状态收敛过滤。
 *
 * 优先级：`all_status` → 无过滤（改前行为）；显式 `status` → 只按 status（不叠加 kind/unclaimed，
 * 否则 `status=进行中` 会被 `unclaimed=1` 收窄成「进行中且无主」）；其余 → 缺省未完成 + 无主，
 * 除非调用方显式关掉（`unfinished:false` / `unclaimed:false`）或给了自己的 `kinds`。
 */
function listTaskScopeFilters(input: {
  status?: string;
  kinds?: readonly string[];
  unclaimed?: boolean;
  unfinished?: boolean;
  all_status?: boolean;
}): Record<string, string | undefined> {
  if (input.all_status === true || input.status !== undefined) return {};
  const filters: Record<string, string | undefined> = {};
  const kinds = input.kinds ?? (input.unfinished === false ? undefined : UNFINISHED_KINDS);
  if (kinds !== undefined && kinds.length > 0) filters.kinds = kinds.join(',');
  if (input.unclaimed ?? (input.unfinished !== false)) filters.unclaimed = '1';
  return filters;
}

/** CARD-FACE：与服务端同口径的空描述判定（MCP 只做提前提示，服务端仍是唯一权威）。 */
function isBlankDescription(text: string | undefined): boolean {
  if (text === undefined) return true;
  const stripped = text
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/^\s*(目标|范围|验收|验收标准|边界)\s*[:：]?\s*$/gm, '')
    .replace(/^\s*[-*+]\s*$/gm, '')
    .trim();
  return stripped === '';
}

function derivedRequestId(base: string, purpose: string): string {
  const hex = createHash('sha256').update(`${base}:${purpose}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function compactComments(page: PageResult<{ id: string; author: string; ts: number; snippet: string; has_more: boolean; attachments?: IssueComment['attachments'] }>) {
  return {
    items: page.items.map(item => ({
      id: item.id,
      author: item.author,
      ts: item.ts,
      snippet: item.snippet,
      has_more: item.has_more,
      ...(item.attachments ? { attachments: item.attachments } : {}),
    })),
    next_offset: page.next_offset,
  };
}

async function claimForWork(api: AgentBoardApiClient, config: McpConfig, workspaceId: string, taskId: string, requestId: string) {
  const agentId = requireAgentId(config);
  return api.mutate<Issue & { claim_fence: number }>('POST', `/issues/${encodeURIComponent(taskId)}/claim`, {
    workspace_id: workspaceId, agent_id: agentId, knowledge_enabled: false,
  }, requestId, 'TASK_CLAIMED');
}

async function completeForFinish(
  api: AgentBoardApiClient,
  config: McpConfig,
  workspaceId: string,
  taskId: string,
  input: {
    notes: string; scope?: string[]; changelog_id?: string; skip_changelog?: boolean;
    board_only?: boolean; request_id: string; fence?: number;
  },
) {
  if (input.board_only === true && (input.scope?.length ?? 0) > 0) {
    throw new McpError('BOARD_ONLY_SCOPE_CONFLICT', 'board_only 与 scope 不能同时使用。');
  }
  const agentId = requireAgentId(config);
  const scopePaths = input.board_only === true || input.scope === undefined || input.scope.length === 0
    ? [...WORKSPACE_SNAPSHOT_COMMIT_PATHS]
    : input.scope;
  return api.mutate<CompletionResult>('POST', `/issues/${encodeURIComponent(taskId)}/done`, {
    workspace_id: workspaceId,
    agent_id: agentId,
    notes: input.notes,
    scope_paths: scopePaths,
    ...(input.board_only === true ? { board_only: true } : {}),
    client: 'mcp',
    changelog_ack: input.skip_changelog === true,
    ...(input.changelog_id === undefined ? {} : { changelog_id: input.changelog_id }),
  }, input.request_id, undefined, undefined, input.fence);
}

export function registerTaskTools(server: McpServer, config: McpConfig, api: AgentBoardApiClient): void {
  // ponytail: SDK schemas validate inputs; this wrapper keeps every tool's result and error shape identical.
  // CR2-8：注册样板收敛到 registerBoardTool；写工具回执裁剪由 spec.mutation 统一承担
  const register = <Schema extends z.ZodTypeAny>(
    name: string,
    description: string,
    inputSchema: Schema,
    run: (input: z.infer<Schema>) => Promise<unknown>,
    readOnly = true,
    options: { agentHidden?: boolean } = {},
  ) =>
    registerBoardTool(server, {
      name,
      description,
      inputSchema,
      readOnly,
      ...options,
      ...(readOnly ? {} : { mutation: true }),
    }, run, config.agentId);

  register('list_workspaces', 'List workspaces; include_archived adds archived rows. Paths omitted.', z.object({
    ...pageFields,
    include_archived: z.boolean().optional()
      .describe('Archived rows.'),
  }).strict(), async ({ limit, offset, include_archived }) => {
    const page = await api.get<PageResult<Workspace>>('/workspaces', {
      limit,
      offset,
      ...(include_archived === true ? { include_archived: 'true' } : {}),
    });
    return {
      items: page.items.map(({ id, name, archived_at }) => include_archived === true
        ? { id, name, archived_at: archived_at ?? null }
        : { id, name }),
      next_offset: page.next_offset,
    };
  });

  register('list_tasks', 'List compact task rows or one tree level; descriptions omitted. Default: unfinished unclaimed.', z.object({
    ...workspaceField,
    status: statusSchema.optional(),
    kinds: z.array(z.enum(['open', 'started', 'review', 'done', 'deprecated', 'blocked'])).min(1).optional()
      .describe('Status kinds.'),
    unclaimed: z.boolean().optional()
      .describe('Unowned rows.'),
    unfinished: z.boolean().optional()
      .describe('Unfinished only.'),
    all_status: z.boolean().default(false)
      .describe('All statuses.'),
    tree: z.boolean().default(false)
      .describe('Tree pagination.'),
    parent_issue_id: z.string().trim().min(1).nullable().optional()
      .describe('Tree mode'),
    cursor: z.string().min(1).max(4096).optional()
      .describe('Tree cursor.'),
    ...pageFields,
  }).strict()
    .refine((input) => input.tree || (input.parent_issue_id === undefined && input.cursor === undefined), {
      message: 'parent_issue_id and cursor require tree mode.',
    })
    .refine((input) => !input.tree || input.offset === 0, { message: 'Tree mode uses cursor pagination, not offset.' })
    .refine((input) => !input.tree || (input.kinds === undefined && input.unclaimed === undefined
      && input.unfinished === undefined && input.all_status !== true), {
      message: 'kinds/unclaimed/unfinished/all_status apply to the flat list only; drop them in tree mode.',
    }),
  async ({ workspace_id, status, kinds, unclaimed, unfinished, all_status, tree, parent_issue_id, cursor, limit, offset }) => {
    const { workspaceId } = resolveWorkspaceContext(config, workspace_id);
    if (tree) {
      const page = await api.get<IssueTreePage>('/issues/tree', {
        workspace: workspaceId,
        status,
        parent_issue_id: parent_issue_id ?? undefined,
        limit,
        cursor,
      });
      return {
        ...page,
        items: page.items.map(item => ({
          ...compactTask(omitTaskDescription(item)),
          child_count: item.child_count,
          descendant_count: item.descendant_count,
          descendants_closed_count: item.descendants_closed_count,
        })),
        ancestors: page.ancestors.map(item => compactTask(omitTaskDescription(item))),
        workspace_id: workspaceId,
      };
    }
    const page = await getTaskListPage<PageResult<TaskPreview>>(api, {
      workspace: workspaceId,
      status,
      ...listTaskScopeFilters({ status, kinds, unclaimed, unfinished, all_status }),
      limit,
      offset,
    });
    return { ...page, items: page.items.map(item => compactTask(omitTaskDescription(item))), workspace_id: workspaceId };
  });

  register('get_task', 'Read one task with a bounded description window.', z.object({
    ...workspaceField,
    ...taskIdField,
    description_offset_chars: z.number().int().min(0).default(0)
      .describe('Desc offset.'),
    description_max_chars: z.number().int().min(1).max(40000).default(12000)
      .describe('Max desc chars.'),
  }).strict(), async ({ workspace_id, task_id, description_offset_chars, description_max_chars }) => {
    const { workspaceId, taskId } = await resolveTaskContext(config, api, workspace_id, task_id);
    return api.get<TaskPreview>(`/issues/${encodeURIComponent(taskId)}`, {
      workspace_id: workspaceId,
      description_offset_chars,
      description_max_chars,
    });
  });

  register('get_task_comments', 'List task comments without advancing the unread cursor.', z.object({
    ...workspaceField,
    ...taskIdField,
    ...pageFields,
  }).strict(), async ({ workspace_id, task_id, limit, offset }) => {
    const { workspaceId, taskId } = await resolveTaskContext(config, api, workspace_id, task_id);
    const page = await api.get<PageResult<{ id: string; author: string; ts: number; snippet: string; has_more: boolean; attachments?: IssueComment['attachments'] }>>(
      `/issues/${encodeURIComponent(taskId)}/comments`, { workspace_id: workspaceId, limit, offset },
    );
    return { ...compactComments(page), workspace_id: workspaceId };
  });

  register('get_task_comment', 'Read a comment body window without changing read state.', z.object({
    ...workspaceField,
    ...taskIdField,
    comment_id: z.string().trim().min(1).describe('Comment UUID.'),
    content_offset_chars: z.number().int().min(0).default(0)
      .describe('Comment body.'),
    content_max_chars: z.number().int().min(1).max(40000).default(12000)
      .describe('Max comment chars.'),
  }).strict(), async ({ workspace_id, task_id, comment_id, content_offset_chars, content_max_chars }) => {
    const { workspaceId, taskId } = await resolveTaskContext(config, api, workspace_id, task_id);
    const comment = await api.get<IssueComment & { truncated: boolean; next_content_offset_chars: number | null }>(
      `/issues/${encodeURIComponent(taskId)}/comments/${encodeURIComponent(comment_id)}`,
      { workspace_id: workspaceId, content_offset_chars, content_max_chars },
    );
    return {
      id: comment.id,
      issue_id: comment.issue_id,
      author: comment.author,
      ts: comment.ts,
      content: comment.content,
      ...(comment.attachments ? { attachments: comment.attachments } : {}),
      truncated: comment.truncated,
      next_content_offset_chars: comment.next_content_offset_chars,
    };
  });

  register('create_task', 'Create a task in one effective workspace.', z.object({
    ...workspaceField,
    title: z.string().trim().min(1).describe('Task title.'),
    description: z.string().optional()
      .describe('Task body.'),
    allow_empty: z.boolean().optional()
      .describe('Skip blank check.'),
    priority: prioritySchema.default('中'),
    labels: z.array(z.string()).default([])
      .describe('≤4 labels.'),
    parent_issue_id: z.string().trim().min(1).nullable().optional()
      .describe('Parent task.'),
    due_date: dueDateField,
    due_time: dueTimeField,
    ...requestIdField,
  }).strict(), async ({ workspace_id, title, description, allow_empty, priority, labels, parent_issue_id, due_date, due_time, request_id }) => {
    const { workspaceId, agentId } = resolveWorkspaceContext(config, workspace_id);
    if (allow_empty !== true && isBlankDescription(description)) {
      throw new Error('描述不能为空：请写清正文与验收标准（最小模板：目标 / 范围 / 验收 / 边界）；批量建卡或纯父卡可传 allow_empty=true 跳过空面校验');
    }
    const issue = await api.mutate<Issue>('POST', '/issues', {
      workspace_id: workspaceId, agent_id: agentId, title, description, priority, labels, parent_issue_id,
      ...(due_date !== undefined ? { due_date } : {}),
      ...(due_time !== undefined ? { due_time } : {}),
      ...(allow_empty === true ? { allow_empty: true } : {}),
    }, request_id);
    return issue;
  }, false);

  register('update_task', 'Update task fields; expected_updated_at is the CAS guard.', z.object({
    ...workspaceField,
    ...taskIdField,
    expected_updated_at: z.number().int().nonnegative()
      .describe('CAS timestamp.'),
    // BORROW-0.3：占用代次软校验（缺席放行；旧 fence → 409 STALE_FENCE）
    fence: z.number().int().min(0).optional()
      .describe('Claim fence.'),
    title: z.string().trim().min(1).optional().describe('New task title'),
    description: z.string().optional().describe('Task body.'),
    priority: prioritySchema.optional(),
    labels: z.array(z.string()).optional().describe('New labels.'),
    sort_order: z.number().int().optional().describe('Order key.'),
    parent_issue_id: z.string().trim().min(1).nullable().optional()
      .describe('Move under parent.'),
    due_date: dueDateField,
    due_time: dueTimeField,
    ...requestIdField,
  }).strict().refine((input) => ['title', 'description', 'priority', 'labels', 'sort_order', 'parent_issue_id', 'due_date', 'due_time'].some((key) => input[key as keyof typeof input] !== undefined), {
    message: 'At least one task field must be provided.',
  }), async ({ workspace_id, task_id, expected_updated_at, request_id, fence, ...patch }) => {
    const { workspaceId, taskId, agentId } = await resolveTaskContext(config, api, workspace_id, task_id);
    return api.mutate<Issue>('PATCH', `/issues/${encodeURIComponent(taskId)}`, {
      workspace_id: workspaceId, agent_id: agentId, expected_updated_at, ...patch,
    }, request_id, undefined, undefined, fence);
  }, false);

  register('claim_task', 'Atomically claim an eligible task.', z.object({
    ...workspaceField,
    ...taskIdField,
    ...requestIdField,
  }).strict(), async ({ workspace_id, task_id, request_id }) => {
    const { workspaceId, taskId, agentId } = await resolveTaskContext(config, api, workspace_id, task_id);
    const claimed = await api.mutate<Issue & { claim_fence: number }>('POST', `/issues/${encodeURIComponent(taskId)}/claim`, {
      workspace_id: workspaceId, agent_id: agentId, knowledge_enabled: false,
    }, request_id, 'TASK_CLAIMED');
    startClaimHeartbeat(api, agentId, taskId, workspaceId);
    return claimed;
  }, false);

  register('start_task', 'Atomically claim and return task, description, blockers, recent comments.', z.object({
    ...workspaceField,
    ...taskIdField,
    comments: z.number().int().min(0).max(20).default(5)
      .describe('Recent comments.'),
    ...requestIdField,
  }).strict(), async ({ workspace_id, task_id, comments, request_id }) => {
    const { workspaceId, taskId, agentId } = await resolveTaskContext(config, api, workspace_id, task_id);
    const claimed = await claimForWork(api, config, workspaceId, taskId, request_id);
    startClaimHeartbeat(api, agentId, taskId, workspaceId);
    // A post-claim read failure leaves the task claimed; return the error instead of fabricating a package.
    const task = await api.get<TaskPreview>(`/issues/${encodeURIComponent(taskId)}`, {
      workspace_id: workspaceId,
      description_offset_chars: 0,
      description_max_chars: 12000,
    });
    const deps = await api.get<DependencyView>(`/issues/${encodeURIComponent(taskId)}/dependencies`, { workspace_id: workspaceId });
    const recent = comments === 0
      ? { items: [], next_offset: null }
      : compactComments(await api.get<PageResult<{ id: string; author: string; ts: number; snippet: string; has_more: boolean }>>(
        `/issues/${encodeURIComponent(taskId)}/comments`,
        { workspace_id: workspaceId, limit: comments, offset: Math.max(0, Number(task.comment_count ?? 0) - comments) },
      ));
    return {
      issue: compactTask(task),
      description: task.description,
      description_truncated: task.description_truncated,
      next_description_offset_chars: task.next_description_offset_chars,
      blockers: deps.blockers,
      blocked: deps.blocked,
      claim_fence: claimed.claim_fence,
      comments: recent.items,
      comments_next_offset: recent.next_offset,
    };
  }, false);

  register('release_task', 'Release a task owned by the configured agent.', z.object({
    ...workspaceField,
    ...taskIdField,
    ...requestIdField,
    ...fenceField,
  }).strict(), async ({ workspace_id, task_id, request_id, fence }) => {
    const { workspaceId, taskId, agentId } = await resolveTaskContext(config, api, workspace_id, task_id);
    const released = await api.mutate<Issue & { comment: IssueComment | null }>('POST', `/issues/${encodeURIComponent(taskId)}/release`, {
      workspace_id: workspaceId, agent_id: agentId,
    }, request_id, undefined, undefined, fence);
    stopClaimHeartbeat(taskId);
    return released;
  }, false);

  register('add_task_comment', 'Add a task comment under the agent audit label.', z.object({
    ...workspaceField,
    ...taskIdField,
    content: z.string().min(1).describe('Comment body.'),
    ...requestIdField,
    fence: z.number().int().min(0).optional()
      .describe('Claim fence.'),
  }).strict(), async ({ workspace_id, task_id, content, request_id, fence }) => {
    const { workspaceId, taskId, agentId } = await resolveTaskContext(config, api, workspace_id, task_id);
    return api.mutate<{ comment: IssueComment; woke: boolean }>('POST', `/issues/${encodeURIComponent(taskId)}/comments`, {
      workspace_id: workspaceId, content, agent_id: agentId,
    }, request_id, undefined, undefined, fence);
  }, false);

  register('complete_task', 'Complete a task with a changelog, changelog_id, or skip_changelog=true.', z.object({
    ...workspaceField,
    ...taskIdField,
    notes: z.string().default('')
      .describe('Notes.'),
    scope: z.array(z.string().min(1)).optional()
      .describe('Changed paths.'),
    changelog_id: z.string().uuid().optional()
      .describe('Changelog UUID.'),
    skip_changelog: z.boolean().optional()
      .describe('Internal change only.'),
    board_only: z.boolean().optional()
      .describe('Board-only.'),
    ...requestIdField,
    ...fenceField,
  }).strict(), async ({ workspace_id, task_id, notes, scope, changelog_id, skip_changelog, board_only, request_id, fence }) => {
    const { workspaceId, taskId } = await resolveTaskContext(config, api, workspace_id, task_id);
    const completed = await completeForFinish(api, config, workspaceId, taskId, {
      notes, scope, changelog_id, skip_changelog, board_only, request_id, fence,
    });
    stopClaimHeartbeat(taskId);
    return completed;
  }, false);

  register('finish_task', 'Create changelog (unless skipped), complete task, return commit status.', z.object({
    ...workspaceField,
    ...taskIdField,
    notes: z.string().default('')
      .describe('Notes.'),
    scope: z.array(z.string().min(1)).optional()
      .describe('Commit paths.'),
    changelog_title: z.string().trim().min(1).max(200).optional()
      .describe('Changelog title.'),
    change_type: z.enum(['新增', '修复', '调整']).default('调整')
      .describe('Changelog type.'),
    changelog_body: z.string().min(1).max(100000).optional()
      .describe('Changelog body.'),
    no_changelog: z.boolean().optional()
      .describe('Internal change only.'),
    board_only: z.boolean().optional()
      .describe('Snapshot only.'),
    ...requestIdField,
    ...fenceField,
  }).strict(), async ({ workspace_id, task_id, notes, scope, changelog_title, change_type, changelog_body, no_changelog, board_only, request_id, fence }) => {
    if (board_only === true && (scope?.length ?? 0) > 0) {
      throw new McpError('BOARD_ONLY_SCOPE_CONFLICT', 'board_only 与 scope 不能同时使用。');
    }
    if (no_changelog !== true && (changelog_title === undefined || changelog_title.trim() === '')) {
      throw new McpError('VALIDATION_ERROR', 'finish_task requires changelog_title unless no_changelog=true.');
    }
    const { workspaceId, taskId, agentId } = await resolveTaskContext(config, api, workspace_id, task_id);
    let changelogId: string | undefined;
    if (no_changelog !== true) {
      const rawChangelogBody = changelog_body ?? notes;
      const entry = await api.mutate<{ id: string }>(
        'POST',
        `/workspaces/${encodeURIComponent(workspaceId)}/changelog`,
        {
          title: changelog_title,
          body_md: rawChangelogBody.trim() === '' ? '本轮无用户可见变更' : rawChangelogBody,
          change_type,
          actor: agentId,
          issue_id: taskId,
        },
        derivedRequestId(request_id, 'changelog'),
        undefined,
        'WORKSPACE_NOT_FOUND',
      );
      changelogId = entry.id;
    }
    const completed = await completeForFinish(api, config, workspaceId, taskId, {
      notes: changelogId === undefined
        ? notes
        : `${notes}${notes === '' ? '' : '\n\n'}close-record: changelog=${changelogId}`,
      scope,
      changelog_id: changelogId,
      skip_changelog: no_changelog,
      board_only,
      request_id,
      fence,
    });
    stopClaimHeartbeat(taskId);
    return {
      issue: compactTask(completed),
      changelog_id: changelogId ?? null,
      git_commit: completed.git_commit ?? null,
      knowledge_hint: completed.knowledge_hint ?? null,
    };
  }, false);

  register('delete_task', 'Delete a task. Irreversible; rejected while claimed or with children. No request_id.', z.object({
    ...workspaceField,
    ...taskIdField,
  }).strict(), async ({ workspace_id, task_id }) => {
    const { taskId } = await resolveTaskContext(config, api, workspace_id, task_id);
    await api.delete(`/issues/${encodeURIComponent(taskId)}`, 'TASK_CONFLICT', 'TASK_NOT_FOUND');
    return { deleted: true, task_id: taskId };
  }, false, { agentHidden: true });

  register('fail_task', 'Return a task to planning with a required failure reason.', z.object({
    ...workspaceField,
    ...taskIdField,
    reason: z.string().trim().min(1)
      .describe('Failure reason.'),
    ...requestIdField,
    ...fenceField,
  }).strict(), async ({ workspace_id, task_id, reason, request_id, fence }) => {
    const { workspaceId, taskId, agentId } = await resolveTaskContext(config, api, workspace_id, task_id);
    const failed = await api.mutate<Issue & { comment: IssueComment | null }>('POST', `/issues/${encodeURIComponent(taskId)}/fail`, {
      workspace_id: workspaceId, agent_id: agentId, reason,
    }, request_id, undefined, undefined, fence);
    stopClaimHeartbeat(taskId);
    return failed;
  }, false);

  register('close_task', 'Close a task in 待验收; rejected while claimed or with open descendants.', z.object({
    ...workspaceField,
    ...taskIdField,
    ...requestIdField,
    ...fenceField,
  }).strict(), async ({ workspace_id, task_id, request_id, fence }) => {
    const { workspaceId, taskId, agentId } = await resolveTaskContext(config, api, workspace_id, task_id);
    return api.mutate<Issue>('POST', `/issues/${encodeURIComponent(taskId)}/close`, {
      workspace_id: workspaceId, agent_id: agentId,
    }, request_id, 'INVALID_TRANSITION', 'TASK_NOT_FOUND', fence);
  }, false);

  register('reopen_task', 'Reopen a closed/deprecated task into a status (default 待规划); not while claimed.', z.object({
    ...workspaceField,
    ...taskIdField,
    ...requestIdField,
    status: z.string().trim().min(1).optional()
      .describe('Target status.'),
    ...fenceField,
  }).strict(), async ({ workspace_id, task_id, request_id, status, fence }) => {
    const { workspaceId, taskId, agentId } = await resolveTaskContext(config, api, workspace_id, task_id);
    return api.mutate<Issue>('POST', `/issues/${encodeURIComponent(taskId)}/reopen`, {
      workspace_id: workspaceId, agent_id: agentId, ...(status === undefined ? {} : { status }),
    }, request_id, 'INVALID_TRANSITION', 'TASK_NOT_FOUND', fence);
  }, false);

  register('archive_workspace', 'Archive a workspace, preserving tasks/data. Unfinished tasks need a reason.', z.object({
    ...workspaceField,
    reason: z.string().trim().min(1).max(500).optional()
      .describe('Archive note.'),
    ...requestIdField,
  }).strict(), async ({ workspace_id, reason, request_id }) => {
    const { workspaceId } = resolveWorkspaceContext(config, workspace_id);
    requireAgentId(config);
    const updated = await api.mutate<Workspace & { archived_reason?: string | null }>(
      'PATCH',
      `/workspaces/${encodeURIComponent(workspaceId)}`,
      { archived: true, ...(reason === undefined ? {} : { reason }) },
      request_id,
      'WORKSPACE_ARCHIVE_BLOCKED',
      'WORKSPACE_NOT_FOUND',
    );
    return { id: updated.id, name: updated.name, archived_at: updated.archived_at, archived_reason: updated.archived_reason ?? null };
  }, false, { agentHidden: true });

  register('restore_workspace', 'Restore an archived workspace with UUID, path, order and data.', z.object({
    ...workspaceField,
    ...requestIdField,
  }).strict(), async ({ workspace_id, request_id }) => {
    const { workspaceId } = resolveWorkspaceContext(config, workspace_id);
    requireAgentId(config);
    const updated = await api.mutate<Workspace>(
      'PATCH',
      `/workspaces/${encodeURIComponent(workspaceId)}`,
      { archived: false },
      request_id,
      undefined,
      'WORKSPACE_NOT_FOUND',
    );
    return { id: updated.id, name: updated.name, archived_at: updated.archived_at };
  }, false, { agentHidden: true });

  register('accept_task', 'Record an acceptance verdict on a 待验收 task; status does not change.', z.object({
    ...workspaceField,
    ...taskIdField,
    verdict: z.enum(['pass', 'fail']).default('pass').describe('pass | fail.'),
    note: z.string().default('').describe('Reviewer note.'),
    reviewer: z.string().trim().min(1).optional()
      .describe('Reviewer label.'),
    ...requestIdField,
    ...fenceField,
  }).strict(), async ({ workspace_id, task_id, verdict, note, reviewer, request_id, fence }) => {
    const { workspaceId, taskId, agentId } = await resolveTaskContext(config, api, workspace_id, task_id);
    const issue = await api.get<Issue>(`/issues/${encodeURIComponent(taskId)}`, {}, 'TASK_NOT_FOUND');
    if (issue.workspace_id !== workspaceId) throw new McpError('WORKSPACE_BOUND', 'The task belongs to a different workspace.');
    if (issue.status !== '待验收') {
      throw new McpError('ACCEPT_STATUS_NOT_ACCEPTABLE', 'Only tasks in review (待验收) can receive an acceptance record.');
    }
    const record = `【验收记录】verdict=${verdict}; reviewer=${reviewer ?? agentId}; at=${new Date().toISOString()}`;
    const content = note.trim() === '' ? record : `${record}\n${note}`;
    const response = await api.mutate<{ comment: IssueComment; woke: boolean }>('POST', `/issues/${encodeURIComponent(taskId)}/comments`, {
      workspace_id: workspaceId, content, agent_id: agentId,
    }, request_id, undefined, undefined, fence);
    return { task_id: taskId, verdict, reviewer: reviewer ?? agentId, comment: response.comment };
  }, false, { agentHidden: true });
}
