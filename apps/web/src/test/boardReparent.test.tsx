/**
 * 卡⑥（ad3af188）：拖拽改父级。
 * - resolveReparent 纯函数守卫；
 * - Board 集成：悬停切换归子语义，释放提交 PATCH parent_issue_id（CAS）；
 *   落点父卡处于 review/done/deprecated 时再 PATCH 父卡状态回「待规划」。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import type { Issue, WorkspaceStatus } from '@agentboard/shared';
import { Board } from '../components/board/Board';
import { resolveReparent } from '../lib/reparent';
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

/** A(待规划) ← C(待规划)；B(待规划) 独立；X(待验收) 独立；Z 占用中 */
const reparentIssues: Issue[] = [
  makeIssue('A', { title: '父A', sort_order: 0 }),
  makeIssue('C', { title: '子C', sort_order: 500, parent_issue_id: 'A' }),
  makeIssue('B', { title: '独立B', sort_order: 1000 }),
  makeIssue('X', { title: '验收X', status: '待验收', sort_order: 0 }),
  makeIssue('Z', { title: '占用Z', status: '进行中', sort_order: 0, claimed_by: 'agent:codex' }),
];

function mockIssues(issues: Issue[]): void {
  server.use(
    http.get('/api/issues', ({ request }) => {
      const wid = new URL(request.url).searchParams.get('workspace');
      return HttpResponse.json(wid === 'ws-1' ? issues : []);
    }),
  );
}

const STATUSES: WorkspaceStatus[] = [
  { id: 's1', workspace_id: 'ws-1', name: '待规划', kind: 'open', sort_order: 0, is_builtin: 1 },
  { id: 's2', workspace_id: 'ws-1', name: '进行中', kind: 'started', sort_order: 10, is_builtin: 1 },
  { id: 's3', workspace_id: 'ws-1', name: '待验收', kind: 'review', sort_order: 20, is_builtin: 1 },
  { id: 's4', workspace_id: 'ws-1', name: '已关闭', kind: 'done', sort_order: 30, is_builtin: 1 },
  { id: 's5', workspace_id: 'ws-1', name: '已废弃', kind: 'deprecated', sort_order: 40, is_builtin: 1 },
];

function renderBoard(): QueryClient {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <Board />
    </QueryClientProvider>,
  );
  return qc;
}

beforeEach(() => {
  useAppStore.setState({ workspaceId: 'ws-1', selectedLabelsByWorkspace: {} });
  useNavStore.setState({ view: 'board', boardFocus: null });
  usePanelStore.setState({ view: null, issueId: null });
  mockIssues(reparentIssues);
  server.use(http.get('/api/workspaces/ws-1/statuses', () => HttpResponse.json(STATUSES)));
});

describe('resolveReparent（改父级纯函数）', () => {
  it('普通卡拖到无关卡上 → 返回归子意图', () => {
    expect(resolveReparent(reparentIssues, 'B', 'A')).toEqual({ id: 'B', parent_issue_id: 'A' });
  });

  it('拖到当前父卡上 → null（无变化）', () => {
    expect(resolveReparent(reparentIssues, 'C', 'A')).toBeNull();
  });

  it('拖到自己的后代上 → null（成环）', () => {
    expect(resolveReparent(reparentIssues, 'A', 'C')).toBeNull();
  });

  it('拖到占用中的卡上 → null；占用中的卡不能被拖动改父级', () => {
    expect(resolveReparent(reparentIssues, 'B', 'Z')).toBeNull();
    expect(resolveReparent(reparentIssues, 'Z', 'A')).toBeNull();
  });
});

describe('Board 拖拽改父级集成', () => {
  /**
   * jsdom 无布局：给每张卡注入可控矩形（同列纵向排布），
   * 用真实 PointerSensor 事件流驱动 dnd-kit：pointerdown → 移动激活 → 悬停目标卡 → dwell → pointerup。
   */
  function stubCardRects(): void {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const testid = this.dataset.testid ?? '';
      const match = /^issue-card-(.+)$/.exec(testid);
      if (match) {
        const index = reparentIssues.findIndex((item) => item.id === match[1]);
        const top = index >= 0 ? index * 120 : 0;
        return { x: 0, y: top, width: 280, height: 100, top, right: 280, bottom: top + 100, left: 0, toJSON: () => ({}) } as DOMRect;
      }
      return { x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0, toJSON: () => ({}) } as DOMRect;
    });
  }

  async function dragCardTo(sourceId: string, targetId: string): Promise<void> {
    const source = screen.getByTestId(`issue-card-${sourceId}`);
    const activator = source.querySelector('[aria-roledescription="sortable"]')!;
    const srcIndex = reparentIssues.findIndex((item) => item.id === sourceId);
    const dstIndex = reparentIssues.findIndex((item) => item.id === targetId);
    const from = { clientX: 140, clientY: srcIndex * 120 + 50 };
    const to = { clientX: 140, clientY: dstIndex * 120 + 50 };
    // setup.ts 的 PointerEvent polyfill 不透传 isPrimary —— dnd-kit 要求 isPrimary=true，构造后补定义
    const pointerEvent = (type: string, coords: { clientX: number; clientY: number }): Event => {
      const event = new window.PointerEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: 1, pointerId: 1, ...coords });
      Object.defineProperty(event, 'isPrimary', { value: true });
      return event;
    };
    fireEvent(activator, pointerEvent('pointerdown', from));
    // 激活约束 distance:5 —— 先小幅移动越过阈值，再移到目标卡中心
    fireEvent(document, pointerEvent('pointermove', { clientX: from.clientX, clientY: from.clientY + 6 }));
    await act(async () => { await vi.advanceTimersByTimeAsync(20); });
    fireEvent(document, pointerEvent('pointermove', to));
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
  }

  it('悬停超过阈值后释放：提交 PATCH parent_issue_id（CAS），落点为 review 状态时父卡回待规划', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    stubCardRects();
    const patches: Array<{ id: string; body: Record<string, unknown> }> = [];
    server.use(
      http.patch('/api/issues/:id', async ({ request, params }) => {
        const body = (await request.json()) as Record<string, unknown>;
        patches.push({ id: String(params.id), body });
        const target = String(params.id) === 'X'
          ? makeIssue('X', { status: '待规划', parent_issue_id: null, updated_at: 9 })
          : makeIssue('B', { parent_issue_id: 'X', updated_at: 9 });
        return HttpResponse.json(target);
      }),
    );
    renderBoard();
    await screen.findByTestId('issue-card-B');

    await dragCardTo('B', 'X');
    expect(screen.getByTestId('issue-card-X')).toHaveAttribute('data-reparent-target', 'true');
    expect(screen.getByTestId('reparent-hint-X')).toBeInTheDocument();
    const up = new window.PointerEvent('pointerup', { bubbles: true, cancelable: true, button: 0, pointerId: 1, clientX: 140, clientY: 50 });
    Object.defineProperty(up, 'isPrimary', { value: true });
    fireEvent(document, up);

    await waitFor(() => expect(patches.length).toBeGreaterThanOrEqual(2));
    // 归子 PATCH：CAS + parent_issue_id
    expect(patches[0]).toMatchObject({ id: 'B', body: { workspace_id: 'ws-1', expected_updated_at: 1, parent_issue_id: 'X' } });
    // 父卡回退 PATCH（X 是 review 状态）
    expect(patches[1]).toMatchObject({ id: 'X', body: { workspace_id: 'ws-1', expected_updated_at: 1, status: '待规划' } });
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('落点是 open/started 状态时不发送父卡回退 PATCH', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    stubCardRects();
    const patches: Array<{ id: string; body: Record<string, unknown> }> = [];
    server.use(
      http.patch('/api/issues/:id', async ({ request, params }) => {
        const body = (await request.json()) as Record<string, unknown>;
        patches.push({ id: String(params.id), body });
        return HttpResponse.json(makeIssue(String(params.id), { updated_at: 9 }));
      }),
    );
    renderBoard();
    await screen.findByTestId('issue-card-B');

    await dragCardTo('B', 'A');
    expect(screen.getByTestId('issue-card-A')).toHaveAttribute('data-reparent-target', 'true');
    const up = new window.PointerEvent('pointerup', { bubbles: true, cancelable: true, button: 0, pointerId: 1, clientX: 140, clientY: 50 });
    Object.defineProperty(up, 'isPrimary', { value: true });
    fireEvent(document, up);

    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toMatchObject({ id: 'B', body: { workspace_id: 'ws-1', expected_updated_at: 1, parent_issue_id: 'A' } });
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
});
