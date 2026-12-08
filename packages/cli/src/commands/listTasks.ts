import type { Issue, IssueTreeItem, Workspace } from '@agentboard/shared';
import { CliHttpError, fetchWorkspaces, request } from '../api.js';
import { type AgentField, writeAgentList } from '../agentOutput.js';
import { writeListJson } from '../json.js';
import type { Ctx } from '../io.js';
import { table } from '../render.js';
import { matchCurrentWorkspace, matchWorkspace } from '../workspace.js';

export interface ListTasksArgs {
  /** 工作空间 id 或名称；缺省按 cwd 解析 */
  workspace?: string;
  /** 聚合全部工作空间（与 workspace 互斥） */
  all?: boolean;
  /** 按状态过滤：本工作区已定义的任意状态（内置五状态 + 自定义状态） */
  status?: string;
  /** OPT-01：保留改造前口径（整区全状态全占用），关闭缺省收敛 */
  allStatus?: boolean;
  /** 3de60a24：最多显示 n 行（1–500 整数；取数完成后本地截断，省输出不省流量；不支持 --tree） */
  limit?: string;
  /** 以展开的层级视图列出全部任务 */
  tree?: boolean;
  /** --json 时是否连 description 正文一起输出（默认裁剪，避免把大量上下文灌给 agent） */
  full?: boolean;
}

interface VisibleTreeItem extends IssueTreeItem {
  tree_depth: number;
  tree_context: boolean;
}

interface WorkspaceStatusRow { name: string; kind: string }

/** 内置五状态：每个工作区恒在（Docs/api.md 的 workspace statuses 段，`is_builtin=1`） */
const BUILTIN_STATUSES: ReadonlySet<string> = new Set(['待规划', '进行中', '待验收', '已关闭', '已废弃']);

/** 整区只用内置状态时的「关闭类」口径 */
const BUILTIN_CLOSED_STATUSES: ReadonlySet<string> = new Set(['已关闭', '已废弃']);

/**
 * 派生状态「被阻塞」（491ff81d）：不是状态字典成员，由 CLI 本地筛。
 * 口径与 `kb stats` 的被阻塞（blocked_open）一致：状态 ∈ 待规划/进行中/待验收 且
 * `blocked_by_open_count > 0`（有未解除前置）。
 */
const DERIVED_BLOCKED_STATUS = '被阻塞';
const STATS_UNFINISHED_STATUSES: ReadonlySet<string> = new Set(['待规划', '进行中', '待验收']);

function isBlockedOpen(issue: Issue): boolean {
  return STATS_UNFINISHED_STATUSES.has(issue.status) && (issue.blocked_by_open_count ?? 0) > 0;
}

/**
 * CLI-20：状态字典进程内缓存——一条 kb 命令里同一工作区最多取一次，`--status` 校验与任务树的
 * 关闭态判定共用同一份缓存，不再各取一遍。
 * 跨工作区聚合（`--all`）时由 `prefetchStatuses` 走 `GET /api/statuses?workspace_ids=…` 一次取全
 * （KB-CLI-4）；聚合端点不可用（旧服务端）时自动退回逐区懒加载。
 */
const statusDictCache = new Map<string, Promise<WorkspaceStatusRow[]>>();

function readStatuses(ctx: Ctx, workspaceId: string): Promise<WorkspaceStatusRow[]> {
  const cached = statusDictCache.get(workspaceId);
  if (cached !== undefined) return cached;
  const pending = request<WorkspaceStatusRow[]>(
    ctx.base, 'GET', `/api/workspaces/${encodeURIComponent(workspaceId)}/statuses`,
  );
  statusDictCache.set(workspaceId, pending);
  pending.catch(() => statusDictCache.delete(workspaceId)); // 失败不留缓存，后续调用仍可重试
  return pending;
}

/**
 * KB-CLI-4（CLI-20）：多工作区一次性预热状态字典缓存。
 * `GET /api/statuses?workspace_ids=a,b,c` 一次取回全部字典，`--all` 因此只发 1 次请求；
 * 单工作区路径不预热（省一次往返，缓存按需懒加载）。
 */
async function prefetchStatuses(ctx: Ctx, workspaceIds: string[]): Promise<void> {
  const missing = workspaceIds.filter(id => !statusDictCache.has(id));
  if (missing.length === 0) return;
  try {
    const res = await request<{ items: Array<{ workspace_id: string; statuses: WorkspaceStatusRow[] }> }>(
      ctx.base, 'GET', `/api/statuses?workspace_ids=${encodeURIComponent(missing.join(','))}`,
    );
    for (const item of res.items) statusDictCache.set(item.workspace_id, Promise.resolve(item.statuses));
  } catch {
    // 聚合端点不可用（旧服务端 / 4xx）时静默退回逐区懒加载，不改变输出
  }
}

/**
 * CLI-LIST-GUARD：`--status` 必须是工作区已定义的状态。
 *
 * - 内置五状态恒在 → 直接放行，0 次字典请求（KB-CLI-4 / CLI-20）；
 * - 指定了 workspace → 校验该工作区的状态字典；
 * - 未指定（聚合模式）→ 任一工作区有该状态即放行（保持既有聚合语义）。
 * 非法值直接抛错（退出码非 0）并列出可用状态，不再静默返回「（无任务）」。
 */
async function requireKnownStatus(ctx: Ctx, target: Workspace[], status: string): Promise<void> {
  if (BUILTIN_STATUSES.has(status)) return;
  const dictionaries = await Promise.all(target.map(space => readStatuses(ctx, space.id)));
  const available = [...new Set(dictionaries.flat().map(row => row.name))];
  if (available.includes(status)) return;
  const where = target.length === 1 ? `工作区 ${target[0]!.name}` : `全部 ${target.length} 个工作区`;
  throw new Error(`未知状态：${status}（${where} 可用状态：${available.length > 0 ? available.join(' / ') : '（无）'}；派生状态「被阻塞」= 未完成且有未解除前置，也可用）`);
}

/**
 * `--json` 默认裁剪 `description`（只留元数据，并标记 `description_omitted: true`）；
 * 需要正文时显式 `--full`。表格模式本来就不输出正文。
 */
function projectForJson(issues: readonly Issue[], full: boolean): Array<Record<string, unknown>> {
  if (full) return issues as unknown as Array<Record<string, unknown>>;
  return issues.map(issue => {
    const { description, description_truncated, next_description_offset_chars, ...rest } = issue as Issue & {
      description_truncated?: boolean; next_description_offset_chars?: number | null;
    };
    void description; void description_truncated; void next_description_offset_chars;
    return { ...rest, description_omitted: true };
  });
}

/**
 * 关闭类状态名：整区状态全属内置五状态时按内置口径返回（免取字典）；一旦出现自定义状态，
 * 才读该工作区字典并按 `kind`（done / deprecated）判定，与父卡汇总的关闭口径一致。
 */
async function closedStatusNames(
  ctx: Ctx, workspaceId: string, statusesInUse: ReadonlySet<string>,
): Promise<ReadonlySet<string>> {
  for (const status of statusesInUse) {
    if (BUILTIN_STATUSES.has(status)) continue;
    const dictionary = await readStatuses(ctx, workspaceId);
    return new Set(dictionary.filter(row => row.kind === 'done' || row.kind === 'deprecated').map(row => row.name));
  }
  return BUILTIN_CLOSED_STATUSES;
}

interface TreeCounts {
  child_count: number;
  descendant_count: number;
  descendants_closed_count: number;
}

/**
 * KB-CLI-4（CLI-19）：任务树本地组装——按 `parent_issue_id` 分组、算 `child_count` /
 * `descendant_count` / `descendants_closed_count`、再前序遍历输出；取代旧实现对每个父节点各发一次
 * `/api/issues/tree`（实测 525 卡 → 530 次请求）。
 *
 * 「输出与逐父接口逐行一致」依赖三条已实测口径（525 节点全量比对，0 处不一致）：
 * - `GET /api/issues` 按 `sort_order,created_at,id` 升序返回，与逐父树查询同排序口径，因此
 *   「保持数组顺序分组」得到的兄弟顺序就是旧实现的兄弟顺序；
 * - `parent_issue_id` 指向已删除节点的孤儿不会被遍历到（与旧 BFS 一样既不输出、也不进可见集）；
 * - 输出键序 = 整区字段序（`description` 由 projectForJson 摘除）+ 三个计数 + `tree_depth` / `tree_context`。
 *
 * FETCHC-1：`structure` 只决定层级与计数（`--status` 时是整区骨架），`rows` 提供逐行展示字段
 * （`--status` 时是命中集 + 补链祖先），两条路径的输出逐字一致。
 */
async function buildTree(
  ctx: Ctx,
  workspaceId: string,
  status: string | undefined,
  structure: readonly Issue[],
  rows: ReadonlyMap<string, Issue>,
): Promise<VisibleTreeItem[]> {
  const issueById = new Map<string, Issue>();
  const childrenByParent = new Map<string | null, Issue[]>();
  const statusesInUse = new Set<string>();
  for (const issue of structure) {
    if (issueById.has(issue.id)) throw new Error('任务树返回了重复节点，请检查 parent_issue_id 完整性');
    issueById.set(issue.id, issue);
    statusesInUse.add(issue.status);
    const siblings = childrenByParent.get(issue.parent_issue_id);
    if (siblings === undefined) childrenByParent.set(issue.parent_issue_id, [issue]);
    else siblings.push(issue);
  }

  const closed = await closedStatusNames(ctx, workspaceId, statusesInUse);
  const countSubtree = (parentId: string): TreeCounts => {
    const children = childrenByParent.get(parentId) ?? [];
    let descendant_count = 0;
    let descendants_closed_count = 0;
    const walk = [...children];
    while (walk.length > 0) {
      const node = walk.pop()!;
      descendant_count += 1;
      if (closed.has(node.status)) descendants_closed_count += 1;
      walk.push(...(childrenByParent.get(node.id) ?? []));
    }
    return { child_count: children.length, descendant_count, descendants_closed_count };
  };

  const visibleIds = new Set<string>();
  for (const issue of structure) {
    if (status !== undefined && issue.status !== status) continue;
    visibleIds.add(issue.id);
    let ancestorId = issue.parent_issue_id;
    while (ancestorId !== null && !visibleIds.has(ancestorId)) { // 已收录即停：脏数据成环也不会死循环
      visibleIds.add(ancestorId);
      const ancestor = issueById.get(ancestorId);
      if (ancestor === undefined) break;
      ancestorId = ancestor.parent_issue_id;
    }
  }

  const output: VisibleTreeItem[] = [];
  const roots = childrenByParent.get(null) ?? [];
  const stack = roots.slice().reverse().map((issue) => ({ issue, depth: 0 }));
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (!visibleIds.has(current.issue.id)) continue;
    const row = rows.get(current.issue.id);
    if (row === undefined) throw new Error(`任务树缺少节点数据：${current.issue.id}`);
    output.push({
      ...row,
      ...countSubtree(current.issue.id),
      tree_depth: current.depth,
      tree_context: status !== undefined && current.issue.status !== status,
    });
    const children = childrenByParent.get(current.issue.id) ?? [];
    for (let index = children.length - 1; index >= 0; index -= 1) {
      stack.push({ issue: children[index]!, depth: current.depth + 1 });
    }
  }
  return output;
}

/**
 * FETCHC-1：`--tree --status X` 的两段式取数。
 * ① `status=X` 取命中行（完整展示字段）；
 * ② 整区骨架（`id,status,parent_issue_id`）供层级与计数——`descendant_*` 覆盖全部后代，只凭命中集算不出；
 * ③ 命中集缺的祖先逐个 `GET /api/issues/<id>?workspace_id=` 补展示字段。
 * 任一步不成立（旧服务端 400/404、祖先已不在、命中与骨架不一致）返回 null，由调用方回落整区读。
 */
async function readNarrowedTree(
  ctx: Ctx,
  workspaceId: string,
  status: string,
  withFields: boolean,
): Promise<{ structure: Issue[]; rows: Map<string, Issue> } | null> {
  const hits = await tryStatusFilteredIssues(ctx, workspaceId, withFields, status);
  if (hits === null) return null;
  let structure: Issue[];
  try {
    structure = await readWorkspaceIssues(ctx, workspaceId, true, '', TREE_SKELETON_FIELDS);
  } catch (err) {
    if (!(err instanceof CliHttpError) || (err.status !== 400 && err.status !== 404)) throw err;
    return null;
  }
  const structureById = new Map<string, Issue>();
  for (const node of structure) structureById.set(node.id, node);
  const rows = new Map<string, Issue>();
  for (const hit of hits) {
    const node = structureById.get(hit.id);
    if (node?.status !== status || hit.status !== status || node.parent_issue_id !== hit.parent_issue_id) return null;
    rows.set(hit.id, hit);
  }
  if (structure.some(node => node.status === status && !rows.has(node.id))) return null;
  const missing: string[] = [];
  for (const hit of hits) {
    let ancestorId = structureById.get(hit.id)!.parent_issue_id;
    while (ancestorId !== null && !rows.has(ancestorId) && !missing.includes(ancestorId)) {
      const ancestor = structureById.get(ancestorId);
      if (ancestor === undefined) break; // 孤儿祖先：整区口径同样只输出到断链处，不必补链
      missing.push(ancestorId);
      ancestorId = ancestor.parent_issue_id;
    }
  }
  for (const id of missing) {
    let detail: Issue;
    try {
      detail = await request<Issue>(
        ctx.base, 'GET',
        `/api/issues/${encodeURIComponent(id)}?workspace_id=${encodeURIComponent(workspaceId)}`,
      );
    } catch (err) {
      if (!(err instanceof CliHttpError) || (err.status !== 400 && err.status !== 404)) throw err;
      return null;
    }
    const node = structureById.get(id);
    if (detail.id !== id || detail.status !== node?.status || detail.parent_issue_id !== node?.parent_issue_id) return null;
    rows.set(id, projectToTaskFields(detail, withFields));
  }
  return { structure, rows };
}

async function readWorkspaceTree(ctx: Ctx, workspaceId: string, status: string | undefined, withFields: boolean): Promise<VisibleTreeItem[]> {
  if (status !== undefined) {
    const narrowed = await readNarrowedTree(ctx, workspaceId, status, withFields);
    if (narrowed !== null) return buildTree(ctx, workspaceId, status, narrowed.structure, narrowed.rows);
  }
  const issues = await readWorkspaceIssues(ctx, workspaceId, withFields);
  if (status === undefined) ctx.io.writeErr(`--tree 取整区全状态（${issues.length} 行），找活请用 kb next\n`);
  return buildTree(ctx, workspaceId, status, issues, new Map(issues.map(issue => [issue.id, issue])));
}

/**
 * CHILD-PROGRESS：父卡标题后追加 `[已关闭子卡数/子卡总数]`。
 * 字段由服务端 GET /api/issues 与详情投影；无子卡或缺字段时原样返回标题（不改变既有输出）。
 */
function titleWithChildProgress(issue: Issue): string {
  const raw = issue as Issue & { children_total?: unknown; children_closed?: unknown };
  const total = typeof raw.children_total === 'number' ? raw.children_total : 0;
  if (total <= 0) return issue.title;
  const closed = typeof raw.children_closed === 'number' ? raw.children_closed : 0;
  return `${issue.title} [${closed}/${total}]`;
}

/** DEC-4：占用者列后的 [待决策] 标记（grace 与 open 都算在途决策） */
function decisionMark(issue: Issue): string {
  return issue.decision_locked === true || issue.decision_grace_until != null ? '[待决策]' : '-';
}

function agentTaskFields(
  issue: Issue,
  full: boolean,
  tree?: Pick<VisibleTreeItem, 'tree_depth' | 'tree_context'>,
  title = issue.title,
): AgentField[] {
  return [
    issue.id.slice(0, 8), title, issue.status, issue.priority,
    issue.parent_issue_id?.slice(0, 8) ?? '-', issue.claimed_by,
    issue.labels.join(','), issue.comment_count,
    ...(full ? [decisionMark(issue)] : []),
    ...(tree === undefined ? [] : [tree.tree_depth, tree.tree_context]),
  ];
}

/**
 * PERF-4c：list-tasks 展示所需字段（不含 `description`）。
 * 表格模式本就不输出正文，`--json` 非 `--full` 也会由 `projectForJson` 摘除正文；
 * 只有 `--json --full` 才走无 `fields` 的全量请求。
 * 顺序与服务端 `rowToIssue` 的键序一致（去掉 description），保证 `--json` 输出逐行不变。
 */
const LIST_TASK_FIELD_NAMES = [
  'id', 'workspace_id', 'title', 'priority', 'labels', 'status', 'sort_order',
  'claimed_by', 'claimed_at', 'session_id', 'parent_issue_id', 'due_date', 'due_time',
  'comment_count', 'dependency_violation', 'decision_locked', 'open_decision_id',
  'decision_grace_until', 'decision_waiting_seconds',
  'blocked_by_count', 'blocked_by_open_count', 'resolved',
  'created_at', 'updated_at', 'children_total', 'children_closed',
] as const;

const LIST_TASK_FIELDS = LIST_TASK_FIELD_NAMES.join(',');

/** FETCHC-1：`--json --full` 走无 `fields=` 的整区行，键序沿用 `rowToIssue`（含正文与租约列） */
const FULL_TASK_FIELD_NAMES = [
  'id', 'workspace_id', 'title', 'description', 'priority', 'labels', 'status', 'sort_order',
  'claimed_by', 'claimed_at', 'claim_lease_until', 'last_heartbeat_at', 'session_id', 'parent_issue_id',
  'due_date', 'due_time', 'comment_count', 'dependency_violation', 'decision_locked', 'open_decision_id',
  'decision_grace_until', 'decision_waiting_seconds',
  'blocked_by_count', 'blocked_by_open_count', 'resolved',
  'created_at', 'updated_at', 'children_total', 'children_closed',
] as const;

/** FETCHC-1：树骨架只取层级与状态（§5 的 counts 由骨架算不出，仍需逐行全字段展示） */
const TREE_SKELETON_FIELDS = 'id,status,parent_issue_id';

/**
 * FETCHC-1：`GET /api/issues/:id` 返回的是详情投影（含 description 等），
 * 补链祖先必须按整区读同序剪裁，否则 `--json` 的键序/键集与整区读不一致。
 */
function projectToTaskFields(issue: Issue, withFields: boolean): Issue {
  const source = issue as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const field of withFields ? LIST_TASK_FIELD_NAMES : FULL_TASK_FIELD_NAMES) {
    if (Object.hasOwn(source, field)) out[field] = source[field];
  }
  return out as unknown as Issue;
}

/** 旧服务端 / 回滚开关（400 或 404）命中一次后，本次进程内不再尝试 `fields=` */
let issueFieldsUnsupported = false;

/** FETCHC-1：旧服务端不认 `status=`（400/404）时命中一次，本进程内不再尝试，回落整区 + 本地筛 */
let statusFilterUnsupported = false;

/** 单测复位回落标志（同一进程连跑多个用例时互不影响） */
export function resetIssueFieldsFallback(): void {
  issueFieldsUnsupported = false;
  blockedKindUnsupported = false;
  statusFilterUnsupported = false;
}

/**
 * OPT-01 / ARCH-02：缺省收敛口径——未完成（kind ∈ open/started/review/blocked）且无主（claimed_by IS NULL）。
 * `blocked` 属于未完成语义（阻塞卡仍需展示给人处理），因此默认列表包含 kind=blocked 的自定义状态卡。
 * 过滤在服务端 SQL 里做（`GET /api/issues?kinds=…&unclaimed=1`），CLI 不拉全量后本地筛。
 */
const LEGACY_CONVERGED_FILTER = '&kinds=open,started,review&unclaimed=1';
const DEFAULT_CONVERGED_FILTER = '&kinds=open,started,review,blocked&unclaimed=1';

/**
 * ARCH-02：旧服务端不认 `kind=blocked`（会 400），命中一次后本进程内回落到改造前的收敛集合。
 */
let blockedKindUnsupported = false;

/**
 * 整区读取：默认带 `fields=` 裁剪；服务端不认（400，旧版/回滚开关）或路由不存在（404）时
 * 静默回落全量请求一次，输出口径不变；其它错误照常抛出。
 * `filterQuery` 为 OPT-01 的缺省收敛参数，回落请求同样携带；旧服务端不认 `kind=blocked` 时
 * 由 `readWorkspaceIssues` 整体回落到 `LEGACY_CONVERGED_FILTER`（ARCH-02）。
 */
async function fetchWorkspaceIssues(
  ctx: Ctx, workspaceId: string, withFields: boolean, filterQuery: string, fields = LIST_TASK_FIELDS,
): Promise<Issue[]> {
  const path = '/api/issues?workspace=' + encodeURIComponent(workspaceId) + filterQuery;
  if (!withFields || issueFieldsUnsupported) return request<Issue[]>(ctx.base, 'GET', path);
  try {
    return await request<Issue[]>(ctx.base, 'GET', `${path}&fields=${fields}`);
  } catch (err) {
    if (!(err instanceof CliHttpError) || (err.status !== 400 && err.status !== 404)) throw err;
    issueFieldsUnsupported = true;
    return request<Issue[]>(ctx.base, 'GET', path);
  }
}

async function readWorkspaceIssues(
  ctx: Ctx, workspaceId: string, withFields: boolean, filterQuery = '', fields = LIST_TASK_FIELDS,
): Promise<Issue[]> {
  const effective = blockedKindUnsupported && filterQuery !== '' ? LEGACY_CONVERGED_FILTER : filterQuery;
  try {
    return await fetchWorkspaceIssues(ctx, workspaceId, withFields, effective, fields);
  } catch (err) {
    // ARCH-02：旧服务端不认 kind=blocked → 退回改造前的收敛集合，本次进程内不再尝试
    if (effective === filterQuery && filterQuery.includes('blocked') && err instanceof CliHttpError && err.status === 400) {
      blockedKindUnsupported = true;
      return fetchWorkspaceIssues(ctx, workspaceId, withFields, LEGACY_CONVERGED_FILTER, fields);
    }
    throw err;
  }
}

function decodeStatusProjection(payload: unknown): Issue[] | null {
  if (Array.isArray(payload)) return payload as Issue[];
  if (typeof payload !== 'object' || payload === null) return null;
  const { fields, rows } = payload as { fields?: unknown; rows?: unknown };
  if (!Array.isArray(fields) || fields.length !== LIST_TASK_FIELD_NAMES.length
    || !LIST_TASK_FIELD_NAMES.every((field, index) => fields[index] === field)
    || !Array.isArray(rows) || !rows.every(row => Array.isArray(row) && row.length === fields.length)) return null;
  return rows.map((row: unknown[]) => Object.fromEntries(
    LIST_TASK_FIELD_NAMES.map((field, index) => [field, row[index]]),
  ) as unknown as Issue);
}

/**
 * FETCHC-1：`status=` 服务端过滤（**不叠加** kinds/unclaimed——显式状态要给出该状态全貌，含他人占用）。
 * 返回 null 表示服务端不认 `status=`（400/404），由调用方按各自口径回落整区读。
 *
 * 400 的归属要分辨：`fields=` 也不被认时同样是 400。先带 `fields=` 试一次，失败后不带 fields 再试——
 * 第二次成功即「只有 fields 不被认」（记 `issueFieldsUnsupported`），第二次仍失败才是「status 不被认」。
 * 否则会把 status 的 400 误记成 fields 回落，让整个进程丢掉字段裁剪、输出多出 lease 列。
 */
async function tryStatusFilteredIssues(
  ctx: Ctx, workspaceId: string, withFields: boolean, status: string,
): Promise<Issue[] | null> {
  if (statusFilterUnsupported) return null;
  const path = `/api/issues?workspace=${encodeURIComponent(workspaceId)}&status=${encodeURIComponent(status)}`;
  const preferFields = withFields && !issueFieldsUnsupported;
  const projectedPath = `${path}&fields=${LIST_TASK_FIELDS}`;
  if (preferFields) {
    try {
      const projected = decodeStatusProjection(await request<unknown>(ctx.base, 'GET', `${projectedPath}&format=compact`));
      if (projected !== null) return projected;
    } catch (err) {
      if (!(err instanceof CliHttpError) || (err.status !== 400 && err.status !== 404)) throw err;
    }
  }
  try {
    return await request<Issue[]>(ctx.base, 'GET', preferFields ? projectedPath : path);
  } catch (err) {
    if (!(err instanceof CliHttpError) || (err.status !== 400 && err.status !== 404)) throw err;
    if (preferFields) {
      try {
        const rows = await request<Issue[]>(ctx.base, 'GET', path);
        issueFieldsUnsupported = true;
        return rows;
      } catch (err2) {
        if (!(err2 instanceof CliHttpError) || (err2.status !== 400 && err2.status !== 404)) throw err2;
      }
    }
    statusFilterUnsupported = true;
    ctx.io.writeErr('服务端不支持 status= 过滤，回落整区读取后按状态筛选。\n');
    return null;
  }
}

export async function listTasks(ctx: Ctx, args: ListTasksArgs): Promise<void> {
  if (args.all === true && args.workspace !== undefined) {
    throw new Error('--all 与 --workspace 不能同时使用');
  }
  // 3de60a24：--limit 本地截断——取数口径与不加时完全一致（省的是输出量，不是服务端流量）；
  // 只在扁平输出生效，--tree 需要整树上下文所以拒绝组合
  let limit: number | undefined;
  if (args.limit !== undefined) {
    if (args.tree === true) throw new Error('--limit 不支持与 --tree 组合（树需要整树上下文，截断会破坏层级）；扁平 list-tasks --limit <n> 或 --raw-json 自行截断');
    const parsed = Number(args.limit);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 500) {
      throw new Error(`--limit 必须是 1–500 的整数（当前 ${args.limit}）`);
    }
    limit = parsed;
  }
  // OPT-07：--full 同时作用于表格（恢复 labels/决策/评论/parent_issue_id 等列）与 --json（带 description 正文）
  // OPT-01：缺省收敛为「当前工作区 · 未完成 · 无主」；`--status` 显式覆盖，`--tree` 保留整树上下文，
  // 需要改造前的整区全状态口径时用 `--all-status`。
  const converged = args.allStatus !== true && args.status === undefined && args.tree !== true;
  const spaces = await fetchWorkspaces(ctx.base, args.all !== true);
  const selected = args.all === true
    ? spaces
    : [args.workspace === undefined ? matchCurrentWorkspace(spaces) : matchWorkspace(spaces, args.workspace)];
  // B1：收敛提示必须排在工作区解析之后——解析失败时先打这句会盖住真正的错误
  // S5：`--all` 是跨区只读盘点，没有「默认」可言（主语是全部工作空间，不是当前区），
  // 所以换跨区口径：报清聚合了几个区，并给出把占用中/已关闭一并拉出来的下一步动作。
  if (converged) {
    ctx.io.writeErr(args.all === true
      ? `跨区盘点：${selected.length} 个工作空间的未完成无主卡（只读聚合），含占用中与已关闭用 --all-status\n`
      : '默认已收敛为未完成无主卡，全量用 --all-status\n');
  }
  // KB-CLI-4：多工作区（--all）先一次性预热状态字典，避免每区一次 GET /statuses
  if (selected.length > 1) await prefetchStatuses(ctx, selected.map(space => space.id));
  if (args.tree) {
    if (args.status === DERIVED_BLOCKED_STATUS) {
      throw new Error('--status 被阻塞 是派生状态，不支持与 --tree 组合（服务端无该骨架过滤）；用扁平 list-tasks --status 被阻塞，或 --all-status --tree 后本地筛');
    }
    if (args.status !== undefined) await requireKnownStatus(ctx, selected, args.status);
    // PERF-4c：只有 `--json --full` 需要正文；其余场景带 fields= 裁剪（回落见 readWorkspaceIssues）
    const withFields = !(ctx.json === true && args.full === true);
    const visible = (await Promise.all(selected.map((space) => readWorkspaceTree(ctx, space.id, args.status, withFields))))
      .flat();
    if (ctx.json) {
      writeListJson(ctx, projectForJson(visible, args.full === true));
      return;
    }
    if (ctx.outputMode === 'agent-v1') {
      writeAgentList(ctx, 'TASKS', visible.map(issue => agentTaskFields(issue, args.full === true, issue)));
      return;
    }
    if (visible.length === 0) {
      ctx.io.write('（无任务）\n');
      return;
    }
    // OPT-07：默认只保留 层级/id/状态/优先级/占用者/标题；其余列走 --full（层级前缀规则不变）
    if (args.full === true) {
      ctx.io.write(table(
        ['层级', 'id', '状态', '优先级', 'labels', '占用者', '决策', '评论', 'parent_issue_id', '标题'],
        visible.map((issue) => [
          issue.tree_context ? '路径' : String(issue.tree_depth), issue.id.slice(0, 8), issue.status, issue.priority, // CLI-09：id 列短 ID
          issue.labels.length > 0 ? issue.labels.join(',') : '-', issue.claimed_by ?? '-', decisionMark(issue), String(issue.comment_count),
          issue.parent_issue_id?.slice(0, 8) ?? '-', // CLI-09
          issue.title, // CLI-TREE-TITLE：树表格标题列与 --json 的 title 逐字一致（层级已由「层级」列表达）
        ]),
      ));
    } else {
      ctx.io.write(table(
        ['层级', 'id', '状态', '优先级', '占用者', '标题'],
        visible.map((issue) => [
          issue.tree_context ? '路径' : String(issue.tree_depth), issue.id.slice(0, 8), issue.status, issue.priority,
          issue.claimed_by ?? '-',
          issue.title,
        ]),
      ));
    }
    return;
  }
  if (args.status !== undefined && args.status !== DERIVED_BLOCKED_STATUS) {
    await requireKnownStatus(ctx, selected, args.status);
  }
  const flatWithFields = !(ctx.json === true && args.full === true);
  const issues = (await Promise.all(
    selected.map(async (space) => {
      if (args.status === undefined) {
        return readWorkspaceIssues(ctx, space.id, flatWithFields, converged ? DEFAULT_CONVERGED_FILTER : '');
      }
      // 派生状态「被阻塞」：服务端无对应 status= 过滤，取未完成 kind 后本地筛（口径=kb stats 被阻塞）；
      // 不走 tryStatusFilteredIssues，避免把「被阻塞」误记成 status= 不受支持而污染进程内回落标志
      if (args.status === DERIVED_BLOCKED_STATUS) {
        const rows = await readWorkspaceIssues(ctx, space.id, flatWithFields, '&kinds=open,started,review');
        return rows.filter(isBlockedOpen);
      }
      // FETCHC-1：显式 status 走服务端过滤；`:filtered` 的本地筛保留作旧服务端兜底
      const narrowed = await tryStatusFilteredIssues(ctx, space.id, flatWithFields, args.status!);
      return narrowed ?? readWorkspaceIssues(ctx, space.id, flatWithFields);
    }),
  )).flat();
  if (args.allStatus === true && args.status === undefined) {
    ctx.io.writeErr(`--all-status 取整区全状态（${issues.length} 行），找活请用 kb next\n`);
  }
  const filtered = args.status === undefined || args.status === DERIVED_BLOCKED_STATUS
    ? issues
    : issues.filter((i) => i.status === args.status);
  // 3de60a24：--limit 本地截断（保持取数口径不变；截断后不再有 NEXT 续页语义——要更多就调大 n）
  const shown = limit === undefined ? filtered : filtered.slice(0, limit);
  if (ctx.json) {
    writeListJson(ctx, projectForJson(shown, args.full === true));
    return;
  }
  if (ctx.outputMode === 'agent-v1') {
    writeAgentList(ctx, 'TASKS', shown.map(issue => agentTaskFields(
      issue, args.full === true, undefined, titleWithChildProgress(issue),
    )));
    return;
  }
  if (shown.length === 0) {
    ctx.io.write('（无任务）\n');
    return;
  }
  // OPT-07：扁平表格默认 5 列；--full 恢复改造前的完整列
  if (args.full === true) {
    ctx.io.write(
      table(
        ['id', '状态', '优先级', 'labels', '占用者', '决策', '评论', 'parent_issue_id', '标题'],
        shown.map((i) => [
          i.id.slice(0, 8), // CLI-09：id 列短 ID
          i.status,
          i.priority,
          i.labels.length > 0 ? i.labels.join(',') : '-',
          i.claimed_by ?? '-',
          decisionMark(i),
          String(i.comment_count),
          i.parent_issue_id?.slice(0, 8) ?? '-', // CLI-09
          titleWithChildProgress(i),
        ]),
      ),
    );
    return;
  }
  ctx.io.write(
    table(
      ['id', '状态', '优先级', '占用者', '标题'],
      shown.map((i) => [
        i.id.slice(0, 8),
        i.status,
        i.priority,
        i.claimed_by ?? '-',
        titleWithChildProgress(i),
      ]),
    ),
  );
}
