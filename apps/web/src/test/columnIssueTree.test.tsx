import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import type { Issue } from '@agentboard/shared';
import { Board } from '../components/board/Board';
import { buildColumnTreeNodes, getIssueDepth } from '../lib/issueTree';
import { resolveDrop } from '../lib/dnd';
import { PLANNING_SORT_KEY } from '../lib/planningSort';
import { useAppStore } from '../state/appStore';
import { useNavStore } from '../state/navStore';
import { usePanelStore } from '../state/panelStore';
import { server } from './server';

function makeIssue(id: string, overrides: Partial<Issue> = {}): Issue {
  return {
    id,
    workspace_id: 'ws-1',
    title: `任务${id}`,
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
    updated_at: 1,
    ...overrides,
  };
}

/** A(待规划) ← B(待验收) ← C(待规划)；D(待规划) 独立；G(待规划) 是 A 的同级 */
const treeIssues: Issue[] = [
  makeIssue('A', { title: '父任务A', sort_order: 0 }),
  makeIssue('B', { title: '中间B', status: '待验收', sort_order: 0, parent_issue_id: 'A' }),
  makeIssue('C', { title: '叶子C', sort_order: 500, parent_issue_id: 'B' }),
  makeIssue('D', { title: '独立D', sort_order: 1000 }),
  makeIssue('G', { title: '同级G', sort_order: 2000 }),
];

function renderBoard(): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <Board />
    </QueryClientProvider>,
  );
}

function mockIssues(issues: Issue[]): void {
  server.use(
    http.get('/api/issues', ({ request }) => {
      const wid = new URL(request.url).searchParams.get('workspace');
      return HttpResponse.json(wid === 'ws-1' ? issues : []);
    }),
  );
}

function cardIds(status: string): string[] {
  return within(screen.getByTestId(`column-${status}`))
    .queryAllByTestId(/^issue-card-/)
    .map((element) => element.getAttribute('data-testid')!.replace('issue-card-', ''));
}

beforeEach(() => {
  useAppStore.setState({ workspaceId: 'ws-1', selectedLabelsByWorkspace: {} });
  useNavStore.setState({ view: 'board', boardFocus: null });
  usePanelStore.setState({ view: null, issueId: null });
  mockIssues(treeIssues);
});

describe('列内树纯函数', () => {
  it('深度按全局父子链计算，跨列不退化', () => {
    expect(getIssueDepth(treeIssues, 'A')).toBe(1);
    expect(getIssueDepth(treeIssues, 'C')).toBe(3);
    expect(getIssueDepth(treeIssues, 'D')).toBe(1);
  });

  it('树序跟随调用方传入的列内顺序，父卡紧邻首个子孙且子树不交错', () => {
    const byId = new Map(treeIssues.map((issue) => [issue.id, issue]));
    const nodes = buildColumnTreeNodes(
      treeIssues,
      ['D', 'A', 'C', 'G'].map((id) => byId.get(id)!),
      () => false,
    );
    expect(nodes.map((node) => node.issue.id)).toEqual(['D', 'A', 'C', 'G']);
    expect(nodes.map((node) => node.depth)).toEqual([1, 1, 3, 1]);
  });

  it('调用方顺序就是展示顺序（并列字段不再重排）', () => {
    const same = [
      makeIssue('z', { sort_order: 0, created_at: 1 }),
      makeIssue('y', { sort_order: 0, created_at: 1 }),
      makeIssue('x', { sort_order: 0, created_at: 2 }),
    ];
    const nodes = buildColumnTreeNodes(same, same, () => false);
    expect(nodes.map((node) => node.issue.id)).toEqual(['z', 'y', 'x']);
  });

  it('父子成环时不死循环，列内卡片不丢', () => {
    const cyclic = [
      makeIssue('p', { parent_issue_id: 'q' }),
      makeIssue('q', { parent_issue_id: 'p', sort_order: 1000 }),
    ];
    expect(buildColumnTreeNodes(cyclic, cyclic, () => false).map((node) => node.issue.id)).toEqual(['p', 'q']);
  });
});

describe('列内树 DOM', () => {
  it('先序排列、data-depth 与 margin 缩进可断言、无子卡不渲染展开控件', async () => {
    renderBoard();
    await screen.findByTestId('issue-card-C');

    expect(cardIds('待规划')).toEqual(['A', 'C', 'D', 'G']);
    expect(screen.getByTestId('issue-card-A')).toHaveAttribute('data-depth', '1');
    expect(screen.getByTestId('issue-card-C')).toHaveAttribute('data-depth', '3');
    expect(screen.getByTestId('issue-card-D')).toHaveAttribute('data-depth', '1');
    expect(screen.getByTestId('issue-card-C').parentElement).toHaveStyle({ marginLeft: '24px' });
    expect(screen.queryByTestId('tree-toggle-D')).not.toBeInTheDocument();
    expect(screen.getByTestId('tree-toggle-A')).toBeInTheDocument();
  });

  it('列头排序模式在树列生效：za 时根与同级按调用方（排序后）顺序展开', async () => {
    window.localStorage.setItem(PLANNING_SORT_KEY, 'za');
    try {
      renderBoard();
      // za 标题降序（zh 拼音序）：叶子C、同级G、父任务A、独立D → 列内 C,G,A,D；
      // 树序保持父子链：A 是 C 的祖先，先序里 A 必须在 C 前，D 保持自身位置
      await screen.findByTestId('issue-card-C');
      expect(cardIds('待规划')).toEqual(['G', 'A', 'C', 'D']);
      expect(screen.getByTestId('issue-card-A')).toHaveAttribute('data-depth', '1');
      expect(screen.getByTestId('issue-card-C')).toHaveAttribute('data-depth', '3');
    } finally {
      window.localStorage.removeItem(PLANNING_SORT_KEY);
    }
  });

  it('后代进度按全后代统计，未关闭时有警告文案', async () => {
    renderBoard();
    await screen.findByTestId('descendant-progress-A');

    const progress = screen.getByTestId('descendant-progress-A');
    expect(progress).toHaveTextContent('后代进度：0/2 已关闭');
    expect(progress).toHaveTextContent('仍有 2 项未关闭');
    expect(progress).toHaveTextContent('关闭前需先关闭全部后代任务。');
    expect(screen.queryByTestId('descendant-progress-D')).not.toBeInTheDocument();
  });

  it('折叠父卡隐藏其后代；筛选命中子卡时补回本列祖先', async () => {
    renderBoard();
    await screen.findByTestId('issue-card-C');

    await userEvent.click(screen.getByTestId('tree-toggle-A'));
    expect(screen.queryByTestId('issue-card-C')).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId('tree-toggle-A'));
    expect(screen.getByTestId('issue-card-C')).toBeInTheDocument();

    await userEvent.type(screen.getByTestId('board-search'), '叶子');
    expect(cardIds('待规划')).toEqual(['A', 'C']);
    expect(cardIds('待验收')).toEqual(['B']);
    expect(screen.getByTestId('issue-card-C')).toHaveAttribute('data-depth', '3');
  });

  it('无命中时列内无树节点', async () => {
    renderBoard();
    await screen.findByTestId('issue-card-A');
    await userEvent.type(screen.getByTestId('board-search'), '不存在的关键字');
    expect(screen.queryAllByTestId(/^issue-card-/)).toHaveLength(0);
  });
});

describe('列内树父子编辑入口', () => {
  it('新建子任务打开新建任务弹窗，预填父任务并在提交时带 parent_issue_id', async () => {
    let captured: Record<string, unknown> | null = null;
    server.use(
      http.post('/api/issues', async ({ request }) => {
        captured = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(makeIssue('new-child', { parent_issue_id: 'A' }), { status: 201 });
      }),
    );
    renderBoard();
    await screen.findByTestId('issue-card-A');

    await userEvent.click(screen.getByTestId('card-create-child-A'));
    const dialog = await screen.findByRole('dialog', { name: '新建任务' });
    expect(within(dialog).getByTestId('new-issue-parent')).toHaveTextContent('父任务A');
    await userEvent.type(within(dialog).getByLabelText('标题'), '新子任务');
    await userEvent.type(within(dialog).getByLabelText('描述'), '验收：挂到父任务A下');
    await userEvent.click(within(dialog).getByTestId('new-issue-submit'));

    await waitFor(() => expect(captured).toMatchObject({ workspace_id: 'ws-1', parent_issue_id: 'A', title: '新子任务' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '新建任务' })).not.toBeInTheDocument());
  });

  it('移动父级提交带 expected_updated_at（CAS）', async () => {
    let captured: Record<string, unknown> | null = null;
    server.use(
      http.patch('/api/issues/D', async ({ request }) => {
        captured = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(makeIssue('D', { parent_issue_id: 'A', sort_order: 1000 }));
      }),
    );
    renderBoard();
    await screen.findByTestId('issue-card-D');

    await userEvent.click(screen.getByTestId('card-move-parent-D'));
    await userEvent.selectOptions(screen.getByLabelText('新父任务：独立D'), 'A');
    await userEvent.click(screen.getByRole('button', { name: '保存父级' }));

    await waitFor(() =>
      expect(captured).toMatchObject({ workspace_id: 'ws-1', expected_updated_at: 1, parent_issue_id: 'A' }),
    );
  });

  it('409 时展示打开版本、当前版本与重开提示，不覆盖服务端数据', async () => {
    let current = treeIssues;
    server.use(
      http.get('/api/issues', ({ request }) => {
        const wid = new URL(request.url).searchParams.get('workspace');
        return HttpResponse.json(wid === 'ws-1' ? current : []);
      }),
      http.patch('/api/issues/D', () =>
        HttpResponse.json({ error: { code: 'VERSION_CONFLICT', message: '版本冲突' } }, { status: 409 }),
      ),
    );
    renderBoard();
    await screen.findByTestId('issue-card-D');

    await userEvent.click(screen.getByTestId('card-move-parent-D'));
    await userEvent.selectOptions(screen.getByLabelText('新父任务：独立D'), 'A');
    current = treeIssues.map((issue) => (issue.id === 'D' ? { ...issue, updated_at: 7 } : issue));
    await userEvent.click(screen.getByRole('button', { name: '保存父级' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('打开表单时版本 1，当前版本 7');
    expect(alert).toHaveTextContent('请取消并重新打开后重试');
    expect(alert).toHaveTextContent('版本冲突');
    expect(screen.getByTestId('card-move-parent-form-D')).toBeInTheDocument();
  });

  it('更改父级候选只列待规划/进行中/待验收任务', async () => {
    const candidates = [
      makeIssue('plan', { title: '候选-待规划', status: '待规划' }),
      makeIssue('doing', { title: '候选-进行中', status: '进行中' }),
      makeIssue('review', { title: '候选-待验收', status: '待验收' }),
      makeIssue('done', { title: '候选-已关闭', status: '已关闭' }),
      makeIssue('deprecated', { title: '候选-已废弃', status: '已废弃' as Issue['status'] }),
      makeIssue('self', { title: '被移动的任务', status: '待规划' }),
    ];
    mockIssues(candidates);
    renderBoard();
    await screen.findByTestId('issue-card-self');

    await userEvent.click(screen.getByTestId('card-move-parent-self'));
    const select = screen.getByLabelText('新父任务：被移动的任务');
    const options = within(select).getAllByRole('option').map((o) => o.textContent);
    expect(options).toContain('移至根任务');
    expect(options).toContain('候选-待规划');
    expect(options).toContain('候选-进行中');
    expect(options).toContain('候选-待验收');
    expect(options).not.toContain('候选-已关闭');
    expect(options).not.toContain('候选-已废弃');
    expect(options).not.toContain('被移动的任务');
    // optgroup 分组存在
    const groups = within(select).getAllByRole('group');
    expect(groups.map((g) => g.getAttribute('label'))).toEqual(['待规划', '进行中', '待验收']);
  });

  it('父级候选组内按标题排序', async () => {
    const candidates = [
      makeIssue('z', { title: 'Zebra', status: '待规划' }),
      makeIssue('a', { title: 'Apple', status: '待规划' }),
      makeIssue('m', { title: 'Mango', status: '待规划' }),
      makeIssue('self', { title: '被移动的任务', status: '待规划' }),
    ];
    mockIssues(candidates);
    renderBoard();
    await screen.findByTestId('issue-card-self');
    await userEvent.click(screen.getByTestId('card-move-parent-self'));
    const group = within(screen.getByLabelText('新父任务：被移动的任务')).getByRole('group', { name: '待规划' });
    const titles = within(group).getAllByRole('option').map((o) => o.textContent);
    expect(titles).toEqual(['Apple', 'Mango', 'Zebra']);
  });

  it('搜索框过滤父级候选', async () => {
    const candidates = [
      makeIssue('apple', { title: 'Apple项目', status: '待规划' }),
      makeIssue('banana', { title: 'Banana计划', status: '待规划' }),
      makeIssue('self', { title: '被移动的任务', status: '待规划' }),
    ];
    mockIssues(candidates);
    renderBoard();
    await screen.findByTestId('issue-card-self');
    await userEvent.click(screen.getByTestId('card-move-parent-self'));
    const searchInput = screen.getByTestId('parent-search');
    await userEvent.type(searchInput, 'apple');
    const select = screen.getByLabelText('新父任务：被移动的任务');
    const options = within(select).getAllByRole('option').map((o) => o.textContent);
    expect(options).toContain('Apple项目');
    expect(options).not.toContain('Banana计划');
  });

  it('占用中的卡禁用更改父级', async () => {
    mockIssues(treeIssues.map((issue) => (issue.id === 'D' ? { ...issue, claimed_by: 'agent:x' } : issue)));
    renderBoard();
    await screen.findByTestId('issue-card-D');
    expect(screen.getByTestId('card-move-parent-D')).toBeDisabled();
    expect(screen.getByTestId('card-create-child-D')).toBeEnabled();
  });

  it('进行中/已关闭/已废弃任务不显示新建子任务与更改父级，待规划/待验收仍显示', async () => {
    const matrix = [
      makeIssue('plan', { status: '待规划' }),
      makeIssue('doing', { status: '进行中' }),
      makeIssue('review', { status: '待验收' }),
      makeIssue('done', { status: '已关闭' }),
      makeIssue('deprecated', { status: '已废弃' as Issue['status'] }),
    ];
    mockIssues(matrix);
    renderBoard();
    await screen.findByTestId('issue-card-deprecated');

    for (const id of ['plan', 'review']) {
      expect(screen.getByTestId(`card-create-child-${id}`)).toBeInTheDocument();
      expect(screen.getByTestId(`card-move-parent-${id}`)).toBeInTheDocument();
    }
    for (const id of ['doing', 'done', 'deprecated']) {
      expect(screen.queryByTestId(`card-create-child-${id}`)).not.toBeInTheDocument();
      expect(screen.queryByTestId(`card-move-parent-${id}`)).not.toBeInTheDocument();
    }
  });
});

describe('拖拽排序与树结构', () => {
  it('结算只改父卡 sort_order；重排后子树跟随父卡，不产生孤儿/重复/环', () => {
    const drop = resolveDrop(treeIssues, 'A', 'G');
    expect(drop).toEqual({ id: 'A', patch: { sort_order: 3000 } });
    const reordered = treeIssues.map((issue) =>
      issue.id === drop!.id ? { ...issue, sort_order: drop!.patch.sort_order } : issue,
    );
    // 树序跟随调用方顺序：模拟调用方传入手动（sort_order 升序）排好的列内数组
    const planning = reordered
      .filter((issue) => issue.status === '待规划')
      .sort((left, right) => left.sort_order - right.sort_order);
    const nodes = buildColumnTreeNodes(reordered, planning, () => false);
    expect(nodes.map((node) => node.issue.id)).toEqual(['D', 'G', 'A', 'C']);
    expect(nodes.map((node) => node.depth)).toEqual([1, 1, 1, 3]);
    expect(new Set(nodes.map((node) => node.issue.id)).size).toBe(nodes.length);
  });

  it('更改父级后子卡立即嵌套在正确父级下（乐观更新回归）', async () => {
    // D(待规划) 独立 → 移到 A(待规划) 下；PATCH handler 更新 fixture 使 invalidate 拿到新数据
    let currentIssues = [...treeIssues];
    server.use(
      http.patch('/api/issues/:id', async ({ params, request }) => {
        const body = await request.json() as Record<string, unknown>;
        currentIssues = currentIssues.map((i) =>
          i.id === params.id ? { ...i, parent_issue_id: (body.parent_issue_id as string | null) ?? null, updated_at: Date.now() } : i,
        );
        return HttpResponse.json(currentIssues.find((i) => i.id === params.id));
      }),
      http.get('/api/issues', ({ request }) => {
        const wid = new URL(request.url).searchParams.get('workspace');
        return HttpResponse.json(wid === 'ws-1' ? currentIssues : []);
      }),
    );
    renderBoard();
    await screen.findByTestId('issue-card-D');

    // D 初始 depth=1（独立）
    expect(screen.getByTestId('issue-card-D').getAttribute('data-depth')).toBe('1');

    await userEvent.click(screen.getByTestId('card-move-parent-D'));
    const select = screen.getByLabelText('新父任务：独立D');
    await userEvent.selectOptions(select, 'A');
    await userEvent.click(screen.getByRole('button', { name: '保存父级' }));

    // 乐观更新 + invalidate 后 D 应嵌套在 A 下，depth=2
    await waitFor(() => {
      expect(screen.getByTestId('issue-card-D').getAttribute('data-depth')).toBe('2');
    });
  });
});
