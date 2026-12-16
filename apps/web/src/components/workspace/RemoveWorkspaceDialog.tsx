import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Workspace } from '@agentboard/shared';
import { api } from '../../api/client';
import { notifyWorkspacesChanged } from '../../lib/workspaceEvents';
import { useAppStore } from '../../state/appStore';
import { Modal } from '../ui/Modal';

const inputCls =
  'w-full rounded border border-hairline px-2 py-1.5 text-sm outline-none focus:border-accent  ';

export function RemoveWorkspaceDialog({
  workspace,
  open,
  onClose,
}: {
  workspace: Workspace;
  open: boolean;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [confirmName, setConfirmName] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setConfirmName('');
    setError(null);
  }, [open, workspace.id]);

  const remove = useMutation({
    mutationFn: () => api.del<void>(`/api/workspaces/${encodeURIComponent(workspace.id)}`),
    onSuccess: async () => {
      queryClient.removeQueries({ queryKey: ['issues', workspace.id] });
      if (useAppStore.getState().workspaceId === workspace.id) useAppStore.getState().selectWorkspace(null);
      await queryClient.invalidateQueries({ queryKey: ['workspaces'] });
      notifyWorkspacesChanged();
      onClose();
    },
    onError: (e) => setError(e instanceof Error ? e.message : '移除失败'),
  });

  return (
    <Modal open={open} title="移除工作空间" scrollable onClose={() => { if (!remove.isPending) onClose(); }}>
      <div className="space-y-3">
        <p className="text-sm text-ink-2">
          将移除「{workspace.name}」及其任务、评论、会话、消息和旧版数据库知识页。
        </p>
        <p className="text-xs text-ink-3">
          保留项目文件和 Markdown 知识页。中心库附件随任务回收，已下沉的数据库及附件移入备份目录。
        </p>
        <label className="block text-sm">
          <span className="mb-1 block text-ink-2">
            输入空间名称「{workspace.name}」确认
          </span>
          <input
            value={confirmName}
            onChange={(e) => setConfirmName(e.target.value)}
            aria-label="确认空间名称"
            placeholder={workspace.name}
            className={inputCls}
          />
        </label>
        {error && (
          <p role="alert" data-testid="remove-workspace-error" className="text-sm text-red-600 dark:text-red-400">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            disabled={remove.isPending}
            onClick={onClose}
            className="min-w-[4.5rem] whitespace-nowrap rounded px-3 py-1.5 text-sm text-ink-2 hover:bg-surface-raised disabled:cursor-not-allowed disabled:opacity-40"
          >
            取消
          </button>
          <button
            type="button"
            data-modal-primary
            disabled={remove.isPending || confirmName.trim() !== workspace.name}
            onClick={() => remove.mutate()}
            className="min-w-[8.5rem] whitespace-nowrap rounded bg-red-600 px-3 py-1.5 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-40"
          >
            移除工作空间
          </button>
        </div>
      </div>
    </Modal>
  );
}

