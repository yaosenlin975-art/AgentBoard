/**
 * AUTO-3（G3）：桌面「卡进入待验收」通知点击 → open-issue 事件消费。
 * 仿 decisionNotify.test.tsx 的桌面目标接收用例：pending 槽一次性消费、实时事件、非法目标忽略。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { IssueNotifier } from '../components/board/IssueNotifier';
import { useAppStore } from '../state/appStore';
import { useNavStore } from '../state/navStore';
import { usePanelStore } from '../state/panelStore';

const WORKSPACE_ID = 'ws-1';
const TARGET_WORKSPACE = '10000000-0000-4000-8000-000000000001';
const TARGET_ISSUE = '30000000-0000-4000-8000-000000000001';

function renderNotifier() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidate = vi.spyOn(qc, 'invalidateQueries');
  render(
    <QueryClientProvider client={qc}>
      <IssueNotifier />
    </QueryClientProvider>,
  );
  return invalidate;
}

beforeEach(() => {
  cleanup();
  delete (window as unknown as { __AGENTBOARD_PENDING_ISSUE__?: unknown }).__AGENTBOARD_PENDING_ISSUE__;
  useAppStore.setState({ workspaceId: WORKSPACE_ID });
  useNavStore.setState({ view: 'log', drawer: null, chatOrigin: null, decisionFocus: null, boardFocus: null });
  usePanelStore.setState({ view: null, issueId: null, refPanel: null, rightOpen: false });
});

describe('AUTO-3 open-issue 消费', () => {
  it('挂载时消费 pending 槽一次：切工作区、切看板定位并打开详情', () => {
    (window as unknown as { __AGENTBOARD_PENDING_ISSUE__?: unknown }).__AGENTBOARD_PENDING_ISSUE__ = {
      workspaceId: TARGET_WORKSPACE,
      issueId: TARGET_ISSUE,
    };
    const invalidate = renderNotifier();

    expect(useAppStore.getState().workspaceId).toBe(TARGET_WORKSPACE);
    expect(useNavStore.getState()).toMatchObject({ view: 'board', boardFocus: TARGET_ISSUE, decisionFocus: null });
    expect(usePanelStore.getState()).toMatchObject({ view: 'detail', issueId: TARGET_ISSUE });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['issues', TARGET_WORKSPACE] });
    expect(
      (window as unknown as { __AGENTBOARD_PENDING_ISSUE__?: unknown }).__AGENTBOARD_PENDING_ISSUE__,
    ).toBeUndefined();
  });

  it('实时事件跳转并清掉同值 pending 槽；重复事件幂等', () => {
    const invalidate = renderNotifier();
    const detail = { workspaceId: TARGET_WORKSPACE, issueId: TARGET_ISSUE };
    (window as unknown as { __AGENTBOARD_PENDING_ISSUE__?: unknown }).__AGENTBOARD_PENDING_ISSUE__ = detail;

    fireEvent(window, new CustomEvent('agentboard:open-issue', { detail }));
    expect(useAppStore.getState().workspaceId).toBe(TARGET_WORKSPACE);
    expect(useNavStore.getState().boardFocus).toBe(TARGET_ISSUE);
    expect(usePanelStore.getState().issueId).toBe(TARGET_ISSUE);
    expect(
      (window as unknown as { __AGENTBOARD_PENDING_ISSUE__?: unknown }).__AGENTBOARD_PENDING_ISSUE__,
    ).toBeUndefined();

    useNavStore.getState().clearBoardFocus();
    fireEvent(window, new CustomEvent('agentboard:open-issue', { detail }));
    expect(useNavStore.getState().boardFocus).toBe(TARGET_ISSUE);
    expect(invalidate).toHaveBeenCalledTimes(2);
  });

  it('非法目标（非 UUID / 非对象）忽略：不改工作区、视图与浮窗', () => {
    const invalidate = renderNotifier();
    for (const detail of [
      { workspaceId: TARGET_WORKSPACE, issueId: 'not-a-uuid' },
      { workspaceId: 'bad-workspace', issueId: TARGET_ISSUE },
      null,
      'string',
      [],
    ]) {
      fireEvent(window, new CustomEvent('agentboard:open-issue', { detail }));
    }
    expect(useAppStore.getState().workspaceId).toBe(WORKSPACE_ID);
    expect(useNavStore.getState()).toMatchObject({ view: 'log', boardFocus: null });
    expect(usePanelStore.getState().view).toBeNull();
    expect(invalidate).not.toHaveBeenCalled();
  });
});
