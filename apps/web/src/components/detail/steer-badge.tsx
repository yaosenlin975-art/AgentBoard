/**
 * P1-7（卡 77a8bc15）：steer 回执徽标——挂评论（评论已作为追加输入投递到运行中的 run）。
 * delivered → 「已加入 X 的运行」；pending/delivering → 排队/投递中；failed → 失败原因 + 重投按钮。
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { RunSupplementReceipt } from '@agentboard/shared';
import { listIssueSupplements, retryIssueSupplement } from '../../api/endpoints';
import { Badge } from '../ui/Badge';

const STATUS_LABEL: Record<RunSupplementReceipt['status'], string> = {
  pending: '等待下一轮运行',
  delivering: '正在投递',
  delivered: '已加入运行',
  failed: '投递失败',
};

export function SteerBadge({ issueId, commentId }: { issueId: string; commentId: string }) {
  const queryClient = useQueryClient();
  const { data: supplements } = useQuery({
    queryKey: ['supplements', issueId],
    queryFn: () => listIssueSupplements(issueId),
  });
  const retry = useMutation({
    mutationFn: (supplementId: string) => retryIssueSupplement(issueId, supplementId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['supplements', issueId] });
    },
  });
  const receipt = (supplements ?? []).find((item) => item.comment_id === commentId);
  if (receipt === undefined) return null;
  const label = receipt.status === 'delivered'
    ? `已加入 ${receipt.agent} 的运行`
    : STATUS_LABEL[receipt.status];
  return (
    <span className="mt-1 flex flex-wrap items-center gap-1" data-testid={`steer-badge-${commentId}`}>
      <Badge tone={receipt.status === 'failed' ? 'red' : receipt.status === 'delivered' ? 'green' : 'neutral'} title={label}>
        {label}
      </Badge>
      {receipt.status === 'failed' && (
        <>
          {receipt.failure_reason !== null && (
            <span className="text-xs text-red-600 dark:text-red-400" data-testid={`steer-failure-${commentId}`}>
              {receipt.failure_reason}
            </span>
          )}
          <button
            type="button"
            data-testid={`steer-retry-${commentId}`}
            disabled={retry.isPending}
            onClick={() => retry.mutate(receipt.id)}
            className="text-xs text-accent underline disabled:opacity-40"
          >
            重投
          </button>
        </>
      )}
    </span>
  );
}
