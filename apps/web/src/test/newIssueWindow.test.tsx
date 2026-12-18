/**
 * 卡 6338c169：new-issue 独立浮窗（/new-issue）。
 * - 默认工作区取 localStorage 持久化选中；无选中/已归档回退第一个未归档（属性穷举）；
 * - 复用共享 NewIssueDialog 表单（new-issue-form 可见、可输入标题）；
 * - ✕ / 表单取消 / Esc → invoke close_new_issue_window（销毁窗，下次热键全新表单）；
 * - 加载态 / 错误态（可重试）/ 全归档空态覆盖。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import type { Workspace } from '@agentboard/shared';
import { NewIssueWindow, pickDefaultWorkspace } from '../components/newIssue/NewIssueWindow';
import { useAppStore } from '../state/appStore';
import { resetOverlays } from '../state/overlayStore';
import { server } from './server';

let invokeMock: ReturnType<typeof vi.fn>;

function installTauri(): void {
  invokeMock = vi.fn(async () => undefined);
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = { invoke: invokeMock };
}

const WS: Workspace[] = [
  { id: 'ws-1', name: '主项目', path: 'D:/main', created_at: 1 },
  { id: 'ws-2', name: '第二个', path: 'D:/second', created_at: 2 },
];

function renderWindow() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <NewIssueWindow />
    </QueryClientProvider>,
  );
}

/** 只数 start_dragging：同一浮窗里 close_new_issue_window 等命令共用同一个 invokeMock。 */
const dragCalls = (): number => invokeMock.mock.calls.filter(([command]) => command === 'plugin:window|start_dragging').length;

beforeEach(() => {
  localStorage.clear();
  resetOverlays();
  useAppStore.setState({ workspaceId: null });
  installTauri();
  server.use(http.get('/api/workspaces', () => HttpResponse.json(WS)));
});

afterEach(() => {
  window.history.replaceState({}, '', '/');
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  vi.restoreAllMocks();
});

describe('pickDefaultWorkspace（属性穷举：persisted × 归档组合）', () => {
  const archived = (w: Workspace): Workspace => ({ ...w, archived_at: 5 });
  const cases: Array<{ list: Workspace[]; persisted: string | null; expected: string }> = [
    { list: WS, persisted: 'ws-2', expected: 'ws-2' }, // 持久化命中且未归档 → 用它
    { list: WS, persisted: 'ws-1', expected: 'ws-1' },
    { list: WS, persisted: null, expected: 'ws-1' }, // 无持久化 → 第一个未归档
    { list: WS, persisted: 'gone', expected: 'ws-1' }, // 持久化 id 不在列表 → 回退
    { list: [archived(WS[0]!), WS[1]!], persisted: 'ws-1', expected: 'ws-2' }, // 持久化已归档 → 跳过
    { list: [archived(WS[0]!), archived(WS[1]!)], persisted: 'ws-1', expected: '' }, // 全归档 → 空
    { list: [], persisted: 'ws-1', expected: '' }, // 空列表 → 空
    { list: [], persisted: null, expected: '' },
  ];
  for (const { list, persisted, expected } of cases) {
    it(`persisted=${persisted} active=${list.filter((w) => w.archived_at == null).length}/${list.length} → ${expected || "''"}`, () => {
      expect(pickDefaultWorkspace(list, persisted)).toBe(expected);
    });
  }

  it('属性：有限工作区集合的所有归档掩码均优先已选活动区，否则回退首个活动区', () => {
    const catalog: Workspace[] = [
      { id: 'p0', name: '零', path: 'D:/p0', created_at: 0 },
      { id: 'p1', name: '一', path: 'D:/p1', created_at: 1 },
      { id: 'p2', name: '二', path: 'D:/p2', created_at: 2 },
    ];
    for (let archivedMask = 0; archivedMask < 1 << catalog.length; archivedMask += 1) {
      const list = catalog.map((workspace, index) => archivedMask & (1 << index)
        ? { ...workspace, archived_at: index + 1 }
        : workspace);
      const activeIds = list.filter((workspace) => workspace.archived_at == null).map((workspace) => workspace.id);
      for (const persisted of [null, ...catalog.map((workspace) => workspace.id), 'missing']) {
        const expected = persisted !== null && activeIds.includes(persisted) ? persisted : activeIds[0] ?? '';
        expect(pickDefaultWorkspace(list, persisted)).toBe(expected);
      }
    }
  });
});

describe('NewIssueWindow', () => {
  it('挂载后复用共享表单：默认工作区回填持久化选中，标题可输入', async () => {
    useAppStore.setState({ workspaceId: 'ws-2' });
    renderWindow();
    await waitFor(() => expect(screen.getByTestId('new-issue-form')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('new-issue-workspace')).toHaveValue('ws-2'));
    await userEvent.type(screen.getByTestId('new-issue-title'), '热键建单草稿');
    expect(screen.getByTestId('new-issue-title')).toHaveValue('热键建单草稿');
    // 挂载不触发任何壳侧关闭
    expect(invokeMock).not.toHaveBeenCalledWith('close_new_issue_window');
  });

  it('✕ 关闭浮窗：invoke close_new_issue_window（销毁，非隐藏）', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByTestId('new-issue-form')).toBeInTheDocument());
    await userEvent.click(screen.getByTestId('new-issue-window-close'));
    expect(invokeMock).toHaveBeenCalledWith('close_new_issue_window');
  });

  it('表单 Esc（Modal 顶层）同样销毁浮窗', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByTestId('new-issue-form')).toBeInTheDocument());
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('close_new_issue_window'));
  });

  it.each([
    ['ws-2', WS, 'ws-2'],
    ['gone', WS, 'ws-1'],
    ['ws-1', [{ ...WS[0]!, archived_at: 9 }, WS[1]!], 'ws-2'],
    [null, [], ''],
  ] as const)('延迟列表到达前可编辑且不上传；persisted=%s安全回填%s', async (persisted, list, expected) => {
    useAppStore.setState({ workspaceId: persisted });
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    let uploads = 0;
    server.use(
      http.get('/api/workspaces', async () => { await pending; return HttpResponse.json(list); }),
      http.post('/api/workspaces/:id/attachments', () => { uploads += 1; return HttpResponse.json({}); }),
    );
    renderWindow();
    const title = screen.getByTestId('new-issue-title');
    fireEvent.change(title, { target: { value: '冷启动草稿' } });
    expect(screen.getByText('正在加载工作区…')).toBeInTheDocument();
    expect(screen.getByTestId('new-issue-submit')).toBeDisabled();
    fireEvent.drop(screen.getByTestId('new-issue-dropzone'), { dataTransfer: { files: [new File(['image'], 'a.png', { type: 'image/png' })] } });
    expect(uploads).toBe(0);
    await act(async () => { release(); await pending; });
    await waitFor(() => expect(screen.queryByText('正在加载工作区…')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('new-issue-workspace')).toHaveValue(expected));
    expect(title).toHaveValue('冷启动草稿');
    if (expected) await waitFor(() => expect(screen.getByTestId('new-issue-submit')).toBeEnabled());
    else expect(screen.getByTestId('new-issue-submit')).toBeDisabled();
  });

  it('工作区失败保留可编辑表单；重试后草稿保留并恢复创建', async () => {
    let fail = true;
    server.use(http.get('/api/workspaces', () => fail
      ? HttpResponse.json({ error: 'boom' }, { status: 500 })
      : HttpResponse.json(WS)));
    renderWindow();
    fireEvent.change(screen.getByTestId('new-issue-title'), { target: { value: '失败期间的草稿' } });
    await screen.findByRole('alert');
    expect(screen.getByTestId('new-issue-submit')).toBeDisabled();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => expect(screen.getByTestId('new-issue-submit')).toBeEnabled());
    expect(screen.getByTestId('new-issue-title')).toHaveValue('失败期间的草稿');
  });

  it('全部工作区已归档：保留草稿表单但禁止提交', async () => {
    server.use(http.get('/api/workspaces', () => HttpResponse.json(WS.map((w) => ({ ...w, archived_at: 9 })))));
    renderWindow();
    await waitFor(() => expect(screen.getByTestId('new-issue-window-empty')).toBeInTheDocument());
    expect(screen.getByTestId('new-issue-form')).toBeInTheDocument();
    expect(screen.getByTestId('new-issue-submit')).toBeDisabled();
  });

  // 卡 94f7e786：浮窗 560×720 里表单内容高度 < 窗口高度 → 底部大片空白。
  // 修法是把「铺满链」补齐：section 撑满窗口高度并按列分配余量 → form 吃掉余量 → 描述框吸收余量。
  // 三环缺一环，页脚就会离开窗口底部（实测空白 130px → 20px，20px 即 section 的 p-5 下内边距）。
  it('铺满链完整：section 撑满窗口高、表单与描述框按列吃满余量（页脚贴底）', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByTestId('new-issue-form')).toBeInTheDocument());
    const section = screen.getByRole('region', { name: '新建任务' });
    const form = screen.getByTestId('new-issue-form');
    const descriptionLabel = screen.getByTestId('new-issue-description').closest('label');
    expect([...section.classList].filter((c) => ['flex', 'min-h-full', 'flex-col'].includes(c))).toHaveLength(3);
    expect([...form.classList].filter((c) => ['flex', 'flex-1', 'flex-col'].includes(c))).toHaveLength(3);
    expect(descriptionLabel).not.toBeNull();
    expect([...(descriptionLabel as HTMLLabelElement).classList].filter((c) => ['flex', 'flex-1', 'flex-col'].includes(c))).toHaveLength(3);
    expect(screen.getByTestId('new-issue-description')).toHaveClass('flex-1');
  });

  // 卡 95f9fcc5：data-tauri-drag-region 只认事件目标自身，标题栏空白区按不动；
  // 显式 start_dragging 才是可验证的拖动路径，控件与右键不得触发。
  it('标题栏空白处按下左键显式调用 start_dragging', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByTestId('new-issue-form')).toBeInTheDocument());
    const header = screen.getByRole('region', { name: '新建任务' }).querySelector('header');
    expect(header).not.toBeNull();
    fireEvent.pointerDown(header!, { button: 0 });
    expect(invokeMock).toHaveBeenCalledWith('plugin:window|start_dragging');
  });

  it('标题栏内关闭按钮按下不触发拖动', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByTestId('new-issue-form')).toBeInTheDocument());
    fireEvent.pointerDown(screen.getByTestId('new-issue-window-close'), { button: 0 });
    expect(invokeMock).not.toHaveBeenCalledWith('plugin:window|start_dragging');
  });

  it('标题栏右键不触发拖动', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByTestId('new-issue-form')).toBeInTheDocument());
    const header = screen.getByRole('region', { name: '新建任务' }).querySelector('header');
    fireEvent.pointerDown(header!, { button: 2 });
    expect(invokeMock).not.toHaveBeenCalledWith('plugin:window|start_dragging');
  });

  it('子任务加载态自绘标题栏同样可拖动', async () => {
    window.history.replaceState({}, '', '/?parent=issue-1');
    renderWindow();
    const bar = screen.getByText('AgentBoard 新建任务').closest('div');
    expect(bar).not.toBeNull();
    fireEvent.pointerDown(bar!, { button: 0 });
    expect(invokeMock).toHaveBeenCalledWith('plugin:window|start_dragging');
  });

  // 卡 67a898a2：拖动原先只挂标题栏，section 内边距 / 字段间隙 / 页边留白按不动；
  // 修法是整窗容器（main）兜底，交互控件仍由 startWindowDrag 的控件过滤拦下。
  it('section 外层页边留白按下左键调用 start_dragging', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByTestId('new-issue-form')).toBeInTheDocument());
    fireEvent.pointerDown(screen.getByTestId('new-issue-window'), { button: 0 });
    expect(dragCalls()).toBe(1);
  });

  it('section 内边距与标题栏下间隙按下左键调用 start_dragging', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByTestId('new-issue-form')).toBeInTheDocument());
    fireEvent.pointerDown(screen.getByRole('region', { name: '新建任务' }), { button: 0 });
    expect(dragCalls()).toBe(1);
  });

  it('表单字段间空白按下左键调用 start_dragging', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByTestId('new-issue-form')).toBeInTheDocument());
    fireEvent.pointerDown(screen.getByTestId('new-issue-form'), { button: 0 });
    expect(dragCalls()).toBe(1);
  });

  it('标题栏按下只发一次 start_dragging（冒泡到整窗容器不重复）', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByTestId('new-issue-form')).toBeInTheDocument());
    fireEvent.pointerDown(screen.getByRole('region', { name: '新建任务' }).querySelector('header')!, { button: 0 });
    expect(dragCalls()).toBe(1);
  });

  it('交互控件（输入框 / 文本域 / 按钮 / 下拉）按下不触发拖动', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByTestId('new-issue-form')).toBeInTheDocument());
    for (const testId of ['new-issue-title', 'new-issue-description', 'new-issue-workspace', 'new-issue-submit']) {
      fireEvent.pointerDown(screen.getByTestId(testId), { button: 0 });
    }
    expect(dragCalls()).toBe(0);
  });

  it('留白处右键不触发拖动', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByTestId('new-issue-form')).toBeInTheDocument());
    fireEvent.pointerDown(screen.getByTestId('new-issue-window'), { button: 2 });
    expect(dragCalls()).toBe(0);
  });

  it('无 __TAURI_INTERNALS__（浏览器调试）留白按下静默不抛错', async () => {
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    renderWindow();
    await waitFor(() => expect(screen.getByTestId('new-issue-form')).toBeInTheDocument());
    expect(() => fireEvent.pointerDown(screen.getByTestId('new-issue-window'), { button: 0 })).not.toThrow();
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
