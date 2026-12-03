/**
 * 卡 7e72fcd0 组件测试：评论时间线虚拟化。
 * ① 1000 行 fixture 首帧渲染有界（≤ seed + Virtuoso 窗口，远小于全量）；
 * ② 深链 #comment-<id> 定位到目标评论且不回跳（overscan 阶梯 + 展开折叠）。
 */
import { describe, expect, it, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import { createRef } from 'react';
import type { Issue, IssueComment } from '@agentboard/shared';
import { CommentThread } from '../components/detail/CommentThread';
import { LANDING_OVERSCAN_STEPS } from '../lib/commentScroll';
import { server } from './server';

function makeIssue(): Issue {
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
  };
}

function makeComments(count: number): IssueComment[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `c${index}`,
    issue_id: 'iss-1',
    author: index % 2 === 0 ? 'user' : 'agent:webdev',
    content: `评论内容 ${index}`,
    ts: 1000 + index,
  }));
}

/** 挂带滚动容器（ref 已接）的 CommentThread，走真实 Virtuoso 路径 */
function renderThread(comments: IssueComment[], opts: { hash?: string } = {}): void {
  server.use(
    http.get('/api/issues/iss-1/comments', () => HttpResponse.json(comments)),
    http.get('/api/issues/iss-1/supplements', () => HttpResponse.json({ supplements: [] })),
    http.get('/api/clis', () => HttpResponse.json([])),
  );
  if (opts.hash !== undefined) window.location.hash = opts.hash;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const scrollRef = createRef<HTMLDivElement>();
  render(
    <QueryClientProvider client={qc}>
      <div ref={scrollRef} style={{ height: 600, overflowY: 'auto' }}>
        <CommentThread issue={makeIssue()} scrollParentRef={scrollRef} />
      </div>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  window.location.hash = '';
});

describe('P3-15 评论时间线虚拟化', () => {
  it('1000 条评论展开后 DOM 有界：远小于全量 1000 行', async () => {
    renderThread(makeComments(1000));
    // 折叠态默认只有最新 2 条；点「查看全部」展开成 1000 行时间线
    await screen.findByTestId('comments-toggle');
    fireEvent.click(screen.getByTestId('comments-toggle'));
    await screen.findByTestId('comment-c0');
    await waitFor(() => {
      const rows = document.querySelectorAll('[data-testid^="comment-c"]');
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.length).toBeLessThan(100); // 有界，而非 1000 全量
    });
  });

  it('深链 #comment-<id> 滚动定位：目标评论进入渲染窗口（overscan 阶梯防跳动）', async () => {
    renderThread(makeComments(1000), { hash: '#comment-c500' });
    // 深链目标必须可见：折叠态渲染不到 c500，展开 + scrollToIndex 后应出现在 DOM
    await waitFor(
      () => {
        expect(screen.getByTestId('comment-c500')).toBeInTheDocument();
      },
      { timeout: 3000 },
    );
    // 阶梯常量（附录 B）：[0,200,400]，hold 由 useLandingOverscan 单测覆盖
    expect(LANDING_OVERSCAN_STEPS).toEqual([0, 200, 400]);
    // 定位完成后目标行保持在窗口内（无回跳）
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByTestId('comment-c500')).toBeInTheDocument();
  });

  it('无深链时保持折叠默认态（最新 2 条提示仍在）', async () => {
    renderThread(makeComments(1000));
    await screen.findByTestId('comments-toggle');
    expect(screen.getByTestId('comments-collapsed-hint')).toBeInTheDocument();
  });
});
