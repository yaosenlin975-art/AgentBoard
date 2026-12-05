/**
 * 决策提交同步回归组（卡 840c39d4）。
 *
 * 背景：用户报告「提交决策后待决策列表不刷新」。单测与真机 headless 均未复现；
 * 本组把「提交 → 已回答同步」钉成契约：
 * 1. 列表卡提交 → 420ms leaving 结束后本地 invalidate 兜底翻面（不依赖 WS）；
 * 2. 详情区（DecisionSection）提交 → 待决策视图列表同步（跨组件 invalidate）；
 * 3. 撤销窗口过期后已回答稳定，不回跳；
 * 4. 全程无 WS 事件时同步仍完成（WS 断链兜底）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import type { Issue } from '@agentboard/shared';
import { DecisionsView } from '../components/decisions/DecisionsView';
import { DecisionSection } from '../components/decisions/DecisionSection';
import type { DecisionDetailDto, DecisionListItemDto } from '../components/decisions/types';
import { useAppStore } from '../state/appStore';
import { useNavStore } from '../state/navStore';
import { usePanelStore } from '../state/panelStore';
import { server } from './server';

const WORKSPACE_ID = 'ws-1';
const NOW = Date.now();

function listItem(
  overrides: Partial<DecisionListItemDto> & Pick<DecisionListItemDto, 'id' | 'state'>,
): DecisionListItemDto {
  return {
    workspace_id: WORKSPACE_ID,
    issue_id: `issue-${overrides.id}`,
    question: `问题 ${overrides.id}`,
    context_md: '',
    trigger: 'agent',
    created_by: 'agent:executor',
    grace_seconds: 180,
    grace_until: NOW,
    locked_at: null,
    stop_requested_at: null,
    stop_ack_at: null,
    answer_revision: 0,
    created_at: NOW - 60_000,
    answered_at: null,
    withdrawn_at: null,
    withdrawn_by: null,
    withdrawn_reason: null,
    issue_title: `任务 ${overrides.id}`,
    issue_status: '待规划',
    issue_priority: '中',
    option_count: 2,
    options: [
      { id: `option-a-${overrides.id}`, ord: 1, label: '继续', consequence: '继续执行', is_default: 1 },
      { id: `option-b-${overrides.id}`, ord: 2, label: '停止', consequence: '停在检查点', is_default: 0 },
    ],
    blocked_downstream_count: 0,
    remaining_grace_seconds: null,
    waiting_seconds: null,
    ...overrides,
  };
}

const graceItem = listItem({ id: 'sync-grace', state: 'grace', grace_until: NOW + 600_000, remaining_grace_seconds: 600 });
/** 陪跑在途条：答完唯一一条后进入真空态（卡片不再以决策卡渲染） */
const filler = listItem({ id: 'sync-filler', state: 'open', locked_at: NOW - 60_000, waiting_seconds: 60 });

const issue = (overrides: Partial<Issue> & Pick<Issue, 'id'>): Issue =>
  ({
    workspace_id: WORKSPACE_ID,
    title: '任务',
    description: '',
    priority: '中',
    labels: [],
    status: '待规划',
    sort_order: 0,
    claimed_by: null,
    claimed_at: null,
    session_id: null,
    comment_count: 0,
    created_at: 1,
    updated_at: 2,
    ...overrides,
  }) as Issue;

function detailFor(item: DecisionListItemDto, revision: number, deadline: number | null): DecisionDetailDto {
  return {
    ...item,
    state: revision > 0 ? 'answered' : 'grace',
    answer_revision: revision,
    undo_until: deadline,
    answered_at: revision > 0 ? Date.now() : null,
    checkpoint_json: null,
    current_answer_id: revision > 0 ? `a-${revision}` : null,
    expires_at: null,
    on_expire: 'stay_locked',
    options: item.options,
    answers:
      revision > 0
        ? [
            {
              id: `a-${revision}`,
              revision,
              option_id: item.options[1]!.id,
              answer_text: null,
              answered_by: 'user',
              source: 'web',
              created_at: Date.now(),
            },
          ]
        : [],
  };
}

/** 有状态决策服务：answer 落库 → 列表翻面；undo 真回滚。全程不广播任何 WS 事件。 */
function installDecisionServer(options: { deadlineMs?: number } = {}) {
  const base = [graceItem, filler];
  const answerPosts: Array<Record<string, unknown>> = [];
  const undoPosts: Array<Record<string, unknown>> = [];
  const answered = new Set<string>();
  const revisions = new Map<string, number>();
  let deadline: number | null = null;

  const handlers = [
    http.get('/api/decisions', ({ request }) => {
      const url = new URL(request.url);
      const isAnswered = url.searchParams.get('state') === 'answered';
      const active = base.filter((item) => !answered.has(item.id));
      const done = base.filter((item) => answered.has(item.id)).map((item) => ({
        ...item,
        state: 'answered' as const,
        answer_revision: revisions.get(item.id) ?? 0,
        answered_at: Date.now(),
        undo_until: answered.has(item.id) ? deadline : null,
      }));
      return HttpResponse.json({
        decisions: isAnswered ? done : active,
        counts: {
          grace: active.filter((item) => item.state === 'grace').length,
          open: active.filter((item) => item.state === 'open').length,
          stale_open: 0,
          answered_recent: done.length,
        },
      });
    }),
    http.get('/api/decisions/:id', ({ params }) => {
      const id = String(params.id);
      const item = base.find((candidate) => candidate.id === id) ?? graceItem;
      return HttpResponse.json({ decision: detailFor(item, revisions.get(id) ?? 0, deadline) });
    }),
    http.post('/api/decisions/:id/answer', async ({ request, params }) => {
      const id = String(params.id);
      answerPosts.push({ decisionId: id, ...((await request.json()) as Record<string, unknown>) });
      revisions.set(id, (revisions.get(id) ?? 0) + 1);
      answered.add(id);
      deadline = Date.now() + (options.deadlineMs ?? 6000);
      const item = base.find((candidate) => candidate.id === id) ?? graceItem;
      return HttpResponse.json({ decision: detailFor(item, revisions.get(id) ?? 1, deadline) });
    }),
    http.post('/api/decisions/:id/undo', async ({ request, params }) => {
      const id = String(params.id);
      undoPosts.push({ decisionId: id, ...((await request.json()) as Record<string, unknown>) });
      answered.delete(id);
      revisions.set(id, 0);
      const item = base.find((candidate) => candidate.id === id) ?? graceItem;
      return HttpResponse.json({
        decision: detailFor(item, 0, null),
        reverted_to: 'grace',
        undo_window_ms: 6000,
        already_undone: false,
      });
    }),
  ];

  return { handlers, answerPosts, undoPosts, answered };
}

async function submitFromList(item: DecisionListItemDto) {
  await screen.findByTestId(`decision-item-${item.id}`);
  fireEvent.click(screen.getByTestId(`decision-option-${item.options[1]!.id}`));
  fireEvent.click(screen.getByTestId(`decision-action-${item.id}`));
}

beforeEach(() => {
  cleanup();
  vi.clearAllTimers();
  localStorage.clear();
  delete (window as unknown as { __AGENTBOARD_PENDING_DECISION__?: unknown }).__AGENTBOARD_PENDING_DECISION__;
  useAppStore.setState({ workspaceId: WORKSPACE_ID });
  useNavStore.setState({ view: 'board', drawer: null, decisionFocus: null, boardFocus: null });
  usePanelStore.setState({ view: null, issueId: null, refPanel: null, rightOpen: false });
});

function renderWithQuery(node: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
}

describe('决策提交同步（卡 840c39d4 回归组）', () => {
  it('列表卡提交：420ms 后本地 invalidate 兜底，卡片移入已回答组', async () => {
    const fixture = installDecisionServer();
    server.use(...fixture.handlers);
    renderWithQuery(<DecisionsView />);

    await submitFromList(graceItem);
    await waitFor(() => expect(fixture.answerPosts).toHaveLength(1));

    await waitFor(
      () =>
        expect(
          screen.getByTestId('decision-item-sync-grace').closest('[data-testid="decisions-group-answered"]'),
        ).not.toBeNull(),
      { timeout: 2000 },
    );
  });

  it('详情区提交：DecisionSection 作答后待决策视图列表同步翻面', async () => {
    const fixture = installDecisionServer();
    server.use(...fixture.handlers);
    renderWithQuery(
      <>
        <DecisionsView />
        <DecisionSection issue={issue({ id: graceItem.issue_id })} />
      </>,
    );

    await screen.findByTestId('decision-item-sync-grace');
    fireEvent.click(await screen.findByTestId(`decision-answer-${graceItem.options[1]!.id}`));
    await waitFor(() => expect(fixture.answerPosts).toHaveLength(1));

    await waitFor(
      () =>
        expect(
          screen.getByTestId('decision-item-sync-grace').closest('[data-testid="decisions-group-answered"]'),
        ).not.toBeNull(),
      { timeout: 2000 },
    );
  });

  it('撤销窗口过期：已回答稳定展示，不回跳、不补发 undo', async () => {
    const fixture = installDecisionServer({ deadlineMs: 400 });
    server.use(...fixture.handlers);
    renderWithQuery(<DecisionsView />);

    await submitFromList(graceItem);
    await waitFor(() => expect(fixture.answerPosts).toHaveLength(1));

    // 窗口过期：撤销按钮消失、显示「已作答」
    await waitFor(() => expect(screen.queryByTestId('decision-undo')).not.toBeInTheDocument(), { timeout: 2500 });
    expect(screen.getByTestId('decision-undo-expired')).toHaveTextContent('已作答');

    // 再等一拍：稳定在已回答组，不回跳
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(
      screen.getByTestId('decision-item-sync-grace').closest('[data-testid="decisions-group-answered"]'),
    ).not.toBeNull();
    expect(fixture.undoPosts).toHaveLength(0);
  });

  it('无 WS 事件（断链兜底）：提交后仅靠本地 invalidate 完成同步', async () => {
    const fixture = installDecisionServer();
    server.use(...fixture.handlers);
    renderWithQuery(<DecisionsView />);

    await submitFromList(graceItem);
    await waitFor(() => expect(fixture.answerPosts).toHaveLength(1));

    // 本用例全程未派发任何 WS 事件；同步必须由 handleAnswered 的本地 invalidate 完成
    await waitFor(() => expect(screen.getByTestId('decisions-tab-count-answered')).toHaveTextContent('1'), {
      timeout: 2000,
    });
    expect(screen.getByTestId('decisions-tab-count-open')).toHaveTextContent('1'); // 只剩陪跑 filler
  });
});
