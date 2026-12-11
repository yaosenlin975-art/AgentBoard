/**
 * capture 浮窗（卡 9ae978b8）：工作区必选、一次 draft 请求、单卡直建、多卡编辑器、适配器失败保留输入。
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CaptureWindow } from '../components/capture/CaptureWindow';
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
  it('工具栏关闭按钮调用 capture_close', async () => {
    renderWindow();
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('capture_selection'));

    const close = screen.getByTestId('capture-close');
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
});
