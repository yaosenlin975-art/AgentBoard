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
  selection: { pngDataUrl: string } | null = null,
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
  selection: { pngDataUrl: string } | null = null,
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
});

describe('capture 浮窗', () => {
  it('列出全部工作区；未选工作区时生成禁用，选后启用且不记忆上次选择', async () => {
    mockDraft([draftCard('c1', '标题')]);
    renderWindow();

    const generate = screen.getByTestId('capture-generate');
    expect(generate).toBeDisabled();
    expect(await screen.findByRole('option', { name: '任务看板' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '另一个项目' })).toBeInTheDocument();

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

  it('关闭按钮调用 capture_close', async () => {
    renderWindow();
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('capture_selection'));

    await userEvent.click(screen.getByTestId('capture-close'));
    expect(invokeMock).toHaveBeenCalledWith('capture_close');
  });

  it('没有选区时不出缩略图，仍可手填文本生成', async () => {
    renderWindow();
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('capture_selection'));

    expect(screen.queryByTestId('capture-thumbnail')).not.toBeInTheDocument();
    await userEvent.type(screen.getByTestId('capture-requirement'), '手填需求');
    await userEvent.selectOptions(screen.getByTestId('capture-workspace'), 'ws-1');
    expect(screen.getByTestId('capture-generate')).toBeEnabled();
  });

  it('ocr-ready 成功事件填入可编辑 textarea，识别结束后解除 loading', async () => {
    renderWindow({ pngDataUrl: PNG });
    await waitFor(() => expect(screen.getByTestId('capture-ocr-status')).toHaveTextContent('OCR 识别中'));

    await userEvent.type(screen.getByTestId('capture-requirement'), '可先编辑');
    await act(async () => {
      window.dispatchEvent(new CustomEvent('capture://ocr-ready', { detail: { text: '截图 后 的需求' } }));
    });

    expect(screen.getByTestId('capture-requirement')).toHaveValue('截图 后 的需求');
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
});
