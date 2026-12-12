import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { useBoardReconciliation } from '../components/board/useBoardReconciliation';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { issueCountsMatch } from '../components/board/useBoardReconciliation';
import * as endpoints from '../api/endpoints';
import { freezeIssueCache, refreshIssueList } from '../api/ws-updaters';
import { commitDrop } from '../lib/dnd';
import { http, HttpResponse } from 'msw';
import type { Issue } from '@agentboard/shared';
import { Board } from '../components/board/Board';
import { useWorkspaceLabels } from '../api/workspaceLabels';
import { useAppStore } from '../state/appStore';
import { useNavStore } from '../state/navStore';
import { usePanelStore } from '../state/panelStore';
import { server } from './server';

const issue = (id: string, status: Issue['status']): Issue => ({
  id, status, workspace_id: 'ws-1', title: id, description: '', priority: '中',
  labels: ['追平后的标签'], sort_order: 0, parent_issue_id: null, claimed_by: null,
  claimed_at: null, session_id: null, comment_count: 0, created_at: 1, updated_at: 1,
});
const full = [
  ...Array.from({ length: 16 }, (_, i) => issue(`plan-${i}`, '待规划')),
  ...Array.from({ length: 3 }, (_, i) => issue(`doing-${i}`, '进行中')),
  ...Array.from({ length: 34 }, (_, i) => issue(`review-${i}`, '待验收')),
];
function Labels() {
  const labels = useWorkspaceLabels('ws-1');
  return <output data-testid="labels-reconciled">{labels.join(',')}</output>;
}
beforeEach(() => {
  useAppStore.setState({ workspaceId: 'ws-1', selectedLabelsByWorkspace: {} });
  useNavStore.setState({ view: 'board', boardFocus: null });
  usePanelStore.setState({ view: null, issueId: null });
  window.localStorage.removeItem('agentboard.board.statusFilter.v1');
});
describe('计数对账不变量', () => {
  it('按完整状态集合比较（不只比较已知列），覆盖多余/缺失状态与父子卡', () => {
    expect(issueCountsMatch([issue('p', '待规划'), issue('c', '待规划'), issue('x', '待验收')], { '待规划': 2, '待验收': 1 })).toBe(true);
    expect(issueCountsMatch([issue('p', '待规划')], { '待规划': 1, '进行中': 1 })).toBe(false);
  });

  it('属性：任意状态直方图相等 ⇔ 对账通过；任意一张漏卡必不相等', () => {
    const statuses: Issue['status'][] = ['待规划', '进行中', '待验收', '已关闭'];
    // Deterministic exhaustive generator (4^4 histograms), no random flaky seeds.
    for (let n = 1; n < 256; n++) {
      const expected: Record<string, number> = {};
      const items: Issue[] = [];
      statuses.forEach((status, index) => {
        const count = (n >> (index * 2)) & 3;
        expected[status] = count;
        for (let j = 0; j < count; j++) items.push(issue(`${index}-${j}`, status));
      });
      expect(issueCountsMatch(items, expected)).toBe(true);
      expect(issueCountsMatch([...items].reverse(), expected)).toBe(true);
      expect(issueCountsMatch(items.slice(1), expected)).toBe(false);
    }
  });

  it('拖拽取消释放冻结后强制校准，release 幂等', async () => {
    const qc = new QueryClient();
    const key = ['issues', 'ws-1'];
    qc.setQueryData(key, [issue('old', '待规划')]);
    const release = freezeIssueCache(qc, 'ws-1');
    refreshIssueList(qc, 'ws-1'); // 冻结期不可重取，避免覆盖乐观拖拽
    expect(qc.getQueryState(key)?.isInvalidated).toBe(false);
    release();
    release();
    await waitFor(() => expect(qc.getQueryState(key)?.isInvalidated).toBe(true));
  });

  it('PATCH 拖拽结算失败会 release 并强制校准列表', async () => {
    const qc = new QueryClient();
    const key = ['issues', 'ws-1'];
    qc.setQueryData(key, [issue('old', '待规划')]);
    const release = freezeIssueCache(qc, 'ws-1');
    commitDrop({
      queryClient: qc, queryKey: key,
      drop: { id: 'old', patch: { status: '进行中', sort_order: 1 } },
      patchIssue: () => Promise.reject(new Error('simulated PATCH failure')),
      onSettled: release,
    });
    await waitFor(() => expect(qc.getQueryState(key)?.isInvalidated).toBe(true));
  });
});

function ReconciliationOnly() { useBoardReconciliation('ws-1'); return null; }

describe('fe735434 陈旧列表 + 新鲜 counts（漏帧）', () => {
  it('无 WS 帧时仍每 15s 拉轻量 counts；WS 手工投影不触发对账', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    const key = ['issues', 'counts', ['ws-1']];
    qc.setQueryData(['issues', 'ws-1'], []);
    const countsRead = vi.spyOn(endpoints, 'listIssueCounts').mockResolvedValue({ items: [{ workspace_id: 'ws-1', counts: { '待规划': 0 } }] });
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    vi.useFakeTimers();
    const ui = render(<QueryClientProvider client={qc}><ReconciliationOnly /></QueryClientProvider>);
    try {
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const before = countsRead.mock.calls.length;
      act(() => { qc.setQueryData(key, { 'ws-1': { '待规划': 10 } }); });
      expect(invalidate).not.toHaveBeenCalled();
      await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
      expect(countsRead.mock.calls.length).toBeGreaterThan(before);
    } finally { ui.unmount(); qc.clear(); countsRead.mockRestore(); vi.useRealTimers(); }
  });
  it('0/0/32 自动追平到 16/3/34，标签 observer 同步追平', async () => {
    let reads = 0;
    server.use(
      http.get('/api/issues', () => { reads++; return HttpResponse.json(full); }),
      http.get('/api/issues/counts', () => HttpResponse.json({ items: [{
        workspace_id: 'ws-1', total: 53, counts: { '待规划': 16, '进行中': 3, '待验收': 34 },
      }] })),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    qc.setQueryData(['issues', 'ws-1'], full.filter(i => i.status === '待验收').slice(0, 32).map(i => ({ ...i, labels: [] })));
    render(<QueryClientProvider client={qc}><Board /><Labels /></QueryClientProvider>);
    await waitFor(() => expect(screen.getByTestId('count-待规划')).toHaveTextContent('16'));
    expect(screen.getByTestId('count-进行中')).toHaveTextContent('3');
    expect(screen.getByTestId('count-待验收')).toHaveTextContent('34');
    expect(screen.getByTestId('labels-reconciled')).toHaveTextContent('追平后的标签');
    expect(reads).toBe(1);
  });
});
