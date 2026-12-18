/**
 * HOME-01（卡 389129d5）：首页入口、跨工作区圆环、系统展开与状态过滤跳转。
 * 统计口径由 /api/systems/summary 提供；前端只渲染，不重算。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http, delay } from 'msw';
import type { Issue, Workspace, WorkspaceSystemSummary } from '@agentboard/shared';
import type { DecisionListItemDto } from '../components/decisions/types';
import { HomeView } from '../components/home/HomeView';
import { Board } from '../components/board/Board';
import { useAppStore } from '../state/appStore';
import { useNavStore } from '../state/navStore';
import { DAILY_GOALS_STORAGE_KEY, type DailyGoalEntry } from '../lib/dailyGoal';
import { readStatusFilter, writeStatusFilter } from '../lib/displayOptions';
import { server } from './server';

const wsA: Workspace = { id: 'ws-a', name: '工作区甲', path: '/a', created_at: 1, sort_order: 1 };
const wsB: Workspace = { id: 'ws-b', name: '工作区乙', path: '/b', created_at: 2, sort_order: 2 };
const wsArchived: Workspace = { id: 'ws-old', name: '已归档', path: '/old', created_at: 3, sort_order: 3, archived_at: 9 };

const summaryA: WorkspaceSystemSummary = {
  workspace_id: 'ws-a',
  current_system_id: 'sys-a',
  total: 10,
  closed: 4,
  deprecated: 1,
  counts: { '待规划': 2, '进行中': 2, '已关闭': 4, '安全评审': 2 },
  systems: [
    { system_id: 'sys-a', name: '系统甲', sort_order: 1, total: 6, closed: 2, deprecated: 0, counts: {} },
    { system_id: 'sys-b', name: '系统乙', sort_order: 2, total: 3, closed: 1, deprecated: 0, counts: {} },
  ],
  unassigned: { system_id: null, name: '未分系统', sort_order: Number.MAX_SAFE_INTEGER, total: 1, closed: 1, deprecated: 1, counts: {} },
};
const summaryB: WorkspaceSystemSummary = {
  workspace_id: 'ws-b',
  current_system_id: 'sys-b2',
  total: 3,
  closed: 1,
  deprecated: 0,
  counts: { '待规划': 2, '已关闭': 1 },
  systems: [{ system_id: 'sys-b2', name: '系统B2', sort_order: 1, total: 3, closed: 1, deprecated: 0, counts: {} }],
  unassigned: { system_id: null, name: '未分系统', sort_order: Number.MAX_SAFE_INTEGER, total: 0, closed: 0, deprecated: 0, counts: {} },
};

function renderWithQuery(node: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return { qc, ...render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>) };
}

function useFixtures(workspaces: Workspace[] = [wsA, wsB, wsArchived], items: WorkspaceSystemSummary[] = [summaryA, summaryB]) {
  server.use(
    http.get('/api/workspaces', () => HttpResponse.json(workspaces)),
    http.get('/api/systems/summary', ({ request }) => {
      const ids = new URL(request.url).searchParams.get('workspace_ids')?.split(',') ?? [];
      return HttpResponse.json({ items: items.filter((item) => ids.includes(item.workspace_id)) });
    }),
    http.get('/api/issues', () => HttpResponse.json([])),
    http.get('/api/decisions', () => HttpResponse.json({
      decisions: [],
      counts: { grace: 0, open: 0, stale_open: 0, answered_recent: 0 },
    })),
    http.get('/api/workspaces/:id/statuses', () => HttpResponse.json([])),
  );
}

function seedDailyGoals(entries: DailyGoalEntry[]): void {
  localStorage.setItem(
    DAILY_GOALS_STORAGE_KEY,
    JSON.stringify({ version: 1, nextOrder: entries.length + 1, entries }),
  );
}

function dailyGoal(id: string, overrides: Partial<DailyGoalEntry> = {}): DailyGoalEntry {
  return {
    id,
    text: `目标 ${id}`,
    createdDate: '2026-12-15',
    createdOrder: 1,
    done: false,
    doneDate: null,
    ...overrides,
  };
}

function makeIssue(id: string, title: string, status: string, parentId: string | null = null, systemId: string | null = null, blockedByOpenCount = 0): Issue {
  return {
    id,
    workspace_id: 'ws-a',
    title,
    description: '',
    priority: '中',
    labels: [],
    status: status as Issue['status'],
    sort_order: 0,
    parent_issue_id: parentId,
    system_id: systemId,
    blocked_by_open_count: blockedByOpenCount,
    created_at: 1,
    updated_at: 1,
    claimed_by: null,
    claimed_at: null,
    session_id: null,
    comment_count: 0,
  };
}

function makeDecision(id: string, issueId: string, question: string, overrides: Partial<DecisionListItemDto> = {}): DecisionListItemDto {
  return {
    id,
    workspace_id: 'ws-a',
    issue_id: issueId,
    question,
    context_md: '',
    trigger: 'blocked',
    state: 'open' as const,
    created_by: 'agent:test',
    grace_seconds: 0,
    grace_until: 0,
    locked_at: null,
    stop_requested_at: null,
    stop_ack_at: null,
    answer_revision: 0,
    created_at: 1,
    answered_at: null,
    withdrawn_at: null,
    withdrawn_by: null,
    withdrawn_reason: null,
    issue_title: '',
    issue_status: '进行中',
    issue_priority: '中' as const,
    option_count: 0,
    options: [],
    blocked_downstream_count: 0,
    remaining_grace_seconds: null,
    waiting_seconds: 0,
    ...overrides,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  localStorage.clear();
  useAppStore.setState({ workspaceId: null });
  useNavStore.setState({ view: 'home', drawer: null });
});

describe('HOME-01 首页总览', () => {
  it('① 只展示活跃可访问工作区；圆环按真实状态分段（含自定义状态），圆心 closed/total，废弃不进分母', async () => {
    useFixtures();
    renderWithQuery(<HomeView />);

    await screen.findByTestId('home-view');
    expect(screen.getByTestId('home-workspace-count')).toHaveTextContent('活跃工作区 2');
    expect(screen.getByTestId('home-workspace-card-ws-a')).toBeInTheDocument();
    expect(screen.getByTestId('home-workspace-card-ws-b')).toBeInTheDocument();
    expect(screen.queryByTestId('home-workspace-card-ws-old')).not.toBeInTheDocument();
    expect(screen.getByTestId('home-ring-center-ws-a')).toHaveTextContent('4 / 10');
    for (const status of ['待规划', '进行中', '已关闭', '安全评审']) {
      expect(screen.getByTestId(`home-ring-segment-ws-a-${status}`)).toBeInTheDocument();
    }
    expect(screen.queryByTestId('home-ring-segment-ws-a-已废弃')).not.toBeInTheDocument();
    expect(screen.getByTestId('home-deprecated-ws-a')).toHaveTextContent('已废弃 1');
  });

  it('⑤ 切换首页当前查看区，展示该区自己的 current_system_id', async () => {
    useFixtures();
    renderWithQuery(<HomeView />);

    await waitFor(() => expect(screen.getByTestId('home-current-system')).toHaveAttribute('data-system-id', 'sys-a'));
    expect(screen.getByTestId('home-current-system')).toHaveTextContent('系统甲');
    fireEvent.click(screen.getByTestId('home-workspace-activate-ws-b'));
    await waitFor(() => expect(screen.getByTestId('home-current-system')).toHaveAttribute('data-system-id', 'sys-b2'));
    expect(screen.getByTestId('home-current-system')).toHaveTextContent('系统B2');
  });

  it('③ 点圆环分段：切到对应工作区 + 同状态过滤 + 看板视图', async () => {
    useFixtures();
    renderWithQuery(<HomeView />);

    const segment = await screen.findByTestId('home-ring-segment-ws-a-安全评审');
    fireEvent.click(segment);
    expect(useAppStore.getState().workspaceId).toBe('ws-a');
    expect(readStatusFilter()).toBe('安全评审');
    expect(useNavStore.getState().view).toBe('board');
  });

  it('⑥ 圆环分段可键盘触发（Enter）', async () => {
    useFixtures();
    renderWithQuery(<HomeView />);

    const segment = await screen.findByTestId('home-ring-segment-ws-b-待规划');
    fireEvent.keyDown(segment, { key: 'Tab' });
    expect(useNavStore.getState().view).toBe('home');
    fireEvent.keyDown(segment, { key: 'Enter' });
    expect(useAppStore.getState().workspaceId).toBe('ws-b');
    expect(readStatusFilter()).toBe('待规划');
    expect(useNavStore.getState().view).toBe('board');
  });

  it('④ 首页不再渲染「展开系统」切换按钮与系统列表（按用户要求移除）', async () => {
    useFixtures();
    renderWithQuery(<HomeView />);

    await screen.findByTestId('home-ring-ws-a');
    expect(screen.queryByTestId('home-systems-toggle-ws-a')).toBeNull();
    expect(screen.queryByTestId('home-systems-ws-a')).toBeNull();
  });

  it('⑥ 空工作区与仅废弃工作区各有独立文案', async () => {
    const empty: Workspace = { id: 'ws-empty', name: '空区', path: '/empty', created_at: 4 };
    const onlyDeprecated: Workspace = { id: 'ws-dep', name: '废弃区', path: '/dep', created_at: 5 };
    useFixtures([empty, onlyDeprecated], [
      { ...summaryA, workspace_id: 'ws-empty', total: 0, closed: 0, deprecated: 0, counts: {} },
      { ...summaryA, workspace_id: 'ws-dep', total: 0, closed: 0, deprecated: 2, counts: {} },
    ]);
    renderWithQuery(<HomeView />);

    await screen.findByTestId('home-empty-ws-empty');
    expect(screen.getByTestId('home-empty-ws-empty')).toHaveTextContent('暂无任务');
    expect(screen.getByTestId('home-empty-ws-dep')).toHaveTextContent('无有效任务 · 已废弃 2');
  });

  it('⑥ 加载态与错误态可见，错误可重试', async () => {
    server.use(
      http.get('/api/workspaces', async () => {
        await delay(60);
        return HttpResponse.json([wsA]);
      }),
    );
    const { unmount } = renderWithQuery(<HomeView />);
    expect(screen.getByTestId('home-loading')).toBeInTheDocument();
    unmount();

    server.use(
      http.get('/api/workspaces', () => HttpResponse.json({ error: { code: 'BOOM', message: '服务不可用' } }, { status: 500 })),
    );
    renderWithQuery(<HomeView />);
    await screen.findByTestId('home-error');
    expect(screen.getByTestId('home-retry')).toBeInTheDocument();
  });

  it('漏掉 issue.changed 后，首页圆环在对账间隔内刷新摘要', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let current = { ...summaryA, counts: { ...summaryA.counts, '待规划': 2 } };
    server.use(
      http.get('/api/workspaces', () => HttpResponse.json([wsA])),
      http.get('/api/systems/summary', () => HttpResponse.json({ items: [current] })),
      http.get('/api/decisions', () => HttpResponse.json({ decisions: [], counts: { grace: 0, open: 0, stale_open: 0, answered_recent: 0 } })),
    );
    const { unmount } = renderWithQuery(<HomeView />);
    await waitFor(() => expect(screen.getByTestId('home-ring-segment-ws-a-待规划')).toHaveAttribute('data-count', '2'));

    // 模拟服务端已更新，但 issue.changed 丢失：缓存只能靠主动对账发现变化。
    current = { ...current, counts: { ...current.counts, '待规划': 7 } };
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    await waitFor(() => expect(screen.getByTestId('home-ring-segment-ws-a-待规划')).toHaveAttribute('data-count', '7'));
    unmount();
    vi.useRealTimers();
  });
});

describe('HOME-02 当前系统推进与系统管理', () => {
  it('① owner 可管理系统并切换当前系统，只读区不可', async () => {
    const ownerWs: Workspace = { ...wsA, can_manage: true };
    const readOnlyWs: Workspace = { ...wsB, can_manage: false };
    useFixtures([ownerWs, readOnlyWs], [summaryA, summaryB]);
    renderWithQuery(<HomeView />);

    await screen.findByTestId('home-system-panel-ws-a');
    // 卡 bf605592：面板默认收起，先展开再断言内容。
    fireEvent.click(screen.getByTestId('home-system-toggle-ws-a'));
    expect(screen.getByTestId('home-system-manage-ws-a')).toBeInTheDocument();
    expect(screen.getByTestId('home-system-select-ws-a')).toHaveValue('sys-a');
    fireEvent.click(screen.getByTestId('home-workspace-activate-ws-b'));
    await screen.findByTestId('home-system-panel-ws-b');
    fireEvent.click(screen.getByTestId('home-system-toggle-ws-b'));
    expect(screen.queryByTestId('home-system-manage-ws-b')).not.toBeInTheDocument();
    expect(screen.queryByTestId('home-system-select-ws-b')).not.toBeInTheDocument();
    expect(screen.getByTestId('home-system-panel-ws-b')).toHaveTextContent('系统B2');
  });

  it('② 首次未设置当前系统时提示选择，且不渲染推进分组', async () => {
    useFixtures([{ ...wsA, can_manage: true }], [{ ...summaryA, current_system_id: null }]);
    renderWithQuery(<HomeView />);

    await screen.findByTestId('home-system-panel-ws-a');
    fireEvent.click(screen.getByTestId('home-system-toggle-ws-a'));
    await screen.findByTestId('home-system-prompt-ws-a');
    expect(screen.getByTestId('home-system-select-ws-a')).toHaveValue('');
    expect(screen.queryByTestId('home-action-group-ws-a-decisions')).not.toBeInTheDocument();
  });

  it('③ 当前系统全部关闭时保留当前系统并提示完成', async () => {
    useFixtures([{ ...wsA, can_manage: true }], [{
      ...summaryA,
      current_system_id: 'sys-a',
      systems: [{ ...summaryA.systems[0]!, total: 1, closed: 1 }],
    }]);
    renderWithQuery(<HomeView />);

    await screen.findByTestId('home-system-panel-ws-a');
    fireEvent.click(screen.getByTestId('home-system-toggle-ws-a'));
    await screen.findByTestId('home-system-complete-ws-a');
    expect(screen.getByTestId('home-system-select-ws-a')).toHaveValue('sys-a');
  });

  it('④ 当前系统设置时不渲染当前工作区任务列表分组', async () => {
    useFixtures([{ ...wsA, can_manage: true }], [summaryA]);
    const issues = [
      makeIssue('review-parent', '父卡标题', '待验收', null, 'sys-a'),
      makeIssue('review-child', '子卡标题', '待规划', 'review-parent', 'sys-a'),
      makeIssue('started', '进行中卡', '进行中', null, 'sys-a', 2),
      makeIssue('open', '待规划卡', '待规划', null, 'sys-a'),
      makeIssue('unassigned', '未分卡', '待规划', null, null),
    ];
    server.use(
      http.get('/api/issues', () => HttpResponse.json(issues)),
    );
    renderWithQuery(<HomeView />);

    await screen.findByTestId('home-system-panel-ws-a');
    expect(screen.queryByTestId('home-action-group-ws-a-decisions')).not.toBeInTheDocument();
    expect(screen.queryByTestId('home-action-group-ws-a-review')).not.toBeInTheDocument();
    expect(screen.queryByTestId('home-action-group-ws-a-started')).not.toBeInTheDocument();
    expect(screen.queryByTestId('home-action-group-ws-a-open')).not.toBeInTheDocument();
  });

  it('⑤ 未分系统任务可归类到系统', async () => {
    useFixtures([{ ...wsA, can_manage: true }], [summaryA]);
    let patched: unknown = null;
    server.use(
      http.get('/api/issues', () => HttpResponse.json([makeIssue('unassigned', '未分卡', '待规划')])),
      http.patch('/api/issues/unassigned', async ({ request }) => {
        patched = await request.json();
        return HttpResponse.json({});
      }),
    );
    renderWithQuery(<HomeView />);

    await screen.findByTestId('home-system-panel-ws-a');
    fireEvent.click(screen.getByTestId('home-system-toggle-ws-a'));
    const select = await screen.findByTestId('home-assign-ws-a-unassigned');
    fireEvent.change(select, { target: { value: 'sys-a' } });
    await waitFor(() => expect(patched).toEqual({ system_id: 'sys-a' }));
    await waitFor(() => expect(select).toHaveValue('sys-a'));
  });
});

describe('HOME-SYS-PANEL 当前系统面板折叠与滚动（卡 bf605592）', () => {
  it('① 默认收起：只显示开关行与当前系统摘要，选择器/管理区/内容体都不渲染', async () => {
    useFixtures([{ ...wsA, can_manage: true }], [summaryA]);
    renderWithQuery(<HomeView />);

    const toggle = await screen.findByTestId('home-system-toggle-ws-a');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('home-system-current-ws-a')).toHaveTextContent('系统甲');
    expect(screen.queryByTestId('home-system-select-ws-a')).not.toBeInTheDocument();
    expect(screen.queryByTestId('home-system-manage-ws-a')).not.toBeInTheDocument();
    expect(screen.queryByTestId('home-system-body-ws-a')).not.toBeInTheDocument();
    expect(screen.queryByTestId('home-system-prompt-ws-a')).not.toBeInTheDocument();
  });

  it('② 展开：内容体最大高度 500px 且内部滚动，选择器与管理区可见', async () => {
    useFixtures([{ ...wsA, can_manage: true }], [summaryA]);
    renderWithQuery(<HomeView />);

    const toggle = await screen.findByTestId('home-system-toggle-ws-a');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const body = screen.getByTestId('home-system-body-ws-a');
    // 卡面口径：max-height:500px + overflow 滚动（Tailwind 任意值类，jsdom 不算样式故断言类名）。
    expect(body.className).toContain('max-h-[500px]');
    expect(body.className).toContain('overflow-y-auto');
    expect(screen.getByTestId('home-system-select-ws-a')).toHaveValue('sys-a');
    expect(screen.getByTestId('home-system-manage-ws-a')).toBeInTheDocument();
    // 展开后摘要让位给选择器，不重复显示。
    expect(screen.queryByTestId('home-system-current-ws-a')).not.toBeInTheDocument();
  });

  it('③ 再点收起：内容体卸载，摘要恢复；往复切换状态稳定', async () => {
    useFixtures([{ ...wsA, can_manage: true }], [summaryA]);
    renderWithQuery(<HomeView />);

    const toggle = await screen.findByTestId('home-system-toggle-ws-a');
    fireEvent.click(toggle);
    expect(screen.getByTestId('home-system-body-ws-a')).toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('home-system-body-ws-a')).not.toBeInTheDocument();
    expect(screen.getByTestId('home-system-current-ws-a')).toHaveTextContent('系统甲');
    fireEvent.click(toggle);
    expect(screen.getByTestId('home-system-body-ws-a')).toBeInTheDocument();
  });

  it('④ 未设置当前系统：收起态摘要显示未设置，展开后提示选择', async () => {
    useFixtures([{ ...wsA, can_manage: true }], [{ ...summaryA, current_system_id: null }]);
    renderWithQuery(<HomeView />);

    await screen.findByTestId('home-system-toggle-ws-a');
    expect(screen.getByTestId('home-system-current-ws-a')).toHaveTextContent('未设置当前系统');
    fireEvent.click(screen.getByTestId('home-system-toggle-ws-a'));
    expect(screen.getByTestId('home-system-prompt-ws-a')).toHaveTextContent('请选择当前系统');
  });

  it('⑤ 只读工作区：收起态显示当前系统名，展开也不出现管理控件', async () => {
    useFixtures([{ ...wsB, can_manage: false }], [summaryB]);
    renderWithQuery(<HomeView />);

    await screen.findByTestId('home-system-toggle-ws-b');
    expect(screen.getByTestId('home-system-current-ws-b')).toHaveTextContent('系统B2');
    fireEvent.click(screen.getByTestId('home-system-toggle-ws-b'));
    expect(screen.queryByTestId('home-system-select-ws-b')).not.toBeInTheDocument();
    expect(screen.queryByTestId('home-system-manage-ws-b')).not.toBeInTheDocument();
    expect(screen.getByTestId('home-system-panel-ws-b')).toHaveTextContent('系统B2');
  });
});

describe('HOME 首页待决策与今日目标', () => {
  it('① 跨区待决策常驻展示；阻塞当前系统者排前；点击深链到待决策，不提供回答入口', async () => {
    useFixtures();
    server.use(http.get('/api/decisions', () => HttpResponse.json({
      decisions: [
        makeDecision('dec-other', 'other', '其它区问题', {
          workspace_id: 'ws-b', workspace_name: '工作区乙', issue_title: '其它区任务', issue_system_id: null, created_at: 1,
        }),
        makeDecision('dec-current', 'current', '当前系统问题', {
          issue_title: '当前系统任务', issue_system_id: 'sys-a', created_at: 2,
        }),
      ],
      counts: { grace: 0, open: 2, stale_open: 0, answered_recent: 0 },
    })));
    const focusDecision = vi.spyOn(useNavStore.getState(), 'focusDecision');
    renderWithQuery(<HomeView />);

    const list = await screen.findByTestId('home-decision-list');
    const rows = await within(list).findAllByTestId(/^home-decision-/);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveAttribute('data-testid', 'home-decision-dec-current');
    expect(rows[0]).toHaveAttribute('data-blocks-current-system', 'true');
    expect(rows[1]).toHaveAttribute('data-testid', 'home-decision-dec-other');
    expect(screen.getByTestId('home-decision-count')).toHaveTextContent('2');
    expect(screen.queryByTestId('home-decision-answer-dec-current')).not.toBeInTheDocument();
    expect(screen.queryByText('选择工作区后，阻塞当前系统的决策会排在前面。')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('home-decision-dec-current'));
    expect(focusDecision).toHaveBeenCalledWith('dec-current');
    focusDecision.mockRestore();
  });

  it('② 今日目标可新增、勾选、编辑、删除；写入本机存储，不走服务端', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-12-15T10:00:00'));
    useFixtures();
    renderWithQuery(<HomeView />);
    await screen.findByTestId('home-daily-goal');
    expect(screen.getByTestId('daily-goal-empty')).toBeInTheDocument();
    const addInput = screen.getByTestId('daily-goal-add-input');
    expect(addInput.compareDocumentPosition(screen.getByTestId('daily-goal-empty')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const input = screen.getByTestId('daily-goal-add-input');
    fireEvent.change(input, { target: { value: '  写周报  ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByTestId('home-daily-goal-count')).toHaveTextContent('1');

    const rows = within(screen.getByTestId('daily-goal-list')).getAllByTestId(/^daily-goal-item-/);
    expect(rows).toHaveLength(1);
    const id = rows[0]!.getAttribute('data-testid')!.replace('daily-goal-item-', '');
    expect(screen.getByTestId('daily-goal-list')).toHaveClass('is-compact');
    expect(addInput.compareDocumentPosition(screen.getByTestId('daily-goal-list')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId(`daily-goal-focus-${id}`)).toHaveTextContent('🍅');
    expect(screen.getByTestId(`daily-goal-text-${id}`)).toHaveValue('写周报');
    expect(JSON.parse(localStorage.getItem(DAILY_GOALS_STORAGE_KEY)!).entries[0]).toMatchObject({
      text: '写周报', createdDate: '2026-12-15', done: false,
    });

    fireEvent.click(screen.getByTestId(`daily-goal-toggle-${id}`));
    expect(JSON.parse(localStorage.getItem(DAILY_GOALS_STORAGE_KEY)!).entries[0]).toMatchObject({ done: true, doneDate: '2026-12-15' });

    const text = screen.getByTestId(`daily-goal-text-${id}`);
    fireEvent.change(text, { target: { value: '写完周报' } });
    fireEvent.blur(text);
    expect(JSON.parse(localStorage.getItem(DAILY_GOALS_STORAGE_KEY)!).entries[0].text).toBe('写完周报');

    fireEvent.click(screen.getByTestId(`daily-goal-remove-${id}`));
    expect(screen.getByTestId('daily-goal-empty')).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem(DAILY_GOALS_STORAGE_KEY)!).entries).toHaveLength(0);
  });

  it('③ 今日目标保留标题计数与日历图标入口；超期标签出现、完成日之后不再显示', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-12-15T10:00:00'));
    seedDailyGoals([
      dailyGoal('old', { createdDate: '2026-12-10', text: '过期未完成' }),
      dailyGoal('done', { createdDate: '2026-12-10', done: true, doneDate: '2026-12-14', text: '昨天完成' }),
      dailyGoal('future', { createdDate: '2026-12-16', text: '未来日期' }),
    ]);
    useFixtures();
    renderWithQuery(<HomeView />);
    await screen.findByTestId('home-daily-goal');

    const section = screen.getByTestId('home-daily-goal');
    expect(within(section).getByText('今日目标')).toHaveClass('shrink-0');
    expect(screen.getByTestId('home-daily-goal-count')).toHaveClass('shrink-0');
    expect(screen.getByTestId('home-daily-goal-count')).toHaveTextContent('1');
    const calendarLink = screen.getByTestId('home-daily-goal-review');
    expect(calendarLink).toHaveAttribute('href', '/daily-goal/calendar');
    expect(calendarLink).toHaveAccessibleName('目标日历');
    expect(calendarLink.querySelector('svg')).not.toBeNull();
    expect(calendarLink).toHaveClass('ml-auto');
    expect(calendarLink.nextElementSibling).toBe(screen.getByTestId('pomodoro-settings-open'));
    expect(screen.getByTestId('daily-goal-focus-old')).toHaveTextContent('🍅');
    expect(calendarLink).not.toHaveTextContent('回看');
    expect(screen.getByTestId('daily-goal-overdue-old')).toHaveTextContent('超时');
    expect(screen.queryByTestId('daily-goal-item-done')).not.toBeInTheDocument();
    expect(screen.queryByTestId('daily-goal-item-future')).not.toBeInTheDocument();
  });

  it('④ 移除「我的重点」后，首页只渲染待决策与今日目标，不请求 focus API', async () => {
    useFixtures();
    renderWithQuery(<HomeView />);
    await screen.findByTestId('home-view');
    expect(screen.queryByTestId('home-focus')).not.toBeInTheDocument();
    expect(screen.getByTestId('home-daily-goal')).toBeInTheDocument();
    expect(screen.getByTestId('home-decisions')).toBeInTheDocument();
  });

  it('⑤ 未选工作区时在待决策列表后提示排序规则', async () => {
    useFixtures([], []);
    renderWithQuery(<HomeView />);

    const section = await screen.findByTestId('home-decisions');
    const hint = screen.getByText('选择工作区后，阻塞当前系统的决策会排在前面。');
    expect(section).toContainElement(hint);
    expect(section.lastElementChild).toBe(hint);
  });
});

describe('HOME-01 看板状态过滤', () => {  it('③ 首页写入的状态过滤只显示同状态叶子卡，可清除；汇总父卡不计入', async () => {
    writeStatusFilter('进行中');
    useAppStore.setState({ workspaceId: 'ws-a' });
    server.use(
      http.get('/api/issues', () => HttpResponse.json([
        makeIssue('parent', '父卡标题', '进行中'),
        makeIssue('child', '子卡标题', '进行中', 'parent'),
        makeIssue('other', '其它状态标题', '待规划'),
      ])),
      http.get('/api/workspaces/:id/statuses', () => HttpResponse.json([])),
    );

    renderWithQuery(<Board archived={false} allWorkspacesArchived={false} />);
    const select = await screen.findByTestId('board-status-filter');
    await waitFor(() => expect(select).toHaveValue('进行中'));
    await waitFor(() => expect(screen.getByText('子卡标题')).toBeInTheDocument());
    expect(screen.queryByText('父卡标题')).not.toBeInTheDocument();
    expect(screen.queryByText('其它状态标题')).not.toBeInTheDocument();

    fireEvent.change(select, { target: { value: '' } });
    await waitFor(() => expect(screen.getByText('父卡标题')).toBeInTheDocument());
    expect(readStatusFilter()).toBeNull();
  });
});
