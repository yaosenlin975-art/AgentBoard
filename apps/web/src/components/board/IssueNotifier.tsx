/**
 * AUTO-3（G3）：桌面「卡进入待验收」系统通知的点击跳转消费端。
 *
 * 壳侧（desktop/src-tauri/src/main.rs）在通知 extra 里带 IssueTarget，
 * 点击后 eval `agentboard:open-issue` 事件 + 写 `__AGENTBOARD_PENDING_ISSUE__` 槽
 * （页面未就绪时由本组件挂载侧消费），机制与 DecisionNotifier 的 open-decision 对称。
 * 跳转动作复用 DecisionsView.openIssueInBoard 的口径：切工作区 → focusIssue（切看板 +
 * Board 清筛选滚动定位）→ openDetail（详情浮窗即高亮）。
 */
import { useCallback, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAppStore } from '../../state/appStore';
import { useNavStore } from '../../state/navStore';
import { usePanelStore } from '../../state/panelStore';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type IssueTarget = { workspaceId: string; issueId: string };

declare global {
  interface Window {
    __AGENTBOARD_PENDING_ISSUE__?: unknown;
  }
}

function parseIssueTarget(value: unknown): IssueTarget | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { workspaceId, issueId } = value as Record<string, unknown>;
  if (
    typeof workspaceId !== 'string' ||
    !UUID_PATTERN.test(workspaceId) ||
    typeof issueId !== 'string' ||
    !UUID_PATTERN.test(issueId)
  ) {
    return null;
  }
  return { workspaceId: workspaceId.toLowerCase(), issueId: issueId.toLowerCase() };
}

export function IssueNotifier() {
  const queryClient = useQueryClient();
  const openIssueTarget = useCallback(
    (value: unknown) => {
      const target = parseIssueTarget(value);
      if (target === null) return;
      // 刚进入待验收的卡可能不在缓存列表里，先失效目标工作区的 issues 再定位。
      void queryClient.invalidateQueries({ queryKey: ['issues', target.workspaceId] });
      useAppStore.getState().selectWorkspace(target.workspaceId);
      useNavStore.getState().focusIssue(target.issueId);
      usePanelStore.getState().openDetail(target.issueId);
    },
    [queryClient],
  );

  // Rust 实时点击派发同一事件；页面加载前点击由 pending 槽兜底。
  useEffect(() => {
    const onOpenIssue = (event: Event) => {
      const value = (event as CustomEvent<unknown>).detail;
      if (window.__AGENTBOARD_PENDING_ISSUE__ === value) delete window.__AGENTBOARD_PENDING_ISSUE__;
      openIssueTarget(value);
    };

    window.addEventListener('agentboard:open-issue', onOpenIssue);
    const pending = window.__AGENTBOARD_PENDING_ISSUE__;
    if (pending !== undefined) {
      delete window.__AGENTBOARD_PENDING_ISSUE__;
      openIssueTarget(pending);
    }
    return () => window.removeEventListener('agentboard:open-issue', onOpenIssue);
  }, [openIssueTarget]);

  return null;
}
