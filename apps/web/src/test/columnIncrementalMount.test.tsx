/**
 * PERF（看板大工作区）：列内按滚动位置增量挂载的回归测试。
 *
 * 关键点：首屏只挂一小段（不把 1335 张卡一次性挂进 DOM），但列计数、顺序、data-* 不变；
 * 哨兵进入视口后按批追加；可见集合变化（搜索清空）时回到首屏预算，单卡更新不抖回。
 * 去掉 Column 的增量挂载后，第一条断言（24 张）必然失败。
 */
import { act, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Issue } from '@agentboard/shared';
import { describe, expect, it, vi } from 'vitest';

interface ObserverRecord {
  callback: IntersectionObserverCallback;
  options?: IntersectionObserverInit;
}

const observers: ObserverRecord[] = [];
class MockIntersectionObserver implements IntersectionObserver {
  readonly root = null;
  readonly rootMargin = '';
  readonly thresholds: readonly number[] = [];
  constructor(readonly callback: IntersectionObserverCallback, readonly options?: IntersectionObserverInit) {
    observers.push(this);
  }
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}
// 必须在导入 Column 之前 stub：模块顶层按能力检测决定是否走增量路径。
vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);
const { Column } = await import('../components/board/Column');

function makeIssues(count: number, prefix = ''): Issue[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `${prefix}${index}`,
    workspace_id: 'ws-1',
    title: `任务 ${prefix}${index}`,
    description: '',
    priority: '中',
    labels: [],
    status: '待规划',
    sort_order: index,
    parent_issue_id: null,
    claimed_by: null,
    claimed_at: null,
    session_id: null,
    comment_count: 0,
    created_at: 1,
    updated_at: 1,
  }));
}

function renderColumn(issues: Issue[]) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Column status="待规划" issues={issues} onCreateChild={() => {}} />
    </QueryClientProvider>,
  );
}

function cards(): NodeListOf<HTMLElement> {
  return document.querySelectorAll<HTMLElement>('[data-testid^="issue-card-"]');
}

function lastObserver(): ObserverRecord {
  const record = observers[observers.length - 1];
  if (record === undefined) throw new Error('IntersectionObserver not created');
  return record;
}

function fireIntersection(record: ObserverRecord): void {
  act(() => {
    record.callback([{ isIntersecting: true } as IntersectionObserverEntry], record as unknown as IntersectionObserver);
  });
}

describe('看板列增量挂载', () => {
  it('首屏只挂 24 张；列计数、顺序与 data-testid 保持完整', () => {
    observers.length = 0;
    renderColumn(makeIssues(200));
    expect(cards()).toHaveLength(24);
    expect(cards()[0]).toHaveTextContent('任务 0');
    expect(cards()[23]).toHaveTextContent('任务 23');
    expect(screen.getByTestId('count-待规划')).toHaveTextContent('200');
    expect(screen.getByTestId('column-load-more-待规划')).toBeInTheDocument();
  });

  it('哨兵进入视口后按批追加，已挂载卡片不卸载', () => {
    observers.length = 0;
    renderColumn(makeIssues(200));
    const first = cards()[0]?.getAttribute('data-testid');
    fireIntersection(lastObserver());
    expect(cards()).toHaveLength(72);
    expect(cards()[0]?.getAttribute('data-testid')).toBe(first);
    expect(cards()[71]).toHaveTextContent('任务 71');
  });

  it('可见集合变化重置到首屏预算；同一集合的单卡更新不重置', () => {
    observers.length = 0;
    const original = makeIssues(200);
    const { rerender } = renderColumn(original);
    fireIntersection(lastObserver());
    expect(cards()).toHaveLength(72);

    // 同一批 id、标题变化（WS 单卡更新）：不能把用户已滚到的卡片撤掉。
    rerender(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <Column status="待规划" issues={original.map((issue, i) => i === 0 ? { ...issue, title: '改过的标题' } : issue)} onCreateChild={() => {}} />
      </QueryClientProvider>,
    );
    expect(cards()).toHaveLength(72);
    expect(cards()[0]).toHaveTextContent('改过的标题');

    // 搜索清空：新 id 集 → 回到首屏预算（2s 长任务不再出现）。
    rerender(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <Column status="待规划" issues={makeIssues(400, 'new-')} onCreateChild={() => {}} />
      </QueryClientProvider>,
    );
    expect(cards()).toHaveLength(24);
    expect(cards()[0]).toHaveTextContent('任务 new-0');
  });
});
