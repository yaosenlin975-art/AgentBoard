/**
 * 卡 5b7e70e9 组件测试：live run 卡穿插、reply 让位、thinking 预览先脱敏再截断、
 * 侧栏 LIST_ROWS 规则、Runs dialog 打开才发全史请求（network 断言）。
 */
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import type { Issue, IssueComment, TaskEvent } from '@agentboard/shared';
import type { AgentRunRow } from '../api/runs';
import { CommentThread } from '../components/detail/CommentThread';
import { RunsSidebar } from '../components/detail/RunsSidebar';
import { server } from './server';

function makeIssue(overrides: Partial<Issue> = {}): Issue {
  return {
    id: 'iss-1',
    workspace_id: 'ws-1',
    title: '测试任务',
    description: '任务描述内容',
    priority: '中',
    labels: [],
    status: '进行中',
    sort_order: 0,
    parent_issue_id: null,
    claimed_by: 'agent:webdev',
    claimed_at: 1,
    session_id: 'sess-1',
    comment_count: 0,
    created_at: 1,
    updated_at: 1,
    ...overrides,
  };
}

function makeComment(overrides: Partial<IssueComment> = {}): IssueComment {
  return {
    id: 'c1',
    issue_id: 'iss-1',
    author: 'user',
    content: '请修这个 bug',
    ts: 1000,
    ...overrides,
  };
}

function makeRun(overrides: Partial<AgentRunRow> = {}): AgentRunRow {
  return {
    id: 'run-1',
    issue_id: 'iss-1',
    session_id: 'sess-1',
    cli: 'webdev',
    model: 'group/easy-coding',
    prompt: '',
    cwd: null,
    status: 'running',
    attempt: 1,
    max_attempts: 1,
    failure_reason: null,
    error: null,
    result: null,
    lease_expires_at: null,
    last_heartbeat_at: null,
    trigger_comment_id: 'c1',
    coalesced_comment_ids: null,
    supplement_capability: null,
    created_at: 1100,
    dispatched_at: 1100,
    started_at: 1150,
    completed_at: null,
    ...overrides,
  };
}

/** 渲染 CommentThread（runs 走缓存种子）；返回 queryClient 以便后续断言 */
function renderThread(
  issue: Issue,
  comments: IssueComment[],
  runs: AgentRunRow[] = [],
  opts: { events?: TaskEvent[] } = {},
): QueryClient {
  server.use(
    http.get('/api/issues/iss-1/comments', () => HttpResponse.json(comments)),
    http.get('/api/issues/iss-1/supplements', () => HttpResponse.json({ supplements: [] })),
    http.get('/api/clis', () => HttpResponse.json([])),
    http.get('/api/issues/iss-1/runs/:runId/events', () =>
      HttpResponse.json({ events: (opts.events ?? []).map((event, seq) => ({ seq: seq + 1, type: event.type, payload: event })) }),
    ),
  );
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(['runs', issue.id], runs);
  render(
    <QueryClientProvider client={qc}>
      <CommentThread issue={issue} />
    </QueryClientProvider>,
  );
  return qc;
}

describe('P2-10 评论时间线 × run 穿插', () => {
  it('live run 卡出现在触发评论之下（DOM 顺序：c1 → run 卡 → c2）', async () => {
    const c1 = makeComment({ id: 'c1', ts: 1000 });
    const c2 = makeComment({ id: 'c2', ts: 3000, content: '继续' });
    const run = makeRun({ trigger_comment_id: 'c1', created_at: 1100 });
    renderThread(makeIssue(), [c1, c2], [run]);
    await waitFor(() => expect(screen.getByTestId('comment-c1')).toBeInTheDocument());
    const list = screen.getByTestId('comment-c1').parentElement!;
    const ids = Array.from(list.children).map((node) =>
      node.getAttribute('data-testid') ?? node.querySelector('[data-testid^="run-card-"]')?.getAttribute('data-testid') ?? 'unknown');
    expect(ids).toEqual(['comment-c1', 'run-card-run-1', 'comment-c2']);
    expect(screen.getByTestId('run-status-run-1')).toHaveTextContent('执行中');
  });

  it('reply 发布后 run 卡收起（让位）：不渲染 run-card，归入活动块', async () => {
    const c1 = makeComment({ id: 'c1', ts: 1000 });
    const reply = makeComment({ id: 'c2', author: 'agent:webdev', ts: 2500, content: '已修，见上' });
    const run = makeRun({ trigger_comment_id: 'c1', created_at: 1100 });
    renderThread(makeIssue(), [c1, reply], [run]);
    await waitFor(() => expect(screen.getByTestId('comment-c2')).toBeInTheDocument());
    expect(screen.queryByTestId('run-card-run-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('activity-group')).toBeInTheDocument();
    expect(screen.getByTestId('activity-row-run-1')).toBeInTheDocument();
  });

  it('thinking 预览先 redactSecrets 再截断：凭据不出现在预览里', async () => {
    const c1 = makeComment({ id: 'c1', ts: 1000 });
    const run = makeRun({ trigger_comment_id: 'c1', created_at: 1100 });
    const filler = '分析中。'.repeat(24); // 96 字符：截断点落在凭据段上，先截断会劈开并泄漏半截密钥
    const thinking = `${filler} aws_secret_access_key = ${'a'.repeat(40)} 尾部信息`;
    const events: TaskEvent[] = [
      {
        type: 'task:message',
        workspace_id: 'ws-1',
        issue_id: 'iss-1',
        run_id: 'run-1',
        session_id: 'sess-1',
        seq: 1,
        created_at: 1200,
        message: { type: 'thinking', delta: thinking },
      },
    ];
    renderThread(makeIssue(), [c1], [run], { events });
    await waitFor(() => expect(screen.getByTestId('run-thinking-run-1')).toBeInTheDocument());
    const preview = screen.getByTestId('run-thinking-run-1').textContent ?? '';
    expect(preview).not.toContain('a'.repeat(40));
    expect(preview).not.toContain('aws_secret');
    expect(preview).toContain('[REDACTED AWS SECRET]');
    expect(preview.endsWith('…')).toBe(true);
    expect(preview.length).toBeLessThanOrEqual(121);
  });
});

describe('P2-10 执行日志侧栏（LIST_ROWS=3）与 Runs dialog', () => {
  it('活跃 run 永不被截断；≥2 排队折叠一行', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const runs = [
      makeRun({ id: 'run-active', status: 'running', created_at: 5000 }),
      makeRun({ id: 'run-q1', status: 'queued', created_at: 4900 }),
      makeRun({ id: 'run-q2', status: 'queued', created_at: 4800 }),
      makeRun({ id: 'run-h1', status: 'completed', created_at: 4000, completed_at: 4500 }),
      makeRun({ id: 'run-h2', status: 'completed', created_at: 3000, completed_at: 3500 }),
      makeRun({ id: 'run-h3', status: 'failed', created_at: 2000, completed_at: 2500 }),
    ];
    qc.setQueryData(['runs', 'iss-1'], runs);
    render(
      <QueryClientProvider client={qc}>
        <RunsSidebar issueId="iss-1" />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId('runs-sidebar-row-run-active')).toBeInTheDocument();
    expect(screen.getByTestId('runs-sidebar-queued-collapsed')).toHaveTextContent('2 个排队任务已折叠');
    expect(screen.queryByTestId('runs-sidebar-row-run-q1')).not.toBeInTheDocument();
    expect(screen.getByTestId('runs-sidebar-row-run-h1')).toBeInTheDocument();
    expect(screen.queryByTestId('runs-sidebar-row-run-h3')).not.toBeInTheDocument();
  });

  it('Runs dialog 打开才发全史请求（network 断言：打开前 0 次，打开后 ≥1 次）', async () => {
    const user = userEvent.setup();
    let runsFetches = 0;
    server.use(
      http.get('/api/issues/iss-1/runs', () => {
        runsFetches++;
        return HttpResponse.json({ runs: [makeRun({ status: 'completed', completed_at: 1500 })] });
      }),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <RunsSidebar issueId="iss-1" />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId('runs-sidebar-empty')).toBeInTheDocument();
    expect(runsFetches).toBe(0);

    await user.click(screen.getByTestId('runs-open'));
    await waitFor(() => expect(screen.getByTestId('runs-dialog')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('runs-dialog-row-run-1')).toBeInTheDocument());
    expect(runsFetches).toBe(1);
    expect(screen.queryByTestId('runs-sidebar-empty')).not.toBeInTheDocument();

    // 关闭后再打开：缓存已在，dialog 打开才再发请求（refetch on mount），关闭期间不 fetch
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByTestId('runs-dialog')).not.toBeInTheDocument());
    const afterClose = runsFetches;
    await user.click(screen.getByTestId('runs-open'));
    await waitFor(() => expect(screen.getByTestId('runs-dialog-row-run-1')).toBeInTheDocument());
    expect(runsFetches).toBeGreaterThan(afterClose);
  });
});
