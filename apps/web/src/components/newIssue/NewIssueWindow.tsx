/**
 * 卡 6338c169：全局新建任务热键的独立浮窗页面（路由 /new-issue）。
 *
 * 复用共享 NewIssueDialog 表单（含目标工作区选择、图片、智能创建）；默认工作区取
 * localStorage 持久化的上次选中（appStore persist），没有则第一个未归档工作区。
 * 关闭语义：提交成功 / 取消 / Esc / ✕ 都销毁本浮窗（close_new_issue_window），
 * 下次热键全新表单；浮窗存续期间连按热键只聚焦，草稿保留（壳侧不重建 webview）。
 */
import { useCallback, useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Workspace } from '@agentboard/shared';
import { api } from '../../api/client';
import { WORKSPACES_KEY } from '../../lib/workspaceReorder';
import { useAppStore } from '../../state/appStore';
import { ToastProvider } from '../../lib/toast';
import { NewIssueDialog } from '../topbar/NewIssueDialog';

interface TauriInternals {
  invoke<T = unknown>(command: string, args?: Record<string, unknown>): Promise<T>;
}

/** 销毁本浮窗；浏览器调试环境无壳可关，忽略。 */
export function closeNewIssueWindow(): void {
  const internals = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
  if (!internals) return;
  void internals.invoke('close_new_issue_window').catch((error: unknown) => {
    console.error('关闭新建任务浮窗失败', error);
  });
}

/** 默认目标工作区：上次选中且未归档 → 第一个未归档 → ''（表单内必选后才可提交）。 */
export function pickDefaultWorkspace(workspaces: Workspace[], persistedId: string | null): string {
  const active = workspaces.filter((workspace) => workspace.archived_at == null);
  if (persistedId !== null && active.some((workspace) => workspace.id === persistedId)) return persistedId;
  return active[0]?.id ?? '';
}

export function NewIssueWindow() {
  const persistedId = useAppStore((s) => s.workspaceId);
  const { data: workspaces, isPending, isError, refetch } = useQuery({
    queryKey: WORKSPACES_KEY,
    queryFn: () => api.get<Workspace[]>('/api/workspaces'),
  });
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);

  // 工作区列表到达后定一次默认值；此后用户改选不被覆盖。
  useEffect(() => {
    if (workspaceId !== null || workspaces === undefined) return;
    setWorkspaceId(pickDefaultWorkspace(workspaces, persistedId));
  }, [workspaces, persistedId, workspaceId]);

  const onClose = useCallback(() => closeNewIssueWindow(), []);

  return (
    <ToastProvider>
      <main
        data-testid="new-issue-window"
        aria-label="新建任务浮窗"
        className="h-full w-full overflow-auto bg-surface-page text-ink"
      >
        {/* 自绘标题栏：整条可拖动（decorations(false)，与 capture 浮窗同观感） */}
        <div
          data-tauri-drag-region="deep"
          className="flex h-8 shrink-0 items-center justify-between bg-surface-raised px-3 select-none"
        >
          <span data-tauri-drag-region="deep" className="text-xs font-semibold text-ink-3">AgentBoard 新建任务</span>
          <button
            type="button"
            data-testid="new-issue-window-close"
            onClick={onClose}
            aria-label="关闭"
            title="关闭"
            className="flex size-7 items-center justify-center rounded-full text-ink-3 ab-transition hover:bg-black/10 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent dark:hover:bg-white/10 motion-reduce:transition-none"
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>

        {isPending && workspaceId === null && (
          <p role="status" data-testid="new-issue-window-loading" className="p-6 text-center text-sm text-ink-3">正在加载工作区…</p>
        )}
        {isError && workspaceId === null && (
          <div data-testid="new-issue-window-error" role="alert" className="grid gap-2 p-6 text-center text-sm">
            <p className="text-red-600 dark:text-red-400">工作区列表加载失败，请确认服务已就绪。</p>
            <button type="button" onClick={() => void refetch()} className="mx-auto rounded border border-hairline px-3 py-1 text-xs text-ink-2 hover:bg-surface-raised">
              重试
            </button>
          </div>
        )}
        {workspaceId !== null && workspaces !== undefined && workspaces.every((w) => w.archived_at != null) && workspaceId === '' && (
          <p data-testid="new-issue-window-empty" className="p-6 text-center text-sm text-ink-3">暂无可用工作区：请先在主窗口创建或还原一个工作区。</p>
        )}
        {workspaceId !== null && workspaceId !== '' && (
          <NewIssueDialog open workspaceId={workspaceId} onClose={onClose} />
        )}
      </main>
    </ToastProvider>
  );
}