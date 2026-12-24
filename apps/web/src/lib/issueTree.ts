import type { Issue, IssueStatus, IssueTreeItem } from '@agentboard/shared';

export interface IssueTreeFilter {
  active: boolean;
  visibleIds: ReadonlySet<string>;
  matchingIds: ReadonlySet<string>;
  autoExpandedIds: ReadonlySet<string>;
  visibleChildrenByParent: ReadonlyMap<string | null, ReadonlySet<string>>;
}

export function buildIssueTreeFilter(
  issues: Issue[],
  status: IssueStatus | 'all',
  query: string,
  labels: readonly string[] = [],
): IssueTreeFilter {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const selectedLabels = new Set(labels);
  const active = status !== 'all' || normalizedQuery !== '' || selectedLabels.size > 0;
  const byId = new Map(issues.map((issue) => [issue.id, issue]));
  const matchingIds = new Set(
    issues
      .filter((issue) => (status === 'all' || issue.status === status)
        && (normalizedQuery === '' || [issue.title, issue.description, ...issue.labels].join('\n').toLocaleLowerCase().includes(normalizedQuery))
        && (selectedLabels.size === 0 || issue.labels.some((label) => selectedLabels.has(label))))
      .map((issue) => issue.id),
  );
  const visibleIds = new Set(matchingIds);
  const autoExpandedIds = new Set<string>();

  if (active) {
    for (const matchId of matchingIds) {
      let parentId = byId.get(matchId)?.parent_issue_id ?? null;
      const visited = new Set([matchId]);
      while (parentId !== null) {
        if (visited.has(parentId)) break;
        visited.add(parentId);
        visibleIds.add(parentId);
        autoExpandedIds.add(parentId);
        parentId = byId.get(parentId)?.parent_issue_id ?? null;
      }
    }
  }

  const visibleChildrenByParent = new Map<string | null, Set<string>>();
  for (const issue of issues) {
    if (!visibleIds.has(issue.id)) continue;
    const children = visibleChildrenByParent.get(issue.parent_issue_id) ?? new Set<string>();
    children.add(issue.id);
    visibleChildrenByParent.set(issue.parent_issue_id, children);
  }

  return { active, visibleIds, matchingIds, autoExpandedIds, visibleChildrenByParent };
}

/** 任务树「隐藏无子任务」开关的 localStorage 键。 */
export const TREE_HIDE_LEAF_STORAGE_KEY = 'agentboard.taskTree.hideLeaf';

/** 读取开关状态；存储不可用（禁用/抛错）时静默回落 false。 */
export function readTreeHideLeaf(): boolean {
  try {
    return window.localStorage.getItem(TREE_HIDE_LEAF_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

/** 写入开关状态；存储不可用时静默回落，不影响当次会话内的显隐。 */
export function writeTreeHideLeaf(hideLeaf: boolean): void {
  try {
    window.localStorage.setItem(TREE_HIDE_LEAF_STORAGE_KEY, hideLeaf ? '1' : '0');
  } catch {
    // 存储不可用：忽略，仅本次会话内生效
  }
}

/** 过滤出有直接子节点的任务（TREE-HIDE-LEAF）；判定只用服务端 child_count，与状态筛选正交。 */
export function filterTreeItemsWithChildren(items: readonly IssueTreeItem[]): IssueTreeItem[] {
  return items.filter((item) => item.child_count > 0);
}

/** 预建索引：一次 O(n) 构建，后续查询 O(depth) / O(subtree)，避免每次调用重建 Map。 */
export interface IssueTreeIndex {
  byId: ReadonlyMap<string, Issue>;
  childrenByParent: ReadonlyMap<string | null, readonly Issue[]>;
}

export function buildIssueTreeIndex(issues: readonly Issue[]): IssueTreeIndex {
  const byId = new Map<string, Issue>();
  const childrenByParent = new Map<string | null, Issue[]>();
  for (const issue of issues) {
    byId.set(issue.id, issue);
    const key = issue.parent_issue_id;
    const siblings = childrenByParent.get(key) ?? [];
    siblings.push(issue);
    childrenByParent.set(key, siblings);
  }
  return { byId, childrenByParent };
}

export function getIssueAncestors(issues: Issue[], issueId: string): Issue[];
export function getIssueAncestors(index: IssueTreeIndex, issueId: string): Issue[];
export function getIssueAncestors(source: Issue[] | IssueTreeIndex, issueId: string): Issue[] {
  const byId = 'byId' in source ? source.byId : new Map(source.map((i) => [i.id, i]));
  const ancestors: Issue[] = [];
  const visited = new Set([issueId]);
  let parentId = byId.get(issueId)?.parent_issue_id ?? null;
  while (parentId !== null && !visited.has(parentId)) {
    visited.add(parentId);
    const parent = byId.get(parentId);
    if (!parent) break;
    ancestors.push(parent);
    parentId = parent.parent_issue_id;
  }
  return ancestors.reverse();
}

/** 列内树节点：depth 为全局父子链长度（根 = 1），跨列不退化。 */
export interface ColumnTreeNode {
  issue: Issue;
  depth: number;
  hasChildren: boolean;
  descendantTotal: number;
  descendantClosed: number;
}

/** 同级顺序：sort_order → created_at → id（与任务树/拖拽排序口径一致）。 */
function compareIssueOrder(left: Issue, right: Issue): number {
  return left.sort_order - right.sort_order || left.created_at - right.created_at || left.id.localeCompare(right.id);
}

/** 全局父子链深度；带 visited 防环，断环后按已走链长返回。 */
export function getIssueDepth(issues: readonly Issue[], issueId: string): number;
export function getIssueDepth(index: IssueTreeIndex, issueId: string): number;
export function getIssueDepth(source: readonly Issue[] | IssueTreeIndex, issueId: string): number {
  const byId = 'byId' in source ? source.byId : new Map(source.map((i) => [i.id, i]));
  let depth = 1;
  const visited = new Set([issueId]);
  let parentId = byId.get(issueId)?.parent_issue_id ?? null;
  while (parentId !== null && !visited.has(parentId)) {
    visited.add(parentId);
    depth += 1;
    parentId = byId.get(parentId)?.parent_issue_id ?? null;
  }
  return depth;
}

/**
 * 把某列的卡片按全局父子关系排成先序节点：父卡紧邻其在列内的第一个后代，子树不交错。
 * 不在本列但处于路径上的祖先只提供深度/分组，不产出节点；跨列子树的后代仍按全局深度缩进。
 * 同级与根的顺序跟随调用方传入的 columnIssues（列头排序模式已由调用方排好）：
 * 列内卡按自身位置排序；父/祖先不在本列的容器按其列内后代的最小位置归组；
 * 与列内顺序无关的节点回退 (sort_order, created_at, id) 兜底，保证确定性。
 */
export function buildColumnTreeNodes(
  allIssues: readonly Issue[],
  columnIssues: readonly Issue[],
  isClosed: (status: string) => boolean,
  index?: IssueTreeIndex,
): ColumnTreeNode[] {
  const idx = index ?? buildIssueTreeIndex(allIssues);
  const byId = idx.byId;
  const displayPos = new Map(columnIssues.map((issue, i) => [issue.id, i] as const));
  const orderKey = new Map<string, number>();
  const resolveOrderKey = (id: string, path: ReadonlySet<string>): number => {
    const cached = orderKey.get(id);
    if (cached !== undefined) return cached;
    if (path.has(id)) return Number.POSITIVE_INFINITY;
    const own = displayPos.get(id);
    if (own !== undefined) {
      orderKey.set(id, own);
      return own;
    }
    const nextPath = new Set(path);
    nextPath.add(id);
    let best = Number.POSITIVE_INFINITY;
    for (const child of idx.childrenByParent.get(id) ?? []) {
      const value = resolveOrderKey(child.id, nextPath);
      if (value < best) best = value;
    }
    orderKey.set(id, best);
    return best;
  };
  for (const issue of allIssues) resolveOrderKey(issue.id, new Set());
  const compareByDisplayOrder = (left: Issue, right: Issue): number => {
    const leftKey = orderKey.get(left.id) ?? Number.POSITIVE_INFINITY;
    const rightKey = orderKey.get(right.id) ?? Number.POSITIVE_INFINITY;
    if (leftKey !== rightKey) return leftKey - rightKey;
    return compareIssueOrder(left, right);
  };
  const childrenByParent = new Map<string | null, Issue[]>();
  for (const [key, kids] of idx.childrenByParent) {
    childrenByParent.set(key, [...kids].sort(compareByDisplayOrder));
  }

  const columnIds = new Set(columnIssues.map((issue) => issue.id));
  const result: ColumnTreeNode[] = [];
  const emitted = new Set<string>();

  const visit = (issue: Issue, path: ReadonlySet<string>): void => {
    const children = childrenByParent.get(issue.id) ?? [];
    const nextPath = new Set(path);
    nextPath.add(issue.id);
    if (!columnIds.has(issue.id)) {
      for (const child of children) if (!nextPath.has(child.id)) visit(child, nextPath);
      return;
    }
    if (emitted.has(issue.id)) return;
    emitted.add(issue.id);
    const descendants = getIssueDescendantIds(idx, issue.id);
    let descendantClosed = 0;
    for (const id of descendants) {
      const descendant = byId.get(id);
      if (descendant !== undefined && isClosed(descendant.status)) descendantClosed += 1;
    }
    result.push({
      issue,
      depth: getIssueDepth(idx, issue.id),
      hasChildren: children.length > 0,
      descendantTotal: descendants.size,
      descendantClosed,
    });
    for (const child of children) if (!nextPath.has(child.id)) visit(child, nextPath);
  };

  const roots = [
    ...(childrenByParent.get(null) ?? []),
    ...allIssues.filter((issue) => issue.parent_issue_id !== null && !byId.has(issue.parent_issue_id)),
  ].sort(compareByDisplayOrder);
  for (const root of roots) visit(root, new Set());
  // 环内节点没有根入口：按列内顺序补齐，保证任何输入都不丢卡片
  for (const issue of columnIssues) if (!emitted.has(issue.id)) visit(issue, new Set());
  return result;
}

export function getIssueDescendantIds(issues: readonly Issue[], issueId: string): Set<string>;
export function getIssueDescendantIds(index: IssueTreeIndex, issueId: string): Set<string>;
export function getIssueDescendantIds(source: readonly Issue[] | IssueTreeIndex, issueId: string): Set<string> {
  const childrenByParent = new Map<string, string[]>();
  if ('childrenByParent' in source) {
    for (const [key, kids] of source.childrenByParent) {
      if (key === null) continue;
      childrenByParent.set(key, kids.map((k) => k.id));
    }
  } else {
    for (const i of source) {
      if (i.parent_issue_id === null) continue;
      const s = childrenByParent.get(i.parent_issue_id) ?? [];
      s.push(i.id);
      childrenByParent.set(i.parent_issue_id, s);
    }
  }

  const descendants = new Set<string>();
  const pending = [...(childrenByParent.get(issueId) ?? [])];
  while (pending.length > 0) {
    const childId = pending.pop()!;
    if (descendants.has(childId) || childId === issueId) continue;
    descendants.add(childId);
    pending.push(...(childrenByParent.get(childId) ?? []));
  }
  return descendants;
}
