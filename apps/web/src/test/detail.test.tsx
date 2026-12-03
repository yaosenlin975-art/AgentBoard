/**
 * Task 13 测试：操作区切换、评论发送两态与 woke 提示、防抖 PATCH、删除二次确认、
 * RightPanel 容器收起/展开/拖拽宽度。（派发弹窗/关联会话已随聊天移除 W2 删除）
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import type { Issue, IssueComment, Workspace } from '@agentboard/shared';
import { DetailPanel } from '../components/detail/DetailPanel';
import { TitleInlineEditor } from '../components/detail/TitleInlineEditor';
import { RightPanel } from '../components/right/RightPanel';
import { useAppStore } from '../state/appStore';
import { usePanelStore } from '../state/panelStore';
import { server } from './server';

const ws: Workspace = { id: 'ws-1', name: '主项目', path: 'D:/ws/main', created_at: 1 };

function makeIssue(overrides: Partial<Issue> = {}): Issue {
  return {
    id: 'iss-1',
    workspace_id: 'ws-1',
    title: '测试任务',
    description: '任务描述内容',
    priority: '中',
    labels: ['前端'],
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

/** DetailPanel 所需的全部 GET handlers */
function mockDetailApi(
  issue: Issue,
  opts: { comments?: IssueComment[] } = {},
): void {
  server.use(
    http.get('/api/issues/iss-1', () => HttpResponse.json(issue)),
    http.get('/api/issues/iss-1/comments', () => HttpResponse.json(opts.comments ?? [])),
    http.get('/api/issues/iss-1/pending-attachments', ({ request }) => {
      const params = new URL(request.url).searchParams;
      const limit = Number(params.get('limit') ?? 20);
      const offset = Number(params.get('offset') ?? 0);
      const candidates = (opts.comments ?? []).flatMap((comment) => (comment.attachments ?? [])
        .filter((attachment) => attachment.delivery_state === 'pending' || attachment.delivery_state === 'unknown')
        .map((attachment) => ({
          ...attachment,
          comment_id: comment.id,
          author: comment.author,
          ts: comment.ts,
          snippet: comment.content.slice(0, 500),
        })));
      return HttpResponse.json({ items: candidates.slice(offset, offset + limit), next_offset: offset + limit < candidates.length ? offset + limit : null });
    }),
    http.get('/api/workspaces', () => HttpResponse.json([ws])),
  );
}

/** 渲染 RightPanel；默认先打开 detail 视图（open:false 用于容器空态/收起断言） */
function renderDetail(opts: { open?: boolean } = {}): void {
  if (opts.open !== false) openDetail();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <RightPanel />
    </QueryClientProvider>,
  );
}

function openDetail(issueId = 'iss-1'): void {
  usePanelStore.setState({ view: 'detail', issueId, rightOpen: true });
}

beforeEach(() => {
  localStorage.clear();
  useAppStore.setState({ workspaceId: 'ws-1' });
  usePanelStore.setState({ view: null, issueId: null, rightOpen: false });
});

describe('DetailPanel 操作区四态（D4 吸底条）', () => {
  it('待规划未占用：派发入口已随 W2 移除；⋯ 菜单含复制 ID 与删除，无占用操作', async () => {
    mockDetailApi(makeIssue());
    renderDetail();
    expect(await screen.findByTestId('detail-action-bar')).toBeInTheDocument();
    expect(screen.queryByTestId('dispatch-btn')).not.toBeInTheDocument();
    // 会话进行中禁用按钮已按 D4 删除，占用状态由负责人 chip 表达
    expect(screen.queryByTestId('session-active-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('done-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('release-btn')).not.toBeInTheDocument();

    await userEvent.click(screen.getByTestId('actionbar-more'));
    expect(screen.getByTestId('actionbar-menu')).toBeInTheDocument();
    expect(screen.getByTestId('copy-id-btn')).toBeInTheDocument();
    expect(screen.getByTestId('delete-btn')).toBeInTheDocument();
    expect(screen.queryByTestId('release-btn')).not.toBeInTheDocument();
  });

  it('进行中占用：无改状态主按钮，只留「先释放再改」提示；释放按钮直接可见，无派发/删除', async () => {
    mockDetailApi(makeIssue({ status: '进行中', claimed_by: 'agent:codex', claimed_at: 5, session_id: 's-old' }));
    renderDetail();
    expect(await screen.findByTestId('status-readonly-hint')).toHaveTextContent('占用中：请先释放任务，再修改状态');
    expect(screen.getByTestId('detail-action-bar')).toBeInTheDocument();
    expect(screen.queryByTestId('done-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('session-active-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('dispatch-btn')).not.toBeInTheDocument();

    // DETAIL-FLOW：释放入口提为行内显著按钮，无需先开 ⋯ 菜单
    expect(screen.getByTestId('release-btn')).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('actionbar-more'));
    expect(screen.getByTestId('actionbar-menu')).toBeInTheDocument();
    expect(screen.queryByTestId('release-btn')).toBeInTheDocument();
    expect(screen.queryByTestId('delete-btn')).not.toBeInTheDocument();
  });

  it('待验收未占用：无只读提示（状态 chip 可改）、无释放入口；⋯ 含复制 ID/删除', async () => {
    mockDetailApi(makeIssue({ status: '待验收' }));
    renderDetail();
    expect(await screen.findByTestId('detail-action-bar')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('status-readonly-hint')).not.toBeInTheDocument());
    expect(screen.queryByTestId('accept-close-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('reopen-running-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('dispatch-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('release-btn')).not.toBeInTheDocument();

    await userEvent.click(screen.getByTestId('actionbar-more'));
    expect(screen.getByTestId('copy-id-btn')).toBeInTheDocument();
    expect(screen.getByTestId('delete-btn')).toBeInTheDocument();
  });

  it('已关闭未占用：无重新打开入口、无只读提示；⋯ 含删除', async () => {
    mockDetailApi(makeIssue({ status: '已关闭', updated_at: 3 }));
    const patches: Array<Record<string, unknown>> = [];
    server.use(
      http.patch('/api/issues/iss-1', async ({ request }) => {
        patches.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json(makeIssue({ status: '待规划', updated_at: 9 }));
      }),
    );
    renderDetail();
    expect(await screen.findByTestId('detail-action-bar')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('status-readonly-hint')).not.toBeInTheDocument());
    expect(screen.queryByTestId('reopen-btn')).not.toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 200));
    expect(patches).toHaveLength(0);

    await userEvent.click(screen.getByTestId('actionbar-more'));
    expect(screen.getByTestId('delete-btn')).toBeInTheDocument();
  });

  it('强制释放：行内释放按钮先展开二次确认，确认后 POST release 回到无占用态', async () => {
    mockDetailApi(makeIssue({ status: '进行中', claimed_by: 'agent:codex', claimed_at: 5, session_id: 's-old' }));
    let releaseCalled = false;
    server.use(
      http.post('/api/issues/iss-1/release', () => {
        releaseCalled = true;
        return HttpResponse.json(
          makeIssue({ status: '待规划', claimed_by: null, claimed_at: null, session_id: null, updated_at: 9 }),
        );
      }),
    );
    renderDetail();
    // DETAIL-FLOW：释放按钮直接可见，不再需要先展开 ⋯ 菜单
    await userEvent.click(await screen.findByTestId('release-btn'));
    // F-09：强制释放先展开行内二次确认，确认后才发请求
    expect(await screen.findByTestId('release-confirm-text')).toBeInTheDocument();
    expect(releaseCalled).toBe(false);
    await userEvent.click(screen.getByTestId('release-confirm'));
    await waitFor(() => expect(releaseCalled).toBe(true));
    // 释放后回到待规划：只读提示与释放入口都消失（派发入口已随 W2 移除，不再出现）
    await waitFor(() => expect(screen.queryByTestId('status-readonly-hint')).not.toBeInTheDocument());
    expect(screen.queryByTestId('release-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('dispatch-btn')).not.toBeInTheDocument();
  });

  it('详情内已无「标记待验收」入口，点击操作条不发 /done', async () => {
    mockDetailApi(makeIssue({ status: '进行中', claimed_by: 'agent:codex', claimed_at: 5, session_id: 's-old' }));
    let doneCalls = 0;
    server.use(
      http.post('/api/issues/iss-1/done', () => {
        doneCalls += 1;
        return HttpResponse.json(makeIssue({ status: '待验收', updated_at: 9 }));
      }),
    );
    renderDetail();
    expect(await screen.findByTestId('status-readonly-hint')).toBeInTheDocument();
    expect(screen.queryByTestId('done-btn')).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId('detail-action-bar'));
    await new Promise((r) => setTimeout(r, 200));
    expect(doneCalls).toBe(0);
  });

  it('⋯ 菜单 Esc 关闭并把焦点还给触发器', async () => {
    mockDetailApi(makeIssue());
    renderDetail();
    const more = await screen.findByTestId('actionbar-more');
    await userEvent.click(more);
    expect(more).toHaveAttribute('aria-expanded', 'true');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByTestId('actionbar-menu')).not.toBeInTheDocument();
    expect(screen.getByTestId('actionbar-more')).toHaveAttribute('aria-expanded', 'false');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('actionbar-more')));
  });

  it('窄屏收口契约：只读提示在可撑满的主槽内，⋯ 触发器始终保留', async () => {
    mockDetailApi(makeIssue({ status: '进行中', claimed_by: 'agent:codex', claimed_at: 5, session_id: 's-old' }));
    renderDetail();
    const hint = await screen.findByTestId('status-readonly-hint');
    // CSS（index.css .detail-action-bar .ab-primary-slot）负责 <920px 时 flex:1 占满；这里锁结构契约
    expect(hint.closest('.ab-primary-slot')).not.toBeNull();
    expect(screen.getByTestId('detail-action-bar').className).toContain('detail-action-bar');
    expect(screen.getByTestId('actionbar-more')).toBeInTheDocument();
  });
});

describe('DetailPanel 状态 chip（DETAIL-FLOW：未占用可就地改，占用中只读）', () => {
  it('待规划未占用：状态 chip 是可点按钮，点开菜单选「待验收」发 PATCH（带 CAS）并就地换 chip', async () => {
    const base = makeIssue({ status: '待规划', updated_at: 7 });
    mockDetailApi(base);
    const patches: Array<Record<string, unknown>> = [];
    server.use(
      http.patch('/api/issues/iss-1', async ({ request }) => {
        patches.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({ ...base, status: '待验收', updated_at: 9 });
      }),
    );
    renderDetail();

    const chip = await screen.findByTestId('status-chip');
    expect(chip.tagName).toBe('BUTTON');
    expect(chip).toHaveAttribute('data-status', '待规划');
    expect(chip).toHaveAttribute('data-readonly', 'false');
    expect(chip).toHaveAttribute('aria-haspopup', 'menu');
    expect(chip).toHaveAttribute('aria-expanded', 'false');

    await userEvent.click(chip);
    expect(screen.getByTestId('status-popover')).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('status-option-待验收'));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toEqual({ workspace_id: 'ws-1', expected_updated_at: 7, status: '待验收' });
    expect(await screen.findByTestId('status-chip')).toHaveAttribute('data-status', '待验收');
    expect(screen.queryByTestId('status-popover')).not.toBeInTheDocument();
  });

  it('「进行中」未占用：chip 可点开修改（不再只读），无 status-blocked-hint', async () => {
    const running = makeIssue({ status: '进行中', claimed_by: null, updated_at: 3 });
    mockDetailApi(running);
    const patches: Array<Record<string, unknown>> = [];
    server.use(
      http.patch('/api/issues/iss-1', async ({ request }) => {
        patches.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({ ...running, status: '待规划', updated_at: 4 });
      }),
    );
    renderDetail();

    const chip = await screen.findByTestId('status-chip');
    expect(chip).toHaveAttribute('data-status', '进行中');
    expect(chip.tagName).toBe('BUTTON');
    expect(screen.queryByTestId('status-blocked-hint')).not.toBeInTheDocument();

    await userEvent.click(chip);
    expect(screen.getByTestId('status-popover')).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('status-option-待规划'));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toEqual({ workspace_id: 'ws-1', expected_updated_at: 3, status: '待规划' });
  });

  it('已占用任务：chip 只读，title 提示占用原因（先释放再改）', async () => {
    mockDetailApi(makeIssue({ status: '待规划', claimed_by: 'agent:codex', claimed_at: 1 }));
    renderDetail();

    const chip = await screen.findByTestId('status-chip');
    expect(chip.tagName).toBe('SPAN');
    expect(chip).toHaveAttribute('title', expect.stringContaining('占用中'));
    expect(chip).toHaveAttribute('title', expect.stringContaining('先释放'));
  });

  it('占用中：不存在状态下拉/选项入口；未占用：存在', async () => {
    mockDetailApi(makeIssue({ status: '待规划', claimed_by: 'agent:codex', claimed_at: 1 }));
    renderDetail();

    await screen.findByTestId('status-chip');
    expect(screen.queryByTestId('status-popover')).not.toBeInTheDocument();
    expect(screen.queryByTestId('status-option-待验收')).not.toBeInTheDocument();
    expect(screen.queryByRole('menu', { name: '修改状态' })).not.toBeInTheDocument();
  });
});

describe('DETAIL-FLOW 详情释放入口与未占用改状态', () => {
  it('未占用「进行中」卡：释放入口直接可见（退回待规划），确认后 POST release 回待规划', async () => {
    mockDetailApi(makeIssue({ status: '进行中', claimed_by: null, updated_at: 3 }));
    let releaseCalled = false;
    server.use(
      http.post('/api/issues/iss-1/release', () => {
        releaseCalled = true;
        return HttpResponse.json(makeIssue({ status: '待规划', claimed_by: null, updated_at: 9 }));
      }),
    );
    renderDetail();
    // 不开 ⋯ 菜单，释放按钮直接可见
    const btn = await screen.findByTestId('release-btn');
    expect(btn).toHaveTextContent('退回待规划');
    await userEvent.click(btn);
    expect(await screen.findByTestId('release-confirm-text')).toHaveTextContent('退回待规划');
    expect(releaseCalled).toBe(false);
    await userEvent.click(screen.getByTestId('release-confirm'));
    await waitFor(() => expect(releaseCalled).toBe(true));
    // 回到待规划：释放入口消失（派发入口已随 W2 移除）
    await waitFor(() => expect(screen.queryByTestId('release-btn')).not.toBeInTheDocument());
    expect(screen.queryByTestId('dispatch-btn')).not.toBeInTheDocument();
  });

  it('未占用「待规划」卡：无释放入口', async () => {
    mockDetailApi(makeIssue({ status: '待规划', claimed_by: null }));
    renderDetail();
    expect(await screen.findByTestId('detail-action-bar')).toBeInTheDocument();
    expect(screen.queryByTestId('dispatch-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('release-btn')).not.toBeInTheDocument();
  });

  it('释放失败：detail-action-error 展示服务端错误', async () => {
    mockDetailApi(makeIssue({ status: '进行中', claimed_by: 'agent:codex', claimed_at: 5, session_id: 's-old' }));
    server.use(
      http.post('/api/issues/iss-1/release', () =>
        HttpResponse.json(
          { error: { code: 'CONFLICT', message: '占用已改变（并发完成/释放），未产生任何写入' } },
          { status: 409 },
        ),
      ),
    );
    renderDetail();
    await userEvent.click(await screen.findByTestId('release-btn'));
    await userEvent.click(await screen.findByTestId('release-confirm'));
    expect(await screen.findByTestId('detail-action-error')).toHaveTextContent('占用已改变（并发完成/释放），未产生任何写入');
  });

  it('未占用卡改状态失败：detail-action-error 展示且 chip 保持原状态', async () => {
    mockDetailApi(makeIssue({ status: '待规划', updated_at: 7 }));
    server.use(
      http.patch('/api/issues/iss-1', () =>
        HttpResponse.json(
          { error: { code: 'TASK_REVISION_CONFLICT', message: '任务已更新，请重新读取' } },
          { status: 409 },
        ),
      ),
    );
    renderDetail();
    await userEvent.click(await screen.findByTestId('status-chip'));
    await userEvent.click(screen.getByTestId('status-option-待验收'));
    expect(await screen.findByTestId('detail-action-error')).toHaveTextContent('任务已更新，请重新读取');
    expect(screen.getByTestId('status-chip')).toHaveAttribute('data-status', '待规划');
  });

  it('未占用卡改状态成功：列表与详情缓存立即换新（不依赖 WS / 不 invalidate 旧快照）', async () => {
    const base = makeIssue({ status: '进行中', claimed_by: null, updated_at: 3 });
    mockDetailApi(base);
    server.use(
      http.patch('/api/issues/iss-1', () =>
        HttpResponse.json({ ...base, status: '待验收', updated_at: 9 }),
      ),
    );
    usePanelStore.setState({ view: 'detail', issueId: 'iss-1', rightOpen: true });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 15_000 } } });
    qc.setQueryData(['issues', 'ws-1'], [base]);
    render(
      <QueryClientProvider client={qc}>
        <DetailPanel />
      </QueryClientProvider>,
    );
    await userEvent.click(await screen.findByTestId('status-chip'));
    await userEvent.click(screen.getByTestId('status-option-待验收'));
    await waitFor(() => {
      const list = qc.getQueryData<Issue[]>(['issues', 'ws-1']);
      expect(list?.[0]?.status).toBe('待验收');
    });
    expect((qc.getQueryData<Issue>(['issue', 'iss-1']) as Issue).status).toBe('待验收');
  });
});

describe('DETAIL-D2 meta 行（状态 / 优先级 / 截止 / 负责人）', () => {
  it('四个 chip 同排；宽屏强制单行、窄屏允许两行（状态+优先级 / 截止+负责人）', async () => {
    mockDetailApi(makeIssue());
    renderDetail();
    const row = (await screen.findByTestId('meta-row')) as HTMLElement;
    // ≥920px 强制单行；<920px 退化为两行分组（未决 2）
    expect(row.className).toContain('min-[920px]:flex-row');
    const chips = ['status-chip', 'priority-chip', 'due-chip', 'owner-chip'].map((id) => screen.getByTestId(id));
    // DETAIL-FLOW：未占用卡的状态 chip 也是可交互 popover 触发器；其余三枚保持不变
    for (const chip of chips) {
      expect(chip).toHaveAttribute('aria-haspopup');
      expect(chip).toHaveAttribute('aria-expanded', 'false');
    }
    // jsdom 无布局：四个 chip 的 rect.top 均为 0，等价于「同一横行」
    const tops = chips.map((chip) => Math.round(chip.getBoundingClientRect().top));
    expect(new Set(tops)).toEqual(new Set([0]));
  });

  it('截止 chip：popover 内日期/时间/清除；应用后 chip 只显示结果', { timeout: 15000 }, async () => {
    mockDetailApi(makeIssue());
    const patches: Array<Record<string, unknown>> = [];
    server.use(
      http.patch('/api/issues/iss-1', async ({ request }) => {
        patches.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json(makeIssue({ due_date: '2026-11-10', due_time: '14:30' }));
      }),
    );
    renderDetail();
    await userEvent.click(await screen.findByTestId('due-chip'));
    // 第一轮原型的 FAIL 修复点：日期选择器必须真实可见（#dueDateInput）
    const dateInput = screen.getByTestId('detail-due-date');
    expect(dateInput).toBeVisible();
    expect(dateInput).toHaveAttribute('id', 'dueDateInput');
    expect(screen.getByTestId('detail-due-time')).toBeDisabled();

    fireEvent.change(dateInput, { target: { value: '2026-11-10' } });
    fireEvent.change(screen.getByTestId('detail-due-time'), { target: { value: '14:30' } });
    await userEvent.click(screen.getByTestId('due-apply'));
    await waitFor(() => expect(patches).toHaveLength(1), { timeout: 3000 });
    expect(patches[0]).toEqual({ due_date: '2026-11-10', due_time: '14:30' });
    expect(screen.getByTestId('due-chip')).toHaveTextContent('11-10 14:30');
    expect(screen.queryByTestId('detail-due-date')).not.toBeInTheDocument();
  });

  it('截止 chip：清除同时清空日期与时间（PATCH 两个 null）', { timeout: 15000 }, async () => {
    mockDetailApi(makeIssue({ due_date: '2026-11-10', due_time: '14:30' }));
    const patches: Array<Record<string, unknown>> = [];
    server.use(
      http.patch('/api/issues/iss-1', async ({ request }) => {
        patches.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json(makeIssue({ due_date: null, due_time: null }));
      }),
    );
    renderDetail();
    expect(await screen.findByTestId('due-chip')).toHaveTextContent('11-10 14:30');
    await userEvent.click(screen.getByTestId('due-chip'));
    await userEvent.click(screen.getByTestId('detail-due-clear'));
    await waitFor(() => expect(patches).toHaveLength(1), { timeout: 3000 });
    expect(patches[0]).toEqual({ due_date: null, due_time: null });
    expect(screen.getByTestId('due-chip')).toHaveTextContent('未设置');
  });

  it('截止 chip：逾期显示「已逾期 N 天」角标', { timeout: 15000 }, async () => {
    const daysAgo = (days: number): string => {
      const d = new Date(Date.now() - days * 86400000);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };
    mockDetailApi(makeIssue({ due_date: daysAgo(2), due_time: null }));
    renderDetail();
    expect(await screen.findByTestId('due-chip')).toHaveTextContent('已逾期');
    expect(screen.getByTestId('detail-due-overdue')).toHaveTextContent(/已逾期 \d+ 天/);
  });

  it('同一时刻只开一个 popover；Esc 关闭并把焦点还给触发 chip', { timeout: 15000 }, async () => {
    mockDetailApi(makeIssue());
    renderDetail();
    const priority = await screen.findByTestId('priority-chip');
    const due = screen.getByTestId('due-chip');
    await userEvent.click(priority);
    expect(screen.getByTestId('priority-popover')).toBeInTheDocument();
    expect(priority).toHaveAttribute('aria-expanded', 'true');

    await userEvent.click(due);
    expect(screen.queryByTestId('priority-popover')).not.toBeInTheDocument();
    expect(screen.getByTestId('due-popover')).toBeInTheDocument();
    expect(due).toHaveAttribute('aria-expanded', 'true');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('due-popover')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(due);
  });

  it('负责人 chip：有占用显示名称 + 已占用时长；租约剩余进 title 与浮层（034427fa 投影）', { timeout: 15000 }, async () => {
    mockDetailApi(makeIssue({
      claimed_by: 'agent:codex',
      claimed_at: Date.now() - 12 * 60 * 1000,
      claim_lease_until: Date.now() + 48 * 60 * 60 * 1000,
      last_heartbeat_at: Date.now() - 3 * 60 * 1000,
    }));
    renderDetail();
    const chip = await screen.findByTestId('owner-chip');
    expect(chip).toHaveTextContent('codex');
    expect(chip).toHaveTextContent('12 分钟');
    expect(chip).toHaveAttribute('aria-haspopup', 'dialog');
    // 租约剩余进 tooltip（title）：逐渲染 claim_lease_until - Date.now() 求差（DEC-UNDO 口径）；48h 租约 → 1 天 23 小时
    expect(chip.getAttribute('title')).toContain('已占用 12 分钟，租约剩余 1 天 23 小时');
    await userEvent.click(chip);
    expect(screen.getByTestId('owner-popover-duration')).toHaveTextContent('已占用 12 分钟');
    expect(screen.getByTestId('owner-popover-lease')).toHaveTextContent(/租约剩余 1 天 23 小时/);
  });

  it('负责人 chip：占用中但无租约语义（claim_lease_until 缺失/存量占用）→ 不显示剩余行，不臆造数值', { timeout: 15000 }, async () => {
    mockDetailApi(makeIssue({ claimed_by: 'agent:codex', claimed_at: Date.now() - 12 * 60 * 1000 }));
    renderDetail();
    const chip = await screen.findByTestId('owner-chip');
    expect(chip).toHaveTextContent('12 分钟');
    expect(chip).toHaveAttribute('title', '已占用 12 分钟');
    await userEvent.click(chip);
    expect(await screen.findByTestId('owner-popover-duration')).toHaveTextContent('已占用 12 分钟');
    expect(screen.queryByTestId('owner-popover-lease')).not.toBeInTheDocument();
    expect(screen.getByTestId('owner-popover')).toHaveTextContent('无租约语义（存量占用），剩余时间不可用');
  });

  it('负责人 chip：未占用显示「未领取」并说明可直接派发', { timeout: 15000 }, async () => {
    mockDetailApi(makeIssue());
    renderDetail();
    const chip = await screen.findByTestId('owner-chip');
    expect(chip).toHaveTextContent('未领取');
    expect(chip).toHaveAttribute('title', '未领取');
    await userEvent.click(chip);
    expect(await screen.findByTestId('owner-popover')).toHaveTextContent('当前无占用者');
  });
});

describe('DetailPanel 滚动区留白（RIGHT-PANEL-HEADER-01）', () => {
  it('滚动容器右侧留白 16px（> 经典滚动条 15px），标题作为首个区块不被滚动条压', async () => {
    mockDetailApi(makeIssue());
    renderDetail();
    const panel = await screen.findByTestId('detail-panel');
    const scroller = panel.querySelector('.overflow-y-auto') as HTMLElement | null;
    expect(scroller).not.toBeNull();
    expect(scroller!.className).toContain('pr-4');
    expect(scroller!.className).not.toContain('p-3');
    expect(scroller!.className).toContain('py-3');
    expect(scroller!.className).toContain('pl-3');
  });
});

describe('DetailPanel 标题就地编辑（D1）', () => {
  async function openTitleEditor(): Promise<HTMLInputElement> {
    await userEvent.click(await screen.findByTestId('title-edit-btn'));
    return (await screen.findByTestId('title-input')) as HTMLInputElement;
  }

  it('阅读态标题始终单行，编辑态仍锁阅读态高度不跳变', async () => {
    mockDetailApi(makeIssue());
    renderDetail();
    const display = await screen.findByTestId('title-display');
    expect(display.className).toContain('whitespace-nowrap');
    expect(display.className).toContain('overflow-hidden');
    expect(display.className).not.toContain('line-clamp-2');
    expect(display.className).not.toContain('max-[919.98px]:line-clamp-3');
    // 进入编辑：输入框容器沿用阅读态量出的高度（jsdom 高度为 0 → 不锁，仅断言输入框存在）
    await userEvent.click(screen.getByTestId('title-edit-btn'));
    expect(await screen.findByTestId('title-input')).toBeInTheDocument();
    expect(screen.queryByTestId('title-display')).not.toBeInTheDocument();
  });

  describe('自动往返滚动', () => {
    afterEach(() => vi.restoreAllMocks());

    function captureFrames(): FrameRequestCallback[] {
      const frames: FrameRequestCallback[] = [];
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
        frames.push(callback);
        return frames.length;
      });
      vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
      return frames;
    }

    function stepFrame(frames: FrameRequestCallback[], time: number): void {
      const callback = frames.shift();
      expect(callback).toBeDefined();
      callback!(time);
    }

    function renderTitle(): HTMLElement {
      render(<TitleInlineEditor title="这是一个用于验证自动往返滚动的超长任务标题" onSave={async () => {}} />);
      const display = screen.getByTestId('title-display');
      Object.defineProperty(display, 'clientWidth', { configurable: true, value: 200 });
      Object.defineProperty(display, 'scrollWidth', { configurable: true, value: 210 });
      return display;
    }

    it('未悬停时自动向右，到末尾反向，到行首再向右', () => {
      const frames = captureFrames();
      const display = renderTitle();

      stepFrame(frames, 0);
      stepFrame(frames, 100);
      expect(display.scrollLeft).toBeCloseTo(3.2);
      stepFrame(frames, 200);
      expect(display.scrollLeft).toBeCloseTo(6.4);
      stepFrame(frames, 300);
      expect(display.scrollLeft).toBeCloseTo(9.6);
      stepFrame(frames, 400);
      expect(display.scrollLeft).toBeCloseTo(7.2);
      stepFrame(frames, 500);
      expect(display.scrollLeft).toBeCloseTo(4);
      stepFrame(frames, 600);
      expect(display.scrollLeft).toBeCloseTo(0.8);
      stepFrame(frames, 700);
      expect(display.scrollLeft).toBeCloseTo(2.4);
    });

    it('悬停归零后同速向右，移出保留当前位置继续', () => {
      const frames = captureFrames();
      const display = renderTitle();

      stepFrame(frames, 0);
      stepFrame(frames, 100);
      expect(display.scrollLeft).toBeCloseTo(3.2);
      stepFrame(frames, 200);
      expect(display.scrollLeft).toBeCloseTo(6.4);

      fireEvent.mouseEnter(display);
      expect(display.scrollLeft).toBe(0);
      stepFrame(frames, 300);
      stepFrame(frames, 400);
      expect(display.scrollLeft).toBeCloseTo(3.2);

      fireEvent.mouseLeave(display);
      expect(display.scrollLeft).toBeCloseTo(3.2);
      stepFrame(frames, 500);
      expect(display.scrollLeft).toBeCloseTo(6.4);
    });

    it('标题未溢出时保持行首', () => {
      const frames = captureFrames();
      const display = renderTitle();
      Object.defineProperty(display, 'scrollWidth', { configurable: true, value: 200 });

      stepFrame(frames, 0);
      stepFrame(frames, 100);
      expect(display.scrollLeft).toBe(0);
    });

    it('减少动态时不启动自动滚动', () => {
      vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
        matches: query.includes('prefers-reduced-motion'),
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }));
      const frames = captureFrames();
      const display = renderTitle();

      fireEvent.mouseEnter(display);
      expect(frames).toHaveLength(0);
      expect(display.scrollLeft).toBe(0);
    });

    it('编辑态停止滚动，退出编辑后从行首重新开始', async () => {
      const frames = captureFrames();
      const display = renderTitle();
      stepFrame(frames, 0);
      stepFrame(frames, 100);
      expect(display.scrollLeft).toBeCloseTo(3.2);

      await userEvent.click(screen.getByTestId('title-edit-btn'));
      frames.length = 0;
      await userEvent.click(screen.getByTestId('title-cancel'));
      const restored = screen.getByTestId('title-display');
      Object.defineProperty(restored, 'clientWidth', { configurable: true, value: 200 });
      Object.defineProperty(restored, 'scrollWidth', { configurable: true, value: 210 });
      expect(frames).toHaveLength(1);
      expect(restored.scrollLeft).toBe(0);
      stepFrame(frames, 200);
      stepFrame(frames, 300);
      expect(restored.scrollLeft).toBeCloseTo(3.2);
    });
  });

  it('点 ✎ 进入编辑：原文本让位、只显示输入框，预填原文且光标在末尾；取消后恢复，连续 3 次成立', async () => {
    mockDetailApi(makeIssue());
    renderDetail();

    for (let round = 0; round < 3; round += 1) {
      const input = await openTitleEditor();
      expect(screen.queryByTestId('title-display')).not.toBeInTheDocument();
      expect(input).toHaveValue('测试任务');
      expect(document.activeElement).toBe(input);
      expect(input.selectionStart).toBe('测试任务'.length);
      expect(input.selectionEnd).toBe('测试任务'.length);

      await userEvent.click(screen.getByTestId('title-cancel'));
      expect(screen.queryByTestId('title-input')).not.toBeInTheDocument();
      expect(await screen.findByTestId('title-display')).toHaveTextContent('测试任务');
      expect(screen.getByTestId('title-edit-btn')).toHaveFocus();
    }
  });

  it('Enter 提交：PATCH 带 workspace_id + expected_updated_at，成功后退出编辑并展示新标题', async () => {
    const base = makeIssue({ updated_at: 7 });
    mockDetailApi(base);
    let current = base;
    const patches: Array<Record<string, unknown>> = [];
    server.use(
      http.get('/api/issues/iss-1', () => HttpResponse.json(current)),
      http.patch('/api/issues/iss-1', async ({ request }) => {
        patches.push((await request.json()) as Record<string, unknown>);
        current = { ...base, title: '测试任务-新', updated_at: 8 };
        return HttpResponse.json(current);
      }),
    );
    renderDetail();

    const input = await openTitleEditor();
    await userEvent.type(input, '-新{Enter}');
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toEqual({ title: '测试任务-新', workspace_id: 'ws-1', expected_updated_at: 7 });
    expect(await screen.findByTestId('title-display')).toHaveTextContent('测试任务-新');
    expect(screen.queryByTestId('title-input')).not.toBeInTheDocument();
  });

  it('Esc 取消：标题不变且不提交；有改动时下次进入恢复草稿并提示一次', async () => {
    mockDetailApi(makeIssue());
    let patchCount = 0;
    server.use(
      http.patch('/api/issues/iss-1', () => {
        patchCount += 1;
        return HttpResponse.json(makeIssue());
      }),
    );
    renderDetail();

    let input = await openTitleEditor();
    await userEvent.clear(input);
    await userEvent.type(input, '临时标题');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByTestId('title-input')).not.toBeInTheDocument();
    expect(screen.getByTestId('title-display')).toHaveTextContent('测试任务');
    expect(patchCount).toBe(0);

    input = await openTitleEditor();
    expect(input).toHaveValue('临时标题');
    expect(screen.getByTestId('title-draft-hint')).toHaveTextContent('已恢复上次未保存的草稿');

    // 改回原文再 Esc：视为无改动，不再保留草稿
    await userEvent.clear(input);
    await userEvent.type(input, '测试任务');
    await userEvent.keyboard('{Escape}');
    input = await openTitleEditor();
    expect(input).toHaveValue('测试任务');
    expect(screen.queryByTestId('title-draft-hint')).not.toBeInTheDocument();
    expect(patchCount).toBe(0);
  });

  it('点击编辑区外部：保持编辑态，不自动提交也不自动取消', async () => {
    mockDetailApi(makeIssue());
    let patchCount = 0;
    server.use(
      http.patch('/api/issues/iss-1', () => {
        patchCount += 1;
        return HttpResponse.json(makeIssue());
      }),
    );
    renderDetail();

    const input = await openTitleEditor();
    await userEvent.type(input, 'X');
    fireEvent.click(screen.getByTestId('desc-preview'));

    expect(screen.getByTestId('title-input')).toBeInTheDocument();
    expect(input).toHaveValue('测试任务X');
    expect(patchCount).toBe(0);
  });

  it('空值 Enter：行内红字且不提交，输入保留', async () => {
    mockDetailApi(makeIssue());
    let patchCount = 0;
    server.use(
      http.patch('/api/issues/iss-1', () => {
        patchCount += 1;
        return HttpResponse.json(makeIssue());
      }),
    );
    renderDetail();

    const input = await openTitleEditor();
    await userEvent.clear(input);
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByTestId('title-error')).toHaveTextContent('标题不能为空，请填写后再保存。');
    expect(patchCount).toBe(0);
    expect(screen.getByTestId('title-input')).toBeInTheDocument();
  });

  it('长度边界：恰好 200 通过并提交（计数 200/200）', async () => {
    const base = makeIssue({ updated_at: 7 });
    mockDetailApi(base);
    const patches: Array<Record<string, unknown>> = [];
    server.use(
      http.patch('/api/issues/iss-1', async ({ request }) => {
        patches.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({ ...base, title: 'a'.repeat(200), updated_at: 8 });
      }),
    );
    renderDetail();

    const input = await openTitleEditor();
    fireEvent.change(input, { target: { value: 'a'.repeat(161) } });
    expect(screen.getByTestId('title-counter')).toHaveTextContent('161 / 200');
    fireEvent.change(input, { target: { value: 'a'.repeat(200) } });
    expect(screen.getByTestId('title-counter')).toHaveTextContent('200 / 200');

    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toMatchObject({ title: 'a'.repeat(200) });
    expect(await screen.findByTestId('title-display')).toHaveTextContent('a'.repeat(200));
  });

  it('长度边界 +1：201 被拒、红字可读且输入保留、不发 PATCH', async () => {
    mockDetailApi(makeIssue());
    let patchCount = 0;
    server.use(
      http.patch('/api/issues/iss-1', () => {
        patchCount += 1;
        return HttpResponse.json(makeIssue());
      }),
    );
    renderDetail();

    const input = await openTitleEditor();
    fireEvent.change(input, { target: { value: 'a'.repeat(201) } });
    expect(screen.getByTestId('title-counter')).toHaveTextContent('201 / 200');
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByTestId('title-error')).toHaveTextContent(
      '标题最多 200 字，当前 201 字（已保留你的输入）。',
    );
    expect(input).toHaveValue('a'.repeat(201));
    expect(patchCount).toBe(0);
  });

  it('保存失败：可读错误 + 输入不丢 + 仍在编辑态', async () => {
    mockDetailApi(makeIssue());
    server.use(
      http.patch('/api/issues/iss-1', () =>
        HttpResponse.json({ error: { code: 'INTERNAL', message: '服务暂时不可用' } }, { status: 500 }),
      ),
    );
    renderDetail();

    const input = await openTitleEditor();
    await userEvent.type(input, 'X{Enter}');
    const alert = await screen.findByTestId('title-error');
    expect(alert).toHaveTextContent('保存失败');
    expect(alert).toHaveTextContent('服务暂时不可用');
    expect(screen.getByTestId('title-input')).toHaveValue('测试任务X');
  });

  it('409 冲突：保留输入并可「仍然保存」（强制提交不带 CAS）', async () => {
    const base = makeIssue({ updated_at: 7 });
    mockDetailApi(base);
    const patches: Array<Record<string, unknown>> = [];
    server.use(
      http.patch('/api/issues/iss-1', async ({ request }) => {
        patches.push((await request.json()) as Record<string, unknown>);
        if (patches.length === 1) {
          return HttpResponse.json(
            { error: { code: 'TASK_REVISION_CONFLICT', message: '任务已更新，请重新读取' } },
            { status: 409 },
          );
        }
        return HttpResponse.json({ ...base, title: '测试任务X', updated_at: 9 });
      }),
    );
    renderDetail();

    const input = await openTitleEditor();
    await userEvent.type(input, 'X{Enter}');
    expect(await screen.findByTestId('title-error')).toHaveTextContent('保存冲突');
    expect(screen.getByTestId('title-input')).toHaveValue('测试任务X');

    await userEvent.click(screen.getByTestId('title-force-save'));
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1]).toEqual({ title: '测试任务X' });
    expect(await screen.findByTestId('title-display')).toHaveTextContent('测试任务X');
  });

  it('输入法组词中的 Enter 不提交（isComposing）', async () => {
    mockDetailApi(makeIssue());
    let patchCount = 0;
    server.use(
      http.patch('/api/issues/iss-1', () => {
        patchCount += 1;
        return HttpResponse.json(makeIssue());
      }),
    );
    renderDetail();

    const input = await openTitleEditor();
    fireEvent.change(input, { target: { value: '测试任务组词' } });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });

    expect(screen.getByTestId('title-input')).toBeInTheDocument();
    expect(patchCount).toBe(0);
  });

  it('进入编辑时锁住阅读态高度（标题行不跳变）', async () => {
    mockDetailApi(makeIssue());
    renderDetail();
    await screen.findByTestId('title-display');
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const height = this.dataset.testid === 'title-display' ? 42.59 : 0;
      return { x: 0, y: 0, width: 0, height, top: 0, right: 0, bottom: height, left: 0, toJSON: () => ({}) } as DOMRect;
    });
    try {
      await userEvent.click(screen.getByTestId('title-edit-btn'));
      const wrap = await screen.findByTestId('title-edit-wrap');
      expect(wrap).toHaveStyle({ height: '42.59px' });
    } finally {
      rectSpy.mockRestore();
    }
  });
});

describe('DetailPanel 字段防抖 PATCH', () => {
  it('标签 chips 编辑 → PATCH labels 数组；优先级 chip popover → PATCH priority', async () => {
    mockDetailApi(makeIssue());
    const patches: Array<Record<string, unknown>> = [];
    server.use(
      http.patch('/api/issues/iss-1', async ({ request }) => {
        patches.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json(makeIssue({ updated_at: Date.now() }));
      }),
    );
    renderDetail();
    // F-07：chips 编辑器 —— 输入后回车成 chip（不再靠逗号分隔整串解析）
    await userEvent.type(await screen.findByTestId('labels-input'), '性能{Enter}');
    await waitFor(() => expect(patches).toHaveLength(1), { timeout: 2000 });
    expect(patches[0]).toEqual({ labels: ['前端', '性能'] });

    // D2：优先级 select 改成 chip + popover
    const chip = screen.getByTestId('priority-chip');
    expect(chip).toHaveAttribute('data-priority', '中');
    await userEvent.click(chip);
    await userEvent.click(screen.getByTestId('priority-option-高'));
    await waitFor(() => expect(patches).toHaveLength(2), { timeout: 2000 });
    expect(patches[1]).toEqual({ priority: '高' });
    expect(screen.getByTestId('priority-chip')).toHaveAttribute('data-priority', '高');
  });
});

describe('CR2-6 卸载 flush：防抖窗口内关面板不丢改动', () => {
  it('改描述后 200ms 内卸载 → 立即 PATCH，重新打开内容已保存', async () => {
    let stored = makeIssue();
    const patches: Array<Record<string, unknown>> = [];
    mockDetailApi(makeIssue());
    server.use(
      http.get('/api/issues/iss-1', () => HttpResponse.json(stored)),
      http.patch('/api/issues/iss-1', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        patches.push(body);
        stored = { ...stored, ...body, updated_at: Date.now() } as Issue;
        return HttpResponse.json(stored);
      }),
    );
    openDetail();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={qc}>
        <DetailPanel />
      </QueryClientProvider>,
    );
    await userEvent.click(await screen.findByTestId('desc-toggle'));
    const input = screen.getByTestId('desc-input');
    await userEvent.clear(input);
    await userEvent.type(input, '卸载前的描述');
    // 仍在 500ms 防抖窗口内，尚未发出任何 PATCH
    expect(patches).toHaveLength(0);

    view.unmount();
    await waitFor(() => expect(patches).toHaveLength(1), { timeout: 2000 });
    expect(patches[0]).toEqual({ description: '卸载前的描述' });

    // 重新打开（全新 cache，强制走 GET）：改动已在服务端
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <DetailPanel />
      </QueryClientProvider>,
    );
    expect(await screen.findByTestId('desc-preview')).toHaveTextContent('卸载前的描述');
  });
});

describe('AUDIT-DETAIL 增补', () => {
  it('待验收卡：受理关闭与退回进行中已移除，不写状态也不预填验收草稿', async () => {
    mockDetailApi(makeIssue({ status: '待验收', updated_at: 3 }));
    const patches: Array<Record<string, unknown>> = [];
    server.use(
      http.patch('/api/issues/iss-1', async ({ request }) => {
        patches.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json(makeIssue({ status: '已关闭', updated_at: 9 }));
      }),
    );
    renderDetail();
    await waitFor(() => expect(screen.queryByTestId('status-readonly-hint')).not.toBeInTheDocument());
    expect(screen.queryByTestId('accept-close-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('reopen-running-btn')).not.toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 200));
    expect(patches).toHaveLength(0);
    // 不再有「通过验收并关闭」的自动预填草稿
    expect(localStorage.getItem('agentboard.comment-draft:iss-1') ?? '').not.toContain('验收通过');
    expect(await screen.findByTestId('comment-input')).toHaveValue('');
  });

  it('标签 chips：chip 逐枚删除 → PATCH labels 数组', async () => {
    mockDetailApi(makeIssue());
    const patches: Array<Record<string, unknown>> = [];
    server.use(
      http.patch('/api/issues/iss-1', async ({ request }) => {
        patches.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json(makeIssue({ updated_at: Date.now() }));
      }),
    );
    renderDetail();
    expect(await screen.findByTestId('label-chip-前端')).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('label-chip-remove-前端'));
    expect(screen.queryByTestId('label-chip-前端')).not.toBeInTheDocument();
    await waitFor(() => expect(patches).toHaveLength(1), { timeout: 2000 });
    expect(patches[0]).toEqual({ labels: [] });
  });

  it('评论草稿落 localStorage；输入框内首按 Esc 只失焦不关面板', async () => {
    mockDetailApi(makeIssue());
    renderDetail();
    const input = await screen.findByTestId('comment-input');
    await userEvent.type(input, '半截草稿');
    expect(localStorage.getItem('agentboard.comment-draft:iss-1')).toBe('半截草稿');

    input.focus();
    await userEvent.keyboard('{Escape}');
    expect(document.activeElement).not.toBe(input);
    // 面板仍在（DetailPanel 未被关闭）
    expect(screen.getByTestId('detail-panel')).toBeInTheDocument();
  });
});

describe('DetailPanel 评论区', () => {
  it('未占用：提示"仅留言"，发送后 woke=false 显示未唤醒', async () => {
    const comments: IssueComment[] = [];
    mockDetailApi(makeIssue());
    let postBody: unknown = null;
    server.use(
      http.get('/api/issues/iss-1/comments', () => HttpResponse.json(comments)),
      http.post('/api/issues/iss-1/comments', async ({ request }) => {
        postBody = await request.json();
        const comment: IssueComment = {
          id: 'c-new',
          issue_id: 'iss-1',
          author: 'user',
          content: '**加粗**留言',
          ts: 2,
        };
        comments.push(comment);
        return HttpResponse.json({ comment, woke: false });
      }),
    );
    renderDetail();
    expect(await screen.findByTestId('comment-hint')).toHaveTextContent('仅留言');
    await userEvent.type(screen.getByTestId('comment-input'), '**加粗**留言');
    await userEvent.click(screen.getByTestId('comment-send'));
    await waitFor(() => expect(postBody).toEqual({ content: '**加粗**留言' }));
    expect(await screen.findByTestId('comment-woke-result')).toHaveTextContent('未唤醒');
    // markdown 渲染 + 新评论上屏
    expect(screen.getByText('加粗').closest('strong')).not.toBeNull();
    expect(await screen.findByTestId('comment-c-new')).toBeInTheDocument();
  });

  it('评论区时间正序：最早在最上，同 ts 保持服务端次序（COMMENT-ORDER）', async () => {
    const comments: IssueComment[] = [
      { id: 'c3', issue_id: 'iss-1', author: 'user', content: '第三条', ts: 200 },
      { id: 'c1', issue_id: 'iss-1', author: 'user', content: '第一条', ts: 100 },
      { id: 'c4', issue_id: 'iss-1', author: 'user', content: '第四条', ts: 400 },
      { id: 'c2', issue_id: 'iss-1', author: 'user', content: '第二条', ts: 200 },
    ];
    mockDetailApi(makeIssue());
    server.use(http.get('/api/issues/iss-1/comments', () => HttpResponse.json(comments)));
    renderDetail();

    await screen.findByTestId('comment-c4');
    // D3：默认只显示最新 2 条，先「查看全部」再断言全量正序
    expect(screen.getByTestId('comments-collapsed-hint')).toHaveTextContent('仅显示最新 2 条');
    await userEvent.click(screen.getByTestId('comments-toggle'));
    const ids = [...document.querySelectorAll('[data-testid^="comment-c"]')]
      .map((node) => node.getAttribute('data-testid'))
      .filter((id) => id !== 'comment-count');
    // 正序：c1(100) → c3(200，服务端在前) → c2(200) → c4(400)
    expect(ids).toEqual(['comment-c1', 'comment-c3', 'comment-c2', 'comment-c4']);
  });

  it('正序下新发评论出现在最后一行（不置顶）', async () => {
    const comments: IssueComment[] = [
      { id: 'c-old', issue_id: 'iss-1', author: 'user', content: '旧评论', ts: 100 },
    ];
    mockDetailApi(makeIssue());
    server.use(
      http.get('/api/issues/iss-1/comments', () => HttpResponse.json(comments)),
      http.post('/api/issues/iss-1/comments', async () => {
        const comment: IssueComment = { id: 'c-最新', issue_id: 'iss-1', author: 'user', content: '新评论', ts: 900 };
        comments.push(comment);
        return HttpResponse.json({ comment, woke: false });
      }),
    );
    renderDetail();
    await screen.findByTestId('comment-c-old');
    await userEvent.type(screen.getByTestId('comment-input'), '新评论');
    await userEvent.click(screen.getByTestId('comment-send'));

    await screen.findByTestId('comment-c-最新');
    await waitFor(() => {
      const ids = [...document.querySelectorAll('[data-testid^="comment-c"]')]
        .map((node) => node.getAttribute('data-testid'))
        .filter((id) => id !== 'comment-count');
      expect(ids.at(-1)).toBe('comment-c-最新');
    });
  });

  it('占用中：提示"将唤醒 <cli>"，woke=true 显示已唤醒', async () => {
    const comments: IssueComment[] = [];
    mockDetailApi(makeIssue({ status: '进行中', claimed_by: 'agent:codex', claimed_at: 5, session_id: 's-old' }));
    server.use(
      http.get('/api/issues/iss-1/comments', () => HttpResponse.json(comments)),
      http.post('/api/issues/iss-1/comments', () =>
        HttpResponse.json({
          comment: { id: 'c-2', issue_id: 'iss-1', author: 'user', content: '补充指令', ts: 3 },
          woke: true,
        }),
      ),
    );
    renderDetail();
    expect(await screen.findByTestId('comment-hint')).toHaveTextContent('将唤醒 codex');
    await userEvent.type(screen.getByTestId('comment-input'), '补充指令');
    await userEvent.click(screen.getByTestId('comment-send'));
    expect(await screen.findByTestId('comment-woke-result')).toHaveTextContent('已唤醒 codex');
  });

  it('kb 自助领取占用（session_id=null）：提示"留言待 agent 下次读取"，woke=false 显示未唤醒', async () => {
    const comments: IssueComment[] = [];
    mockDetailApi(makeIssue({ status: '进行中', claimed_by: 'agent:codex', claimed_at: 5, session_id: null }));
    server.use(
      http.get('/api/issues/iss-1/comments', () => HttpResponse.json(comments)),
      http.post('/api/issues/iss-1/comments', () =>
        HttpResponse.json({
          comment: { id: 'c-3', issue_id: 'iss-1', author: 'user', content: '异步留言', ts: 4 },
          woke: false,
        }),
      ),
    );
    renderDetail();
    expect(await screen.findByTestId('comment-hint')).toHaveTextContent('留言待 agent 下次读取');
    await userEvent.type(screen.getByTestId('comment-input'), '异步留言');
    await userEvent.click(screen.getByTestId('comment-send'));
    expect(await screen.findByTestId('comment-woke-result')).toHaveTextContent('未唤醒');
  });
});

describe('DETAIL-CREATED 创建时间展示', () => {
  it('详情首屏以只读文本展示创建时间（YYYY-MM-DD HH:MM），不提供可交互控件', { timeout: 15000 }, async () => {
    mockDetailApi(makeIssue({ created_at: 1793890268623 }));
    renderDetail();

    const created = await screen.findByTestId('detail-created-at');
    expect(created).toHaveTextContent(/^创建于 \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    expect(created.getAttribute('title')).not.toBe('');
    // 只读展示：不是按钮，也不进入 PATCH
    expect(created.tagName).toBe('P');
  });
});

describe('DETAIL-D3 信息沉降（描述 clamp / 评论 2 条 / 折叠区 / 操作沉底）', () => {
  it('长描述默认展开全文；点「收起」后 3 行 clamp，再点恢复全文', { timeout: 15000 }, async () => {
    const longDescription = Array.from({ length: 8 }, (_, i) => `第 ${i + 1} 行描述内容`).join('\n');
    mockDetailApi(makeIssue({ description: longDescription }));
    renderDetail();

    const preview = await screen.findByTestId('desc-preview');
    expect(preview.className).not.toContain('line-clamp-3');
    const toggle = screen.getByTestId('desc-expand');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(toggle).toHaveTextContent('收起');

    await userEvent.click(toggle);
    expect(screen.getByTestId('desc-expand')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('desc-expand')).toHaveTextContent('展开全文');
    expect(screen.getByTestId('desc-preview').className).toContain('line-clamp-3');

    await userEvent.click(screen.getByTestId('desc-expand'));
    expect(screen.getByTestId('desc-preview').className).not.toContain('line-clamp-3');
  });

  it('短描述默认展开且不渲染「收起 / 展开全文」入口（无内容可展开）', { timeout: 15000 }, async () => {
    mockDetailApi(makeIssue({ description: '一句话描述' }));
    renderDetail();

    expect((await screen.findByTestId('desc-preview')).className).not.toContain('line-clamp-3');
    // 短描述无内容可收起，也不该出现无意义的切换按钮
    expect(screen.queryByTestId('desc-expand')).toBeNull();
  });

  it('评论默认只显示最新 2 条；查看全部后正序全量，收起恢复 2 条', { timeout: 15000 }, async () => {
    const comments: IssueComment[] = [
      { id: 'c1', issue_id: 'iss-1', author: 'user', content: '第一条', ts: 100 },
      { id: 'c2', issue_id: 'iss-1', author: 'user', content: '第二条', ts: 200 },
      { id: 'c3', issue_id: 'iss-1', author: 'user', content: '第三条', ts: 300 },
      { id: 'c4', issue_id: 'iss-1', author: 'user', content: '第四条', ts: 400 },
    ];
    mockDetailApi(makeIssue());
    server.use(http.get('/api/issues/iss-1/comments', () => HttpResponse.json(comments)));
    renderDetail();

    await screen.findByTestId('comment-c4');
    expect(screen.getByTestId('comments-collapsed-hint')).toHaveTextContent('仅显示最新 2 条');
    expect(screen.queryByTestId('comment-c1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('comment-c2')).not.toBeInTheDocument();
    expect(screen.getByTestId('comment-c3')).toBeInTheDocument();
    expect(screen.getByTestId('comment-c4')).toBeInTheDocument();
    expect(screen.getByTestId('comments-toggle')).toHaveTextContent('查看全部 4 条');

    await userEvent.click(screen.getByTestId('comments-toggle'));
    expect(screen.getByTestId('comments-toggle')).toHaveTextContent('收起评论');
    expect(screen.getByTestId('comment-c1')).toBeInTheDocument();
    expect(screen.getByTestId('comment-c2')).toBeInTheDocument();

    await userEvent.click(screen.getByTestId('comments-toggle'));
    expect(screen.queryByTestId('comment-c1')).not.toBeInTheDocument();
  });

  it('会话/附件/原始 JSON/审计证据四个折叠区默认收起；展开原始 JSON 可见 issue 快照', { timeout: 15000 }, async () => {
    mockDetailApi(makeIssue());
    renderDetail();

    for (const id of ['fold-attachments', 'fold-raw-json', 'fold-audit']) {
      expect(await screen.findByTestId(id)).toBeInTheDocument();
      expect(screen.getByTestId(`${id}-toggle`)).toHaveAttribute('aria-expanded', 'false');
    }
    // 首屏顺序：依赖摘要 → 评论 → 折叠区；操作条吸底（D4：在滚动区之后，不随内容滚走）
    const deps = screen.getByTestId('detail-dependencies');
    const comments = screen.getByTestId('detail-comments');
    const raw = screen.getByTestId('fold-raw-json');
    expect(deps.compareDocumentPosition(comments) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(comments.compareDocumentPosition(raw) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(raw.compareDocumentPosition(screen.getByTestId('detail-action-bar')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const toggle = screen.getByTestId('fold-raw-json-toggle');
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('fold-raw-json-pre')).toHaveTextContent('"id": "iss-1"');
  });
});

describe('DetailPanel 删除二次确认', () => {
  it('点删除出现确认，取消可返回；确认后 DELETE 并收起面板', async () => {
    mockDetailApi(makeIssue());
    let deleted = false;
    server.use(http.delete('/api/issues/iss-1', () => {
      deleted = true;
      return new HttpResponse(null, { status: 204 });
    }));
    renderDetail();
    await userEvent.click(await screen.findByTestId('actionbar-more'));
    await userEvent.click(screen.getByTestId('delete-btn'));
    expect(screen.getByTestId('delete-confirm-text')).toBeInTheDocument();
    // 360cd3ea：菜单内确认区必须纵向堆叠，横排 + flex-wrap 会把说明与两个按钮挤成错位换行
    const box = screen.getByTestId('delete-confirm-box');
    expect(box.className).toContain('flex-col');
    expect(box.className).not.toContain('flex-wrap');
    await userEvent.click(screen.getByTestId('delete-cancel'));
    expect(screen.queryByTestId('delete-confirm-text')).not.toBeInTheDocument();

    // 取消后菜单保持展开（原型口径），无需再点 ⋯
    await userEvent.click(screen.getByTestId('delete-btn'));
    await userEvent.click(screen.getByTestId('delete-confirm'));
    await waitFor(() => expect(deleted).toBe(true));
    await waitFor(() => expect(usePanelStore.getState().rightOpen).toBe(false));
  });

  it('有直接子任务时明确阻止删除并说明先处理子任务', async () => {
    const parent = makeIssue();
    mockDetailApi(parent);
    let deleteCalls = 0;
    server.use(
      http.get('/api/issues', () => HttpResponse.json([
        parent,
        makeIssue({ id: 'child', title: '子任务', parent_issue_id: parent.id }),
      ])),
      http.delete('/api/issues/iss-1', () => {
        deleteCalls += 1;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderDetail();
    await userEvent.click(await screen.findByTestId('actionbar-more'));
    await userEvent.click(screen.getByTestId('delete-btn'));
    expect(await screen.findByTestId('delete-confirm-text')).toHaveTextContent('该任务有 1 个直接子任务');
    expect(screen.getByTestId('delete-confirm-text')).toHaveTextContent('先移动或删除子任务');
    expect(screen.getByTestId('delete-confirm')).toBeDisabled();
    expect(deleteCalls).toBe(0);
  });
});

describe('RightPanel 容器', () => {
  it('view=null 不渲染；收起后窄条可展开恢复', async () => {
    mockDetailApi(makeIssue());
    renderDetail({ open: false });
    expect(screen.queryByTestId('right-panel')).not.toBeInTheDocument();

    openDetail();
    expect(await screen.findByTestId('right-panel')).toBeInTheDocument();
    expect(await screen.findByTestId('detail-panel')).toBeInTheDocument();

    // PANEL-ENTRY2：关闭是整块卸载（没有收起态窄条），重开由入口触发（openDetail）
    await userEvent.click(screen.getByTestId('right-panel-close'));
    // PANEL-MOTION-2：关闭先走出场相位（仍挂载），动画结束后才卸载
    await waitFor(() => expect(screen.queryByTestId('right-panel')).toBeNull());
    expect(screen.queryByTestId('right-panel-collapsed')).toBeNull();
    expect(screen.queryByTestId('right-panel-rail')).toBeNull();
    openDetail();
    expect(await screen.findByTestId('right-panel')).toBeInTheDocument();
    expect(await screen.findByTestId('detail-panel')).toBeInTheDocument();
  });

  it('D1 回归排除：连续 3 次打开任务详情，详情容器每次都在 DOM 且可见（无列信息时 detailAnchor 回落 drawer）', async () => {
    mockDetailApi(makeIssue());
    renderDetail({ open: false });

    for (let round = 0; round < 3; round += 1) {
      openDetail();
      const panel = await screen.findByTestId('right-panel');
      // 进入相位结束后（内联 opacity=1）才算「真实可见」，不能只看数据层
      await waitFor(() => expect(panel).toHaveAttribute('data-panel-state', 'open'));
      expect(panel).not.toHaveAttribute('aria-hidden');
      expect(screen.getByTestId('right-panel-content')).not.toHaveAttribute('inert');
      // 面板没有被某个条件提前 return/null：详情容器、字段区与标题都在 DOM 且可见
      expect(await screen.findByTestId('detail-panel-view')).toBeVisible();
      expect(await screen.findByTestId('detail-panel')).toBeVisible();
      expect(await screen.findByTestId('title-display')).toBeVisible();
      // jsdom 无列信息：detailAnchor 仍被调用并回落 drawer（不是锚定成 0 高面板）
      expect(panel).toHaveAttribute('data-anchored', 'false');
      expect(panel).toHaveAttribute('data-anchor-side', 'fixed');

      await userEvent.click(screen.getByTestId('right-panel-close'));
      await waitFor(() => expect(screen.queryByTestId('right-panel')).toBeNull());
    }
  });

  it('聊天已随 W2 移除：clearView 后面板不渲染，也不存在任何 chat 视图', async () => {
    renderDetail({ open: false });
    act(() => usePanelStore.getState().clearView());
    expect(usePanelStore.getState().view).toBeNull();
    expect(screen.queryByTestId('chat-panel-view')).toBeNull();
    expect(screen.queryByTestId('detail-panel-view')).toBeNull();
    expect(screen.queryByTestId('right-panel')).toBeNull();
  });

  it('拖拽左缘调整宽度并写 localStorage（钳制 320–720）', async () => {
    mockDetailApi(makeIssue());
    renderDetail();
    openDetail();
    await screen.findByTestId('right-panel');

    const handle = screen.getByTestId('right-resize-handle');
    fireEvent.pointerDown(handle, { clientX: 500 });
    fireEvent.pointerMove(window, { clientX: 400 }); // +100
    fireEvent.pointerUp(window, { clientX: 400 });
    await waitFor(() => expect(localStorage.getItem('agentboard.right-panel-width')).toBe('520'));

    fireEvent.pointerDown(handle, { clientX: 1000 });
    fireEvent.pointerMove(window, { clientX: 0 }); // +1000 → 钳制 720
    fireEvent.pointerUp(window, { clientX: 0 });
    await waitFor(() => expect(localStorage.getItem('agentboard.right-panel-width')).toBe('720'));
  });
});

describe('DETAIL-LAYOUT 顶栏标题块（标题 + ✎ 与关闭按钮同行 / 描述默认全文 / 占用提示第二行）', () => {
  it('标题与 ✎ 落在表头槽位内，标题单行横滚且 title 给全文，关闭按钮仍在同一行最右', async () => {
    const longTitle = '这是一个非常非常长的任务标题，用来验证顶栏单行横滚不会把关闭按钮挤出面板之外';
    mockDetailApi(makeIssue({ title: longTitle }));
    renderDetail();

    const slot = await screen.findByTestId('detail-title-slot');
    const title = await screen.findByTestId('title-display');
    expect(slot).toContainElement(title);
    expect(slot).toContainElement(screen.getByTestId('title-edit-btn'));
    expect(title).toHaveTextContent(longTitle);
    expect(title).toHaveAttribute('title', longTitle);
    expect(title.className).toContain('whitespace-nowrap');
    expect(title.className).toContain('overflow-hidden');
    expect(title.className).not.toContain('line-clamp-2');
    expect(title.className).not.toContain('max-[919.98px]:line-clamp-3');

    const header = slot.closest('header');
    expect(header).not.toBeNull();
    expect(header).toContainElement(screen.getByTestId('right-panel-close'));
  });

  it('编辑态在顶栏槽位里原地展开输入框，面板名称由标题承担', async () => {
    mockDetailApi(makeIssue({ title: '测试任务' }));
    renderDetail();

    await userEvent.click(await screen.findByTestId('title-edit-btn'));
    const input = await screen.findByTestId('title-input');
    expect(screen.getByTestId('detail-title-slot')).toContainElement(input);
    // 工具条投影到表头下方独立一行，表头保持 h-10 不增高
    expect(screen.getByTestId('detail-edit-slot')).toContainElement(screen.getByTestId('title-edit-bar'));
    expect(document.getElementById('right-panel-shell')).toHaveAttribute('aria-labelledby', 'detail-title');
  });

  it('「进行中」维护提示是标题块第二行，meta 行不再重复', async () => {
    // DETAIL-FLOW：未占用进行中卡已可就地改状态，不再渲染维护提示；占用中仍保留
    mockDetailApi(makeIssue({ status: '进行中', claimed_by: 'agent:codex', claimed_at: 5 }));
    renderDetail();

    const block = await screen.findByTestId('detail-title-block');
    const hint = await screen.findByTestId('status-blocked-hint');
    expect(block).toContainElement(hint);
    expect(hint).toHaveTextContent('占用中');
    expect(screen.getAllByTestId('status-blocked-hint')).toHaveLength(1);
    expect(screen.getByTestId('meta-row')).not.toContainElement(hint);
  });

  it('「进行中」未占用卡：无维护提示（状态 chip 可就地修改）', async () => {
    mockDetailApi(makeIssue({ status: '进行中', claimed_by: null }));
    renderDetail();

    await screen.findByTestId('detail-title-block');
    expect(screen.queryByTestId('status-blocked-hint')).not.toBeInTheDocument();
  });
});

