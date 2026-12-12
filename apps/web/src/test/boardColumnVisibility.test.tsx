/**
 * 4f885659：任务看板「待规划/进行中」两列不显示任务（左侧工作区栏计数非零）。
 *
 * 服务端事实（dsh-plugins 6f529fb9）：GET /api/issues 与 /api/issues/counts 口径一致，
 * 待规划/进行中卡确实在列表里（含父子树、进行中 claimed_by=agentboard-mcp）。
 * 故根因在 web 取数/缓存链路而非服务端过滤。本测试覆盖两条路径：
 * 1. 新鲜取数：完整列表渲染后各列计数与服务端一致（含树形待规划、占用进行中）。
 * 2. 陈旧缓存 + WS 新建帧：列表缓存停在「待规划/进行中为空」的旧快照，侧栏 counts 另行轮询为非零；
 *    此后到达的 issue.changed 新建帧（失效被 PERF-8 去重吞掉）必须独自把卡送进对应列。
 *    这正是 cca73f23 修复的 writeIssue upsert 邻域——本卡验证其对「两列同时空」的覆盖。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import type { Issue } from '@agentboard/shared';
import { Board } from '../components/board/Board';
import { patchServerEvent } from '../api/ws-updaters';
import { useAppStore } from '../state/appStore';
import { useNavStore } from '../state/navStore';
import { usePanelStore } from '../state/panelStore';
import { server } from './server';

function makeIssue(id: string, overrides: Partial<Issue> = {}): Issue {
  return {
    id,
    workspace_id: 'ws-1',
    title: `任务-${id}`,
    description: '',
    status: '待规划',
    priority: '中',
    labels: [],
    sort_order: 0,
    parent_issue_id: null,
    claimed_by: null,
    claimed_at: null,
    session_id: null,
    comment_count: 0,
    created_at: 1_700_000_000_000,
    updated_at: 1_700_000_000_000,
    ...overrides,
  };
}

// 待规划含父子树；进行中为 agentboard-mcp 占用（与 dsh-plugins 服务端事实同形）
const planning = [
  makeIssue('p1', { title: '待规划根1' }),
  makeIssue('p2', { title: '待规划根2' }),
  makeIssue('p3', { title: '待规划子3', parent_issue_id: 'p2' }),
  makeIssue('p4', { title: '待规划根4' }),
  makeIssue('p5', { title: '待规划子5', parent_issue_id: 'p4' }),
];
const running = [
  makeIssue('r1', { title: '进行中1', status: '进行中', claimed_by: 'agentboard-mcp', claimed_at: 1, session_id: 's1' }),
  makeIssue('r2', { title: '进行中2', status: '进行中', claimed_by: 'agentboard-mcp', claimed_at: 1, session_id: 's2' }),
];
const review = [makeIssue('v1', { title: '待验收1', status: '待验收' }), makeIssue('v2', { title: '待验收2', status: '待验收' })];
const closed = [makeIssue('c1', { title: '已关闭1', status: '已关闭' }), makeIssue('c2', { title: '已关闭2', status: '已关闭' })];
const fullList = [...planning, ...running, ...review, ...closed];

function renderBoard() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <Board />
    </QueryClientProvider>,
  );
  return { queryClient, ...utils };
}

function mockList(issues: Issue[]) {
  server.use(
    http.get('/api/issues', ({ request }) => {
      const wid = new URL(request.url).searchParams.get('workspace');
      return HttpResponse.json(wid === 'ws-1' ? issues : []);
    }),
  );
}

beforeEach(() => {
  useAppStore.setState({ workspaceId: 'ws-1', selectedLabelsByWorkspace: {} });
  usePanelStore.setState({ view: null, issueId: null });
  useNavStore.setState({ view: 'board', boardFocus: null });
  window.localStorage.removeItem('agentboard.board.statusFilter.v1');
});

describe('看板各列可见性（4f885659）', () => {
  it('新鲜取数：待规划/进行中/待验收/已关闭列计数与服务端列表一致（含树与占用）', async () => {
    mockList(fullList);
    renderBoard();
    expect(await screen.findByText('待规划根1')).toBeInTheDocument();
    expect(screen.getByTestId('count-待规划')).toHaveTextContent('5');
    expect(screen.getByTestId('count-进行中')).toHaveTextContent('2');
    expect(screen.getByTestId('count-待验收')).toHaveTextContent('2');
    expect(screen.getByTestId('count-已关闭')).toHaveTextContent('2');
    expect(screen.getByText('进行中1')).toBeInTheDocument();
    expect(screen.getByText('待规划子3')).toBeInTheDocument();
  });

  it('陈旧缓存停在两列空快照：WS 新建帧（失效被去重吞掉）仍把待规划/进行中卡送进列', async () => {
    // 旧快照只有待验收/已关闭——待规划/进行中列空，但侧栏 counts 轮询会显示非零
    mockList([...review, ...closed]);
    const { queryClient } = renderBoard();
    expect(await screen.findByText('待验收1')).toBeInTheDocument();
    expect(screen.getByTestId('count-待规划')).toHaveTextContent('0');
    expect(screen.getByTestId('count-进行中')).toHaveTextContent('0');

    // 其它窗口/agent 新建并占用卡，主窗口只收 issue.changed；不做 invalidateQueries 模拟 PERF-8 去重
    patchServerEvent(queryClient, { type: 'issue.changed', issue: { ...planning[0]!, updated_at: 1_700_000_000_001 } });
    patchServerEvent(queryClient, { type: 'issue.changed', issue: { ...running[0]!, updated_at: 1_700_000_000_002 } });

    await waitFor(() => expect(screen.getByTestId('count-待规划')).toHaveTextContent('1'));
    await waitFor(() => expect(screen.getByTestId('count-进行中')).toHaveTextContent('1'));
    expect(screen.getByText('待规划根1')).toBeInTheDocument();
    expect(screen.getByText('进行中1')).toBeInTheDocument();
    // 其它列不受影响
    expect(screen.getByTestId('count-待验收')).toHaveTextContent('2');
    expect(screen.getByTestId('count-已关闭')).toHaveTextContent('2');
  });
});