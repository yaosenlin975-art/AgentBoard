import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import type { Issue, Workspace, WorkspaceStatus } from '@agentboard/shared';
import { TaskWidgetWindow } from '../components/taskWidget/TaskWidgetWindow';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const widgetCss = readFileSync(join(__dirname, '../components/taskWidget/taskWidget.css'), 'utf8');
import { server } from './server';

const workspaces: Workspace[] = [
  { id: 'ws-1', name: '主项目', path: 'D:/main', created_at: 1 },
  { id: 'ws-2', name: '工具项目', path: 'D:/tools', created_at: 2 },
];

const statuses: Record<string, WorkspaceStatus[]> = {
  'ws-1': [
    { id: 's-started-1', workspace_id: 'ws-1', name: '进行中', kind: 'started', sort_order: 0, is_builtin: 1 },
    { id: 's-open-1', workspace_id: 'ws-1', name: '待规划', kind: 'open', sort_order: 1, is_builtin: 1 },
  ],
  'ws-2': [
    { id: 's-started-2', workspace_id: 'ws-2', name: '进行中', kind: 'started', sort_order: 0, is_builtin: 0 },
  ],
};

function issue(input: Partial<Issue> & Pick<Issue, 'id' | 'workspace_id' | 'title' | 'status'>): Issue {
  return {
    description: '',
    priority: '中',
    labels: [],
    sort_order: 0,
    parent_issue_id: null,
    claimed_by: null,
    claimed_at: null,
    session_id: null,
    comment_count: 0,
    created_at: 1,
    updated_at: 1,
    ...input,
  };
}

let issues: Issue[];

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;

  constructor(_url: string) {
    FakeWebSocket.instances.push(this);
  }

  close(): void {}

  emit(event: unknown): void {
    this.onmessage?.({ data: JSON.stringify(event) } as MessageEvent);
  }
}

const invoke = vi.fn(async (_command: string, _args?: Record<string, unknown>) => undefined);
let resizeContent: () => void;

function renderWidget() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const result = render(
    <QueryClientProvider client={queryClient}>
      <TaskWidgetWindow />
    </QueryClientProvider>,
  );
  return { ...result, queryClient };
}

beforeEach(() => {
  localStorage.clear();
  issues = [
    issue({ id: 'i-1', workspace_id: 'ws-1', title: '已领取任务', status: '进行中', claimed_by: 'agent-one' }),
    issue({ id: 'i-2', workspace_id: 'ws-1', title: '未领取任务', status: '进行中' }),
    issue({ id: 'i-3', workspace_id: 'ws-1', title: '已领取的待规划任务', status: '待规划', claimed_by: 'agent-two' }),
    issue({ id: 'i-4', workspace_id: 'ws-2', title: '另一个工作区任务', status: '进行中', claimed_by: 'agent-three' }),
  ];
  FakeWebSocket.instances = [];
  invoke.mockClear();
  vi.stubGlobal('WebSocket', FakeWebSocket);
  vi.stubGlobal('ResizeObserver', class {
    constructor(resize: () => void) { resizeContent = resize; }
    observe() {}
    disconnect() {}
  });
  (window as unknown as { __TAURI_INTERNALS__?: { invoke: typeof invoke } }).__TAURI_INTERNALS__ = { invoke };
  server.use(
    http.get('/api/workspaces', () => HttpResponse.json(workspaces)),
    http.get('/api/workspaces/:id/statuses', ({ params }) => HttpResponse.json(statuses[String(params.id)] ?? [])),
    http.get('/api/issues', ({ request }) => {
      const workspaceId = new URL(request.url).searchParams.get('workspace');
      return HttpResponse.json(issues.filter((entry) => entry.workspace_id === workspaceId));
    }),
  );
});

afterEach(() => {
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('TaskWidgetWindow', () => {
  it('卡 293a1385：收起圆环使用不透明主题底色，只填圆内不改变透明窗口', async () => {
    renderWidget();
    expect(screen.getByTestId('task-widget')).toHaveAttribute('data-expanded', 'false');
    expect(screen.getByTestId('task-widget-expand')).toHaveClass('task-widget-ring');
    // jsdom 不加载 Vite 的 CSS：读取真实规则，确保底色属于圆环而非整个窗口。
    const rule = widgetCss.match(/\.task-widget-ring\s*\{([^}]+)\}/)?.[1];
    expect(rule).toContain('background: var(--ab-page);');
    expect(rule).not.toMatch(/background:[^;]*(?:transparent|color-mix)/);
    expect(rule).toContain('border-radius: 50%;');
    expect(rule).toContain('clip-path: circle(50%);');
    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2'));
  });

  it('卡 9f7c3218：进行中任务为 0 时圆环补齐且停止旋转', async () => {
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2'));
    expect(screen.getByTestId('task-widget-ring-outline')).toHaveAttribute('data-complete', 'false');
    const rule = widgetCss.match(/\.task-widget-ring-outline\[data-complete='true'\]\s*\{([^}]+)\}/)?.[1] ?? '';
    expect(rule).toContain('border-right-color: var(--ab-accent);');
    expect(rule).toContain('animation: none;');

    issues = issues.map((entry) => ({ ...entry, claimed_by: null }));
    for (const entry of issues) {
      FakeWebSocket.instances[0]?.emit({ type: 'issue.changed', issue: entry });
    }
    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('0'));
    expect(screen.getByTestId('task-widget-ring-outline')).toHaveAttribute('data-complete', 'true');
  });

  it('shows only started, claimed issues grouped by workspace and opens original target', async () => {
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2'));
    fireEvent.click(screen.getByTestId('task-widget-expand'), { detail: 1 });

    expect(await screen.findByText('已领取任务')).toBeInTheDocument();
    expect(screen.getByText('另一个工作区任务')).toBeInTheDocument();
    expect(screen.getAllByTestId('task-widget-group')).toHaveLength(2);
    expect(screen.queryByText('未领取任务')).toBeNull();
    expect(screen.queryByText('已领取的待规划任务')).toBeNull();
    expect(screen.queryByRole('button', { name: '缩小浮窗' })).toBeNull();

    fireEvent.click(screen.getByTestId('task-widget-issue-i-4'));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('open_widget_issue', {
      workspaceId: 'ws-2',
      issueId: 'i-4',
    }));
  });

  it('refreshes when an issue.changed WebSocket event changes claim status', async () => {
    renderWidget();
    expect(await screen.findByText('已领取任务')).toBeInTheDocument();
    issues = issues.map((entry) => entry.id === 'i-1' ? { ...entry, claimed_by: null } : entry);
    FakeWebSocket.instances[0]?.emit({ type: 'issue.changed', issue: issues[0] });

    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('1'));
    expect(screen.queryByText('已领取任务')).toBeNull();
  });

  it('reconciles an issue changed without a WebSocket event', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2'));
    fireEvent.click(screen.getByTestId('task-widget-expand'), { detail: 1 });
    await screen.findByText('已领取任务');

    // 服务端多了一张已领取进行中任务，但模拟 WS 漏帧；15 秒对账应让卡片自愈出现。
    issues = [...issues, issue({ id: 'i-late', workspace_id: 'ws-1', title: '漏事件新任务', status: '进行中', claimed_by: 'agent-late' })];
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(await screen.findByText('漏事件新任务')).toBeInTheDocument();
  });

  it('reconciles workspace status metadata without a WebSocket event', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const previous = statuses['ws-1']!;
    const view = renderWidget();
    try {
      await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2'));
      // 进行中状态被服务端重新分类为 open，但模拟漏掉了 status.changed。
      statuses['ws-1'] = previous.map((status) => status.name === '进行中' ? { ...status, kind: 'open' } : status);
      await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
      await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('1'));
    } finally {
      statuses['ws-1'] = previous;
      view.unmount();
    }
  });

  it('shows zero in the ring and supports keyboard expansion', async () => {
    issues = [];
    const user = userEvent.setup();
    renderWidget();

    const expand = await screen.findByTestId('task-widget-expand');
    expect(expand).toHaveAttribute('aria-label', '单击展开任务浮窗，按住拖动');
    expect(screen.getByTestId('task-widget-summary')).toHaveTextContent('0 项已领取的进行中任务');
    expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('0');
    expand.focus();
    await user.keyboard('{Enter}');

    const panel = screen.getByRole('region', { name: '0 项已领取的进行中任务' });
    expect(panel).toHaveFocus();
    expect(screen.getByTestId('task-widget')).toHaveAttribute('data-expanded', 'true');
    expect(invoke).toHaveBeenCalledWith('set_widget_compact', { compact: false, height: 1 });
  });

  it('keeps the panel open on re-entry, then shrinks the native window after the exit animation', async () => {
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2'));
    vi.useFakeTimers();
    const widget = screen.getByTestId('task-widget');
    const content = screen.getByTestId('task-widget-content');
    const bounds = vi.spyOn(content, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 400));
    fireEvent.click(screen.getByTestId('task-widget-expand'), { detail: 1 });
    fireEvent.pointerOver(widget);
    expect(widget).toHaveAttribute('data-expanded', 'true');
    expect(invoke).toHaveBeenLastCalledWith('set_widget_compact', { compact: false, height: 400 });
    bounds.mockReturnValue(new DOMRect(0, 0, 400, 800));
    act(() => resizeContent());
    expect(invoke).toHaveBeenLastCalledWith('set_widget_compact', { compact: false, height: 700 });
    fireEvent.pointerOut(widget);
    act(() => vi.advanceTimersByTime(1000));
    fireEvent.pointerOver(widget);
    act(() => vi.advanceTimersByTime(1000));
    expect(widget).toHaveAttribute('data-expanded', 'true');

    fireEvent.pointerOut(widget);
    act(() => vi.advanceTimersByTime(1500));
    expect(widget).toHaveAttribute('data-expanded', 'false');
    expect(invoke).toHaveBeenLastCalledWith('set_widget_compact', { compact: false, height: 700 });
    act(() => vi.advanceTimersByTime(180));
    expect(invoke).toHaveBeenLastCalledWith('set_widget_compact', { compact: true });
  });

  it('resets to the ring when the native widget is hidden', () => {
    renderWidget();
    const widget = screen.getByTestId('task-widget');
    fireEvent.click(screen.getByTestId('task-widget-expand'), { detail: 1 });
    expect(widget).toHaveAttribute('data-expanded', 'true');
    act(() => window.dispatchEvent(new Event('agentboard:task-widget-hidden')));
    expect(widget).toHaveAttribute('data-expanded', 'false');
    expect(invoke).toHaveBeenLastCalledWith('set_widget_compact', { compact: true });
  });

  it('does not expand on pointer hover alone', async () => {
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2'));
    const widget = screen.getByTestId('task-widget');
    // 面板内容始终挂载（vitest css:false，且 inert 不参与 testing-library 的可访问性查询），
    // 所以展开态只能靠 data-expanded 判定，不能用「文字是否出现」判定。
    // React 19 把 onPointerEnter/onPointerLeave 挂到 pointerover/pointerout 上（原生 pointerenter
    // 不在委托事件表里），因此这里用 pointerOver 模拟「指针掠过」。
    fireEvent.pointerOver(widget);
    expect(widget).toHaveAttribute('data-expanded', 'false');
    // 悬停也不能触发原生窗口展开（否则面板虽然没渲染，桌面壳窗口已被撑大）。
    expect(invoke).not.toHaveBeenCalledWith('set_widget_compact', { compact: false, height: expect.any(Number) });

    // 反证 hover 确实被组件收到了：pointerOver 之后指针仍在浮窗内（inside=true），
    // 此时单击展开，即使推进 3 秒也不会被 1500ms 空闲收起接管。
    vi.useFakeTimers();
    fireEvent.click(screen.getByTestId('task-widget-expand'), { detail: 1 });
    expect(widget).toHaveAttribute('data-expanded', 'true');
    act(() => vi.advanceTimersByTime(3000));
    expect(widget).toHaveAttribute('data-expanded', 'true');

    // 指针离开后，单击展开的面板才会在 1500ms 后自动收起。
    fireEvent.pointerOut(widget);
    act(() => vi.advanceTimersByTime(1500));
    expect(widget).toHaveAttribute('data-expanded', 'false');
  });

  it('expands on mouse click and hints the click affordance', async () => {
    const user = userEvent.setup();
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2'));
    const widget = screen.getByTestId('task-widget');
    const ring = screen.getByRole('button', { name: '单击展开任务浮窗，按住拖动' });
    expect(ring).toHaveAttribute('title', '单击展开任务浮窗，按住拖动');
    expect(ring).toHaveAccessibleDescription('2 项已领取的进行中任务');

    await user.click(ring);

    expect(widget).toHaveAttribute('data-expanded', 'true');
    expect(screen.getByRole('region', { name: '2 项已领取的进行中任务' })).toBeInTheDocument();
    expect(screen.getByText('已领取任务')).toBeInTheDocument();
  });

  it('auto-collapses 1.5s after the pointer leaves a click-expanded panel', async () => {
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2'));
    const widget = screen.getByTestId('task-widget');
    vi.useFakeTimers();
    fireEvent.click(screen.getByTestId('task-widget-expand'), { detail: 1 });
    expect(widget).toHaveAttribute('data-expanded', 'true');

    fireEvent.pointerOut(widget);
    act(() => vi.advanceTimersByTime(1500));

    expect(widget).toHaveAttribute('data-expanded', 'false');
  });

  it('keeps a keyboard-activated panel open past the idle timeout', async () => {
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2'));
    const widget = screen.getByTestId('task-widget');
    vi.useFakeTimers();
    // 键盘 Enter/Space 触发的 click 的 detail 为 0（真实键盘路径由上面的 user-event 用例覆盖），
    // 这里直接构造同样的合成 click，走键盘分支（setKeyboard(true) + 聚焦面板）。
    fireEvent.click(screen.getByTestId('task-widget-expand'), { detail: 0 });
    expect(widget).toHaveAttribute('data-expanded', 'true');
    expect(screen.getByRole('region', { name: '2 项已领取的进行中任务' })).toHaveFocus();

    // 键盘态下指针离开也不该被 1500ms 空闲收起接管。
    fireEvent.pointerOut(widget);
    act(() => vi.advanceTimersByTime(3000));

    expect(widget).toHaveAttribute('data-expanded', 'true');
  });

  it('disables text selection across the whole widget surface', async () => {
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2'));
    const widget = screen.getByTestId('task-widget');
    // 根容器禁用选择，内部文本节点靠继承生效。
    expect(widget).toHaveClass('select-none');
    expect(widget.className).not.toMatch(/select-text|select-all/);

    fireEvent.click(screen.getByTestId('task-widget-expand'), { detail: 1 });

    // 分组标题与任务标题都位于禁选的根容器内，且没有子节点反向放开选择。
    // 浮窗按工作区渲染多个分组（本用例 mock 恰好 ws-1/ws-2 两组），断言需覆盖全部分组。
    const groups = await screen.findAllByTestId('task-widget-group');
    const title = screen.getByText('已领取任务');
    for (const group of groups) {
      expect(widget).toContainElement(group);
      expect(group.querySelector('.select-text, .select-all')).toBeNull();
    }
    expect(widget).toContainElement(title);
    expect(title.closest('.select-text, .select-all')).toBeNull();
  });

  // ---- 卡 4e9b92ea：收起按钮 + 长按拖拽不展开 ----

  it('展开后右上角收起按钮：点击恢复圆环+数字收起态并通知壳侧缩窗', async () => {
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2'));
    const widget = screen.getByTestId('task-widget');
    fireEvent.click(screen.getByTestId('task-widget-expand'), { detail: 1 });
    expect(widget).toHaveAttribute('data-expanded', 'true');

    const collapse = screen.getByTestId('task-widget-collapse');
    expect(collapse).toHaveAttribute('aria-label', '收起任务浮窗');
    vi.useFakeTimers();
    fireEvent.click(collapse);
    expect(widget).toHaveAttribute('data-expanded', 'false');
    // 收起动画后壳侧缩回圆环尺寸
    act(() => vi.advanceTimersByTime(180));
    expect(invoke).toHaveBeenLastCalledWith('set_widget_compact', { compact: true });
    // 圆环+数字模式恢复可见
    expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2');
  });

  it('长按拖拽：按住超过阈值调 start_dragging，松手 click 不展开（回归根因）', async () => {
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2'));
    const widget = screen.getByTestId('task-widget');
    const ring = screen.getByTestId('task-widget-expand');
    vi.useFakeTimers();

    // 完整指针序列：down → 350ms 长按判定 → 原生拖动 → up → click
    fireEvent.pointerDown(ring, { button: 0, pointerId: 1 });
    act(() => vi.advanceTimersByTime(350));
    expect(invoke).toHaveBeenCalledWith('plugin:window|start_dragging');
    fireEvent.pointerUp(ring, { button: 0, pointerId: 1 });
    fireEvent.click(ring, { detail: 1 });
    expect(widget).toHaveAttribute('data-expanded', 'false');

    // 拖拽后的下一次普通单击仍可展开（标记只吞一次 click）
    fireEvent.click(ring, { detail: 1 });
    expect(widget).toHaveAttribute('data-expanded', 'true');
  });

  it('短按未达阈值：不触发拖动，松手正常展开', async () => {
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2'));
    const widget = screen.getByTestId('task-widget');
    const ring = screen.getByTestId('task-widget-expand');
    vi.useFakeTimers();

    fireEvent.pointerDown(ring, { button: 0, pointerId: 1 });
    act(() => vi.advanceTimersByTime(200));
    fireEvent.pointerUp(ring, { button: 0, pointerId: 1 });
    fireEvent.click(ring, { detail: 1 });
    expect(invoke).not.toHaveBeenCalledWith('plugin:window|start_dragging');
    expect(widget).toHaveAttribute('data-expanded', 'true');
  });

  it('pointercancel / 指针移出清理长按计时：之后不会迟到触发拖动', async () => {
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2'));
    const ring = screen.getByTestId('task-widget-expand');
    vi.useFakeTimers();

    // pointercancel 中断
    fireEvent.pointerDown(ring, { button: 0, pointerId: 1 });
    act(() => vi.advanceTimersByTime(100));
    fireEvent.pointerCancel(ring, { pointerId: 1 });
    act(() => vi.advanceTimersByTime(500));
    expect(invoke).not.toHaveBeenCalledWith('plugin:window|start_dragging');

    // 按住后丢失捕获
    fireEvent.pointerDown(ring, { button: 0, pointerId: 1 });
    act(() => vi.advanceTimersByTime(100));
    fireEvent.lostPointerCapture(ring, { pointerId: 1 });
    act(() => vi.advanceTimersByTime(500));
    expect(invoke).not.toHaveBeenCalledWith('plugin:window|start_dragging');
  });

  // 任意方向与分割下，净位移到阈值即进入原生拖动，且只调用一次。
  it.each([0, 45, 90, 135, 180, 225, 270, 315].flatMap((angle) => [1, 3, 9].map((steps) => ({ angle, steps }))))(
    '左键拖动 $angle°/$steps 步：达 4px 即原生拖动一次且不展开',
    async ({ angle, steps }) => {
      renderWidget();
      await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2'));
      const widget = screen.getByTestId('task-widget');
      const ring = screen.getByTestId('task-widget-expand');
      vi.useFakeTimers();
      const dx = Math.cos(angle * Math.PI / 180);
      const dy = Math.sin(angle * Math.PI / 180);

      fireEvent.pointerDown(ring, { button: 0, pointerId: 7, clientX: 100, clientY: 100 });
      for (let i = 1; i <= steps; i++) {
        fireEvent.pointerMove(ring, { pointerId: 7, clientX: 100 + dx * 40 * i / steps, clientY: 100 + dy * 40 * i / steps });
      }
      fireEvent.pointerUp(ring, { button: 0, pointerId: 7 });
      fireEvent.click(ring, { detail: 1 });

      expect(invoke.mock.calls.filter(([command]) => command === 'plugin:window|start_dragging')).toHaveLength(1);
      expect(widget).toHaveAttribute('data-expanded', 'false');
    },
  );

  it.each([
    ['原地微抖', 3],
    ['不足阈值', 2],
  ])('%s（净位移 %dpx）不拖动，仍按单击展开', async (_label, distance) => {
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2'));
    const widget = screen.getByTestId('task-widget');
    const ring = screen.getByTestId('task-widget-expand');
    vi.useFakeTimers();

    fireEvent.pointerDown(ring, { button: 0, pointerId: 7, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(ring, { pointerId: 7, clientX: 100 + distance, clientY: 100 });
    fireEvent.pointerMove(ring, { pointerId: 7, clientX: 100, clientY: 100 });
    fireEvent.pointerUp(ring, { button: 0, pointerId: 7 });
    fireEvent.click(ring, { detail: 1 });

    expect(invoke).not.toHaveBeenCalledWith('plugin:window|start_dragging');
    expect(widget).toHaveAttribute('data-expanded', 'true');
  });

  it.each([[1], [2]])('鼠标 button=%d 拖动不触发原生拖动也不展开', async (button) => {
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2'));
    const widget = screen.getByTestId('task-widget');
    const ring = screen.getByTestId('task-widget-expand');
    vi.useFakeTimers();

    fireEvent.pointerDown(ring, { button, pointerId: 7, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(ring, { pointerId: 7, clientX: 160, clientY: 100 });
    fireEvent.pointerUp(ring, { button, pointerId: 7 });

    expect(invoke).not.toHaveBeenCalledWith('plugin:window|start_dragging');
    expect(widget).toHaveAttribute('data-expanded', 'false');
  });

  it('右键按下不启动长按拖动', async () => {
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2'));
    const ring = screen.getByTestId('task-widget-expand');
    vi.useFakeTimers();
    fireEvent.pointerDown(ring, { button: 2, pointerId: 1 });
    act(() => vi.advanceTimersByTime(500));
    expect(invoke).not.toHaveBeenCalledWith('plugin:window|start_dragging');
  });
});
