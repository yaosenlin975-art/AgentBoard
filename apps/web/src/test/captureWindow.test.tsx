/**
 * capture 浮窗（卡 9ae978b8）：工作区必选、一次 draft 请求、单卡直建、多卡编辑器、适配器失败保留输入。
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CaptureWindow } from '../components/capture/CaptureWindow';
import { useAppStore } from '../state/appStore';
import { TOAST_CHANNEL_KEY } from '../lib/toast';
import { server } from './server';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
let invokeMock: ReturnType<typeof vi.fn>;

function installTauri(
  selection: { pngDataUrl: string; width?: number; height?: number; selection?: { x: number; y: number; width: number; height: number } } | null = null,
  availability: { available: boolean; maxImageDimension: number } = { available: true, maxImageDimension: 4096 },
  replay: Record<string, unknown> | null = null,
): void {
  invokeMock = vi.fn(async (command: string) => {
    if (command === 'capture_selection') return selection;
    if (command === 'ocr_available') return availability;
    if (command === 'capture_ocr_replay') return replay;
    return undefined;
  });
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = { invoke: invokeMock };
}
const WORKSPACES = [
  { id: 'ws-1', name: '任务看板', path: 'D:/ws/board' },
  { id: 'ws-2', name: '另一个项目', path: 'D:/ws/other' },
];

function draftCard(localId: string, title: string): Record<string, unknown> {
  return { local_id: localId, title, description: `## 要求\n${title}`, labels: [], warnings: [] };
}

function mockDraft(cards: Record<string, unknown>[], status = 200): void {
  server.use(http.post('/api/issues/draft', () => HttpResponse.json({ cards }, { status })));
}

function renderWindow(
  selection: { pngDataUrl: string; width?: number; height?: number; selection?: { x: number; y: number; width: number; height: number } } | null = null,
  availability: { available: boolean; maxImageDimension: number } = { available: true, maxImageDimension: 4096 },
  replay: Record<string, unknown> | null = null,
): void {
  installTauri(selection, availability, replay);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <CaptureWindow />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  // 卡 ce3feee2 D：标注导出走 canvas；jsdom 无 2D 上下文，用记录型 Proxy 顶住，toDataURL 回读位图尺寸。
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
    const store: Record<PropertyKey, unknown> = {};
    return new Proxy(store, {
      get: (target, prop) => (prop in target ? target[prop] : () => undefined),
      set: (target, prop, value) => {
        target[prop] = value;
        return true;
      },
    }) as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function toDataUrlStub(this: HTMLCanvasElement) {
    return `data:image/png;base64,${this.width}x${this.height}`;
  });
  // 卡 8b725e09：jsdom 不加载图片资源，readCaptureEditor 依赖 naturalWidth/Height；stub 立即 onload 的 Image。
  vi.stubGlobal('Image', class {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    naturalWidth = 1280;
    naturalHeight = 800;
    set src(value: string) {
      queueMicrotask(() => { if (value === PNG) this.onload?.(); else this.onerror?.(); });
    }
  });
  server.use(
    http.get('/api/workspaces', () => HttpResponse.json(WORKSPACES)),
    http.post('/api/workspaces/:workspaceId/attachments', () =>
      HttpResponse.json({
        id: 'att-1',
        workspace_id: 'ws-1',
        file_name: 'capture.png',
        mime_type: 'image/png',
        size_bytes: 1,
        status: 'staged',
        expires_at: 1,
        download_url: '/api/workspaces/ws-1/attachments/att-1',
      })),
  );
});

afterEach(() => {
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('capture 工具栏', () => {
  it('共享字段保留 OCR/图片；未选工作区不提交，选定后附件和文字一起落库', async () => {
    const created: Record<string, unknown>[] = [];
    server.use(http.post('/api/issues', async ({ request }) => {
      created.push(await request.json() as Record<string, unknown>);
      return HttpResponse.json({ id: 'new-1', title: '识别标题', labels: [] }, { status: 201 });
    }));
    renderWindow(null, { available: true, maxImageDimension: 4096 }, { text: '识别标题\n识别正文', imagePath: PNG });
    const title = await screen.findByTestId('new-issue-title');
    await waitFor(() => expect(title).toHaveValue('识别标题'));
    expect(screen.getByTestId('new-issue-submit')).toBeDisabled();
    expect(screen.queryByTestId('modal-overlay')).toBeNull();
    await userEvent.selectOptions(screen.getByTestId('new-issue-workspace'), 'ws-1');
    await waitFor(() => expect(screen.getByTestId('new-issue-submit')).toBeEnabled());
    await userEvent.click(screen.getByTestId('new-issue-submit'));
    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]).toMatchObject({ workspace_id: 'ws-1', title: '识别标题', priority: '中', attachment_ids: ['att-1'] });
    expect(created[0]?.description).toContain('识别正文');
    expect(created[0]?.description).toContain('/api/workspaces/ws-1/attachments/att-1');
  });

  it('OCR失败/不可用仍可编辑同一表单，不另开新任务窗', async () => {
    renderWindow(null, { available: false, maxImageDimension: 4096 }, { error: '识别失败' });
    expect(await screen.findByTestId('capture-ocr-unavailable')).toBeInTheDocument();
    expect(await screen.findByTestId('capture-ocr-error')).toHaveTextContent('识别失败');
    await userEvent.type(screen.getByTestId('new-issue-title'), '手动标题');
    expect(screen.getByTestId('new-issue-title')).toHaveValue('手动标题');
    expect(invokeMock).not.toHaveBeenCalledWith('open_new_issue_window', expect.anything());
  });

  it('工具栏关闭按钮调用 capture_close', async () => {
    renderWindow();
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('capture_selection'));

    const close = screen.getByTestId('new-issue-window-close');
    expect(close).toHaveAttribute('aria-label', '关闭');
    await userEvent.click(close);
    expect(invokeMock).toHaveBeenCalledWith('capture_close');
  });

  it('选择尺寸截图后进入全屏 1:1 标注编辑器（无小面板壳，含选区尺寸标签）', async () => {
    renderWindow({
      pngDataUrl: PNG,
      width: 100,
      height: 80,
      selection: { x: 10, y: 12, width: 60, height: 40 },
    });
    await waitFor(() => expect(screen.getByTestId('capture-editor-canvas')).toBeInTheDocument());
    // Image.onload 是微任务：先把它跑完再结束用例，否则测试结束后会落到真实 getContext。
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByTestId('capture-editor-toolbar')).toBeInTheDocument();
    // 卡 21532a1c：不再有小面板壳，编辑层铺满窗口
    expect(screen.queryByTestId('capture-editor-panel')).toBeNull();
    // 尺寸标签显示选区图片像素尺寸
    expect(screen.getByTestId('capture-editor-size').textContent).toBe('60 x 40');
  });

  it('点 √ 完成截图：裁图回表单并通知壳侧缩成浮窗（capture_show_form）', async () => {
    renderWindow({
      pngDataUrl: PNG,
      width: 100,
      height: 80,
      selection: { x: 10, y: 12, width: 60, height: 40 },
    });
    await waitFor(() => expect(screen.getByTestId('capture-editor-canvas')).toBeInTheDocument());
    await act(async () => { await Promise.resolve(); });
    // jsdom 的 2D context / toDataURL 不可用：给 confirm 的离屏裁图桩掉
    const ctx = { drawImage: vi.fn(), clearRect: vi.fn() };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(PNG);
    fireEvent.click(screen.getByTestId('capture-editor-confirm'));
    await waitFor(() => expect(screen.getByTestId('capture-window')).toBeInTheDocument());
    expect(invokeMock).toHaveBeenCalledWith('capture_show_form');
    // √ 是图标按钮，语义走 aria-label
    expect(screen.queryByTestId('capture-editor-confirm')).toBeNull();
    expect(invokeMock).toHaveBeenCalledWith('capture_selection');
  });

  it('工具按钮只有图标，语义走 aria-label / title', async () => {
    renderWindow({
      pngDataUrl: PNG,
      width: 100,
      height: 80,
      selection: { x: 10, y: 12, width: 60, height: 40 },
    });
    await waitFor(() => expect(screen.getByTestId('capture-editor-canvas')).toBeInTheDocument());
    const labels: Record<string, string> = { ellipse: '圈选', rect: '框选', text: '文字', arrow: '箭头' };
    for (const [tool, label] of Object.entries(labels)) {
      const button = screen.getByTestId(`capture-tool-${tool}`);
      expect(button).toHaveAttribute('aria-label', label);
      expect(button).toHaveAttribute('title', label);
      expect(button.textContent).toBe('');
      expect(button.querySelector('svg')).not.toBeNull();
    }
    expect(screen.getByTestId('capture-tool-select')).toHaveAttribute('aria-label', '选择标注');
    await act(async () => { await Promise.resolve(); });
  });

  // ---- 卡 6338c169：编辑器取消 = 终止整个截图流程（关窗清状态），不带原图进表单 ----

  const EDITOR_SELECTION = {
    pngDataUrl: PNG,
    width: 100,
    height: 80,
    selection: { x: 10, y: 12, width: 60, height: 40 },
  } as const;

  async function renderEditorStage() {
    renderWindow(EDITOR_SELECTION);
    await waitFor(() => expect(screen.getByTestId('capture-editor-canvas')).toBeInTheDocument());
    await act(async () => { await Promise.resolve(); });
  }

  it('编辑器 × 取消：invoke capture_close 终止流程，不进表单、不 show_capture_form', async () => {
    await renderEditorStage();
    fireEvent.click(screen.getByTestId('capture-editor-cancel'));
    expect(invokeMock).toHaveBeenCalledWith('capture_close');
    expect(invokeMock).not.toHaveBeenCalledWith('capture_show_form');
    // 终止后编辑器卸载；表单字段不出现（窗口关闭由壳侧执行，jsdom 里组件树仍在）
    await waitFor(() => expect(screen.queryByTestId('capture-editor-canvas')).toBeNull());
    expect(screen.queryByTestId('new-issue-description')).toBeNull();
  });

  it('编辑器阶段 Esc（非输入焦点）：与 × 同义终止流程', async () => {
    await renderEditorStage();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(invokeMock).toHaveBeenCalledWith('capture_close');
    expect(invokeMock).not.toHaveBeenCalledWith('capture_show_form');
    await waitFor(() => expect(screen.queryByTestId('capture-editor-canvas')).toBeNull());
  });

  it('文字标注输入框内 Esc：只退出文字编辑，不终止流程（属性：输入焦点豁免）', async () => {
    await renderEditorStage();
    fireEvent.click(screen.getByTestId('capture-tool-text'));
    const canvas = screen.getByTestId('capture-editor-canvas');
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 80));
    fireEvent.pointerDown(canvas, { clientX: 30, clientY: 30, pointerId: 1, buttons: 1 });
    const input = await screen.findByTestId('capture-editor-text-input');
    fireEvent.keyDown(input, { key: 'Escape', bubbles: true });
    await waitFor(() => expect(screen.queryByTestId('capture-editor-text-input')).toBeNull());
    expect(invokeMock).not.toHaveBeenCalledWith('capture_close');
    expect(screen.getByTestId('capture-editor-canvas')).toBeInTheDocument();
  });

  it('表单阶段 Esc 不终止流程（监听只在编辑器阶段挂载）', async () => {
    renderWindow(null);
    await waitFor(() => expect(screen.getByTestId('new-issue-description')).toBeInTheDocument());
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(invokeMock).not.toHaveBeenCalledWith('capture_close');
  });
});

describe('卡 c03ed895：截图表单与新建任务浮窗同一套', () => {
  it('共用 NewIssueSurface 壳：标题「新建任务」与关闭按钮一致，默认工作区取持久化选中', async () => {
    useAppStore.setState({ workspaceId: 'ws-2' });
    renderWindow();
    await waitFor(() => expect(screen.getByTestId('new-issue-form')).toBeInTheDocument());
    // 同一套壳：section aria-label + 关闭按钮；截图特有内容只作为额外字段追加
    expect(screen.getByRole('region', { name: '新建任务' })).toBeInTheDocument();
    expect(screen.getByTestId('new-issue-window-close')).toBeInTheDocument();
    // 默认工作区与浮窗同源（appStore 持久化选中），不再强制空白重选
    await waitFor(() => expect(screen.getByTestId('new-issue-workspace')).toHaveValue('ws-2'));
  });

  it('截图建单成功：提示投主窗（不在会关闭的截图窗里自弹）', async () => {
    server.use(http.post('/api/issues', () => HttpResponse.json({ id: 'new-1', title: '识别标题', labels: [] }, { status: 201 })));
    renderWindow();
    await waitFor(() => expect(screen.getByTestId('new-issue-form')).toBeInTheDocument());
    await userEvent.selectOptions(screen.getByTestId('new-issue-workspace'), 'ws-1');
    await userEvent.type(screen.getByTestId('new-issue-title'), '截图任务');
    await userEvent.click(screen.getByTestId('new-issue-submit'));
    await waitFor(() => expect(JSON.parse(localStorage.getItem(TOAST_CHANNEL_KEY) ?? 'null')).toMatchObject({ message: '「截图任务」任务创建完成' }));
    expect(screen.queryByTestId('toast')).not.toBeInTheDocument();
  });
});
