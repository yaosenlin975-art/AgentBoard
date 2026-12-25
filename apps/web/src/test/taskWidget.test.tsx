import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import type { Issue, Workspace, WorkspaceStatus } from '@agentboard/shared';
import { TaskWidgetWindow } from '../components/taskWidget/TaskWidgetWindow';
import { DAILY_GOALS_STORAGE_KEY, type DailyGoalEntry } from '../lib/dailyGoal';
import type { PomodoroSession } from '../lib/pomodoro';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { contrast, oklchToLinearSrgb, readThemeColors } from '../../scripts/design-token-contrast.mjs';

// 卡 de597d29：通知出口由 usePomodoro 的相位推进驱动，这里只验证任务浮窗把它接到了 otherWindow 面。
vi.mock('../components/pomodoro/notifyPhase', () => ({
  consumePomodoroNotice: vi.fn(() => true),
}));

import { consumePomodoroNotice } from '../components/pomodoro/notifyPhase';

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

function writeDailyGoals(entries: DailyGoalEntry[]): void {
  localStorage.setItem(
    DAILY_GOALS_STORAGE_KEY,
    JSON.stringify({ version: 1, nextOrder: entries.length + 1, entries }),
  );
}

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

  it('卡 c5f98ee0：展开底板不透明 var(--ab-page)，收起底板仍透明（窗口不铺矩形）', async () => {
    // jsdom 不加载 Vite CSS，读真实规则守新契约（同 293a1385 的取证方式）。
    const frameExpanded = widgetCss.match(/\.task-widget\[data-expanded='true'\] \.task-widget-frame\s*\{([^}]+)\}/)?.[1];
    expect(frameExpanded).toContain('background: var(--ab-page);');
    expect(frameExpanded).not.toMatch(/background:[^;]*(?:transparent|color-mix)/);
    const frameCollapsed = widgetCss.match(/\.task-widget-frame\s*\{([^}]+)\}/)?.[1];
    expect(frameCollapsed).toContain('background: transparent;');
    expect(widgetCss).not.toContain('.pomodoro-strip');
    expect(widgetCss).not.toContain('.dg-head');
  });

  it('卡 7852f695 + 13149534 + ebcd909c：胶囊铺不透明面色、无外投影，只留 1px 描边，圆环不受牵连', () => {
    // jsdom 不加载 Vite CSS，读真实规则守新契约（同 293a1385 的取证方式）。
    const rule = widgetCss.match(/\.task-widget-pill\s*\{([^}]+)\}/)?.[1] ?? '';
    // 卡 ebcd909c 反转了 7852f695 的「胶囊不铺底色」：桌面透出把读数与标题压成不可读，
    // 这里钉住「不得再出现 transparent 底色」，并保留 13149534 的无外投影契约。
    expect(rule).not.toMatch(/background[^;]*:\s*transparent/);
    expect(rule).toContain('box-shadow: inset 0 0 0 1px var(--ab-hairline);');
    // 外投影会溢出 28px 透明窗口被切成矩形边，胶囊阴影的每一段都必须是 inset。
    const insetOnly = (block: string) =>
      (block.match(/box-shadow:\s*([^;]+);/)?.[1] ?? '')
        .split(/\s*,\s*(?![^()]*\))/)
        .every((part) => part.trim().startsWith('inset'));
    expect(insetOnly(rule)).toBe(true);
    expect(rule).not.toContain('var(--shadow-fab)');
    expect(rule).toContain('border-radius: 999px;');
    // 键盘焦点环同样只走 inset，不能因为去掉外投影而丢失。
    const focus = widgetCss.match(/\.task-widget-pill:focus-within\s*\{([^}]+)\}/)?.[1] ?? '';
    expect(focus).toContain('box-shadow: inset 0 0 0 1px var(--ab-accent);');
    expect(focus).not.toContain('var(--shadow-fab)');
    // 293a1385 的圆环仍需遮住桌面文字，本卡只改胶囊。
    const ring = widgetCss.match(/\.task-widget-ring\s*\{([^}]+)\}/)?.[1] ?? '';
    expect(ring).toContain('background: var(--ab-page);');
  });

  it('卡 ebcd909c：胶囊内部铺不透明应用面色（纯色回退 + var(--ab-page)），窗口与胶囊外仍透明', () => {
    // jsdom 不加载 Vite CSS 且不解析 CSS 变量（measured：background: var(--ab-page) 的 computed
    // 是 rgba(0, 0, 0, 0)，var() 的 fallback 也不被 jsdom 解析），故断言取 CSS 源文本 +
    // index.css 的 token 真值；真实层叠与深色桌面渲染留待统一正式页实测。
    const rule = widgetCss.match(/\.task-widget-pill\s*\{([^}]+)\}/)?.[1] ?? '';
    const colors = rule.match(/background-color:\s*([^;]+);/g) ?? [];
    // 第一条是纯色回退：token 缺失时 var() 整条声明按 unset 退到 transparent，
    // 不会回落到上一条同名声明，所以回退必须自带不透明色。
    expect(colors[0]).toBe('background-color: #f7f4ee;');
    expect(colors[1]).toBe('background-color: var(--ab-page, #f7f4ee);');
    // 不得退回透明或半透明混合：桌面会从胶囊底下透出来。
    expect(rule).not.toMatch(/background[^;]*:\s*transparent/);
    expect(rule).not.toMatch(/background[^;]*color-mix/);
    // 色口径与 .task-widget-ring / 展开态 .task-widget-frame 一致（同 --ab-page）。
    const ring = widgetCss.match(/\.task-widget-ring\s*\{([^}]+)\}/)?.[1] ?? '';
    expect(ring).toContain('background: var(--ab-page);');
    const frameExpanded =
      widgetCss.match(/\.task-widget\[data-expanded='true'\] \.task-widget-frame\s*\{([^}]+)\}/)?.[1] ?? '';
    expect(frameExpanded).toContain('background: var(--ab-page);');
    // 透明窗口本身不动：收起态 frame 仍 transparent，胶囊圆角外才透出桌面。
    const frameCollapsed = widgetCss.match(/\.task-widget-frame\s*\{([^}]+)\}/)?.[1] ?? '';
    expect(frameCollapsed).toContain('background: transparent;');
    // 胶囊内圆环读数画在胶囊底色上，同为不透明面色，避免二次透出。
    const pillRing = widgetCss.match(/\.task-widget-pill-ring\s*\{([^}]+)\}/)?.[1] ?? '';
    expect(pillRing).toContain('background: var(--ab-page);');
    // 过渡口径不变。
    expect(rule).toContain('transition: opacity var(--widget-motion) ease;');
  });

  it('卡 ebcd909c：胶囊底色用 --ab-page 时 ink / ink-2 / ink-3 在亮暗两套主题都 ≥ 4.5:1', () => {
    // 复用 94dcf400 的 oklch 解析与 WCAG 比值（仓库既有取证方式，同 designTokens.test.ts）。
    // 取色用显式守卫而不是 as 硬转：token 缺失必须直接失败，不能被类型断言藏成 undefined。
    const colors = readThemeColors();
    const token = (key: string): [number, number, number] => {
      const value = colors[key];
      if (!value) throw new Error(`index.css 缺少 token：${key}`);
      return value;
    };
    for (const block of [':root', '.dark']) {
      const page = token(`${block}|--ab-page`);
      for (const ink of ['--ab-ink', '--ab-ink-2', '--ab-ink-3']) {
        const ratio = contrast(token(`${block}|${ink}`), page);
        expect(ratio, `${block} ${ink} on --ab-page = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
      }
    }
    // 纯色回退值必须等于 --ab-page 在 :root 的实际渲染色，否则 token 缺失时底色会跳变。
    const rootPage = token(':root|--ab-page');
    const toHex = (v: number): string => {
      const n = Math.min(1, Math.max(0, v));
      return Math.round((n <= 0.0031308 ? 12.92 * n : 1.055 * n ** (1 / 2.4) - 0.055) * 255)
        .toString(16)
        .padStart(2, '0');
    };
    expect(`#${oklchToLinearSrgb(...rootPage).map(toHex).join('')}`).toBe('#f7f4ee');
  });

  it('卡 2ffca1dd：胶囊动作图标固定 14px，不再撑满倒计时按钮', () => {
    // jsdom 不加载 Vite CSS，直接守原型 styles.css:583 的 14px 口径。
    const icon = widgetCss.match(/\.task-widget-pill-ticon svg\s*\{([^}]+)\}/)?.[1] ?? '';
    expect(icon).toContain('width: 14px;');
    expect(icon).toContain('height: 14px;');
    // 图标层是绝对定位的叠层，胶囊高度仍由 28px 行高决定。
    const ticon = widgetCss.match(/\.task-widget-pill-ticon\s*\{([^}]+)\}/)?.[1] ?? '';
    expect(ticon).toContain('position: absolute;');
    expect(ticon).toContain('inset: 0;');
    expect(widgetCss.match(/\.task-widget-pill\s*\{([^}]+)\}/)?.[1] ?? '').toContain('height: 28px;');
  });

  it('卡 0fe52a04：胶囊自然宽超过窗口上限时按窗口宽收缩，右侧计时与徽标不被硬切', () => {
    // jsdom 不加载 Vite CSS：守真实规则——胶囊限宽到窗口容器；隐藏尺子仍量自然宽，不受限宽影响。
    const rule = widgetCss.match(/\.task-widget-pill\s*\{([^}]+)\}/)?.[1] ?? '';
    expect(rule).toContain('max-width: 100%;');
    const ruler = widgetCss.match(/\.task-widget-pill-ruler\s*\{([^}]+)\}/)?.[1] ?? '';
    expect(ruler).toContain('width: max-content;');
    expect(ruler).toContain('max-width: none;');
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
    // 卡 75852e5f：展开高度改用滚动区自然高（scrollHeight），jsdom 无布局，桩这个量而不是盒子高。
    let contentNatural = 400;
    Object.defineProperty(content, 'scrollHeight', { configurable: true, get: () => contentNatural });
    fireEvent.click(screen.getByTestId('task-widget-expand'), { detail: 1 });
    fireEvent.pointerOver(widget);
    expect(widget).toHaveAttribute('data-expanded', 'true');
    expect(invoke).toHaveBeenLastCalledWith('set_widget_compact', { compact: false, height: 400 });
    contentNatural = 800;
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
    expect(collapse).toHaveAttribute('aria-label', '收起为胶囊');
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

  it('展开面板最顶部是共享今日目标面板：零任务时仍显示，且目标不计入收起圆环', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-12-15T10:00:00'));
    issues = [];
    writeDailyGoals([
      dailyGoal('g1', { text: '写周报' }),
      dailyGoal('g2', { text: '复盘', createdOrder: 2 }),
    ]);
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('0'));
    expect(screen.getByTestId('task-widget-summary')).toHaveTextContent('0 项已领取的进行中任务');
    expect(screen.getByTestId('task-widget-ring-outline')).toHaveAttribute('data-complete', 'true');

    fireEvent.click(screen.getByTestId('task-widget-expand'), { detail: 1 });
    const content = screen.getByTestId('task-widget-content');
    const goalPanel = within(content).getByTestId('today-goal-panel');
    // 卡 c5f98ee0：浮窗只挂载唯一共享面板，idle 无下拉启动条。
    expect(content.firstElementChild).toBe(goalPanel);
    expect(within(content).queryAllByTestId('today-goal-panel')).toHaveLength(1);
    expect(within(content).queryByTestId('pomodoro-strip')).toBeNull();
    expect(within(goalPanel).getByText('今日目标')).toBeInTheDocument();
    expect(within(goalPanel).getByTestId('home-daily-goal-count')).toHaveTextContent('2');
    expect(within(goalPanel).getByTestId('daily-goal-text-g1')).toHaveValue('写周报');
    expect(within(goalPanel).getByTestId('daily-goal-text-g2')).toHaveValue('复盘');
    expect(await within(content).findByText('暂无已领取的进行中任务')).toBeInTheDocument();
    expect(within(content).queryAllByTestId('task-widget-group')).toHaveLength(0);
    expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('0');
  });

  it('今日目标位于工作区分组之前，任务圆环仍只统计已领取的进行中任务', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-12-15T10:00:00'));
    writeDailyGoals([dailyGoal('g1', { text: '浮窗目标' })]);
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2'));
    fireEvent.click(screen.getByTestId('task-widget-expand'), { detail: 1 });

    const content = screen.getByTestId('task-widget-content');
    const goalPanel = within(content).getByTestId('today-goal-panel');
    expect(within(content).queryByTestId('pomodoro-strip')).toBeNull();
    const groups = await within(content).findAllByTestId('task-widget-group');
    expect(groups).toHaveLength(2);
    expect(goalPanel.compareDocumentPosition(groups[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(goalPanel).queryByText('已领取任务')).toBeNull();
    expect(within(goalPanel).getByTestId('daily-goal-text-g1')).toHaveValue('浮窗目标');
    expect(within(content).getByText('已领取任务')).toBeInTheDocument();
    expect(within(content).getByText('另一个工作区任务')).toBeInTheDocument();
    expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2');
    expect(screen.getByTestId('task-widget-summary')).toHaveTextContent('2 项已领取的进行中任务');
  });

  it('卡 5b45c4de：浮窗目标列表与首页同密度——列表带 is-compact、添加栏在列表之前、专注按钮为 🍅', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-12-15T10:00:00'));
    writeDailyGoals([dailyGoal('g1', { text: '浮窗目标' })]);
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2'));
    fireEvent.click(screen.getByTestId('task-widget-expand'), { detail: 1 });

    // 与 homeView.test.tsx 的首页断言成对：两处必须同传 compact。像素级一致性由
    // apps/web/scripts/check-daily-goal-density.mjs 在真实浏览器里断言，jsdom 不加载 CSS，这里只守 DOM 契约。
    const goalPanel = within(screen.getByTestId('task-widget-content')).getByTestId('today-goal-panel');
    const list = within(goalPanel).getByTestId('daily-goal-list');
    expect(list).toHaveClass('is-compact');
    const addForm = within(goalPanel).getByTestId('daily-goal-add-input').parentElement!;
    expect(addForm.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(goalPanel).getByTestId('daily-goal-focus-g1')).toHaveTextContent('🍅');
  });

  it('浮窗内可新增、勾选、编辑、删除今日目标，并立即写入本机存储', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-12-15T10:00:00'));
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2'));
    fireEvent.click(screen.getByTestId('task-widget-expand'), { detail: 1 });

    const goalPanel = within(screen.getByTestId('task-widget-content')).getByTestId('today-goal-panel');
    expect(within(goalPanel).getByTestId('daily-goal-empty')).toBeInTheDocument();
    const input = within(goalPanel).getByTestId('daily-goal-add-input');
    fireEvent.change(input, { target: { value: '  完成验收  ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(within(goalPanel).getByTestId('home-daily-goal-count')).toHaveTextContent('1');

    let saved = JSON.parse(localStorage.getItem(DAILY_GOALS_STORAGE_KEY)!) as { entries: DailyGoalEntry[] };
    expect(saved.entries).toHaveLength(1);
    expect(saved.entries[0]).toMatchObject({ text: '完成验收', createdDate: '2026-12-15', done: false });
    const id = saved.entries[0]!.id;

    fireEvent.click(within(goalPanel).getByTestId(`daily-goal-toggle-${id}`));
    saved = JSON.parse(localStorage.getItem(DAILY_GOALS_STORAGE_KEY)!) as { entries: DailyGoalEntry[] };
    expect(saved.entries[0]).toMatchObject({ done: true, doneDate: '2026-12-15' });

    const text = within(goalPanel).getByTestId(`daily-goal-text-${id}`);
    fireEvent.change(text, { target: { value: '完成最终验收' } });
    fireEvent.blur(text);
    saved = JSON.parse(localStorage.getItem(DAILY_GOALS_STORAGE_KEY)!) as { entries: DailyGoalEntry[] };
    expect(saved.entries[0]!.text).toBe('完成最终验收');

    fireEvent.click(within(goalPanel).getByTestId(`daily-goal-remove-${id}`));
    saved = JSON.parse(localStorage.getItem(DAILY_GOALS_STORAGE_KEY)!) as { entries: DailyGoalEntry[] };
    expect(saved.entries).toHaveLength(0);
    expect(within(goalPanel).getByTestId('daily-goal-empty')).toBeInTheDocument();
    expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2');
  });

  it('另一窗口写入目标后派发 storage 事件：浮窗重读列表，超时标签与主页一致，圆环不变', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-12-15T10:00:00'));
    writeDailyGoals([dailyGoal('old', { createdDate: '2026-12-10', text: '过期目标' })]);
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2'));
    fireEvent.click(screen.getByTestId('task-widget-expand'), { detail: 1 });

    const goalPanel = within(screen.getByTestId('task-widget-content')).getByTestId('today-goal-panel');
    expect(within(goalPanel).getByTestId('daily-goal-overdue-old')).toHaveTextContent('超时');
    expect(within(goalPanel).getByTestId('daily-goal-overdue-old')).toHaveClass('text-red-600');

    // 模拟主窗写入：storage 已是新值，浮窗侧只会收到 storage 事件。
    writeDailyGoals([
      dailyGoal('old', { createdDate: '2026-12-10', text: '外部更新目标' }),
      dailyGoal('today', { text: '外部新增目标', createdOrder: 2 }),
    ]);
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: DAILY_GOALS_STORAGE_KEY }));
    });
    expect(within(goalPanel).getByTestId('daily-goal-text-old')).toHaveValue('外部更新目标');
    expect(within(goalPanel).getByTestId('daily-goal-text-today')).toHaveValue('外部新增目标');
    expect(within(goalPanel).getByTestId('home-daily-goal-count')).toHaveTextContent('2');
    expect(within(goalPanel).getByTestId('daily-goal-overdue-old')).toHaveClass('text-red-600');

    writeDailyGoals([
      dailyGoal('old', { createdDate: '2026-12-10', text: '外部更新目标', done: true, doneDate: '2026-12-15' }),
      dailyGoal('today', { text: '外部新增目标', createdOrder: 2 }),
    ]);
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: DAILY_GOALS_STORAGE_KEY }));
    });
    await waitFor(() => expect(within(goalPanel).getByTestId('daily-goal-toggle-old')).toBeChecked());
    expect(within(goalPanel).queryByTestId('daily-goal-overdue-old')).not.toBeInTheDocument();
    expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2');
  });
});

describe('卡 84cf8452：任务浮窗胶囊与展开面板', () => {
  const POMODORO_KEY = 'agentboard.home.pomodoro.v1';
  const SETTINGS = {
    focusMinutes: 25,
    shortBreakMinutes: 5,
    longBreakMinutes: 15,
    roundsPerLongBreak: 4,
    // 卡 67a7af12：声音字段随 settings 一起下发
    soundEnabled: true,
    soundId: 'chime',
    soundVolume: 60,
  };
  // 冻结时钟常量：会话夹具在 startPomodoroTest 之外构造，必须与 fake timers 的 system time 对齐。
  const TEST_NOW = new Date('2026-12-15T10:00:00').getTime();

  function writePomodoroSession(overrides: Partial<PomodoroSession> = {}): PomodoroSession {
    const now = Date.now();
    const durationMs = 25 * 60_000;
    const session: PomodoroSession = {
      id: 'p-1',
      goalId: 'g1',
      goalText: '写周报',
      round: 1,
      phase: 'focus',
      status: 'running',
      durationMs,
      phaseStartedAt: now,
      phaseEndsAt: now + durationMs,
      remainingMs: durationMs,
      startedAt: now,
      notifiedFor: null,
      ...overrides,
    };
    localStorage.setItem(POMODORO_KEY, JSON.stringify({
      version: 1,
      settings: SETTINGS,
      session,
      focusCounts: {},
      lastCompletedAt: null,
    }));
    return session;
  }

  function readPomodoroStore(): {
    session: PomodoroSession | null;
    focusCounts: Record<string, Record<string, number>>;
  } {
    return JSON.parse(localStorage.getItem(POMODORO_KEY) ?? '{}');
  }

  async function flushWrites(): Promise<void> {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  function startPomodoroTest(overrides: Partial<PomodoroSession> = {}): void {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(TEST_NOW);
    writePomodoroSession(overrides);
  }

  const pillTimer = (): HTMLElement => document.getElementById('pill-timer')!;

  async function shortPress(el: HTMLElement): Promise<void> {
    fireEvent.pointerDown(el, { button: 0, pointerId: 1 });
    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    fireEvent.pointerUp(el, { button: 0, pointerId: 1 });
    await flushWrites();
  }

  it('有会话：胶囊替代圆环；展开按钮只包圆环与目标，圆环随进行中任务数出现', async () => {
    startPomodoroTest();
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-pill-goal')).toHaveTextContent('写周报'));
    await waitFor(() => expect(screen.getByTestId('task-widget-summary')).toHaveTextContent('2 项已领取的进行中任务'));
    expect(screen.getByTestId('task-widget')).toHaveAttribute('data-compact-mode', 'pill');
    expect(screen.getByTestId('task-widget-pill')).toBeInTheDocument();

    const expand = screen.getByTestId('task-widget-expand');
    expect(expand.tagName).toBe('BUTTON');
    expect(expand).toHaveClass('task-widget-pill-open');
    expect(expand.querySelector('button')).toBeNull();
    expect(expand.querySelector('input, select')).toBeNull();
    expect(within(expand).getByTestId('task-widget-ring-outline')).toBeInTheDocument();
    expect(within(expand).getByTestId('task-widget-compact-count')).toHaveTextContent('2');
    expect(within(expand).getByTestId('task-widget-pill-goal')).toHaveTextContent('写周报');
    expect(screen.getByTestId('task-widget-pill-hold')).toBeInTheDocument();
    expect(screen.getByTestId('task-widget-pill-badge')).toHaveTextContent('第1轮');
    expect(pillTimer().tagName).toBe('BUTTON');
    expect(pillTimer()).toHaveTextContent('25:00');
    expect(document.querySelectorAll('#pill-timer')).toHaveLength(1);

    const ruler = document.getElementById('pill-ruler');
    expect(ruler).not.toBeNull();
    expect(ruler).toHaveAttribute('aria-hidden', 'true');
    expect(ruler?.querySelector('button, input, select')).toBeNull();
    expect(ruler?.querySelector('.task-widget-pill-timer')).not.toBeNull();
    expect(ruler?.querySelector('.task-widget-pill-goal')).not.toBeNull();
  });

  it('进行中任务数为 0：胶囊内不出现圆环，仅保留目标与计时', async () => {
    issues = [];
    startPomodoroTest();
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-pill-goal')).toHaveTextContent('写周报'));
    const expand = screen.getByTestId('task-widget-expand');
    expect(expand.querySelector('.task-widget-pill-ring')).toBeNull();
    expect(screen.queryByTestId('task-widget-ring-outline')).toBeNull();
    expect(expand).toHaveTextContent('写周报');
    expect(pillTimer()).toHaveTextContent('25:00');
  });

  it('胶囊宽度按自然宽测量并夹到 [132,240]，只把 pillWidth 传给原生', async () => {
    startPomodoroTest();
    let natural = 188.4;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const width = this.id === 'pill-ruler' ? natural : 0;
      return { width, height: 0, top: 0, left: 0, right: width, bottom: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    });

    const { unmount } = renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-pill-goal')).toHaveTextContent('写周报'));
    expect(invoke).toHaveBeenCalledWith('set_widget_compact', { compact: true, height: 28, pillWidth: 190 });

    const cases: [number, number][] = [[182.4, 184], [400, 240], [50, 132]];
    for (const [input, expected] of cases) {
      natural = input;
      unmount();
      renderWidget();
      await waitFor(() =>
        expect(invoke).toHaveBeenLastCalledWith('set_widget_compact', { compact: true, height: 28, pillWidth: expected }),
      );
    }

    const widths = invoke.mock.calls
      .filter(([command]) => command === 'set_widget_compact')
      .map(([, args]) => (args as { pillWidth?: number }).pillWidth)
      .filter((value): value is number => value !== undefined);
    expect(widths.length).toBeGreaterThan(0);
    for (const width of widths) {
      expect(Number.isInteger(width)).toBe(true);
      expect(width).toBeGreaterThanOrEqual(132);
      expect(width).toBeLessThanOrEqual(240);
    }
  });

  it('无番茄会话时保持圆环模式，set_widget_compact 不带 pillWidth', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2'));
    expect(screen.getByTestId('task-widget')).toHaveAttribute('data-compact-mode', 'ring');
    expect(document.getElementById('pill-ruler')).toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    const compactCalls = invoke.mock.calls.filter(([command]) => command === 'set_widget_compact');
    expect(compactCalls.length).toBeGreaterThan(0);
    for (const [, args] of compactCalls) expect(args).not.toHaveProperty('pillWidth');
  });

  it('胶囊短按（<120ms）：focus running 暂停，再短按继续', async () => {
    startPomodoroTest();
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-pill-goal')).toHaveTextContent('写周报'));

    await shortPress(pillTimer());
    expect(readPomodoroStore().session?.status).toBe('paused');
    await waitFor(() => expect(screen.getByTestId('task-widget-pill-badge')).toHaveTextContent('暂停'));

    await shortPress(pillTimer());
    expect(readPomodoroStore().session?.status).toBe('running');
    await waitFor(() => expect(screen.getByTestId('task-widget-pill-badge')).toHaveTextContent('第1轮'));
  });

  it('胶囊长按 1 秒直接停止且不弹确认、不涨番茄数', async () => {
    startPomodoroTest();
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-pill-goal')).toHaveTextContent('写周报'));

    fireEvent.pointerDown(pillTimer(), { button: 0, pointerId: 1 });
    await act(async () => {
      vi.advanceTimersByTime(1100);
    });
    await flushWrites();
    expect(readPomodoroStore().session).toBeNull();
    expect(readPomodoroStore().focusCounts).toEqual({});
    await waitFor(() => expect(screen.getByTestId('task-widget')).toHaveAttribute('data-compact-mode', 'ring'));
  });

  it('胶囊按住 500ms 后松开：取消长按，不暂停也不停止', async () => {
    startPomodoroTest();
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-pill-goal')).toHaveTextContent('写周报'));

    fireEvent.pointerDown(pillTimer(), { button: 0, pointerId: 1 });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.getByTestId('task-widget-pill')).toHaveAttribute('data-holding', 'true');
    fireEvent.pointerUp(pillTimer(), { button: 0, pointerId: 1 });
    await flushWrites();
    expect(readPomodoroStore().session?.status).toBe('running');
    expect(screen.getByTestId('task-widget-pill')).not.toHaveAttribute('data-holding', 'true');
  });

  it('pointercancel 与 Esc 都取消长按，1 秒后不会停止', async () => {
    startPomodoroTest();
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-pill-goal')).toHaveTextContent('写周报'));

    fireEvent.pointerDown(pillTimer(), { button: 0, pointerId: 1 });
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    expect(screen.getByTestId('task-widget-pill')).toHaveAttribute('data-holding', 'true');
    fireEvent.pointerCancel(pillTimer(), { pointerId: 1 });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(readPomodoroStore().session?.status).toBe('running');

    fireEvent.pointerDown(pillTimer(), { button: 0, pointerId: 2 });
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    fireEvent.keyDown(pillTimer(), { key: 'Escape' });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(readPomodoroStore().session?.status).toBe('running');
  });

  it('RW-2 Space 短按切换一次，随后的合成 click 不二次切换', async () => {
    startPomodoroTest();
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-pill-goal')).toHaveTextContent('写周报'));

    fireEvent.keyDown(pillTimer(), { key: ' ' });
    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    fireEvent.keyUp(pillTimer(), { key: ' ' });
    await flushWrites();
    expect(readPomodoroStore().session?.status).toBe('paused');

    fireEvent.click(pillTimer());
    await flushWrites();
    expect(readPomodoroStore().session?.status).toBe('paused');
  });

  it('RW-2 Enter 短按同样切换暂停/继续', async () => {
    startPomodoroTest();
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-pill-goal')).toHaveTextContent('写周报'));

    fireEvent.keyDown(pillTimer(), { key: 'Enter' });
    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    fireEvent.keyUp(pillTimer(), { key: 'Enter' });
    await flushWrites();
    expect(readPomodoroStore().session?.status).toBe('paused');

    fireEvent.keyDown(pillTimer(), { key: 'Enter' });
    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    fireEvent.keyUp(pillTimer(), { key: 'Enter' });
    await flushWrites();
    expect(readPomodoroStore().session?.status).toBe('running');
  });

  it('RW-2 键盘长按 120ms 出现 holding，满 1000ms 直接停止且不确认、不涨番茄', async () => {
    startPomodoroTest();
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-pill-goal')).toHaveTextContent('写周报'));

    fireEvent.keyDown(pillTimer(), { key: ' ' });
    await act(async () => {
      vi.advanceTimersByTime(140);
    });
    expect(screen.getByTestId('task-widget-pill')).toHaveAttribute('data-holding', 'true');
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    await flushWrites();
    expect(readPomodoroStore().session).toBeNull();
    expect(readPomodoroStore().focusCounts).toEqual({});
  });

  it('RW-2 键盘按住 500ms 松开只取消，不暂停不停止', async () => {
    startPomodoroTest();
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-pill-goal')).toHaveTextContent('写周报'));

    fireEvent.keyDown(pillTimer(), { key: ' ' });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    fireEvent.keyUp(pillTimer(), { key: ' ' });
    await flushWrites();
    expect(readPomodoroStore().session?.status).toBe('running');
    expect(screen.getByTestId('task-widget-pill')).not.toHaveAttribute('data-holding', 'true');
  });

  it('RW-2 忽略 key repeat，Esc 取消键盘长按', async () => {
    startPomodoroTest();
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-pill-goal')).toHaveTextContent('写周报'));

    fireEvent.keyDown(pillTimer(), { key: ' ' });
    fireEvent.keyDown(pillTimer(), { key: ' ', repeat: true });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    fireEvent.keyDown(pillTimer(), { key: 'Escape' });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(readPomodoroStore().session?.status).toBe('running');
  });

  it('awaiting 胶囊可交互：显示「休息结束」，短按进入下一轮', async () => {
    const now = Date.now();
    startPomodoroTest({
      phase: 'shortBreak',
      status: 'awaiting',
      round: 1,
      phaseEndsAt: null,
      remainingMs: 0,
      durationMs: 5 * 60_000,
      phaseStartedAt: now,
    });
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-pill-countdown')).toHaveTextContent('休息结束'));
    expect(pillTimer().tagName).toBe('BUTTON');
    expect(pillTimer()).toHaveAttribute('aria-label', expect.stringContaining('开始下一轮'));
    expect(pillTimer().querySelector('.task-widget-pill-act svg')).not.toBeNull();

    await shortPress(pillTimer());
    expect(readPomodoroStore().session).toMatchObject({ phase: 'focus', status: 'running', round: 2 });
  });

  it('idle 相位无下拉启动条：展开后只有一份共享面板，目标行专注按钮可启动会话', async () => {
    writeDailyGoals([dailyGoal('g1', { text: '写周报' })]);
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2'));

    fireEvent.click(screen.getByTestId('task-widget-expand'), { detail: 1 });

    expect(screen.queryByTestId('pomodoro-strip')).toBeNull();
    expect(screen.queryAllByTestId('today-goal-panel')).toHaveLength(1);
    expect(screen.queryAllByTestId('task-widget-daily-goal')).toHaveLength(0);
    const goalPanel = screen.getByTestId('today-goal-panel');
    fireEvent.click(within(goalPanel).getByTestId('daily-goal-focus-g1'));
    await flushWrites();
    expect(readPomodoroStore().session).toMatchObject({ goalId: 'g1', goalText: '写周报', status: 'running', phase: 'focus' });
    await waitFor(() => expect(screen.getByTestId('task-widget')).toHaveAttribute('data-compact-mode', 'pill'));
  });

  it('外壳收起按钮在共享卡外（工具条）：可操作且不随内容滚动移出', async () => {
    writeDailyGoals([
      dailyGoal('g1', { text: '目标一' }),
      dailyGoal('g2', { text: '目标二', createdOrder: 2 }),
      dailyGoal('g3', { text: '目标三', createdOrder: 3 }),
    ]);
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2'));
    fireEvent.click(screen.getByTestId('task-widget-expand'), { detail: 1 });

    const collapse = screen.getByTestId('task-widget-collapse');
    expect(collapse).toBeInTheDocument();
    expect(collapse).toHaveAttribute('aria-label', '收起为胶囊');
    expect(collapse).toHaveAttribute('data-act', 'collapse');
    // 工具条在滚动内容区之外：收起按钮不是共享卡的后代。
    expect(within(screen.getByTestId('today-goal-panel')).queryByTestId('task-widget-collapse')).toBeNull();
    expect(within(screen.getByTestId('task-widget-content')).queryByTestId('task-widget-collapse')).toBeNull();
    const widget = screen.getByTestId('task-widget');
    expect(widget.querySelector('.task-widget-toolbar')?.contains(collapse)).toBe(true);
    expect(widget.querySelector('.task-widget-toolbar')?.parentElement?.contains(collapse)).toBe(true);

    fireEvent.click(collapse);
    expect(widget).toHaveAttribute('data-expanded', 'false');
  });

  it('日历入口调用 invoke open_widget_daily_goal_calendar，不走浮窗 navStore', async () => {
    writeDailyGoals([dailyGoal('g1', { text: '写周报' })]);
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2'));
    fireEvent.click(screen.getByTestId('task-widget-expand'), { detail: 1 });

    invoke.mockClear();
    fireEvent.click(screen.getByTestId('home-daily-goal-review'));
    expect(invoke).toHaveBeenCalledWith('open_widget_daily_goal_calendar', {});
    expect(invoke).not.toHaveBeenCalledWith('set_widget_compact');
  });

  it('0/12/30 条目标：共享面板唯一，添加栏在顶部，全部条目渲染', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-12-15T10:00:00'));
    const many = Array.from({ length: 30 }, (_, index) =>
      dailyGoal(`g${index + 1}`, { text: `目标 ${index + 1}`, createdOrder: index + 1 }));
    writeDailyGoals(many);
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2'));
    fireEvent.click(screen.getByTestId('task-widget-expand'), { detail: 1 });

    const goalPanel = screen.getByTestId('today-goal-panel');
    expect(screen.queryAllByTestId('today-goal-panel')).toHaveLength(1);
    const content = screen.getByTestId('task-widget-content');
    expect(content.firstElementChild).toBe(goalPanel);
    // 添加栏在列表之前（共享面板结构），30 条全部渲染；真实滚动由 Chromium 探针复算。
    expect(within(goalPanel).getByTestId('daily-goal-add-input')).toBeInTheDocument();
    expect(within(goalPanel).getAllByTestId(/^daily-goal-text-g\d+$/)).toHaveLength(30);
    expect(within(goalPanel).getAllByTestId(/^daily-goal-focus-g\d+$/)).toHaveLength(30);
    expect(within(goalPanel).getByTestId('home-daily-goal-count')).toHaveTextContent('30');
  });

  it('活动会话展开面板：无 idle 启动条，专注区唯一 id，折叠按钮在外壳工具条', async () => {
    startPomodoroTest();
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-pill-goal')).toHaveTextContent('写周报'));
    fireEvent.click(screen.getByTestId('task-widget-expand'), { detail: 1 });

    expect(screen.queryByTestId('pomodoro-strip')).toBeNull();
    const block = await screen.findByTestId('pomodoro-focus-block-panel');
    expect(block).toHaveAttribute('data-source', 'panel');
    expect(document.querySelectorAll('#dg-focus-panel')).toHaveLength(1);
    expect(screen.queryByTestId('pomodoro-focus-block')).toBeNull();

    const collapse = screen.getByTestId('task-widget-collapse');
    expect(collapse).toHaveAttribute('aria-label', '收起为胶囊');
    expect(collapse).toHaveAttribute('data-act', 'collapse');
    expect(within(screen.getByTestId('today-goal-panel')).queryByTestId('task-widget-collapse')).toBeNull();
    expect(within(screen.getByTestId('task-widget-content')).getByTestId('home-daily-goal-count')).toBeInTheDocument();
  });

  it('折叠按钮点击收起并恢复圆环', async () => {
    startPomodoroTest();
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-pill-goal')).toHaveTextContent('写周报'));
    await waitFor(() => expect(screen.getByTestId('task-widget-summary')).toHaveTextContent('2 项已领取的进行中任务'));
    const widget = screen.getByTestId('task-widget');
    fireEvent.click(screen.getByTestId('task-widget-expand'), { detail: 1 });
    await screen.findByTestId('pomodoro-focus-block-panel');
    fireEvent.click(screen.getByTestId('task-widget-collapse'));
    expect(widget).toHaveAttribute('data-expanded', 'false');
    await act(async () => {
      vi.advanceTimersByTime(180);
    });
    expect(invoke).toHaveBeenLastCalledWith('set_widget_compact', expect.objectContaining({ compact: true }));
    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2'));
  });

  it('短休 awaiting 展开面板执行「开始第 2 轮专注」', async () => {
    const now = Date.now();
    startPomodoroTest({
      phase: 'shortBreak',
      status: 'awaiting',
      round: 1,
      phaseEndsAt: null,
      remainingMs: 0,
      durationMs: 5 * 60_000,
      phaseStartedAt: now,
    });
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-pill-countdown')).toHaveTextContent('休息结束'));
    fireEvent.click(screen.getByTestId('task-widget-expand'), { detail: 1 });

    expect(screen.queryByTestId('pomodoro-strip')).toBeNull();
    const toggle = await screen.findByTestId('pomodoro-toggle-panel');
    fireEvent.click(toggle);
    await flushWrites();
    expect(readPomodoroStore().session).toMatchObject({ phase: 'focus', status: 'running', round: 2 });
  });

  it('长休 awaiting 展开面板执行「开始第 1 轮专注」', async () => {
    const now = Date.now();
    startPomodoroTest({
      phase: 'longBreak',
      status: 'awaiting',
      round: 4,
      phaseEndsAt: null,
      remainingMs: 0,
      durationMs: 15 * 60_000,
      phaseStartedAt: now,
    });
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-pill-countdown')).toHaveTextContent('休息结束'));
    fireEvent.click(screen.getByTestId('task-widget-expand'), { detail: 1 });

    const toggle = await screen.findByTestId('pomodoro-toggle-panel');
    fireEvent.click(toggle);
    await flushWrites();
    expect(readPomodoroStore().session).toMatchObject({ phase: 'focus', status: 'running', round: 1 });
  });

  it('卡 c5f98ee0：idle 启动条与分区分隔死规则已随共享面板移除', async () => {
    // 旧契约：活动面板首个分区去掉残留 border-top（依赖 idle strip 存在）。strip 删除后规则为死代码。
    expect(widgetCss).not.toContain('.task-widget-panel-section');
    expect(widgetCss).not.toContain('.task-widget-content[data-active');
    expect(widgetCss).not.toContain('.pomodoro-strip');

    startPomodoroTest();
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-pill-goal')).toHaveTextContent('写周报'));
    fireEvent.click(screen.getByTestId('task-widget-expand'), { detail: 1 });
    expect(await screen.findByTestId('task-widget-content')).toHaveAttribute('data-active', 'true');
  });

  it('Esc 从面板收起并恢复圆环焦点', async () => {
    startPomodoroTest();
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-pill-goal')).toHaveTextContent('写周报'));
    await waitFor(() => expect(screen.getByTestId('task-widget-summary')).toHaveTextContent('2 项已领取的进行中任务'));
    const widget = screen.getByTestId('task-widget');
    fireEvent.click(screen.getByTestId('task-widget-expand'), { detail: 0 });
    await screen.findByTestId('pomodoro-focus-block-panel');
    expect(widget).toHaveAttribute('data-expanded', 'true');
    fireEvent.keyDown(widget, { key: 'Escape' });
    expect(widget).toHaveAttribute('data-expanded', 'false');
    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.getByTestId('task-widget-expand')).toHaveFocus();
  });

  it('相位推进时把通知交给 consumePomodoroNotice 的 otherWindow 面', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-12-15T10:00:00'));
    const now = Date.now();
    writePomodoroSession({ phaseStartedAt: now - 1000, phaseEndsAt: now + 250, remainingMs: 250 });
    const consume = vi.mocked(consumePomodoroNotice);
    consume.mockClear();
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-pill-goal')).toHaveTextContent('写周报'));

    await act(async () => {
      vi.advanceTimersByTime(300);
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(consume).toHaveBeenCalled());
    const [view, ctx] = consume.mock.calls[0]!;
    expect(view?.notice.kind).toBe('focusEnded');
    expect(ctx).toEqual({ settings: SETTINGS, sessionId: 'p-1', surface: 'otherWindow' });
  });

  // 卡 f0b0e890：胶囊右侧倒计时必须跟随时钟推进，不能停在启动时写入存储的 remainingMs。
  const pillTime = (): string =>
    screen.getByTestId('task-widget-pill-countdown').querySelector('.task-widget-pill-time')?.textContent ?? '';

  // 引擎按 250ms tick 刷新 now，文案按秒向上取整：整秒对齐的读数会落在取整边界上，
  // 因此各用例推进量取「半秒」偏移，tick 误差 ±250ms 时读数不变。
  async function tick(ms: number): Promise<void> {
    await act(async () => {
      vi.advanceTimersByTime(ms);
    });
  }

  it('F1 专注会话：时钟前进 3 秒胶囊从 25:00 走到 24:57，且不为此每秒写盘', async () => {
    startPomodoroTest();
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-pill-goal')).toHaveTextContent('写周报'));
    expect(pillTime()).toBe('25:00');

    await tick(3500);
    expect(pillTime()).toBe('24:57');
    await tick(7000);
    expect(pillTime()).toBe('24:50');
    expect(setItem.mock.calls.filter(([key]) => key === POMODORO_KEY)).toHaveLength(0);
  });

  it('F2 暂停冻结倒计时，继续后重新跟随相位结束时间', async () => {
    startPomodoroTest({ status: 'paused', phaseEndsAt: null, remainingMs: 20 * 60_000 });
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-pill-goal')).toHaveTextContent('写周报'));
    expect(pillTime()).toBe('20:00');

    await tick(5000);
    expect(pillTime()).toBe('20:00');

    await shortPress(pillTimer());
    expect(readPomodoroStore().session?.status).toBe('running');
    await tick(2400);
    expect(pillTime()).toBe('19:58');
  });

  it('F3 页面隐藏期间时钟照走，回到可见后胶囊文案与展开面板圆环一致', async () => {
    startPomodoroTest();
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-pill-goal')).toHaveTextContent('写周报'));
    expect(pillTime()).toBe('25:00');

    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    await tick(4500);
    hidden.mockReturnValue(false);
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(pillTime()).toBe('24:56');

    fireEvent.click(screen.getByTestId('task-widget-expand'), { detail: 1 });
    const block = await screen.findByTestId('pomodoro-focus-block-panel');
    expect(block.querySelector('.pc-ring-time')?.textContent).toBe(pillTime());
  });

  it('F4 展开后胶囊倒计时继续走，与面板圆环同一时钟', async () => {
    startPomodoroTest();
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-pill-goal')).toHaveTextContent('写周报'));
    fireEvent.click(screen.getByTestId('task-widget-expand'), { detail: 1 });
    const block = await screen.findByTestId('pomodoro-focus-block-panel');

    await tick(2500);
    expect(pillTime()).toBe('24:58');
    expect(block.querySelector('.pc-ring-time')?.textContent).toBe('24:58');
  });

  it('F5 休息相位胶囊显示已过时间，同样随时钟推进', async () => {
    startPomodoroTest({
      phase: 'shortBreak',
      durationMs: 5 * 60_000,
      phaseEndsAt: TEST_NOW + 5 * 60_000,
      remainingMs: 5 * 60_000,
    });
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-pill-goal')).toHaveTextContent('写周报'));
    expect(pillTime()).toBe('00:00');

    await tick(3000);
    expect(pillTime()).toBe('00:03');
  });
});

describe('卡 75852e5f：短休结束点击胶囊的展开高度回归', () => {
  const POMODORO_KEY = 'agentboard.home.pomodoro.v1';
  const SETTINGS = {
    focusMinutes: 25,
    shortBreakMinutes: 5,
    longBreakMinutes: 15,
    roundsPerLongBreak: 4,
    soundEnabled: true,
    soundId: 'chime',
    soundVolume: 60,
  };

  // 短休自然到期后 advancePhase 的落盘态：phase 仍是 shortBreak，只把 status 改成 awaiting。
  function seedBreakEnded(): void {
    const now = Date.now();
    localStorage.setItem(POMODORO_KEY, JSON.stringify({
      version: 1,
      settings: SETTINGS,
      session: {
        id: 'p-1',
        goalId: 'g1',
        goalText: '小组年报',
        round: 1,
        phase: 'shortBreak',
        status: 'awaiting',
        durationMs: 5 * 60_000,
        phaseStartedAt: now,
        phaseEndsAt: null,
        remainingMs: 0,
        startedAt: now,
        notifiedFor: `p-1:shortBreak:${now}`,
      },
      focusCounts: {},
      lastCompletedAt: null,
    }));
  }

  // 胶囊态原生窗口只有 28px：content 是 shell 里 min-height:0 的滚动盒，盒子高被夹到只剩
  // 上下 padding（CDP 实测 24），而 scrollHeight 仍是内容自然高（CDP 实测 706）。
  // 按这组真实数值桩，才能区分「自指测量」与「自然高测量」。
  function stubPanelHeights(naturalStart: number) {
    const content = screen.getByTestId('task-widget-content');
    const toolbar = document.querySelector<HTMLElement>('.task-widget-toolbar');
    expect(toolbar).not.toBeNull();
    let natural = naturalStart;
    vi.spyOn(content, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 400, 24));
    Object.defineProperty(content, 'scrollHeight', { configurable: true, get: () => natural });
    vi.spyOn(toolbar as HTMLElement, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 400, 32));
    return {
      setNatural(next: number) { natural = next; },
      content,
    };
  }

  async function expandCapsule() {
    fireEvent.pointerDown(screen.getByTestId('task-widget-expand'), { button: 0, pointerId: 1 });
    fireEvent.pointerUp(screen.getByTestId('task-widget-expand'), { pointerId: 1 });
    fireEvent.click(screen.getByTestId('task-widget-expand'), { detail: 1 });
  }

  it('短休结束时胶囊仍是待开始态，点左侧展开不会推进番茄钟', async () => {
    seedBreakEnded();
    renderWidget();
    await screen.findByTestId('task-widget-pill');
    expect(screen.getByTestId('task-widget-pill-goal')).toHaveTextContent('小组年报');
    expect(screen.getByTestId('task-widget-pill-badge')).toHaveTextContent('待开始');

    expandCapsule();

    expect(screen.getByTestId('task-widget')).toHaveAttribute('data-expanded', 'true');
    const store = JSON.parse(localStorage.getItem(POMODORO_KEY) ?? '{}');
    expect(store.session.phase).toBe('shortBreak');
    expect(store.session.status).toBe('awaiting');
  });

  it('展开高度取滚动区自然高，而不是被原生窗口夹住的盒子高', async () => {
    seedBreakEnded();
    renderWidget();
    await screen.findByTestId('task-widget-pill');
    stubPanelHeights(432);

    expandCapsule();

    // 32 工具条 + 432 内容自然高；旧实现量盒子高会得到 24，原生窗口被改成 400x24 → 浮窗看不见
    expect(invoke).toHaveBeenLastCalledWith('set_widget_compact', { compact: false, height: 464 });
  });

  it('内容自然高超过上限时夹紧到浮窗最大高', async () => {
    seedBreakEnded();
    renderWidget();
    await screen.findByTestId('task-widget-pill');
    stubPanelHeights(900);

    expandCapsule();

    expect(invoke).toHaveBeenLastCalledWith('set_widget_compact', { compact: false, height: 700 });
  });

  it('展开后内容增长会重发高度，即使盒子高仍被窗口夹住（ResizeObserver 看不到）', async () => {
    seedBreakEnded();
    renderWidget();
    await screen.findByTestId('task-widget-pill');
    const probe = stubPanelHeights(432);

    expandCapsule();
    expect(invoke).toHaveBeenLastCalledWith('set_widget_compact', { compact: false, height: 464 });
    invoke.mockClear();

    act(() => {
      probe.setNatural(612);
      const row = document.createElement('div');
      row.textContent = '新增目标行';
      probe.content.appendChild(row);
    });
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    });

    expect(invoke).toHaveBeenLastCalledWith('set_widget_compact', { compact: false, height: 644 });
  });
});
