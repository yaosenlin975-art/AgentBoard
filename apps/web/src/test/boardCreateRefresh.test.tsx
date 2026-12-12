/**
 * cca73f23：创建任务成功后任务看板没有刷新。
 *
 * 真实渲染回归（非纯缓存断言）：
 * - 跨窗口路径：独立浮窗 / 截图建单在别的 webview 创建，主看板窗口只收到 WS
 *   issue.changed。当 ['issues',ws] 的失效重取被 PERF-8 去重吞掉（或撞上陈旧快照）时，
 *   直接缓存补丁必须独自把新卡送进看板列——这里用 patchServerEvent 后不再失效来模拟。
 * - 同窗口路径：看板内手动新建（column-create → NewIssueDialog），创建成功后列计数与卡片即时更新。
 *
 * staleTime:Infinity 与 main.tsx 一致：WS 是唯一新鲜度来源，失效被吞后不会自愈。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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
    title: `卡-${id}`,
    description: '',
    status: '待规划',
    priority: '中',
    labels: [],
    sort_order: 0,
    claimed_by: null,
    claimed_at: null,
    session_id: null,
    comment_count: 0,
    created_at: 1_700_000_000_000,
    updated_at: 1_700_000_000_000,
    parent_issue_id: null,
    ...overrides,
  };
}

const reviewCard = makeIssue('review-1', { title: '既有待验收卡', status: '待验收' });

function renderBoard() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <Board />
    </QueryClientProvider>,
  );
  return { queryClient, ...utils };
}

beforeEach(() => {
  useAppStore.setState({ workspaceId: 'ws-1', selectedLabelsByWorkspace: {} });
  usePanelStore.setState({ view: null, issueId: null });
  useNavStore.setState({ view: 'board', boardFocus: null });
  server.use(
    http.get('/api/issues', ({ request }) => {
      const wid = new URL(request.url).searchParams.get('workspace');
      return HttpResponse.json(wid === 'ws-1' ? [reviewCard] : []);
    }),
  );
});

describe('创建成功后看板刷新（cca73f23）', () => {
  it('跨窗口：WS 新建卡帧直达看板，失效被去重吞掉时待规划列仍即时出现新卡', async () => {
    const { queryClient } = renderBoard();
    // 初始列表只有一张待验收卡：待规划列为空（先等数据加载完，loading 期计数为 —）
    expect(await screen.findByText('既有待验收卡')).toBeInTheDocument();
    expect(screen.getByTestId('count-待验收')).toHaveTextContent('1');
    expect(screen.getByTestId('count-待规划')).toHaveTextContent('0');

    // 另一窗口创建成功，主窗口收到 issue.changed；此处不做 invalidateQueries，
    // 模拟 PERF-8 400ms 去重把 ['issues',ws] 失效吞掉的情形。
    const fresh = makeIssue('new-1', { title: '新建刷新验证', status: '待规划', updated_at: 1_700_000_000_001 });
    patchServerEvent(queryClient, { type: 'issue.changed', issue: fresh });

    await waitFor(() => expect(screen.getByTestId('count-待规划')).toHaveTextContent('1'));
    expect(screen.getByText('新建刷新验证')).toBeInTheDocument();
    // 既有卡不受影响
    expect(screen.getByTestId('count-待验收')).toHaveTextContent('1');
  });

  it('同窗口：看板内手动新建成功后待规划列计数与卡片即时更新', async () => {
    let created = false;
    const fresh = makeIssue('new-2', { title: '手动新建刷新验证', status: '待规划' });
    server.use(
      http.get('/api/issues', ({ request }) => {
        const wid = new URL(request.url).searchParams.get('workspace');
        if (wid !== 'ws-1') return HttpResponse.json([]);
        return HttpResponse.json(created ? [reviewCard, fresh] : [reviewCard]);
      }),
      http.post('/api/issues', async ({ request }) => {
        const body = (await request.json()) as { title: string };
        created = true;
        return HttpResponse.json({ ...fresh, title: body.title }, { status: 201 });
      }),
    );

    renderBoard();
    expect(await screen.findByText('既有待验收卡')).toBeInTheDocument();
    expect(screen.getByTestId('count-待验收')).toHaveTextContent('1');
    expect(screen.getByTestId('count-待规划')).toHaveTextContent('0');

    await userEvent.click(screen.getByTestId('column-create-待规划'));
    // NewIssueDialog 是 React.lazy 懒加载，等它挂载后再输入
    const titleInput = await screen.findByTestId('new-issue-title');
    await userEvent.type(titleInput, '手动新建刷新验证');
    await userEvent.click(screen.getByTestId('new-issue-submit'));

    await waitFor(() => expect(screen.getByTestId('count-待规划')).toHaveTextContent('1'));
    expect(screen.getByText('手动新建刷新验证')).toBeInTheDocument();
  });
});