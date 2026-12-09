/**
 * capture 浮窗（卡 9ae978b8）：工作区必选、一次 draft 请求、单卡直建、多卡编辑器、适配器失败保留输入。
 */
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CaptureWindow } from '../components/capture/CaptureWindow';
import { server } from './server';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
let invokeMock: ReturnType<typeof vi.fn>;

function installTauri(
  selection: { pngDataUrl: string; width?: number; height?: number } | null = null,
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
  selection: { pngDataUrl: string; width?: number; height?: number } | null = null,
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
});

describe('capture 浮窗', () => {
  it('列出全部工作区；默认手动创建，切到智能后生成按钮随文本与工作区启用', async () => {
    mockDraft([draftCard('c1', '标题')]);
    renderWindow();

    // 卡 ce3feee2 C：默认手动，只有直建按钮，无生成按钮
    expect(screen.getByTestId('capture-mode-manual')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('capture-create-direct')).toBeInTheDocument();
    expect(screen.queryByTestId('capture-generate')).not.toBeInTheDocument();
    expect(await screen.findByRole('option', { name: '任务看板' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '另一个项目' })).toBeInTheDocument();

    await userEvent.click(screen.getByTestId('capture-mode-smart'));
    const generate = screen.getByTestId('capture-generate');
    expect(generate).toBeDisabled();

    await userEvent.type(screen.getByTestId('capture-requirement'), '截图里的需求');
    expect(generate).toBeDisabled();

    await userEvent.selectOptions(screen.getByTestId('capture-workspace'), 'ws-1');
    expect(generate).toBeEnabled();
    expect(screen.getByTestId('capture-workspace')).toHaveValue('ws-1');
  });

  it('点生成恰好发一次 draft 请求（body 含 requirement 与 workspace），单卡直接建卡并提示', async () => {
    let draftCount = 0;
    let draftBody: Record<string, unknown> | null = null;
    const created: Record<string, unknown>[] = [];
    server.use(
      http.post('/api/issues/draft', async ({ request }) => {
        draftCount += 1;
        draftBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ cards: [draftCard('c1', '直接建卡')] });
      }),
      http.post('/api/issues', async ({ request }) => {
        created.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({ id: 'new-1' });
      }),
    );
    renderWindow();
    await userEvent.click(screen.getByTestId('capture-mode-smart'));

    await userEvent.type(screen.getByTestId('capture-requirement'), '1. 直接建卡');
    await userEvent.selectOptions(screen.getByTestId('capture-workspace'), 'ws-1');
    await userEvent.click(screen.getByTestId('capture-generate'));

    await waitFor(() => expect(screen.getByTestId('capture-status')).toHaveTextContent('已创建任务：直接建卡'));
    expect(draftCount).toBe(1);
    expect(draftBody).toMatchObject({ workspace_id: 'ws-1', adapter: 'opencode' });
    expect(String(draftBody!.requirement)).toContain('1. 直接建卡');
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ workspace_id: 'ws-1', title: '直接建卡' });
  });

  it('多卡响应进多卡编辑器，取消一张后只创建其余卡', async () => {
    mockDraft([draftCard('c1', '第一张'), draftCard('c2', '第二张')]);
    const created: Record<string, unknown>[] = [];
    server.use(http.post('/api/issues', async ({ request }) => {
      created.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json({ id: `new-${created.length}` });
    }));
    renderWindow();
    await userEvent.click(screen.getByTestId('capture-mode-smart'));

    await userEvent.type(screen.getByTestId('capture-requirement'), '1. 第一张\n2. 第二张');
    await userEvent.selectOptions(screen.getByTestId('capture-workspace'), 'ws-1');
    await userEvent.click(screen.getByTestId('capture-generate'));

    await waitFor(() => expect(screen.getByTestId('draft-cards')).toBeInTheDocument());
    expect(screen.getByTestId('draft-card-title-c1')).toHaveValue('第一张');
    expect(screen.getByTestId('draft-card-title-c2')).toHaveValue('第二张');
    expect(screen.getByTestId('capture-status')).toHaveTextContent('2 张草稿卡');

    await userEvent.click(screen.getByTestId('draft-card-cancel-c2'));
    await waitFor(() => expect(screen.getByTestId('draft-cards-create')).toHaveTextContent('创建 1 张'));
    await userEvent.click(screen.getByTestId('draft-cards-create'));

    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]).toMatchObject({ title: '第一张' });
    expect(screen.getByTestId('draft-cards-result')).toHaveTextContent('成功 1 / 失败 0');
  });

  it('截图先上传成附件，单卡创建时带 attachment_ids 与正文图片引用', async () => {
    mockDraft([draftCard('c1', '带截图的任务')]);
    let uploadCount = 0;
    const created: Record<string, unknown>[] = [];
    server.use(
      http.post('/api/workspaces/:workspaceId/attachments', async ({ request }) => {
        uploadCount += 1;
        expect(request.headers.get('content-type')).toBe('image/png');
        expect(request.headers.get('x-file-name')).toBe('capture.png');
        const bytes = new Uint8Array(await request.arrayBuffer());
        expect([...bytes.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
        return HttpResponse.json({
          id: 'att-9',
          workspace_id: 'ws-1',
          file_name: 'capture.png',
          mime_type: 'image/png',
          size_bytes: 70,
          status: 'staged',
          expires_at: 1,
          download_url: '/api/workspaces/ws-1/attachments/att-9',
        });
      }),
      http.post('/api/issues', async ({ request }) => {
        created.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({ id: 'new-9' });
      }),
    );
    renderWindow({ pngDataUrl: PNG });
    await userEvent.click(screen.getByTestId('capture-mode-smart'));

    await act(async () => {
      window.dispatchEvent(new CustomEvent('capture://ocr-ready', { detail: { text: '带截图的需求' } }));
    });
    await screen.findByRole('option', { name: '任务看板' });
    await waitFor(() => expect(screen.getByTestId('capture-thumbnail')).toHaveAttribute('src', PNG));
    await userEvent.selectOptions(screen.getByTestId('capture-workspace'), 'ws-1');
    await userEvent.click(screen.getByTestId('capture-generate'));

    await waitFor(() => expect(screen.getByTestId('capture-status')).toHaveTextContent('已创建任务：带截图的任务'));
    expect(uploadCount).toBe(1);
    expect(created[0]).toMatchObject({ workspace_id: 'ws-1', attachment_ids: ['att-9'] });
    expect(String(created[0]!.description)).toContain('![capture.png](/api/workspaces/ws-1/attachments/att-9)');
  });

  it('多卡也要带截图：每张草稿卡正文都插入图片引用', async () => {
    mockDraft([draftCard('c1', '第一张'), draftCard('c2', '第二张')]);
    const created: Record<string, unknown>[] = [];
    server.use(http.post('/api/issues', async ({ request }) => {
      created.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json({ id: `new-${created.length}` });
    }));
    renderWindow({ pngDataUrl: PNG });
    await userEvent.click(screen.getByTestId('capture-mode-smart'));

    await act(async () => {
      window.dispatchEvent(new CustomEvent('capture://ocr-ready', { detail: { text: '拆两条的需求' } }));
    });
    await screen.findByRole('option', { name: '任务看板' });
    await waitFor(() => expect(screen.getByTestId('capture-thumbnail')).toHaveAttribute('src', PNG));
    await userEvent.selectOptions(screen.getByTestId('capture-workspace'), 'ws-1');
    await userEvent.click(screen.getByTestId('capture-generate'));

    await waitFor(() => expect(screen.getByTestId('draft-cards')).toBeInTheDocument());
    expect((screen.getByTestId('draft-card-description-c1') as HTMLTextAreaElement).value)
      .toContain('![capture.png](/api/workspaces/ws-1/attachments/att-1)');
    await userEvent.click(screen.getByTestId('draft-cards-create'));
    await waitFor(() => expect(created).toHaveLength(2));
    for (const body of created) {
      expect(body.attachment_ids).toEqual(['att-1']);
      expect(String(body.description)).toContain('![capture.png](/api/workspaces/ws-1/attachments/att-1)');
    }
  });

  it('适配器失败显示可读错误，不清空文本与截图', async () => {
    server.use(http.post('/api/issues/draft', () =>
      HttpResponse.json({ error: { code: 'DRAFT_ADAPTER_FAILED', message: '适配器无响应' } }, { status: 502 }),
    ));
    renderWindow({ pngDataUrl: PNG });
    await userEvent.click(screen.getByTestId('capture-mode-smart'));

    await act(async () => {
      window.dispatchEvent(new CustomEvent('capture://ocr-ready', { detail: { text: '截图识别的需求' } }));
    });
    await waitFor(() => expect(screen.getByTestId('capture-thumbnail')).toHaveAttribute('src', PNG));
    expect(screen.getByTestId('capture-requirement')).toHaveValue('截图识别的需求');

    await userEvent.selectOptions(screen.getByTestId('capture-workspace'), 'ws-1');
    await userEvent.click(screen.getByTestId('capture-generate'));

    await waitFor(() => expect(screen.getByTestId('capture-error')).toHaveTextContent('适配器无响应'));
    expect(screen.getByTestId('capture-requirement')).toHaveValue('截图识别的需求');
    expect(screen.getByTestId('capture-thumbnail')).toHaveAttribute('src', PNG);
  });

  it('挂载时拉取 capture_selection；OCR 只给 text 时保留选区截图', async () => {
    renderWindow({ pngDataUrl: PNG });

    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('capture_selection'));
    await waitFor(() => expect(screen.getByTestId('capture-thumbnail')).toHaveAttribute('src', PNG));

    await act(async () => {
      window.dispatchEvent(new CustomEvent('capture://ocr-ready', { detail: { text: '只收到文本' } }));
    });
    expect(screen.getByTestId('capture-requirement')).toHaveValue('只收到文本');
    expect(screen.getByTestId('capture-thumbnail')).toHaveAttribute('src', PNG);
  });

  it('卡 ce3feee2 A/B：外框无描边，关闭为 ✕ 图标按钮且调用 capture_close', async () => {
    renderWindow();
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('capture_selection'));

    const card = screen.getByTestId('capture-card');
    expect(card.className).not.toContain('border');
    expect((card.firstElementChild as HTMLElement).className).not.toContain('border');

    const close = screen.getByTestId('capture-close');
    expect(close).toHaveAttribute('aria-label', '关闭');
    expect(close).toHaveAttribute('title', '关闭');
    expect(close.textContent).not.toContain('关闭');
    expect(close.querySelector('svg')).not.toBeNull();

    await userEvent.click(close);
    expect(invokeMock).toHaveBeenCalledWith('capture_close');
  });

  it('没有选区时不出缩略图，仍可手填文本生成', async () => {
    renderWindow();
    await userEvent.click(screen.getByTestId('capture-mode-smart'));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('capture_selection'));

    expect(screen.queryByTestId('capture-thumbnail')).not.toBeInTheDocument();
    await userEvent.type(screen.getByTestId('capture-requirement'), '手填需求');
    await userEvent.selectOptions(screen.getByTestId('capture-workspace'), 'ws-1');
    expect(screen.getByTestId('capture-generate')).toBeEnabled();
  });

  it('晚到 OCR 保留手填描述，只补空标题；切换模式不丢内容', async () => {
    renderWindow({ pngDataUrl: PNG });
    await waitFor(() => expect(screen.getByTestId('capture-ocr-status')).toHaveTextContent('OCR 识别中'));

    await userEvent.type(screen.getByTestId('capture-requirement'), '可先编辑');
    await act(async () => {
      window.dispatchEvent(new CustomEvent('capture://ocr-ready', { detail: { text: '截图 后 的需求' } }));
    });

    expect(screen.getByTestId('capture-requirement')).toHaveValue('可先编辑');
    expect(screen.getByTestId('capture-manual-title')).toHaveValue('截图 后 的需求');
    await userEvent.click(screen.getByTestId('capture-mode-smart'));
    expect(screen.getByTestId('capture-requirement')).toHaveValue('可先编辑');
    expect(screen.getByTestId('capture-ocr-status')).toHaveTextContent('OCR 已就绪');
    expect(screen.queryByTestId('capture-error')).not.toBeInTheDocument();
  });

  it('ocr-ready 失败事件显示可读失败态，保留已有文本与截图并给出关闭出口', async () => {
    renderWindow({ pngDataUrl: PNG });
    await act(async () => {
      window.dispatchEvent(new CustomEvent('capture://ocr-ready', { detail: { text: '截图识别的需求' } }));
    });
    await waitFor(() => expect(screen.getByTestId('capture-requirement')).toHaveValue('截图识别的需求'));

    await act(async () => {
      window.dispatchEvent(new CustomEvent('capture://ocr-ready', { detail: { error: 'OCR 引擎不可用，缺少语言包' } }));
    });

    expect(screen.getByTestId('capture-error')).toHaveTextContent('OCR 引擎不可用，缺少语言包');
    expect(screen.getByTestId('capture-requirement')).toHaveValue('截图识别的需求');
    expect(screen.getByTestId('capture-thumbnail')).toHaveAttribute('src', PNG);
    expect(screen.getByTestId('capture-retry')).toBeInTheDocument();
    expect(screen.getByTestId('capture-ocr-status')).toHaveTextContent('OCR 已就绪');
  });

  it('零行识别用 notice 而非错误；识别中 textarea 可编辑但禁止生成', async () => {
    renderWindow({ pngDataUrl: PNG });
    await userEvent.click(screen.getByTestId('capture-mode-smart'));
    await waitFor(() => expect(screen.getByTestId('capture-ocr-status')).toHaveTextContent('OCR 识别中'));

    await userEvent.type(screen.getByTestId('capture-requirement'), '手填内容');
    await userEvent.selectOptions(screen.getByTestId('capture-workspace'), 'ws-1');
    expect(screen.getByTestId('capture-requirement')).toHaveValue('手填内容');
    expect(screen.getByTestId('capture-generate')).toBeDisabled();

    await act(async () => {
      window.dispatchEvent(new CustomEvent('capture://ocr-ready', {
        detail: { text: '', notice: '未识别到文字，可手动输入' },
      }));
    });

    expect(screen.getByTestId('capture-status')).toHaveTextContent('未识别到文字，可手动输入');
    expect(screen.queryByTestId('capture-error')).not.toBeInTheDocument();
    expect(screen.getByTestId('capture-requirement')).toHaveValue('手填内容');
    expect(screen.getByTestId('capture-generate')).toBeEnabled();
  });

  it('ocr_available=false 时禁用 OCR 入口并给语言包安装指引', async () => {
    renderWindow({ pngDataUrl: PNG }, { available: false, maxImageDimension: 4096 });
    await waitFor(() => expect(screen.getByTestId('capture-ocr-unavailable')).toBeInTheDocument());

    expect(screen.getByTestId('capture-ocr-entry')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('capture-ocr-unavailable')).toHaveTextContent('请安装 OCR 语言包后重启应用');
    expect(screen.queryByTestId('capture-ocr-status')).not.toBeInTheDocument();
  });

  it('挂载时先拉取缓存重放（capture_ocr_replay），命中后直接填充文本', async () => {
    // 建窗竞态：事件没送达，壳侧缓存了结果；浮窗挂载后 fetch 命中。
    renderWindow({ pngDataUrl: PNG }, { available: true, maxImageDimension: 4096 }, { text: '竞态缓存的需求' });

    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('capture_ocr_replay'));
    await waitFor(() => expect(screen.getByTestId('capture-requirement')).toHaveValue('竞态缓存的需求'));
    expect(screen.getByTestId('capture-manual-title')).toHaveValue('竞态缓存的需求');
    expect(screen.getByTestId('capture-ocr-status')).toHaveTextContent('OCR 已就绪');
  });

  it('直接创建：绕过 draft，按手动标题建单卡并带截图附件', async () => {
    const created: Record<string, unknown>[] = [];
    let draftCount = 0;
    server.use(
      http.post('/api/issues/draft', () => {
        draftCount += 1;
        return HttpResponse.json({ cards: [draftCard('c1', '不该被调用')] });
      }),
      http.post('/api/issues', async ({ request }) => {
        created.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({ id: 'new-direct' });
      }),
    );
    renderWindow({ pngDataUrl: PNG });

    await act(async () => {
      window.dispatchEvent(new CustomEvent('capture://ocr-ready', { detail: { text: '首行标题\n第二行内容' } }));
    });
    await waitFor(() => expect(screen.getByTestId('capture-manual-title')).toHaveValue('首行标题'));
    await userEvent.selectOptions(screen.getByTestId('capture-workspace'), 'ws-1');
    await userEvent.click(screen.getByTestId('capture-create-direct'));

    await waitFor(() => expect(screen.getByTestId('capture-status')).toHaveTextContent('已创建任务：首行标题'));
    expect(draftCount).toBe(0);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ workspace_id: 'ws-1', title: '首行标题' });
    expect(String(created[0]!.description)).toContain('第二行内容');
    expect(String(created[0]!.description)).toContain('![capture.png](/api/workspaces/ws-1/attachments/att-1)');
    expect((created[0]! as { attachment_ids: string[] }).attachment_ids).toEqual(['att-1']);
    // 创建成功后输入清空，不再可再次直建
    expect(screen.getByTestId('capture-manual-title')).toHaveValue('');
    expect(screen.getByTestId('capture-create-direct')).toBeDisabled();
  });

  it('手动不等 OCR，可提交手填内容；晚到 OCR 不覆盖标题与描述', async () => {
    let created: Record<string, unknown> | undefined;
    server.use(http.post('/api/issues', async ({ request }) => {
      created = await request.json() as Record<string, unknown>;
      return HttpResponse.json({ id: 'manual-now', ...created });
    }));
    renderWindow({ pngDataUrl: PNG });
    await screen.findByTestId('capture-thumbnail');
    await userEvent.selectOptions(screen.getByTestId('capture-workspace'), 'ws-1');
    await userEvent.type(screen.getByTestId('capture-manual-title'), '手填标题');
    await userEvent.type(screen.getByTestId('capture-requirement'), '手填描述');
    expect(screen.getByTestId('capture-ocr-status')).toHaveTextContent('OCR 识别中');
    expect(screen.getByTestId('capture-create-direct')).toBeEnabled();
    await act(async () => {
      window.dispatchEvent(new CustomEvent('capture://ocr-ready', { detail: { text: '晚到 OCR' } }));
    });
    expect(screen.getByTestId('capture-manual-title')).toHaveValue('手填标题');
    expect(screen.getByTestId('capture-requirement')).toHaveValue('手填描述');
    await userEvent.click(screen.getByTestId('capture-create-direct'));
    await waitFor(() => expect(created?.title).toBe('手填标题'));
    expect(created?.description).toContain('手填描述');
  });

  it('OCR 仍运行时手动创建真的发出请求', async () => {
    let created: Record<string, unknown> | undefined;
    server.use(http.post('/api/issues', async ({ request }) => {
      created = await request.json() as Record<string, unknown>;
      return HttpResponse.json({ id: 'before-ocr', ...created });
    }));
    renderWindow({ pngDataUrl: PNG });
    await screen.findByTestId('capture-thumbnail');
    await userEvent.selectOptions(screen.getByTestId('capture-workspace'), 'ws-1');
    await userEvent.type(screen.getByTestId('capture-manual-title'), '不用等识别');
    expect(screen.getByTestId('capture-ocr-status')).toHaveTextContent('OCR 识别中');
    await userEvent.click(screen.getByTestId('capture-create-direct'));
    await waitFor(() => expect(created?.title).toBe('不用等识别'));
  });

  it('标注导出后重传最新图片，不复用失败生成留下的附件', async () => {
    const edited = 'data:image/png;base64,ZWRpdGVk';
    vi.mocked(HTMLCanvasElement.prototype.toDataURL).mockReturnValue(edited);
    let uploads = 0;
    let drafts = 0;
    let created: Record<string, unknown> | undefined;
    server.use(
      http.post('/api/workspaces/:workspaceId/attachments', () =>
        HttpResponse.json({ id: `image-${++uploads}` })),
      http.post('/api/issues/draft', () => {
        if (++drafts === 1) return HttpResponse.json({ error: { code: 'DRAFT_ADAPTER_FAILED', message: '重试前标注' } }, { status: 502 });
        return HttpResponse.json({ title: '新图片任务', description: '正文', labels: [], warnings: [], cards: [draftCard('latest', '新图片任务')] });
      }),
      http.post('/api/issues', async ({ request }) => {
        created = await request.json() as Record<string, unknown>;
        return HttpResponse.json({ id: 'latest-image', ...created });
      }),
    );
    renderWindow({ pngDataUrl: PNG, width: 320, height: 240 }, undefined, { text: '需求' });
    await userEvent.click(await screen.findByTestId('capture-cancel'));
    await userEvent.selectOptions(screen.getByTestId('capture-workspace'), 'ws-1');
    await userEvent.click(screen.getByTestId('capture-mode-smart'));
    await userEvent.click(screen.getByTestId('capture-generate'));
    await screen.findByTestId('capture-error');
    expect(uploads).toBe(1);
    await userEvent.click(screen.getByTestId('capture-annotate'));
    await userEvent.click(screen.getByTestId('capture-export'));
    expect(screen.getByTestId('capture-thumbnail')).toHaveAttribute('src', edited);
    await userEvent.click(screen.getByTestId('capture-generate'));
    await waitFor(() => expect(created).toBeDefined());
    expect(uploads).toBe(2);
    expect(created?.attachment_ids).toEqual(['image-2']);
    expect(created?.description).toContain('/attachments/image-2');
    expect(created?.description).not.toContain('/attachments/image-1');
  });

  it('未选工作区或标题为空时禁用直接创建', async () => {
    renderWindow({ pngDataUrl: PNG });
    await act(async () => {
      window.dispatchEvent(new CustomEvent('capture://ocr-ready', { detail: { text: '首行标题' } }));
    });
    await waitFor(() => expect(screen.getByTestId('capture-manual-title')).toHaveValue('首行标题'));

    // 标题有了但没选工作区 → 禁用
    expect(screen.getByTestId('capture-create-direct')).toBeDisabled();

    await userEvent.selectOptions(screen.getByTestId('capture-workspace'), 'ws-1');
    expect(screen.getByTestId('capture-create-direct')).toBeEnabled();
    await userEvent.clear(screen.getByTestId('capture-manual-title'));
    expect(screen.getByTestId('capture-create-direct')).toBeDisabled();
  });

  it('卡 ce3feee2 C：默认手动模式；切换分段不丢共享文本', async () => {
    renderWindow({ pngDataUrl: PNG });

    expect(screen.getByTestId('capture-mode-manual')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('capture-create-direct')).toBeInTheDocument();
    expect(screen.queryByTestId('capture-generate')).not.toBeInTheDocument();

    await userEvent.type(screen.getByTestId('capture-manual-title'), '手动标题');
    await userEvent.type(screen.getByTestId('capture-requirement'), '共享的需求描述');

    await userEvent.click(screen.getByTestId('capture-mode-smart'));
    expect(screen.getByTestId('capture-mode-smart')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('capture-mode-manual')).toHaveAttribute('aria-selected', 'false');
    expect(screen.queryByTestId('capture-create-direct')).not.toBeInTheDocument();
    expect(screen.getByTestId('capture-generate')).toBeInTheDocument();
    expect(screen.getByTestId('capture-adapter')).toBeInTheDocument();
    expect(screen.getByTestId('capture-requirement')).toHaveValue('共享的需求描述');

    await userEvent.click(screen.getByTestId('capture-mode-manual'));
    expect(screen.getByTestId('capture-manual-title')).toHaveValue('手动标题');
    expect(screen.getByTestId('capture-requirement')).toHaveValue('共享的需求描述');
  });

  it('卡 ce3feee2 D：带尺寸的选区先标注，导出替换缩略图并回到表单', async () => {
    renderWindow({ pngDataUrl: PNG, width: 800, height: 400 });

    expect(await screen.findByTestId('capture-annotator')).toBeInTheDocument();
    expect(screen.queryByTestId('capture-mode-manual')).not.toBeInTheDocument();

    await userEvent.click(screen.getByTestId('capture-export'));
    await waitFor(() =>
      expect(screen.getByTestId('capture-thumbnail')).toHaveAttribute('src', 'data:image/png;base64,800x400'),
    );
    expect(screen.getByTestId('capture-status')).toHaveTextContent('已应用标注后的截图');
    expect(screen.queryByTestId('capture-annotator')).not.toBeInTheDocument();
    expect(screen.getByTestId('capture-mode-manual')).toBeInTheDocument();
  });

  it('卡 ce3feee2 D：标注取消保留原图进表单，可从缩略图重新进入标注', async () => {
    renderWindow({ pngDataUrl: PNG, width: 320, height: 240 });

    await screen.findByTestId('capture-annotator');
    await userEvent.click(screen.getByTestId('capture-cancel'));

    expect(screen.queryByTestId('capture-annotator')).not.toBeInTheDocument();
    expect(screen.getByTestId('capture-thumbnail')).toHaveAttribute('src', PNG);
    expect(screen.getByTestId('capture-status')).toHaveTextContent('已保留原始截图，未应用标注');

    await userEvent.click(screen.getByTestId('capture-annotate'));
    expect(await screen.findByTestId('capture-annotator')).toBeInTheDocument();
  });

  it('卡 ce3feee2 D：旧壳不带尺寸时用 Image 解码兜底进入标注', async () => {
    class FakeImage {
      static last: FakeImage | undefined;
      onload: (() => void) | null = null;
      src = '';
      naturalWidth = 640;
      naturalHeight = 360;
      constructor() {
        FakeImage.last = this;
      }
    }
    vi.stubGlobal('Image', FakeImage as unknown as typeof Image);
    try {
      renderWindow({ pngDataUrl: PNG });

      await waitFor(() => expect(screen.getByTestId('capture-thumbnail')).toBeInTheDocument());
      expect(screen.queryByTestId('capture-annotator')).not.toBeInTheDocument();

      await act(async () => {
        FakeImage.last?.onload?.();
      });
      expect(await screen.findByTestId('capture-annotator')).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
