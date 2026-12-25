/**
 * WST：任务详情卡「转换工作区」对话框。
 *
 * 场景：用户误把卡建到了错误的工作区，这里把卡**真的搬到**目标工作区
 * （不是复制一张新卡）——卡连同评论、附件、决策、依赖边一起过去。
 *
 * 不可逆动作，所以：
 * - 明确列出「会跟着走」与「不会跟着走」的内容；
 * - 目标工作区必须显式选中（默认不选，防止手滑点确认）；
 * - 二次确认要再点一次才真正提交。
 */
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Workspace } from '@agentboard/shared';
import { api } from '../../api/client';
import { transferIssueWorkspace, type WorkspaceTransferResult } from '../../api/endpoints';
import { errorText } from '../../lib/errorCodeText';
import { Modal } from '../ui/Modal';

const selectCls =
  'w-full rounded border border-hairline bg-surface-card px-2 py-1.5 text-sm text-ink outline-none focus:border-accent';

export interface WorkspaceTransferDialogProps {
  open: boolean;
  issueId: string;
  /** 源工作区 id（不能选自己） */
  sourceWorkspaceId: string;
  issueTitle: string;
  onClose: () => void;
  /** 转换成功后回调（父组件负责刷新与提示） */
  onTransferred?: (result: WorkspaceTransferResult) => void;
}

export function WorkspaceTransferDialog({
  open,
  issueId,
  sourceWorkspaceId,
  issueTitle,
  onClose,
  onTransferred,
}: WorkspaceTransferDialogProps) {
  const queryClient = useQueryClient();
  const [targetId, setTargetId] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setTargetId('');
    setConfirmed(false);
    setError(null);
  }, [open, issueId]);

  const workspaces = useQuery({
    queryKey: ['workspaces'],
    queryFn: () => api.get<Workspace[]>('/api/workspaces'),
    enabled: open,
  });

  const candidates = useMemo(
    () => (workspaces.data ?? []).filter((w) => w.id !== sourceWorkspaceId),
    [workspaces.data, sourceWorkspaceId],
  );

  const transfer = useMutation({
    mutationFn: () => transferIssueWorkspace(issueId, { target_workspace_id: targetId }),
    onSuccess: async (result) => {
      // 两个区的列表都变了：源区少一张、目标区多一张
      await queryClient.invalidateQueries({ queryKey: ['issues', sourceWorkspaceId] });
      await queryClient.invalidateQueries({ queryKey: ['issues', result.targetWorkspaceId] });
      await queryClient.invalidateQueries({ queryKey: ['workspaces'] });
      onTransferred?.(result);
      onClose();
    },
    onError: (e) => setError(errorText(e)),
  });

  const targetName = candidates.find((w) => w.id === targetId)?.name ?? targetId;
  const canSubmit = targetId !== '' && confirmed && !transfer.isPending;

  return (
    <Modal
      open={open}
      title="转换工作区"
      scrollable
      onClose={() => {
        if (!transfer.isPending) onClose();
      }}
    >
      <div className="space-y-3">
        <p className="text-sm text-ink-2">
          把任务「{issueTitle}」从当前工作区搬到另一个工作区。这不是复制：卡会从源工作区移走。
        </p>

        <ul className="space-y-1 rounded bg-accent-soft px-3 py-2 text-xs text-ink-2">
          <li>会跟着走：任务本身、子任务、评论、附件、待决策项、两端都在本次范围内的依赖边。</li>
          <li>不会跟着走：会话记录、派发台账、审批规则、源工作区的 Git 基线（这些留在源工作区）。</li>
          <li>跨工作区的依赖边会被丢弃，并写进两个工作区的变更记录。</li>
        </ul>

        <label className="block text-sm">
          <span className="mb-1 block text-xs text-ink-3">目标工作区</span>
          <select
            className={selectCls}
            data-testid="transfer-target-select"
            aria-label="目标工作区"
            value={targetId}
            onChange={(e) => {
              setTargetId(e.target.value);
              setConfirmed(false);
            }}
            disabled={transfer.isPending}
          >
            <option value="">请选择目标工作区</option>
            {candidates.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        </label>

        {targetId !== '' && (
          <label className="flex items-start gap-2 rounded border border-hairline px-3 py-2 text-xs text-ink-2">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
              disabled={transfer.isPending}
            />
            <span>
              我确认把任务搬到「{targetName}」。源工作区将不再有这张卡，且此操作不可撤销。
            </span>
          </label>
        )}
        {error !== null && <p role="alert" className="text-xs text-red-600 dark:text-red-400">{error}</p>}

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            className="rounded border border-hairline px-3 py-1.5 text-sm text-ink-2 disabled:opacity-50"
            onClick={onClose}
            disabled={transfer.isPending}
          >
            取消
          </button>
          <button
            type="button"
            className="rounded bg-accent px-3 py-1.5 text-sm text-white disabled:opacity-50"
            onClick={() => transfer.mutate()}
            disabled={!canSubmit}
          >
            {transfer.isPending ? '转换中…' : '确认转换'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
