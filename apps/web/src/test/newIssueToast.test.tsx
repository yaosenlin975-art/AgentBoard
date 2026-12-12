/**
 * 卡 f85793f0：手动新建任务成功后弹 toast「“标题”任务创建完成」。
 * 走既有 msw 范式（POST /api/issues 200），断言 toast 文案；失败路径（500）保持既有错误 UI、不弹 toast。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import { NewIssueDialog } from '../components/topbar/NewIssueDialog';
import { ToastProvider } from '../lib/toast';
import { server } from './server';

function issueResponse(title: string) {
  return {
    id: 'iss-new',
    workspace_id: 'ws-1',
    title,
    description: '',
    priority: '中',
    labels: [],
    status: '待规划',
    sort_order: 0,
    parent_issue_id: null,
    claimed_by: null,
    claimed_at: null,
    session_id: null,
    comment_count: 1,
    created_at: 1,
    updated_at: 1,
  };
}

let issueCalls: number;

function mockIssue(status: number) {
  issueCalls = 0;
  server.use(
    http.post('/api/issues', async ({ request }) => {
      issueCalls += 1;
      const body = (await request.json()) as { title: string };
      if (status !== 200) {
        return HttpResponse.json({ error: { code: 'INTERNAL', message: '创建失败（模拟）' } }, { status });
      }
      return HttpResponse.json(issueResponse(body.title));
    }),
  );
}

function renderDialog() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <NewIssueDialog open workspaceId="ws-1" onClose={vi.fn()} />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal(
    'URL',
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:preview'), revokeObjectURL: vi.fn() }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('手动新建任务成功 toast', () => {
  it('创建成功：弹「“标题”任务创建完成」，随后关窗', async () => {
    mockIssue(200);
    const onClose = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <ToastProvider>
          <NewIssueDialog open workspaceId="ws-1" onClose={onClose} />
        </ToastProvider>
      </QueryClientProvider>,
    );

    await userEvent.type(screen.getByTestId('new-issue-title'), '示例任务');
    await userEvent.click(screen.getByTestId('new-issue-submit'));

    await waitFor(() => expect(screen.getByTestId('toast-message')).toHaveTextContent('「示例任务」任务创建完成'));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(screen.getByTestId('toast')).toHaveAttribute('role', 'status');
  });

  it('标题超 24 字符：toast 文案截断到 24 字符', async () => {
    mockIssue(200);
    renderDialog();
    const longTitle = '一二三四五六七八九十甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳'; // 26 字符（超 24 触发截断）
    await userEvent.type(screen.getByTestId('new-issue-title'), longTitle);
    await userEvent.click(screen.getByTestId('new-issue-submit'));
    await waitFor(() => expect(screen.getByTestId('toast-message')).toBeInTheDocument());
    expect(screen.getByTestId('toast-message')).toHaveTextContent(`「${longTitle.slice(0, 24)}…」任务创建完成`);
  });

  it('创建失败（500）：保持既有错误 UI，不弹成功 toast', async () => {
    mockIssue(500);
    renderDialog();
    await userEvent.type(screen.getByTestId('new-issue-title'), '会失败的任务');
    await userEvent.click(screen.getByTestId('new-issue-submit'));
    await waitFor(() => expect(screen.getByTestId('new-issue-error')).toBeInTheDocument());
    await waitFor(() => expect(issueCalls).toBe(1));
    expect(screen.queryByTestId('toast')).not.toBeInTheDocument();
    expect(screen.queryByText(/任务创建完成/)).not.toBeInTheDocument();
  });
});
