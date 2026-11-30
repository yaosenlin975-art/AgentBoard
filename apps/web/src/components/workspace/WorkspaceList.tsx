/**
 * 左浮窗内容：工作空间列表（260px），空态引导 + 新增弹窗 + 拖拽排序（WS-REORDER）+ 搜索/置顶（WS-DRAWER-01）。
 * 排序：本地立即乐观重排 → POST /api/workspaces/reorder（带 Idempotency-Key）→ 用响应整体覆盖；
 * 失败回滚并提示；集合冲突（409 WORKSPACE_SET_CHANGED）只提示刷新，不重试；顺序冲突是 LWW，不报「他人已修改」。
 * 搜索：按名称 + 路径大小写不敏感过滤视图，不改服务端排序。
 * 置顶：复用同一条 reorder 提交路径（置顶→首位；取消置顶→还原置顶前位置），按下态与原始位置记在 localStorage。
 */
import { useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy } from '@dnd-kit/sortable';
import type { Workspace } from '@agentboard/shared';
import { api } from '../../api/client';
import { listIssueCounts } from '../../api/endpoints';
import { useAppStore } from '../../state/appStore';
import { useNavStore } from '../../state/navStore';
import { useOverlayStore } from '../../state/overlayStore';
import {
  commitWorkspaceOrder,
  moveWorkspace,
  pinnedOrder,
  readPinned,
  sortWorkspaces,
  WORKSPACES_KEY,
  writePinned,
  type PinnedEntry,
} from '../../lib/workspaceReorder';
import { WorkspaceCard } from './WorkspaceCard';
import { NewWorkspaceDialog } from './NewWorkspaceDialog';
import { EmptyState } from '../ui/EmptyState';
import { Modal } from '../ui/Modal';
import { Skeleton } from '../ui/Skeleton';
import { BUTTON_PRIMARY, BUTTON_SECONDARY, FIELD_CLASS } from '../ui/buttonStyles';

const WORKSPACES_ALL_KEY = [...WORKSPACES_KEY, 'include-archived'] as const;
const WORKSPACE_REFRESH_MS = 15_000;

export function useAllWorkspaces(refresh = false) {
  return useQuery({
    queryKey: WORKSPACES_ALL_KEY,
    queryFn: () => api.get<Workspace[]>('/api/workspaces?include_archived=true'),
    staleTime: WORKSPACE_REFRESH_MS,
    refetchInterval: refresh ? WORKSPACE_REFRESH_MS : false,
  });
}

type WorkspaceAction = 'rename' | 'archive' | 'restore';
const WORKSPACE_ACTION_LABELS = { rename: '重命名', archive: '归档', restore: '恢复' } as const;

/** counts 端点单次 workspace_ids 上限（服务端 MAX_COUNT_WORKSPACES = 50） */
const COUNT_BATCH_SIZE = 50;

interface WorkspaceIssueCounts {
  workspace_id: string;
  total: number;
  counts: Record<string, number>;
}

/** PERF-4b：按 50 个一批拉 counts，合并为 workspace_id → (status → count) */
async function fetchIssueCounts(ids: string[]): Promise<Record<string, Record<string, number>>> {
  const merged: Record<string, Record<string, number>> = {};
  for (let index = 0; index < ids.length; index += COUNT_BATCH_SIZE) {
    const chunk = ids.slice(index, index + COUNT_BATCH_SIZE);
    const page = await listIssueCounts<{ items: WorkspaceIssueCounts[] }>(chunk);
    for (const item of page.items) merged[item.workspace_id] = item.counts;
  }
  return merged;
}

export function WorkspaceList() {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [archiveExpanded, setArchiveExpanded] = useState<boolean | null>(null);
  const [action, setAction] = useState<{ kind: WorkspaceAction; workspace: Workspace } | null>(null);
  const [name, setName] = useState('');
  const [archiveReason, setArchiveReason] = useState('');
  const selectedWorkspaceId = useAppStore((state) => state.workspaceId);
  const [pinnedEntries, setPinnedEntries] = useState<PinnedEntry[]>(() => readPinned());
  const queryClient = useQueryClient();
  /** 同一次拖拽/移动重试复用同一个幂等键 */
  const idempotencyRef = useRef<string | null>(null);

  const { data: workspaces, isLoading } = useQuery({
    queryKey: WORKSPACES_KEY,
    queryFn: () => api.get<Workspace[]>('/api/workspaces'),
    refetchInterval: WORKSPACE_REFRESH_MS,
  });
  const { data: allWorkspaces, isLoading: loadingArchive } = useAllWorkspaces();
  const list = sortWorkspaces(workspaces ?? []);
  const archived = sortWorkspaces((allWorkspaces ?? []).filter((workspace) => workspace.archived_at != null));
  const needle = query.trim().toLowerCase();
  const matches = (workspace: Workspace) =>
    workspace.name.toLowerCase().includes(needle) || workspace.path.toLowerCase().includes(needle);
  const entries = list.map((workspace, index) => ({ workspace, index })).filter(({ workspace }) => matches(workspace));
  const archivedEntries = archived.filter(matches);
  const archiveOpen = archiveExpanded ?? (list.length === 0 || (needle !== '' && archivedEntries.length > 0));

  const edit = useMutation({
    mutationFn: ({ id, body }: { id: string; body: { name: string } | { archived: true; reason?: string } | { archived: false } }) =>
      api.patch<Workspace>(`/api/workspaces/${encodeURIComponent(id)}`, body),
    onSuccess: async (updated, { body }) => {
      if ('archived' in body && body.archived && useAppStore.getState().workspaceId === updated.id) {
        useAppStore.getState().selectWorkspace(null);
        useNavStore.getState().setView('board');
        useOverlayStore.getState().openLeft();
      }
      await queryClient.invalidateQueries({ queryKey: WORKSPACES_KEY });
      setAction(null);
    },
  });
  const openAction = (kind: WorkspaceAction, workspace: Workspace) => {
    edit.reset();
    setName(workspace.name);
    setArchiveReason('');
    setAction({ kind, workspace });
  };
  const closeAction = () => {
    if (!edit.isPending) setAction(null);
  };
  const submitAction = (event: FormEvent) => {
    event.preventDefault();
    if (action === null || edit.isPending || (action.kind === 'rename' && name.trim() === '')) return;
    const reason = archiveReason.trim();
    let body: Parameters<typeof edit.mutate>[0]['body'];
    if (action.kind === 'rename') body = { name: name.trim() };
    else if (action.kind === 'restore') body = { archived: false };
    else body = reason ? { archived: true, reason } : { archived: true };
    edit.mutate({
      id: action.workspace.id,
      body,
    });
  };
  /**
   * PERF-4b：可见工作区的状态计数一次聚合拉取，替代每卡一次全量 `GET /api/issues`。
   * 服务端单次上限 50 个 workspace_id，超出按 50 分批（仍是 O(n/50) 次，不是 N+1）。
   * 失败（404 / 网络）时 `isError` → 卡片回落旧全量路径。
   */
  const visibleIds = entries.map(({ workspace }) => workspace.id);
  const countsQuery = useQuery({
    queryKey: ['issues', 'counts', visibleIds],
    queryFn: () => fetchIssueCounts(visibleIds),
    enabled: visibleIds.length > 0,
    retry: false,
  });
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const submit = async (ordered: Workspace[]): Promise<boolean> => {
    if (idempotencyRef.current === null) idempotencyRef.current = crypto.randomUUID();
    const key = idempotencyRef.current;
    const outcome = await commitWorkspaceOrder(queryClient, ordered, key);
    if (outcome.ok) {
      idempotencyRef.current = null;
      setNotice(null);
      return true;
    }
    setNotice(outcome.message);
    return false;
  };

  const onDragEnd = (event: DragEndEvent): void => {
    idempotencyRef.current = null; // 新的拖拽 = 新操作 = 新幂等键
    const { active, over } = event;
    if (over === null || active.id === over.id) return;
    const from = list.findIndex((item) => item.id === active.id);
    const to = list.findIndex((item) => item.id === over.id);
    if (from < 0 || to < 0) return;
    void submit(moveWorkspace(list, from, to));
  };

  const moveBy = (index: number, delta: number): void => {
    idempotencyRef.current = null;
    void submit(moveWorkspace(list, index, index + delta));
  };

  const togglePin = (id: string): void => {
    idempotencyRef.current = null;
    const from = list.findIndex((workspace) => workspace.id === id);
    if (from < 0) return;
    const pinning = !pinnedEntries.some((entry) => entry.id === id);
    const previous = pinnedEntries;
    const nextPinned = pinning
      ? [...previous, { id, originIndex: from }]
      : previous.filter((entry) => entry.id !== id);
    setPinnedEntries(nextPinned);
    writePinned(nextPinned);
    void submit(pinnedOrder(list, id, pinning, previous)).then((ok) => {
      if (ok) return;
      // 顺序提交失败：按下态跟着回滚，避免与权威顺序不一致
      setPinnedEntries(previous);
      writePinned(previous);
    });
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-10 shrink-0 items-center justify-between px-2">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-ink-3">
          工作空间
        </h2>
        <button
          type="button"
          aria-label="新增工作空间"
          onClick={() => setDialogOpen(true)}
          className="rounded px-2 py-1 text-xs text-ink-2 transition-colors hover:bg-accent-soft hover:text-accent"
        >
          + 新增
        </button>
      </div>

      <div className="shrink-0 px-2 pb-2">
        <input
          type="search"
          data-testid="workspace-search"
          aria-label="搜索工作空间"
          placeholder="搜索名称或路径…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="w-full rounded border border-hairline bg-surface-card px-2 py-1 text-xs text-ink outline-none placeholder:text-ink-3 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
        />
      </div>

      {notice !== null && (
        <p role="alert" data-testid="workspace-order-notice" className="mx-2 mb-1 rounded border border-hairline bg-accent-soft px-2 py-1 text-xs text-accent">
          {notice}
        </p>
      )}

      <div className="flex-1 overflow-y-auto px-2 pb-2" role="list" aria-label="工作空间列表">
        {isLoading && <Skeleton testId="workspace-list-loading" rows={2} className="mt-4" />}
        {!isLoading && !loadingArchive && list.length === 0 && archived.length === 0 && (
          <EmptyState className="mt-8" title="还没有工作空间" hint="点击右上角「+ 新增」创建第一个工作空间" />
        )}
        {!isLoading && !loadingArchive && (list.length > 0 || archived.length > 0) && entries.length === 0 && archivedEntries.length === 0 && (
          <EmptyState testId="workspace-search-empty" compact className="mt-4" title="没有匹配的工作空间" hint="换个关键词，或清空搜索框" />
        )}
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={entries.map(({ workspace }) => workspace.id)} strategy={verticalListSortingStrategy}>
            {entries.map(({ workspace, index }) => (
              <WorkspaceCard
                key={workspace.id}
                workspace={workspace}
                canMoveUp={index > 0}
                canMoveDown={index < list.length - 1}
                pinned={pinnedEntries.some((entry) => entry.id === workspace.id)}
                onMoveUp={() => moveBy(index, -1)}
                onMoveDown={() => moveBy(index, 1)}
                onTogglePin={() => togglePin(workspace.id)}
                onRename={() => openAction('rename', workspace)}
                onArchive={() => openAction('archive', workspace)}
                statusCounts={
                  countsQuery.isError
                    ? null
                    : countsQuery.data === undefined
                      ? undefined
                      : countsQuery.data[workspace.id] ?? {}
                }
              />
            ))}
          </SortableContext>
        </DndContext>
        {archived.length > 0 && (
          <div role="listitem" className="mt-2 border-t border-hairline pt-2">
            <button
              type="button"
              aria-expanded={archiveOpen}
              onClick={() => setArchiveExpanded(!archiveOpen)}
              className="flex w-full justify-between rounded px-2 py-1.5 text-left text-xs font-medium text-ink-2 hover:bg-surface-raised"
            >
              <span>已归档（{archived.length}）</span>
              <span aria-hidden="true">{archiveOpen ? '▾' : '▸'}</span>
            </button>
            {archiveOpen && (
              <ul className="space-y-1 pt-1" aria-label="已归档工作区">
                {archivedEntries.map((workspace) => (
                  <li key={workspace.id} className="flex items-center gap-1 rounded border border-hairline p-1">
                    <button
                      type="button"
                      aria-pressed={selectedWorkspaceId === workspace.id}
                      onClick={() => useAppStore.getState().selectWorkspace(workspace.id)}
                      className="min-w-0 flex-1 rounded px-2 py-1 text-left hover:bg-surface-raised"
                    >
                      <span className="block truncate text-sm font-medium" title={workspace.name}>{workspace.name}</span>
                      <span className="block truncate text-xs text-ink-3" title={workspace.path}>{workspace.path}</span>
                    </button>
                    <button type="button" className={BUTTON_SECONDARY} onClick={() => openAction('restore', workspace)}
                      aria-label={`恢复 ${workspace.name}`}>
                      恢复
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      <NewWorkspaceDialog open={dialogOpen} onClose={() => setDialogOpen(false)} />
      <Modal
        open={action !== null}
        title={action === null ? '' : `${WORKSPACE_ACTION_LABELS[action.kind]}工作区`}
        onClose={closeAction}
      >
        <form onSubmit={submitAction} className="space-y-3">
          {action?.kind === 'rename' ? (
            <label className="block text-sm text-ink-2">
              <span className="mb-1 block">工作区名称</span>
              <input className={`w-full ${FIELD_CLASS}`} value={name} required disabled={edit.isPending}
                onChange={(event) => setName(event.target.value)} />
            </label>
          ) : (
            <p className="text-sm text-ink-2">
              {action?.kind === 'archive'
                ? `归档「${action.workspace.name}」后，它将从日常列表和任务浮窗移出，并暂停新建和领取任务。已有任务仍可查看和收尾。`
                : `恢复「${action?.workspace.name}」后，它将回到工作区列表，并可以继续新建和领取任务。`}
            </p>
          )}
          {action?.kind === 'archive' && (
            <div>
              <label className="block text-sm text-ink-2">
                <span className="mb-1 block">强制归档原因（可选）</span>
                <textarea rows={2} maxLength={500} className={`w-full ${FIELD_CLASS}`} value={archiveReason}
                  disabled={edit.isPending} aria-describedby="workspace-archive-reason-hint"
                  onChange={(event) => setArchiveReason(event.target.value)} />
              </label>
              <p id="workspace-archive-reason-hint" className="mt-1 text-xs text-ink-3">
                工作区有未完成任务或数据库正在下沉时，填写原因可强制归档，原因会记入归档记录。
              </p>
            </div>
          )}
          {edit.error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{edit.error.message}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className={BUTTON_SECONDARY} onClick={closeAction} disabled={edit.isPending}>取消</button>
            <button type="submit" className={BUTTON_PRIMARY}
              disabled={edit.isPending || (action?.kind === 'rename' && name.trim() === '')}>
              {action?.kind === 'rename' ? '保存' : action === null ? '' : WORKSPACE_ACTION_LABELS[action.kind]}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
