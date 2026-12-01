/**
 * C2：TruncatedTooltip —— 文本实际截断（scrollWidth > clientWidth）时才出 tooltip。
 * jsdom 不算布局，用 Object.defineProperty 伪造 scrollWidth/clientWidth。
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { IssueCard } from '../components/board/IssueCard';
import { SideBar } from '../components/shell/SideBar';
import { TruncatedTooltip, isTruncated } from '../components/ui/TruncatedTooltip';
import { useAppStore } from '../state/appStore';
import type { Issue, Workspace } from '@agentboard/shared';

/** 伪造元素的 scrollWidth/clientWidth（getter 伪造，restore 由测试收尾处理或直接整树重渲） */
function mockWidths(el: Element, scrollWidth: number, clientWidth: number): void {
  Object.defineProperty(el, 'scrollWidth', { configurable: true, value: scrollWidth });
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: clientWidth });
}

function makeIssue(title: string): Issue {
  return {
    id: 'c2',
    title,
    description: 'd',
    status: '待规划',
    priority: '中',
    labels: [],
    comment_count: 0,
    claimed_by: null,
    claimed_at: null,
    session_id: null,
    sort_order: 0,
    created_at: 1,
    updated_at: 1,
    workspace_id: 'ws-1',
    parent_issue_id: null,
  } as Issue;
}

const ws: Workspace = { id: 'ws-1', name: '特别特别特别长的任务看板工作区名称', path: 'D:\\x' } as Workspace;

/** SideBar 依赖 react-query（useDecisionLayerCounts），套 Provider 渲染 */
function renderSideBar(props: { workspace: Workspace | null }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <SideBar workspace={props.workspace} />
    </QueryClientProvider>,
  );
}

describe('TruncatedTooltip 单元', () => {
  it('isTruncated 口径：scrollWidth > clientWidth 才算截断', () => {
    const el = document.createElement('span');
    mockWidths(el, 100, 100);
    expect(isTruncated(el)).toBe(false);
    mockWidths(el, 101, 100);
    expect(isTruncated(el)).toBe(true);
  });

  it('未截断：hover 不出现 title；截断：hover 出现 title=完整原文，移开后消失', () => {
    const { container } = render(<TruncatedTooltip>短文本</TruncatedTooltip>);
    const el = container.firstElementChild as HTMLElement;
    mockWidths(el, 30, 100); // 未溢出
    fireEvent.mouseEnter(el);
    expect(el.getAttribute('title')).toBeNull();
    fireEvent.mouseLeave(el);

    mockWidths(el, 120, 100); // 溢出
    fireEvent.mouseEnter(el);
    expect(el.getAttribute('title')).toBe('短文本');
    fireEvent.mouseLeave(el);
    expect(el.getAttribute('title')).toBeNull();
  });
});

describe('接线：IssueCard 标题', () => {
  it('标题未截断 → 无 title；截断 → title=完整标题', () => {
    const short = render(<IssueCard issue={makeIssue('短标题')} />);
    const shortEl = short.container.querySelector('.text-ink > span') as HTMLElement;
    mockWidths(shortEl, 40, 200);
    fireEvent.mouseEnter(shortEl);
    expect(shortEl.getAttribute('title')).toBeNull();

    const long = render(<IssueCard issue={makeIssue('这是一个非常非常非常长的任务标题需要被截断时提示全文')} />);
    const longEl = long.container.querySelector('.text-ink > span') as HTMLElement;
    mockWidths(longEl, 400, 200);
    fireEvent.mouseEnter(longEl);
    expect(longEl.getAttribute('title')).toBe('这是一个非常非常非常长的任务标题需要被截断时提示全文');
    short.unmount();
    long.unmount();
  });
});

describe('接线：SideBar 工作区名', () => {
  it('工作区名截断 → hover 后 title=完整名（展开态 span）', () => {
    useAppStore.setState({ workspaceId: 'ws-1' });
    renderSideBar({ workspace: ws });
    const label = screen.getByText('特别特别特别长的任务看板工作区名称');
    mockWidths(label, 500, 120);
    fireEvent.mouseEnter(label);
    expect(label.getAttribute('title')).toBe('特别特别特别长的任务看板工作区名称');
  });

  it('未选择工作区时 C4 的选择入口按钮仍在（TruncatedTooltip 不破坏该分支）', () => {
    renderSideBar({ workspace: null });
    expect(screen.getByTestId('sidebar-select-workspace')).toBeTruthy();
    expect(screen.getByText('选择工作区')).toBeTruthy();
  });
});
