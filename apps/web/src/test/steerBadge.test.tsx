/**
 * P1-7（卡 77a8bc15）：SteerBadge 验收。
 * 1) pending 回执 → 渲染「等待下一轮运行」；
 * 2) delivered 回执 → 渲染「已加入 X 的运行」；
 * 3) failed 回执 → 显示失败原因 + 重投按钮，点击后调 retry 端点并刷新列表。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import type { Issue, RunSupplementReceipt } from '@agentboard/shared';
import { CommentThread } from '../components/detail/CommentThread';
import { server } from './server';

const issue: Issue = {
  id: 'iss-1', workspace_id: 'ws-1', title: 'Task', description: '', priority: '中', labels: [],
  status: '待规划', sort_order: 0, parent_issue_id: null, claimed_by: null, claimed_at: null,
  session_id: null, comment_count: 0, created_at: 1, updated_at: 1,
};

function renderThread() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={queryClient}><CommentThread issue={issue} /></QueryClientProvider>);
}

let receipts: RunSupplementReceipt[] = [];
let retried: string | null = null;

function receipt(over: Partial<RunSupplementReceipt> = {}): RunSupplementReceipt {
  return {
    id: 'sup-1', comment_id: 'c-1', task_id: 'r-1', agent: 'codebuddy',
    status: 'pending', failure_reason: null, delivered_at: null, ...over,
  };
}

beforeEach(() => {
  receipts = [];
  retried = null;
  server.use(
    http.get('/api/issues/iss-1/comments', () => HttpResponse.json([
      { id: 'c-1', issue_id: 'iss-1', author: 'user', content: '追评内容', ts: 1 },
    ])),
    http.get('/api/issues/iss-1/supplements', () => HttpResponse.json({ supplements: receipts })),
    http.post('/api/issues/iss-1/supplements/:id/retry', ({ params }) => {
      retried = params.id as string;
      return HttpResponse.json(receipt({ id: params.id as string, status: 'delivering' }));
    }),
  );
});

describe('SteerBadge（卡 77a8bc15）', () => {
  it('验收1：pending 回执 → 渲染等待下一轮运行', async () => {
    receipts = [receipt({ status: 'pending' })];
    renderThread();
    expect(await screen.findByTestId('steer-badge-c-1')).toHaveTextContent('等待下一轮运行');
  });

  it('验收2：delivered 回执 → 渲染已加入 X 的运行', async () => {
    receipts = [receipt({ status: 'delivered', delivered_at: 123 })];
    renderThread();
    expect(await screen.findByTestId('steer-badge-c-1')).toHaveTextContent('已加入 codebuddy 的运行');
  });

  it('验收3：failed 回执 → 显示失败原因 + 重投按钮，点击调 retry 端点', async () => {
    const user = userEvent.setup();
    receipts = [receipt({ status: 'failed', failure_reason: '通道拒绝' })];
    renderThread();
    expect(await screen.findByTestId('steer-failure-c-1')).toHaveTextContent('通道拒绝');
    await user.click(screen.getByTestId('steer-retry-c-1'));
    await waitFor(() => expect(retried).toBe('sup-1'));
  });
});
