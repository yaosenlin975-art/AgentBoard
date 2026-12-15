/** 9e208dee: persistent status filtering must never look like missing board tasks. */
import { beforeEach, describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Issue, IssueStatus } from '@agentboard/shared';
import { http, HttpResponse } from 'msw';
import { Board } from '../components/board/Board';
import { useAppStore } from '../state/appStore';
import { useNavStore } from '../state/navStore';
import { usePanelStore } from '../state/panelStore';
import { readDisplayOptions, readStatusFilter, resetStaleBoardFilters, writeDisplayOptions, writeStatusFilter } from '../lib/displayOptions';
import { server } from './server';

function issue(id: string, status: IssueStatus, parent: string | null = null): Issue {
  return { id, workspace_id: 'ws-1', title: id, description: '', status, priority: '中', labels: [],
    sort_order: 0, parent_issue_id: parent, claimed_by: null, claimed_at: null,
    session_id: null, comment_count: 0, created_at: 1, updated_at: 1 };
}
// Exact real-machine histogram: review has two parents, hence only 32 leaves.
const issues = [
  ...Array.from({ length: 17 }, (_, i) => issue(`plan-${i}`, '待规划', i < 2 ? `review-${i}` : null)),
  ...Array.from({ length: 3 }, (_, i) => issue(`run-${i}`, '进行中')),
  ...Array.from({ length: 34 }, (_, i) => issue(`review-${i}`, '待验收')),
];
function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  return render(<QueryClientProvider client={qc}><Board /></QueryClientProvider>);
}
function counts(plan: string, run: string, review: string) {
  expect(screen.getByTestId('count-待规划')).toHaveTextContent(new RegExp(`^${plan}$`));
  expect(screen.getByTestId('count-进行中')).toHaveTextContent(new RegExp(`^${run}$`));
  expect(screen.getByTestId('count-待验收')).toHaveTextContent(new RegExp(`^${review}$`));
}
beforeEach(() => {
  window.localStorage.clear();
  useAppStore.setState({ workspaceId: 'ws-1', selectedLabelsByWorkspace: {} });
  useNavStore.setState({ view: 'board', boardFocus: null });
  usePanelStore.setState({ view: null, issueId: null });
  server.use(http.get('/api/issues', () => HttpResponse.json(issues)));
});

describe('持久化状态筛选可见性（9e208dee）', () => {
  it('预置待验收时显式提示叶子口径，一键清除恢复17/3/34并清除持久值', async () => {
    writeStatusFilter('待验收');
    mount();
    await waitFor(() => counts('0', '0', '32'));
    const banner = screen.getByTestId('board-status-filter-banner');
    expect(banner).toHaveTextContent('当前状态筛选：待验收');
    expect(banner).toHaveTextContent('仅显示叶子任务');
    expect(banner).toHaveTextContent('侧栏统计全部任务');
    fireEvent.click(within(banner).getByRole('button', { name: '清除状态筛选' }));
    counts('17', '3', '34');
    expect(readStatusFilter()).toBeNull();
    expect(screen.getByTestId('board-status-filter')).toHaveValue('');
    expect(screen.queryByTestId('board-status-filter-banner')).not.toBeInTheDocument();
  });

  it('刷新重挂载及跨工作区沿用全局偏好时提示始终可见', async () => {
    writeStatusFilter('待验收');
    const first = mount();
    await waitFor(() => counts('0', '0', '32'));
    first.unmount();
    mount();
    expect(screen.getByTestId('board-status-filter-banner')).toHaveTextContent('当前状态筛选：待验收');
    act(() => useAppStore.setState({ workspaceId: 'ws-2' }));
    await waitFor(() => counts('0', '0', '32'));
    expect(screen.getByTestId('board-status-filter-banner')).toHaveTextContent('当前状态筛选：待验收');
    expect(readStatusFilter()).toBe('待验收');
  });

  it('无状态筛选不显示提示；切换状态即时更新提示且清除不改搜索', async () => {
    mount();
    await waitFor(() => counts('17', '3', '34'));
    expect(screen.queryByTestId('board-status-filter-banner')).not.toBeInTheDocument();
    fireEvent.change(screen.getByTestId('board-status-filter'), { target: { value: '进行中' } });
    expect(screen.getByTestId('board-status-filter-banner')).toHaveTextContent('当前状态筛选：进行中');
    fireEvent.change(screen.getByTestId('board-search'), { target: { value: 'run-' } });
    fireEvent.click(screen.getByRole('button', { name: '清除状态筛选' }));
    expect(screen.getByTestId('board-search')).toHaveValue('run-');
    expect(screen.queryByTestId('board-status-filter-banner')).not.toBeInTheDocument();
  });
});

describe('首次进入看板清除上个会话的筛选（e7dab705）', () => {
  it('上个会话残留的状态筛选在冷启动后被清掉：全量可见、无提示横幅、持久值归零', async () => {
    writeStatusFilter('待验收');
    resetStaleBoardFilters();
    expect(readStatusFilter()).toBeNull();
    mount();
    await waitFor(() => counts('17', '3', '34'));
    expect(screen.queryByTestId('board-status-filter-banner')).not.toBeInTheDocument();
    expect(screen.getByTestId('board-status-filter')).toHaveValue('');
  });

  it('同一次会话内用户自己选的筛选仍照常保留（清过之后再设，不重复清）', async () => {
    resetStaleBoardFilters();
    writeStatusFilter('待验收');
    const first = mount();
    await waitFor(() => counts('0', '0', '32'));
    first.unmount();
    expect(readStatusFilter()).toBe('待验收');
    mount();
    await waitFor(() => counts('0', '0', '32'));
    expect(screen.getByTestId('board-status-filter-banner')).toHaveTextContent('当前状态筛选：待验收');
  });

  it('密度/分组偏好不受清除影响', () => {
    writeDisplayOptions({ density: 'compact', grouping: 'label' });
    resetStaleBoardFilters();
    expect(readDisplayOptions()).toEqual({ density: 'compact', grouping: 'label' });
  });
});
