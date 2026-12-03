/**
 * SYS2：状态字典单源 —— 工作区统计加总 = 任务总数且不溢出。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import type { Issue, Workspace, WorkspaceStatus } from '@agentboard/shared';
import { WorkspaceList } from '../components/workspace/WorkspaceList';
import { useAppStore } from '../state/appStore';
import { server } from './server';

const STATUSES: WorkspaceStatus[] = [
  { id: 's-open', workspace_id: 'ws-1', name: '待规划', kind: 'open', sort_order: 0, is_builtin: 1 },
  { id: 's-started', workspace_id: 'ws-1', name: '进行中', kind: 'started', sort_order: 10, is_builtin: 1 },
  { id: 's-review', workspace_id: 'ws-1', name: '待验收', kind: 'review', sort_order: 20, is_builtin: 1 },
  { id: 's-done', workspace_id: 'ws-1', name: '已关闭', kind: 'done', sort_order: 30, is_builtin: 1 },
  { id: 's-deprecated', workspace_id: 'ws-1', name: '已废弃', kind: 'deprecated', sort_order: 40, is_builtin: 1 },
];

function makeIssue(id: string, overrides: Partial<Issue> = {}): Issue {
  return {
    id,
    workspace_id: 'ws-1',
    title: id,
    description: '',
    priority: '中',
    labels: [],
    status: '待规划',
    sort_order: 0,
    parent_issue_id: null,
    claimed_by: null,
    claimed_at: null,
    session_id: null,
    comment_count: 0,
    created_at: 1,
    updated_at: 10,
    ...overrides,
  };
}

const workspace: Workspace = { id: 'ws-1', name: '主项目', path: 'D:/demo', created_at: 1 };

function renderWorkspaceList() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <WorkspaceList />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  useAppStore.setState({ workspaceId: null, selectedLabelsByWorkspace: {} });
  server.use(http.get('/api/workspaces/ws-1/statuses', () => HttpResponse.json(STATUSES)));
});

describe('状态字典单源（SYS2）：工作区统计格', () => {
  it('工作区统计格读字典：含已废弃、加总等于任务总数且超过 4 格换行不溢出', async () => {
    const issues: Issue[] = [
      makeIssue('i1', { status: '待规划' }),
      makeIssue('i2', { status: '待规划' }),
      makeIssue('i3', { status: '进行中' }),
      makeIssue('i4', { status: '待验收' }),
      makeIssue('i5', { status: '已关闭' }),
      makeIssue('i6', { status: '已废弃' as unknown as Issue['status'] }),
    ];
    const counts: Record<string, number> = {};
    for (const issue of issues) counts[issue.status] = (counts[issue.status] ?? 0) + 1;
    server.use(
      http.get('/api/workspaces', () => HttpResponse.json([workspace])),
      // PERF-4b：统计格优先用 counts 聚合（含字典外状态，由卡片归「其他」）
      http.get('/api/issues/counts', () =>
        HttpResponse.json({ items: [{ workspace_id: 'ws-1', total: issues.length, counts }] }),
      ),
      http.get('/api/issues', () => HttpResponse.json(issues)),
    );
    renderWorkspaceList();

    const card = await screen.findByTestId('workspace-card-ws-1');
    await waitFor(() => expect(within(card).getByTestId('stat-已废弃').firstElementChild).toHaveTextContent('1'));

    const cells = [...card.querySelectorAll('[data-testid^="stat-"]')];
    expect(cells).toHaveLength(5);
    const total = cells.reduce((sum, cell) => sum + Number(cell.firstElementChild?.textContent ?? 0), 0);
    expect(total).toBe(issues.length);

    // 5 格超过 4 → 换行（3 列），不横向溢出
    const grid = cells[0]!.parentElement!;
    expect(grid.className).toContain('grid-cols-3');
  });
});
