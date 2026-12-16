/**
 * 看板单列（§7.3）：列头（名称 + 新建入口 + 计数）、可落点容器、卡片列表；空列占位提示。
 * 新建入口（NEW-ISSUE-PLUS）：只由外层对「待规划」列传入 onCreateIssue —— 新任务由服务端固定落在待规划。
 * 列宽（BOARD-COLS）：宽高由外层 grid 的列轨道决定（minmax(240px, 1fr)），这里不再写死宽度。
 * 排序控件（SORT-PLAN）：只由外层对「待规划」列传入 sortControl，渲染在列头下方；其它列没有。
 * 列内树：卡片按全局父子链缩进并先序排列；筛选时补回本列祖先路径；展开控件只出现在有后代的卡上。
 */
import { useDroppable } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { useQueryClient } from '@tanstack/react-query';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Issue } from '@agentboard/shared';
import { useAppStore } from '../../state/appStore';
import { columnDroppableId } from '../../lib/dnd';
import { buildColumnTreeNodes, buildIssueTreeIndex, getIssueAncestors, getIssueDepth, getIssueDescendantIds } from '../../lib/issueTree';
import { groupIssuesForDisplay, type BoardDensity, type BoardGrouping } from '../../lib/displayOptions';
import { issueInScope, type SelectionScope } from '../../lib/selection';
import { isClosed, useWorkspaceStatuses } from '../../lib/workspaceStatuses';
import { IssueCard } from './IssueCard';
import { IssueCardTreeExtras } from './IssueCardTreeExtras';
import { EmptyState } from '../ui/EmptyState';
import { Skeleton } from '../ui/Skeleton';

/**
 * PERF（看板 1335 卡）：一次把整列几千个 useSortable 卡片挂进 DOM 会产生 2s+ 长任务。
 * 首屏只挂一小段，底部哨兵进入滚动视口（留出 400px 预取）后再按批追加。
 * 已挂载的卡片不再卸载：拖拽/缩进/选择/详情高亮的行为完全不变，只是挂载时机分散到多帧。
 * jsdom 无 IntersectionObserver（也不做布局）：直接全量渲染，既有测试语义不变。
 */
const INITIAL_MOUNTED_CARDS = 24;
const MOUNT_CHUNK_CARDS = 48;
const CAN_INCREMENTAL_MOUNT = typeof IntersectionObserver !== 'undefined';

/** CR2-6：memo 化 —— 只有本列 issues / 选择态 / 显示偏好变化时才重渲 */
export const Column = memo(function Column({
  status,
  issues,
  onCreateIssue,
  onCreateChild,
  onReleaseRunning,
  sortControl,
  accent,
  density = 'comfortable',
  grouping = 'none',
  selectionActive = false,
  selectionScope = null,
  selectedIds,
  onToggleSelect,
  onToggleSelectColumn,
  reparentTargetId = null,
  loading = false,
  leafOnly = false,
}: {
  /** 列名（STATUS-3-UI：内置五条 + 任意自定义状态） */
  status: string;
  issues: Issue[];
  onCreateIssue?: () => void;
  /** 新建子任务：打开新建任务弹窗并预填父任务 */
  onCreateChild: (parentId: string) => void;
  /** REL-2：批量退回运行中任务（只由外层对「进行中」列传入） */
  onReleaseRunning?: () => void;
  sortControl?: ReactNode;
  /** 列头强调色（按 workspace_status.kind：已废弃与已关闭要区分开） */
  accent?: string;
  /** BORROW-1.1 显示偏好 */
  density?: BoardDensity;
  grouping?: BoardGrouping;
  /** 两段式选择：仅范围内卡片可勾选 */
  selectionActive?: boolean;
  selectionScope?: SelectionScope | null;
  selectedIds?: ReadonlySet<string>;
  onToggleSelect?: (id: string) => void;
  /** 选择态下列头整列 toggle：只增删本列 id（全选本列 / 清空本列） */
  onToggleSelectColumn?: (ids: readonly string[]) => void;
  /** 卡⑥（ad3af188）：当前拖拽悬停认定的归子目标卡 id；命中卡描一圈强调，提示「松手后成为其子任务」 */
  reparentTargetId?: string | null;
  /**
   * PERF-9：真实加载中（React Query isPending）才为 true —— 渲染列骨架，不把 `[]` 当真空态。
   */
  loading?: boolean;
  /** HOME-01：首页状态过滤只显示叶子卡，不补回本列祖先（与 /api/systems/summary 计数口径一致） */
  leafOnly?: boolean;
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: columnDroppableId(status),
    data: { type: 'column', status },
  });
  const workspaceId = useAppStore((state) => state.workspaceId);
  const queryClient = useQueryClient();
  const statuses = useWorkspaceStatuses(workspaceId);
  const allIssues = queryClient.getQueryData<Issue[]>(['issues', workspaceId]) ?? issues;
  const treeIndex = useMemo(() => buildIssueTreeIndex(allIssues), [allIssues]);
  const allById = treeIndex.byId;
  const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(() => new Set());

  // 筛选时 Board 只传命中卡；补回本列祖先，保持缩进层级与「命中可见」同时成立。
  const displayIssues = useMemo(() => {
    if (leafOnly) return [...issues];
    const result = [...issues];
    const ids = new Set(result.map((issue) => issue.id));
    for (const issue of issues) {
      for (const ancestor of getIssueAncestors(treeIndex, issue.id)) {
        if (ancestor.status === status && !ids.has(ancestor.id)) {
          ids.add(ancestor.id);
          result.push(ancestor);
        }
      }
    }
    return result;
  }, [issues, allIssues, status, leafOnly]);

  // 可见集合真的变了（搜索/标签/状态过滤）才重置挂载量；单卡更新不抖回第一屏。
  const visibleSignature = useMemo(() => displayIssues.map((issue) => issue.id).join('|'), [displayIssues]);
  const initialMountCount = CAN_INCREMENTAL_MOUNT ? INITIAL_MOUNTED_CARDS : displayIssues.length;
  // 追加挂载时避免把所有已挂卡片的 treeExtras 重建一遍（IssueCard.memo 因此失效，逐批重渲全列）。
  const extrasCache = useRef(new Map<string, { deps: readonly unknown[]; node: ReactNode }>());
  const [mountState, setMountState] = useState(() => ({ signature: visibleSignature, count: initialMountCount }));
  if (mountState.signature !== visibleSignature) {
    // React 官方的「props 变化时调整 state」写法：本轮渲染作废，立即以新 state 重渲。
    setMountState({ signature: visibleSignature, count: initialMountCount });
    extrasCache.current.clear();
  }
  const mountCount = mountState.signature === visibleSignature ? mountState.count : initialMountCount;
  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const loadMore = useCallback(() => {
    setMountState((prev) => prev.signature === visibleSignature
      ? { signature: prev.signature, count: Math.min(prev.count + MOUNT_CHUNK_CARDS, displayIssues.length) }
      : prev);
  }, [visibleSignature, displayIssues.length]);
  useEffect(() => {
    if (!CAN_INCREMENTAL_MOUNT || mountCount >= displayIssues.length) return;
    const root = scrollRef.current;
    const sentinel = sentinelRef.current;
    if (root === null || sentinel === null) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) loadMore();
    }, { root, rootMargin: '400px 0px' });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [loadMore, mountCount, displayIssues.length]);

  const groups = groupIssuesForDisplay(displayIssues, grouping);
  // 选择态列头整列 toggle（BOARD-SEL-1）：只统计本列 id；空列不渲染（沿用空列隐藏附加控件的惯例）
  const columnIds = issues.map((issue) => issue.id);
  const selectedInColumn = selectionActive
    ? columnIds.filter((id) => selectedIds?.has(id) ?? false).length
    : 0;
  const allSelected = columnIds.length > 0 && selectedInColumn === columnIds.length;
  const partiallySelected = selectedInColumn > 0 && !allSelected;
  const showColumnToggle =
    selectionActive && onToggleSelectColumn !== undefined && !loading && columnIds.length > 0;

  const renderNode = (node: (ReturnType<typeof buildColumnTreeNodes>)[number]) => {
    const collapsed = collapsedIds.has(node.issue.id);
    const deps = [node.issue, allIssues, collapsed, node.descendantTotal, node.descendantClosed, onCreateChild] as const;
    const cached = extrasCache.current.get(node.issue.id);
    let treeExtras = cached?.node;
    if (cached === undefined || deps.some((dep, index) => dep !== cached.deps[index])) {
      treeExtras = (
        <IssueCardTreeExtras
          issue={node.issue}
          allIssues={allIssues}
          hasChildren={node.descendantTotal > 0}
          expanded={!collapsed}
          onToggleExpand={() =>
            setCollapsedIds((previous) => {
              const next = new Set(previous);
              if (next.has(node.issue.id)) next.delete(node.issue.id);
              else next.add(node.issue.id);
              return next;
            })
          }
          descendantTotal={node.descendantTotal}
          descendantClosed={node.descendantClosed}
          onCreateChild={onCreateChild}
        />
      );
      extrasCache.current.set(node.issue.id, { deps, node: treeExtras });
    }
    return (
      <div key={node.issue.id} style={{ marginLeft: (node.depth - 1) * 12 }}>
        <IssueCard
          issue={node.issue}
          density={density}
          selectable={selectionActive && issueInScope(selectionScope, node.issue)}
          selected={selectedIds?.has(node.issue.id) ?? false}
          onToggleSelect={onToggleSelect}
          depth={node.depth}
          reparentTarget={reparentTargetId === node.issue.id}
          treeExtras={treeExtras}
        />
      </div>
    );
  };

  const renderTree = (source: Issue[]) => {
    const sourceIds = new Set(source.map((issue) => issue.id));
    const hasRelation = source.some((issue) =>
      getIssueAncestors(treeIndex, issue.id).some((ancestor) => sourceIds.has(ancestor.id)),
    );
    if (!hasRelation) {
      // 平铺列保持调用方顺序（规划列排序 / 列排序）；仅在确有本列父子链时启用树序。
      const flat = source.map((issue) => {
        const descendants = getIssueDescendantIds(treeIndex, issue.id);
        let descendantClosed = 0;
        for (const id of descendants) {
          const descendant = allById.get(id);
          if (descendant !== undefined && isClosed(descendant.status, statuses.byName.get(descendant.status)?.kind)) {
            descendantClosed += 1;
          }
        }
        return {
          issue,
          depth: getIssueDepth(treeIndex, issue.id),
          hasChildren: descendants.size > 0,
          descendantTotal: descendants.size,
          descendantClosed,
        };
      });
      return {
        ids: flat.map((node) => node.issue.id),
        content: flat.slice(0, mountCount).map(renderNode),
        hasMore: flat.length > mountCount,
      };
    }
    const nodes = buildColumnTreeNodes(allIssues, source, (candidate) =>
      isClosed(candidate, statuses.byName.get(candidate)?.kind), treeIndex,
    );
    const visible = nodes.filter((node) =>
      !getIssueAncestors(treeIndex, node.issue.id).some((ancestor) => collapsedIds.has(ancestor.id)),
    );
    return {
      ids: visible.map((node) => node.issue.id),
      content: visible.slice(0, mountCount).map(renderNode),
      hasMore: visible.length > mountCount,
    };
  };

  const tree = renderTree(displayIssues);
  const groupTrees = groups?.map((group) => ({ group, tree: renderTree(group.issues) })) ?? null;
  const hasMoreCards = tree.hasMore || (groupTrees?.some(({ tree: item }) => item.hasMore) ?? false);

  return (
    <section
      data-testid={`column-${status}`}
      className="flex min-h-0 min-w-0 flex-col rounded-xl border border-hairline bg-surface-raised"
    >
      <header className="flex items-center justify-between px-3 pb-1 pt-3">
        <div className="flex min-w-0 items-center gap-1">
          <h3 className={`text-body14 font-semibold ${accent ?? ''}`}>{status}</h3>
          {onCreateIssue !== undefined && (
            <button
              type="button"
              data-testid={`column-create-${status}`}
              aria-label={`新建任务（${status}）`}
              title={`新建任务（${status}）`}
              onClick={onCreateIssue}
              className="rounded px-1.5 text-body14 leading-5 text-ink-3 hover:bg-surface-card hover:text-accent focus-visible:outline-2 focus-visible:outline-accent"
            >
              +
            </button>
          )}
          {/* 排序控件（SORT-ICON）：紧跟 + 号右侧 */}
          {sortControl}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {showColumnToggle && (
            <button
              type="button"
              role="checkbox"
              aria-checked={allSelected ? true : partiallySelected ? 'mixed' : false}
              aria-label={`选择本列全部任务（${status}）`}
              title={
                allSelected
                  ? `取消选择本列全部任务（${status}）`
                  : `选择本列全部任务（${status}）`
              }
              data-testid={`column-select-all-${status}`}
              onClick={() => onToggleSelectColumn(columnIds)}
              className={`flex h-4 w-4 items-center justify-center rounded border text-[10px] leading-none transition-colors focus-visible:outline-2 focus-visible:outline-accent ${
                allSelected
                  ? 'border-accent bg-accent text-accent-ink'
                  : partiallySelected
                    ? 'border-accent bg-accent-soft text-accent'
                    : 'border-hairline bg-surface-card text-transparent hover:border-ink-3'
              }`}
            >
              {partiallySelected ? '−' : '✓'}
            </button>
          )}
          {onReleaseRunning !== undefined && issues.length > 0 && (
            <button
              type="button"
              data-testid="column-release-running"
              aria-label={`退回运行中任务（${status}）`}
              title="批量退回运行中任务到待规划"
              onClick={onReleaseRunning}
              className="rounded px-1.5 text-caption12 leading-5 text-ink-3 hover:bg-surface-card hover:text-accent focus-visible:outline-2 focus-visible:outline-accent"
            >
              退回
            </button>
          )}
          <span
            data-testid={`count-${status}`}
            className="tabular-nums text-caption12 font-medium text-ink-3"
          >
            {loading ? '—' : issues.length}
          </span>
        </div>
      </header>
      <div
        ref={(node) => {
          setNodeRef(node);
          scrollRef.current = node;
        }}
        className={`m-2 flex min-h-24 flex-1 flex-col ${density === 'compact' ? 'gap-1' : 'gap-2'} overflow-y-auto rounded-lg p-1 transition-colors ${
          isOver ? 'bg-accent-soft' : ''
        }`}
      >
        {loading ? (
          <Skeleton rows={3} testId={`column-skeleton-${status}`} className="m-1" />
        ) : (
          <>
            {groupTrees === null ? (
              <SortableContext items={tree.ids} strategy={verticalListSortingStrategy}>
                {tree.content}
              </SortableContext>
            ) : (
              <>
                {groupTrees.map(({ group, tree: groupTree }) => (
                  <section key={group.key} data-testid={`board-group-${status}-${group.key}`} className="flex flex-col gap-1">
                    <div className="flex items-center justify-between px-1 pt-1 text-micro11 font-medium text-ink-3">
                      <span>{group.label}</span>
                      <span className="tabular-nums">{group.issues.length}</span>
                    </div>
                    <SortableContext items={groupTree.ids} strategy={verticalListSortingStrategy}>
                      {groupTree.content}
                    </SortableContext>
                  </section>
                ))}
              </>
            )}
            {issues.length === 0 && (
              <>
                <EmptyState
                  compact
                  testId={`empty-${status}`}
                  title="暂无任务"
                  hint={onCreateIssue === undefined ? '把卡片拖到本列' : '把卡片拖到本列，或点下方按钮新建（新任务进入待规划）'}
                  className="flex-1 justify-center"
                />
                {onCreateIssue !== undefined && (
                  <button
                    type="button"
                    data-testid={`empty-create-${status}`}
                    onClick={onCreateIssue}
                    className="mx-auto mb-2 shrink-0 rounded-md border border-accent bg-accent-soft px-2.5 py-1 text-caption12 font-medium text-accent transition-colors duration-150 hover:bg-accent hover:text-accent-ink motion-reduce:transition-none"
                  >
                    + 新建任务
                  </button>
                )}
              </>
            )}
          </>
        )}
        {hasMoreCards && (
          <div
            ref={sentinelRef}
            data-testid={`column-load-more-${status}`}
            aria-hidden="true"
            className="h-4 shrink-0"
          />
        )}
      </div>
    </section>
  );
});
