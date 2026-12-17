/**
 * 看板卡片入位 / 跨列移动动效（5b1030cc）。
 *
 * 触发口径：同一工作区上一帧 `issue.id -> status` 基线。
 * - 新 id → enter（左侧滑入 + 淡入），同列被挤下去的卡片 shift；
 * - status 变化 → move（旧 rect 飞到新 rect + 淡入），源列让位卡与目标列被挤卡 shift。
 * 不播：首次加载、切工作区、placeholder、同状态更新、筛选/搜索、拖拽中、reduced-motion。
 *
 * jsdom 无布局：用 DOM 位置合成 rect，让「旧 rect → 新 rect」的位移可断言；
 * 无 Web Animations API：只断言动效标记与清理。
 */
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Issue } from '@agentboard/shared';
import { Board } from '../components/board/Board';
import { buildStatusMap, diffBoardStatus } from '../lib/boardMotion';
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

/** 待规划 a(1) b(2) c(3)；待验收 x(0) y(2000)。 */
function initialIssues(): Issue[] {
  return [
    makeIssue('a', { sort_order: 0, created_at: 1 }),
    makeIssue('b', { sort_order: 1000, created_at: 2 }),
    makeIssue('c', { sort_order: 2000, created_at: 3 }),
    makeIssue('x', { status: '待验收', sort_order: 0, created_at: 4 }),
    makeIssue('y', { status: '待验收', sort_order: 2000, created_at: 5 }),
  ];
}

const ISSUES_KEY = ['issues', 'ws-1'] as const;

function renderBoard(issues: Issue[]) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  queryClient.setQueryData(ISSUES_KEY, issues);
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <Board />
    </QueryClientProvider>,
  );
  return { queryClient, ...utils };
}

function card(id: string): HTMLElement {
  return screen.getByTestId(`issue-card-${id}`);
}

function motionValue(id: string): string | null {
  return card(id).getAttribute('data-board-motion');
}

function markers(): NodeListOf<Element> {
  return document.querySelectorAll('[data-board-motion]');
}

const realGetBoundingClientRect = Element.prototype.getBoundingClientRect;

/**
 * jsdom 无布局：按「列序号 * 300 + 卡序号 * 100」合成 rect。
 * 渲染期读到的是提交前的旧 DOM 位置，布局效果里读到的是提交后的新位置，FLIP 位移因此可断言。
 */
function installLayoutMock(): void {
  const empty = {
    left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}),
  };
  Element.prototype.getBoundingClientRect = function rect(this: Element) {
    const testid = (this as HTMLElement).dataset?.testid ?? '';
    if (!testid.startsWith('issue-card-')) return empty;
    const column = this.closest<HTMLElement>('[data-testid^="column-"]');
    if (column === null || column.parentElement === null) return empty;
    const siblings = Array.from(column.parentElement.children);
    const columnIndex = siblings.indexOf(column);
    const cards = Array.from(column.querySelectorAll<HTMLElement>('[data-testid^="issue-card-"]'));
    const cardIndex = cards.indexOf(this as HTMLElement);
    if (cardIndex < 0) return empty;
    const left = columnIndex * 300;
    const top = cardIndex * 100;
    return {
      left, top, right: left + 280, bottom: top + 80, width: 280, height: 80,
      x: left, y: top, toJSON: () => ({}),
    };
  };
}

beforeEach(() => {
  useAppStore.setState({ workspaceId: 'ws-1', selectedLabelsByWorkspace: {} });
  usePanelStore.setState({ view: null, issueId: null });
  useNavStore.setState({ view: 'board', boardFocus: null });
  localStorage.setItem('agentboard.planning-sort', 'combo');
  installLayoutMock();
});

afterEach(() => {
  Element.prototype.getBoundingClientRect = realGetBoundingClientRect;
  vi.restoreAllMocks();
});

describe('diffBoardStatus（纯基线比较）', () => {
  it('新增 id → enter，状态变化 → move，同状态不产事件', () => {
    const prev = buildStatusMap([makeIssue('a'), makeIssue('b')]);
    const next = buildStatusMap([
      makeIssue('a'),
      makeIssue('b', { status: '进行中' }),
      makeIssue('c'),
    ]);
    expect(diffBoardStatus(prev, next)).toEqual([
      { id: 'b', kind: 'move', from: '待规划', to: '进行中' },
      { id: 'c', kind: 'enter', from: null, to: '待规划' },
    ]);
  });

  it('prev 为 null（首次加载 / 切工作区）一律无事件', () => {
    expect(diffBoardStatus(null, buildStatusMap([makeIssue('a')]))).toEqual([]);
  });
});

describe('看板动效触发口径', () => {
  it('初次加载只建基线，不播', async () => {
    renderBoard(initialIssues());
    expect(await screen.findByTestId('issue-card-a')).toBeInTheDocument();
    expect(markers()).toHaveLength(0);
  });

  it('新建卡按实际排序位置入场，下方卡片下移', async () => {
    const { queryClient } = renderBoard(initialIssues());
    expect(await screen.findByTestId('issue-card-a')).toBeInTheDocument();

    const fresh = makeIssue('n', { sort_order: 500, created_at: 1.5 });
    act(() => {
      queryClient.setQueryData(ISSUES_KEY, [...initialIssues(), fresh]);
    });

    expect(await screen.findByTestId('issue-card-n')).toBeInTheDocument();
    expect(motionValue('n')).toBe('enter');
    expect(motionValue('b')).toBe('shift');
    expect(motionValue('c')).toBe('shift');
    expect(motionValue('a')).toBeNull();

    await waitFor(() => expect(markers()).toHaveLength(0), { timeout: 600 });
    expect(card('n').style.transform).toBe('');
    expect(card('n').style.opacity).toBe('');
  });

  it('WS / 状态下拉式 status 变化：目标卡跨列入场，源列下方上移、目标列被挤卡下移', async () => {
    const issues = initialIssues();
    const { queryClient } = renderBoard(issues);
    expect(await screen.findByTestId('issue-card-a')).toBeInTheDocument();

    const next = issues.map((issue) =>
      issue.id === 'b' ? { ...issue, status: '待验收' as const } : issue,
    );
    act(() => {
      queryClient.setQueryData(ISSUES_KEY, next);
    });

    await waitFor(() => expect(document.querySelector('[data-testid="issue-card-b"]')).not.toBeNull());
    expect(card('b')).toBeInTheDocument();
    expect(motionValue('b')).toBe('move');
    expect(motionValue('c')).toBe('shift');
    expect(motionValue('y')).toBe('shift');
    expect(motionValue('a')).toBeNull();

    await waitFor(() => expect(markers()).toHaveLength(0), { timeout: 600 });
  });

  it('同状态更新（标题 / 无关字段）不触发', async () => {
    const issues = initialIssues();
    const { queryClient } = renderBoard(issues);
    expect(await screen.findByTestId('issue-card-a')).toBeInTheDocument();

    act(() => {
      queryClient.setQueryData(
        ISSUES_KEY,
        issues.map((issue) => (issue.id === 'a' ? { ...issue, title: '改了标题' } : issue)),
      );
    });

    expect(await screen.findByText('改了标题')).toBeInTheDocument();
    expect(markers()).toHaveLength(0);
  });

  it('搜索筛选只改派生视图，不触发', async () => {
    const { queryClient } = renderBoard(initialIssues());
    expect(await screen.findByTestId('issue-card-a')).toBeInTheDocument();

    act(() => {
      queryClient.setQueryData(
        ISSUES_KEY,
        initialIssues().map((issue) => ({ ...issue, title: `${issue.title}-同状态` })),
      );
    });
    await screen.findByText('卡-a-同状态');

    const search = screen.getByTestId('board-search');
    fireEvent.change(search, { target: { value: '卡-a' } });
    await screen.findByTestId('issue-card-a');
    expect(markers()).toHaveLength(0);
  });

  it('切换工作区只建基线，不播', async () => {
    const { queryClient } = renderBoard(initialIssues());
    expect(await screen.findByTestId('issue-card-a')).toBeInTheDocument();

    server.use(http.get('/api/issues', ({ request }) => {
      const ws = new URL(request.url).searchParams.get('workspace');
      if (ws === 'ws-2') {
        return HttpResponse.json([makeIssue('z', { workspace_id: 'ws-2', title: '另一空间卡' })]);
      }
      return HttpResponse.json([]);
    }));

    act(() => {
      useAppStore.setState({ workspaceId: 'ws-2' });
    });
    act(() => {
      queryClient.setQueryData(['issues', 'ws-2'], [makeIssue('z', { title: '另一空间卡' })]);
    });

    expect(await screen.findByText('另一空间卡')).toBeInTheDocument();
    expect(markers()).toHaveLength(0);
  });

  it('快速连续新建：旧动画被替换，结束后无标记与内联样式残留', async () => {
    const { queryClient } = renderBoard(initialIssues());
    expect(await screen.findByTestId('issue-card-a')).toBeInTheDocument();

    act(() => {
      queryClient.setQueryData(ISSUES_KEY, [
        ...initialIssues(),
        makeIssue('n1', { sort_order: 400, created_at: 1.2 }),
      ]);
    });
    act(() => {
      queryClient.setQueryData(ISSUES_KEY, [
        ...initialIssues(),
        makeIssue('n1', { sort_order: 400, created_at: 1.2 }),
        makeIssue('n2', { sort_order: 300, created_at: 1.1 }),
      ]);
    });

    expect(await screen.findByTestId('issue-card-n2')).toBeInTheDocument();
    await waitFor(() => expect(markers()).toHaveLength(0), { timeout: 600 });
    for (const id of ['n1', 'n2', 'a', 'b', 'c']) {
      expect(card(id).style.transform).toBe('');
      expect(card(id).style.opacity).toBe('');
    }
  });

  it('prefers-reduced-motion: reduce 直接呈现最终状态，无标记', async () => {
    const original = window.matchMedia;
    window.matchMedia = (query: string) => ({
      matches: query.includes('reduce'),
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    });
    try {
      const { queryClient } = renderBoard(initialIssues());
      expect(await screen.findByTestId('issue-card-a')).toBeInTheDocument();

      act(() => {
        queryClient.setQueryData(ISSUES_KEY, [
          ...initialIssues(),
          makeIssue('n', { sort_order: 500, created_at: 1.5 }),
        ]);
      });

      expect(await screen.findByTestId('issue-card-n')).toBeInTheDocument();
      expect(markers()).toHaveLength(0);
    } finally {
      window.matchMedia = original;
    }
  });

  it('拖拽中收到状态变化：不播，且不阻断拖拽', async () => {
    const issues = initialIssues();
    const { queryClient } = renderBoard(issues);
    const activator = await screen.findByTestId('issue-card-a');
    const handle = activator.querySelector('[aria-roledescription="sortable"]');
    expect(handle).not.toBeNull();
    (handle as HTMLElement).focus();
    fireEvent.keyDown(handle as HTMLElement, { code: 'Space', key: ' ' });

    expect(await screen.findByTestId('drag-overlay-a')).toBeInTheDocument();

    act(() => {
      queryClient.setQueryData(
        ISSUES_KEY,
        issues.map((issue) => (issue.id === 'a' ? { ...issue, status: '进行中' as const } : issue)),
      );
    });

    expect(markers()).toHaveLength(0);
    fireEvent.keyDown(handle as HTMLElement, { code: 'Escape', key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('drag-overlay-a')).not.toBeInTheDocument());
  });
});
