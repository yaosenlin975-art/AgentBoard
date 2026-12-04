/**
 * 列内树卡片附加区：后代进度、展开控件、新建子任务 / 更改父级入口。
 * 全部交互在 activator 之外，且 stopPropagation，避免触发拖拽或打开详情。
 */
import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Issue } from '@agentboard/shared';
import { ApiError } from '../../api/client';
import { createIssue, listIssues, patchIssue } from '../../api/endpoints';
import { getIssueDescendantIds } from '../../lib/issueTree';
import { useAppStore } from '../../state/appStore';

export interface IssueCardTreeExtrasProps {
  issue: Issue;
  allIssues: readonly Issue[];
  hasChildren: boolean;
  expanded: boolean;
  onToggleExpand: () => void;
  descendantTotal: number;
  descendantClosed: number;
}

interface MoveConflict {
  openedAt: number;
  currentAt: number;
  message: string;
  targetTitle: string;
}

const EDITABLE_TREE_STATUSES = new Set(['待规划', '待验收']);

export function IssueCardTreeExtras({
  issue,
  allIssues,
  hasChildren,
  expanded,
  onToggleExpand,
  descendantTotal,
  descendantClosed,
}: IssueCardTreeExtrasProps) {
  const workspaceId = useAppStore((state) => state.workspaceId);
  const queryClient = useQueryClient();
  const [creating, setCreating] = useState(false);
  const [childTitle, setChildTitle] = useState('');
  const [moving, setMoving] = useState(false);
  const [parentId, setParentId] = useState(issue.parent_issue_id ?? '');
  const [openedAt, setOpenedAt] = useState(issue.updated_at);
  const [conflict, setConflict] = useState<MoveConflict | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const occupied = issue.claimed_by !== null;
  const unclosed = descendantTotal - descendantClosed;
  const excludedParents = getIssueDescendantIds(allIssues, issue.id);
  excludedParents.add(issue.id);
  const parentChoices = allIssues.filter((candidate) => !excludedParents.has(candidate.id));

  const stop = (event: { stopPropagation: () => void }): void => event.stopPropagation();

  const submitChild = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const title = childTitle.trim();
    if (title === '' || busy || workspaceId === null) return;
    setBusy(true);
    setError(null);
    try {
      await createIssue({ workspace_id: workspaceId, title, parent_issue_id: issue.id });
      await queryClient.invalidateQueries({ queryKey: ['issues', workspaceId] });
      setChildTitle('');
      setCreating(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '未知错误');
    } finally {
      setBusy(false);
    }
  };

  const submitMove = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const target = parentId === '' ? null : parentId;
    if (target === issue.parent_issue_id || busy || workspaceId === null || conflict !== null) return;
    setBusy(true);
    setError(null);
    try {
      await patchIssue(issue.id, {
        workspace_id: workspaceId,
        expected_updated_at: openedAt,
        parent_issue_id: target,
      });
      await queryClient.invalidateQueries({ queryKey: ['issues', workspaceId] });
      setMoving(false);
      setConflict(null);
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) {
        let currentAt = issue.updated_at;
        try {
          const latest = await listIssues(workspaceId);
          currentAt = latest.find((item) => item.id === issue.id)?.updated_at ?? currentAt;
        } catch {
          // 刷新失败时保留卡面版本，冲突提示仍在
        }
        setConflict({
          openedAt,
          currentAt,
          message: cause.message,
          targetTitle: parentId === '' ? '根任务' : (allIssues.find((item) => item.id === parentId)?.title ?? parentId),
        });
      } else {
        setError(cause instanceof Error ? cause.message : '未知错误');
      }
      setBusy(false);
    }
  };

  return (
    <div className="space-y-1 px-3.5 pb-2" onClick={stop} onPointerDown={stop}>
      {descendantTotal > 0 && (
        <p
          data-testid={`descendant-progress-${issue.id}`}
          className="text-xs text-ink-3"
        >
          后代进度：{descendantClosed}/{descendantTotal} 已关闭
          {unclosed > 0 && (
            <>
              ；仍有 {unclosed} 项未关闭
              <span className="mt-0.5 block text-red-600 dark:text-red-400">关闭前需先关闭全部后代任务。</span>
            </>
          )}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2 text-xs text-ink-3">
        {hasChildren && (
          <button
            type="button"
            data-testid={`tree-toggle-${issue.id}`}
            aria-expanded={expanded}
            aria-label={`${expanded ? '折叠' : '展开'}子任务：${issue.title}`}
            onClick={(event) => { stop(event); onToggleExpand(); }}
            className="rounded px-1 text-ink-3 hover:bg-surface-raised hover:text-accent focus-visible:outline-2 focus-visible:outline-accent"
          >
            {expanded ? '▾' : '▸'} 子任务
          </button>
        )}
        {EDITABLE_TREE_STATUSES.has(issue.status) && (
          <>
            <button
              type="button"
              data-testid={`card-create-child-${issue.id}`}
              disabled={busy}
              onClick={(event) => { stop(event); setCreating((value) => !value); setError(null); }}
              className="rounded px-1 text-ink-3 hover:bg-surface-raised hover:text-accent focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40"
            >
              新建子任务
            </button>
            <button
              type="button"
              data-testid={`card-move-parent-${issue.id}`}
              disabled={busy || occupied}
              title={occupied ? '占用中的任务不能更改父级' : undefined}
              onClick={(event) => {
                stop(event);
                setMoving((value) => !value);
                setOpenedAt(issue.updated_at);
                setParentId(issue.parent_issue_id ?? '');
                setConflict(null);
                setError(null);
              }}
              className="rounded px-1 text-ink-3 hover:bg-surface-raised hover:text-accent focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40"
            >
              移动 / 更改父级
            </button>
          </>
        )}
      </div>
      {creating && (
        <form
          data-testid={`card-create-child-form-${issue.id}`}
          onSubmit={(event) => void submitChild(event)}
          className="flex items-center gap-1"
        >
          <input
            aria-label={`子任务标题：${issue.title}`}
            value={childTitle}
            onChange={(event) => setChildTitle(event.target.value)}
            placeholder="子任务标题"
            className="min-w-0 flex-1 rounded border border-hairline bg-surface-card px-1.5 py-1 text-xs"
          />
          <button type="submit" disabled={busy || childTitle.trim() === ''} className="rounded bg-accent px-1.5 py-1 text-xs text-accent-ink disabled:opacity-40">添加</button>
          <button type="button" onClick={(event) => { stop(event); setCreating(false); }} className="rounded px-1 py-1 text-xs text-ink-3">取消</button>
        </form>
      )}
      {moving && (
        <form
          data-testid={`card-move-parent-form-${issue.id}`}
          onSubmit={(event) => void submitMove(event)}
          className="flex flex-wrap items-center gap-1"
        >
          <select
            aria-label={`新父任务：${issue.title}`}
            value={parentId}
            disabled={conflict !== null}
            onChange={(event) => setParentId(event.target.value)}
            className="min-w-0 flex-1 rounded border border-hairline bg-surface-card px-1.5 py-1 text-xs disabled:opacity-60"
          >
            <option value="">移至根任务</option>
            {parentChoices.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.title}</option>)}
          </select>
          <button type="submit" disabled={busy || conflict !== null || parentId === (issue.parent_issue_id ?? '')} className="rounded bg-accent px-1.5 py-1 text-xs text-accent-ink disabled:opacity-40">保存父级</button>
          <button type="button" onClick={(event) => { stop(event); setMoving(false); setConflict(null); }} className="rounded px-1 py-1 text-xs text-ink-3">取消</button>
        </form>
      )}
      {conflict !== null && (
        <p role="alert" className="text-xs text-red-600 dark:text-red-400">
          移动“{issue.title}”发生版本冲突：打开表单时版本 {conflict.openedAt}，当前版本 {conflict.currentAt}。目标“{conflict.targetTitle}”已保留，请取消并重新打开后重试。服务器提示：{conflict.message}
        </p>
      )}
      {error !== null && <p role="alert" className="text-xs text-red-600 dark:text-red-400">{error}</p>}
    </div>
  );
}
