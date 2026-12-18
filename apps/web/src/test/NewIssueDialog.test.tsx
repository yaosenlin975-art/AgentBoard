import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import { NewIssueDialog } from '../components/topbar/NewIssueDialog';
import { server } from './server';

/** NEW-ISSUE-IMAGE：选择 / 拖拽 / 粘贴三入口同一上传流程；提交只传附件 id；失败保留草稿并复用幂等键。 */

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);

interface UploadCall { contentType: string | null; bytes: number; workspaceId: string }
interface IssueCall { body: Record<string, unknown>; idempotencyKey: string | null }

let uploads: UploadCall[];
let issueCalls: IssueCall[];
let uploadSeq: number;

function stagedResponse(id: string) {
  return {
    id,
    workspace_id: 'ws-1',
    file_name: 'shot.png',
    mime_type: 'image/png',
    size_bytes: PNG.length,
    status: 'staged',
    expires_at: Date.now() + 60_000,
    download_url: `/api/workspaces/ws-1/attachments/${id}`,
  };
}

function setupHandlers(issueStatuses: number[] = [200]) {
  uploads = [];
  issueCalls = [];
  uploadSeq = 0;
  server.use(
    http.post('/api/workspaces/:workspaceId/attachments', async ({ request, params }) => {
      const bytes = (await request.arrayBuffer()).byteLength;
      uploads.push({
        contentType: request.headers.get('content-type'),
        bytes,
        workspaceId: String(params.workspaceId),
      });
      uploadSeq += 1;
      return HttpResponse.json(stagedResponse(`att-${uploadSeq}`), { status: 201 });
    }),
    http.post('/api/issues', async ({ request }) => {
      issueCalls.push({
        body: (await request.json()) as Record<string, unknown>,
        idempotencyKey: request.headers.get('Idempotency-Key'),
      });
      const status = issueStatuses[Math.min(issueCalls.length - 1, issueStatuses.length - 1)];
      if (status !== 200) {
        return HttpResponse.json({ error: { code: 'INTERNAL', message: '创建失败（模拟）' } }, { status });
      }
      return HttpResponse.json({
        id: 'iss-new',
        workspace_id: 'ws-1',
        title: 'x',
        description: '',
        priority: '中',
        labels: [],
        status: '待规划',
        sort_order: 0,
        parent_issue_id: null,
        claimed_by: null,
        claimed_at: null,
        session_id: null,
        comment_count: 1,
        created_at: 1,
        updated_at: 1,
      });
    }),
    http.get('/api/issues', () => HttpResponse.json([])),
  );
}

function renderDialog(workspaceId = 'ws-1', onClose = vi.fn()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={qc}>
      <NewIssueDialog open workspaceId={workspaceId} onClose={onClose} />
    </QueryClientProvider>,
  );
  const rerenderWith = (nextWorkspaceId: string) => {
    view.rerender(
      <QueryClientProvider client={qc}>
        <NewIssueDialog open workspaceId={nextWorkspaceId} onClose={onClose} />
      </QueryClientProvider>,
    );
  };
  return { ...view, onClose, rerenderWith };
}

function pngFile(name = 'shot.png', type = 'image/png', bytes = PNG): File {
  return new File([bytes], name, { type });
}

const pasteImage = (file: File): void => {
  fireEvent.paste(screen.getByTestId('new-issue-description'), {
    clipboardData: { items: [{ kind: 'file', getAsFile: () => file }] },
  });
};

const dropImage = (file: File): void => {
  fireEvent.drop(screen.getByTestId('new-issue-dropzone'), { dataTransfer: { files: [file] } });
};

beforeEach(() => {
  vi.stubGlobal('URL', Object.assign(URL, {
    createObjectURL: vi.fn(() => 'blob:preview'),
    revokeObjectURL: vi.fn(),
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('新建任务附图', () => {
  it('粘贴图片：上传成功后图片写进正文，提交同时带正文引用与附件 id', async () => {
    setupHandlers();
    const { onClose } = renderDialog();

    pasteImage(pngFile());
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(uploads[0]).toMatchObject({ contentType: 'image/png', workspaceId: 'ws-1', bytes: PNG.length });
    expect(await screen.findByText('已上传')).toBeInTheDocument();

    await userEvent.type(screen.getByTestId('new-issue-title'), '粘贴图任务');
    await userEvent.type(screen.getByTestId('new-issue-description'), '描述文本');
    await userEvent.click(screen.getByTestId('new-issue-submit'));

    await waitFor(() => expect(issueCalls).toHaveLength(1));
    // IMG-IN-BODY（卡 1e94e0b3）：图片进正文，与文字穿插；attachment_ids 仍传以保证服务端绑定不过期
    const description = issueCalls[0]!.body.description as string;
    expect(description).toContain('![shot.png](/api/workspaces/ws-1/attachments/att-1)');
    expect(description).toContain('描述文本');
    expect(issueCalls[0]!.body).toMatchObject({
      workspace_id: 'ws-1',
      title: '粘贴图任务',
      attachment_ids: ['att-1'],
    });
    expect(JSON.stringify(issueCalls[0]!.body)).not.toContain('data:image');
    expect(issueCalls[0]!.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/i);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('拖拽与粘贴走同一上传流程，图片以 tag 呈现且可删除', async () => {
    setupHandlers();
    const { onClose } = renderDialog();

    dropImage(pngFile('dropped.png'));
    await waitFor(() => expect(uploads).toHaveLength(1));
    await screen.findByText('已上传');

    // SMART-CREATE-IMG：入口只剩粘贴/拖拽（「添加图片」按钮与 file input 已移除）
    expect(screen.queryByTestId('new-issue-image-picker')).toBeNull();
    expect(screen.queryByTestId('new-issue-image-input')).toBeNull();
    pasteImage(pngFile('pasted.png'));
    await waitFor(() => expect(uploads).toHaveLength(2));
    expect(screen.getAllByText('已上传')).toHaveLength(2);

    const tags = screen.getByTestId('new-issue-image-tags');
    const tag = within(tags).getAllByRole('listitem')[0]!;
    // PASTE-IMAGE-PREVIEW（卡 cf3ffef3）：tag = 即显缩略图（本地 object URL）+ 文件名 + 类型 + 状态 + ×
    expect(tag.textContent).toContain('dropped.png');
    const thumbnail = tag.querySelector('img');
    expect(thumbnail).not.toBeNull();
    expect(thumbnail).toHaveAttribute('src', 'blob:preview');
    expect(thumbnail).toHaveAttribute('alt', '预览 dropped.png');
    fireEvent.click(within(tag).getByRole('button', { name: /移除附件/ }));
    expect(within(tags).getAllByRole('listitem')).toHaveLength(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  // 卡 cf3ffef3：粘贴后立即看到图片预览（本地 object URL，不等上传完成）；移除 / 清草稿释放，再粘贴重新生成
  it('粘贴图片立即出缩略图预览：上传中即可见；移除释放预览；再粘贴重新生成；纯文本粘贴与提交语义不变', async () => {
    setupHandlers();
    // 上传挂起：缩略图必须在「上传中」状态就可见
    let releaseUpload: () => void = () => {};
    const uploadGate = new Promise<void>((resolve) => {
      releaseUpload = resolve;
    });
    server.use(
      http.post('/api/workspaces/:workspaceId/attachments', async () => {
        await uploadGate;
        return HttpResponse.json(stagedResponse('att-gated'), { status: 201 });
      }),
    );
    const { onClose } = renderDialog();
    const description = (): HTMLTextAreaElement => screen.getByTestId('new-issue-description') as HTMLTextAreaElement;
    const tags = (): HTMLElement => screen.getByTestId('new-issue-image-tags');

    pasteImage(pngFile('first.png'));
    await screen.findByText('上传中…');
    const firstTag = within(tags()).getAllByRole('listitem')[0]!;
    const firstThumb = firstTag.querySelector('img');
    expect(firstThumb).not.toBeNull();
    expect(firstThumb).toHaveAttribute('src', 'blob:preview');
    expect(firstThumb).toHaveAttribute('alt', '预览 first.png');
    // 正文 markdown 只在上传成功后写入
    expect(description().value).toBe('');

    releaseUpload();
    await waitFor(() => expect(within(tags()).getByText('已上传')).toBeInTheDocument());
    expect(description().value).toContain('![first.png]');

    // 移除草稿附件：释放本地预览，正文引用同步回删
    await userEvent.click(within(firstTag).getByRole('button', { name: /移除附件/ }));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview');
    expect(screen.queryByTestId('new-issue-image-tags')).toBeNull();
    expect(description().value).toBe('');

    // 再次粘贴：重新生成缩略图，上传成功后正文写引用
    pasteImage(pngFile('second.png'));
    const secondTag = within(tags()).getAllByRole('listitem')[0]!;
    expect(secondTag.querySelector('img')).toHaveAttribute('alt', '预览 second.png');
    await waitFor(() => expect(within(tags()).getByText('已上传')).toBeInTheDocument());
    expect(description().value).toContain('![second.png]');

    // 纯文本粘贴：不拦截、不生成图片 tag、不产生预览
    const textNotPrevented = fireEvent.paste(description(), { clipboardData: { items: [] } });
    expect(textNotPrevented).toBe(true);
    expect(within(tags()).getAllByRole('listitem')).toHaveLength(1);

    // 提交语义不变：正文引用照旧、只传附件 id，本地预览 URL 不外传
    await userEvent.type(screen.getByTestId('new-issue-title'), '预览任务');
    await userEvent.click(screen.getByTestId('new-issue-submit'));
    await waitFor(() => expect(issueCalls).toHaveLength(1));
    expect(issueCalls[0]!.body.description).toContain('![second.png]');
    expect(issueCalls[0]!.body.attachment_ids).toEqual(['att-gated']);
    expect(JSON.stringify(issueCalls[0]!.body)).not.toContain('blob:');
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  // 卡 13ceb8e0：附件支持扩到 txt / json / xlsx 等任意类型（与聊天 CHAT-ATTACH-ANY 同口径）；gif 也按附件接受
  it('非图片附件：接受为 tag、不写正文，提交带附件 id', async () => {
    setupHandlers();
    const { onClose } = renderDialog();

    dropImage(pngFile('bad.gif', 'image/gif'));
    dropImage(new File([new TextEncoder().encode('hello')], 'notes.txt', { type: 'text/plain' }));
    dropImage(new File([PNG], 'table.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    await waitFor(() => expect(uploads).toHaveLength(3));
    expect(uploads[1]).toMatchObject({ contentType: 'text/plain', workspaceId: 'ws-1' });
    await waitFor(() => expect(screen.getAllByText('已上传')).toHaveLength(3));

    const tags = screen.getByTestId('new-issue-image-tags');
    const txtTag = within(tags).getAllByRole('listitem')[1]!;
    expect(txtTag.textContent).toContain('notes.txt');
    expect(txtTag.textContent).toContain('TXT');
    // 非图片不写正文
    expect((screen.getByTestId('new-issue-description') as HTMLTextAreaElement).value).not.toContain('notes.txt');

    await userEvent.type(screen.getByTestId('new-issue-title'), '附件任务');
    await userEvent.click(screen.getByTestId('new-issue-submit'));
    await waitFor(() => expect(issueCalls).toHaveLength(1));
    expect(issueCalls[0]!.body.attachment_ids).toEqual(['att-1', 'att-2', 'att-3']);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('附件超限：单文件 > 10 MiB 拒绝且不上传', async () => {
    setupHandlers();
    renderDialog();

    const huge = pngFile('huge.png');
    Object.defineProperty(huge, 'size', { value: 10 * 1024 * 1024 + 1 });
    dropImage(huge);
    expect(await screen.findByTestId('new-issue-error')).toHaveTextContent('单个附件不能超过 10 MiB');
    expect(uploads).toHaveLength(0);
  });

  // 卡 cda77ae0 回归：非图片附件换目标工作区同样重传且不丢
  it('切换目标工作区：非图片附件重传到新工作区且不丢', async () => {
    setupHandlers();
    // 本 describe 未注册工作区列表 handler，这里补上以供切换下拉使用
    server.use(http.get('/api/workspaces', () => HttpResponse.json([
      { id: 'ws-1', name: '当前空间', path: 'D:/a', created_at: 1 },
      { id: 'ws-2', name: '其他空间', path: 'D:/b', created_at: 2 },
    ])));
    renderDialog();

    dropImage(new File([new TextEncoder().encode('{"a":1}')], 'data.json', { type: 'application/json' }));
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(uploads[0]!.workspaceId).toBe('ws-1');
    // 等工作区列表加载完成再切换，避免与上传竞态
    await screen.findByText('其他空间');

    await userEvent.selectOptions(screen.getByTestId('new-issue-workspace'), 'ws-2');
    await waitFor(() => expect(uploads).toHaveLength(2));
    expect(uploads[1]!.workspaceId).toBe('ws-2');
    expect(screen.getAllByTestId(/new-issue-image-\d+/)).toHaveLength(1);
    await waitFor(() => expect(screen.getByText('已上传')).toBeInTheDocument());
    expect((screen.getByTestId('new-issue-description') as HTMLTextAreaElement).value).toBe('');
  });

  it('创建失败保留标题、描述与图片草稿；重试复用同一幂等键只提交一次成功', async () => {
    setupHandlers([500, 200]);
    const { onClose } = renderDialog();

    pasteImage(pngFile());
    await waitFor(() => expect(uploads).toHaveLength(1));
    await userEvent.type(screen.getByTestId('new-issue-title'), '失败重试任务');
    await userEvent.type(screen.getByTestId('new-issue-description'), '保留描述');

    await userEvent.click(screen.getByTestId('new-issue-submit'));
    expect(await screen.findByTestId('new-issue-error')).toHaveTextContent('创建失败（模拟）');
    expect(screen.getByTestId('new-issue-title')).toHaveValue('失败重试任务');
    // IMG-IN-BODY：图片引用在正文里，重试时一并保留
    expect((screen.getByTestId('new-issue-description') as HTMLTextAreaElement).value).toContain('保留描述');
    expect((screen.getByTestId('new-issue-description') as HTMLTextAreaElement).value).toContain(
      '/api/workspaces/ws-1/attachments/att-1',
    );
    expect(screen.getByText('已上传')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    await userEvent.click(screen.getByTestId('new-issue-submit'));
    await waitFor(() => expect(issueCalls).toHaveLength(2));
    expect(issueCalls[0]!.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/i);
    expect(issueCalls[1]!.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/i);
    expect(issueCalls[1]!.idempotencyKey).toBe(issueCalls[0]!.idempotencyKey);
    expect(issueCalls[1]!.body.attachment_ids).toEqual(['att-1']);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('移除 tag 后不再提交该附件，正文里的图片引用一起摘掉', async () => {
    setupHandlers();
    renderDialog();

    pasteImage(pngFile());
    await waitFor(() => expect(uploads).toHaveLength(1));
    await userEvent.type(screen.getByTestId('new-issue-title'), '删除草稿');
    await userEvent.type(screen.getByTestId('new-issue-description'), '正文与验收');
    await userEvent.click(screen.getByRole('button', { name: '移除附件 shot.png' }));
    expect(screen.queryByText('已上传')).toBeNull();
    // IMG-IN-BODY：草稿图已删，正文不能留下指向未绑定附件的引用
    expect((screen.getByTestId('new-issue-description') as HTMLTextAreaElement).value).toBe('正文与验收');

    await userEvent.click(screen.getByTestId('new-issue-submit'));
    await waitFor(() => expect(issueCalls).toHaveLength(1));
    expect(issueCalls[0]!.body.attachment_ids).toEqual([]);
  });

  // EMPTY-DESC：描述允许留空，留空时带 allow_empty=true 提交
  it('描述留空仍可提交（带 allow_empty=true）', async () => {
    setupHandlers();
    renderDialog();

    await userEvent.type(screen.getByTestId('new-issue-title'), '缺描述的卡');
    await userEvent.click(screen.getByTestId('new-issue-submit'));
    await waitFor(() => expect(issueCalls).toHaveLength(1));
    expect(issueCalls[0]!.body.allow_empty).toBe(true);
  });

  it('描述只有空白字符同样视为留空（带 allow_empty=true）', async () => {
    setupHandlers();
    renderDialog();

    await userEvent.type(screen.getByTestId('new-issue-title'), '空白描述的卡');
    await userEvent.type(screen.getByTestId('new-issue-description'), '   ');
    await userEvent.click(screen.getByTestId('new-issue-submit'));
    await waitFor(() => expect(issueCalls).toHaveLength(1));
    expect(issueCalls[0]!.body.allow_empty).toBe(true);
  });

  it('描述有正文时不带 allow_empty', async () => {
    setupHandlers();
    renderDialog();

    await userEvent.type(screen.getByTestId('new-issue-title'), '有描述的卡');
    await userEvent.type(screen.getByTestId('new-issue-description'), '正文与验收标准');
    await userEvent.click(screen.getByTestId('new-issue-submit'));
    await waitFor(() => expect(issueCalls).toHaveLength(1));
    expect(issueCalls[0]!.body.allow_empty).toBeUndefined();
  });

  // 卡 76a00094：staged 附件绑在旧工作区、不能跨空间沿用，但用户已选的图片不该丢 ——
  // 换空间时重传到新工作区并改写正文引用，tag 与正文引用全程保留。
  it('切换目标工作区：附件重传到新工作区，tag 与正文引用跟随', async () => {
    setupHandlers();
    const { rerenderWith } = renderDialog('ws-1');

    pasteImage(pngFile());
    await waitFor(() => expect(uploads).toHaveLength(1));
    await waitFor(() =>
      expect((screen.getByTestId('new-issue-description') as HTMLTextAreaElement).value)
        .toContain('/api/workspaces/ws-1/attachments/att-1'),
    );

    rerenderWith('ws-2');
    await waitFor(() => expect(uploads).toHaveLength(2));
    expect(uploads[1]!.workspaceId).toBe('ws-2');
    await waitFor(() => expect(screen.getByText('已上传')).toBeInTheDocument());

    const description = screen.getByTestId('new-issue-description') as HTMLTextAreaElement;
    expect(description.value).toContain('/api/workspaces/ws-2/attachments/att-2');
    expect(description.value).not.toContain('/api/workspaces/ws-1/');
    expect(screen.getByTestId('new-issue-image-tags')).toBeInTheDocument();

    await userEvent.type(screen.getByTestId('new-issue-title'), '换空间后提交');
    await userEvent.click(screen.getByTestId('new-issue-submit'));
    await waitFor(() => expect(issueCalls).toHaveLength(1));
    expect(issueCalls[0]!.body).toMatchObject({ workspace_id: 'ws-2', attachment_ids: ['att-2'] });
  });

  it('上传未完成或失败时禁止提交', async () => {
    setupHandlers();
    // 让上传一直挂起
    server.use(http.post('/api/workspaces/:workspaceId/attachments', () => new Promise(() => {}), { once: true }));
    renderDialog();

    pasteImage(pngFile());
    await screen.findByText('上传中…');
    expect(screen.getByTestId('new-issue-submit')).toBeDisabled();

    await userEvent.type(screen.getByTestId('new-issue-title'), '等待上传');
    expect(screen.getByTestId('new-issue-submit')).toBeDisabled();
  });

  it('上传失败可重试，成功后才允许提交', async () => {
    setupHandlers();
    let attempt = 0;
    server.use(
      http.post('/api/workspaces/:workspaceId/attachments', async ({ request, params }) => {
        attempt += 1;
        if (attempt === 1) {
          return HttpResponse.json({ error: { code: 'ATTACHMENT_INVALID_IMAGE', message: '图片格式与文件签名不匹配' } }, { status: 400 });
        }
        const bytes = (await request.arrayBuffer()).byteLength;
        uploads.push({ contentType: request.headers.get('content-type'), bytes, workspaceId: String(params.workspaceId) });
        return HttpResponse.json(stagedResponse('att-retry'), { status: 201 });
      }),
    );
    renderDialog();

    pasteImage(pngFile());
    expect(await screen.findByText('上传失败')).toBeInTheDocument();
    await userEvent.type(screen.getByTestId('new-issue-title'), '重试上传');
    expect(screen.getByTestId('new-issue-submit')).toBeDisabled();

    await userEvent.click(screen.getByRole('button', { name: '重试上传 shot.png' }));
    await waitFor(() => expect(screen.getByText('已上传')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('new-issue-submit')).not.toBeDisabled());
  });
});

describe('SUBMIT-HINT：提交按钮禁用理由', () => {
  /** 按钮的禁用理由：title 属性 + aria-describedby 指向的 sr-only 文案 */
  function expectReason(reason: string): void {
    const btn = screen.getByTestId('new-issue-submit');
    expect(btn).toBeDisabled();
    expect(btn).toHaveAttribute('title', reason);
    expect(btn).toHaveAttribute('aria-describedby', 'new-issue-submit-hint');
    expect(document.getElementById('new-issue-submit-hint')).toHaveTextContent(reason);
  }

  it('标题为空 → 请先填写标题（title + aria-describedby 读屏可读）', () => {
    setupHandlers();
    renderDialog();
    expectReason('请先填写标题');
  });

  it('附件上传中 → 附件上传中（标题已填仍以此优先）', async () => {
    setupHandlers();
    server.use(http.post('/api/workspaces/:workspaceId/attachments', () => new Promise(() => {}), { once: true }));
    renderDialog();
    await userEvent.type(screen.getByTestId('new-issue-title'), '等待上传');
    pasteImage(pngFile());
    await screen.findByText('上传中…');
    expectReason('附件上传中');
  });

  it('上传失败 → 附件上传失败；重试成功后理由消失', async () => {
    setupHandlers();
    server.use(
      http.post('/api/workspaces/:workspaceId/attachments', () =>
        HttpResponse.json({ error: { code: 'ATTACHMENT_INVALID_IMAGE', message: '图片格式与文件签名不匹配' } }, { status: 400 }),
      ),
    );
    renderDialog();
    await userEvent.type(screen.getByTestId('new-issue-title'), '重试上传');
    pasteImage(pngFile());
    expect(await screen.findByText('上传失败')).toBeInTheDocument();
    expectReason('附件上传失败');

    server.use(http.post('/api/workspaces/:workspaceId/attachments', async ({ request }) => {
      const bytes = (await request.arrayBuffer()).byteLength;
      uploads.push({ contentType: request.headers.get('content-type'), bytes, workspaceId: 'ws-1' });
      return HttpResponse.json(stagedResponse('att-hint-retry'), { status: 201 });
    }, { once: true }));
    await userEvent.click(screen.getByRole('button', { name: '重试上传 shot.png' }));
    await waitFor(() => expect(screen.getByText('已上传')).toBeInTheDocument());
    const btn = screen.getByTestId('new-issue-submit');
    expect(btn).not.toBeDisabled();
    expect(btn).not.toHaveAttribute('title');
    expect(btn).not.toHaveAttribute('aria-describedby');
    expect(document.getElementById('new-issue-submit-hint')).toBeNull();
  });
});

describe('目标工作区（06cfe2c9）', () => {
  const WORKSPACES = [
    { id: 'ws-1', name: '当前空间', path: 'D:/a', created_at: 1 },
    { id: 'ws-2', name: '其他空间', path: 'D:/b', created_at: 2 },
  ];

  beforeEach(() => {
    server.use(http.get('/api/workspaces', () => HttpResponse.json(WORKSPACES)));
  });

  it('默认当前工作区；选择其他工作区后提交落到所选工作区', async () => {
    setupHandlers();
    const { onClose } = renderDialog();

    const select = await screen.findByTestId('new-issue-workspace');
    // 等工作区列表异步加载完成
    await screen.findByText('其他空间');
    expect(select).toHaveValue('ws-1');
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['当前空间', '其他空间']);

    await userEvent.selectOptions(select, 'ws-2');
    await userEvent.type(screen.getByTestId('new-issue-title'), '跨空间任务');
    await userEvent.click(screen.getByTestId('new-issue-submit'));
    await waitFor(() => expect(issueCalls).toHaveLength(1));
    expect(issueCalls[0]!.body.workspace_id).toBe('ws-2');
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('子任务模式：目标工作区锁定为父任务所在工作区（禁用）', async () => {
    setupHandlers();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <NewIssueDialog open workspaceId="ws-1" parentIssueId="parent-1" parentIssueTitle="父任务" onClose={() => undefined} />
      </QueryClientProvider>,
    );
    const select = await screen.findByTestId('new-issue-workspace');
    expect(select).toBeDisabled();
    expect(select).toHaveValue('ws-1');
  });

  // 卡 76a00094：同一张图换空间后重传（不是复制成两张），正文只留新工作区的引用。
  it('切换目标工作区（下拉选择）：图片不丢，重传到新工作区', async () => {
    setupHandlers();
    renderDialog();

    pasteImage(pngFile());
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(uploads[0]!.workspaceId).toBe('ws-1');

    await userEvent.selectOptions(screen.getByTestId('new-issue-workspace'), 'ws-2');
    await waitFor(() => expect(uploads).toHaveLength(2));
    expect(uploads[1]!.workspaceId).toBe('ws-2');
    await waitFor(() => expect(screen.getByText('已上传')).toBeInTheDocument());

    expect(screen.getAllByTestId(/new-issue-image-\d+/)).toHaveLength(1);
    const description = screen.getByTestId('new-issue-description') as HTMLTextAreaElement;
    expect(description.value).toContain('/api/workspaces/ws-2/attachments/att-2');
    expect(description.value).not.toContain('/api/workspaces/ws-1/');
  });

  // 卡 57ff6b09：已有标签做成显式下拉（数据源与看板同一查询），点选即成 chip
  it('标签 chips 编辑器：输入回车添加、已有标签下拉可选、提交带 labels 数组', async () => {
    setupHandlers();
    server.use(
      http.get('/api/issues', () => HttpResponse.json([
        { id: 'i1', labels: ['前端', '性能'], workspace_id: 'ws-1', title: 't', description: '', priority: '中', status: '待规划', sort_order: 0, parent_issue_id: null, claimed_by: null, claimed_at: null, session_id: null, comment_count: 0, created_at: 1, updated_at: 1 },
      ])),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <NewIssueDialog open workspaceId="ws-1" onClose={vi.fn()} />
      </QueryClientProvider>,
    );

    // Type a label and press Enter to add chip
    const input = screen.getByTestId('labels-input');
    await userEvent.type(input, '后端{Enter}');
    expect(screen.getByTestId('label-chip-后端')).toBeInTheDocument();

    // 已有标签下拉：选择「前端」成 chip；已选中的不再出现在下拉里
    const select = await screen.findByLabelText('选择已有标签');
    await userEvent.selectOptions(select, '前端');
    expect(screen.getByTestId('label-chip-前端')).toBeInTheDocument();
    expect(within(select).getAllByRole('option').map((o) => (o as HTMLOptionElement).value)).toEqual(['', '性能']);

    // Fill title and submit
    await userEvent.type(screen.getByLabelText('标题'), 'test-labels');
    await userEvent.click(screen.getByTestId('new-issue-submit'));
    await waitFor(() => expect(issueCalls).toHaveLength(1));
    expect(issueCalls[0]!.body.labels).toEqual(['后端', '前端']);
  });

  // 卡 20f09476：输入关键词联想已有标签，Enter 落选中的建议
  it('标签输入按关键词联想已有标签，Enter 选中第一条', async () => {
    setupHandlers();
    server.use(
      http.get('/api/issues', () => HttpResponse.json([
        { id: 'i1', labels: ['前端', '前端构建', '性能'], workspace_id: 'ws-1', title: 't', description: '', priority: '中', status: '待规划', sort_order: 0, parent_issue_id: null, claimed_by: null, claimed_at: null, session_id: null, comment_count: 0, created_at: 1, updated_at: 1 },
      ])),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <NewIssueDialog open workspaceId="ws-1" onClose={vi.fn()} />
      </QueryClientProvider>,
    );

    const input = screen.getByTestId('labels-input');
    await userEvent.type(input, '前端');
    expect(await screen.findByTestId('label-suggestions')).toBeInTheDocument();
    expect(screen.getByTestId('label-suggestion-前端')).toBeInTheDocument();
    expect(screen.getByTestId('label-suggestion-前端构建')).toBeInTheDocument();
    expect(screen.queryByTestId('label-suggestion-性能')).toBeNull();

    await userEvent.type(input, '{Enter}');
    expect(screen.getByTestId('label-chip-前端')).toBeInTheDocument();
    expect(screen.queryByTestId('label-suggestion-前端')).toBeNull();

    // 已选中的不再联想；↑/↓ 后 Enter 落高亮项
    await userEvent.type(input, '前端{ArrowDown}{Enter}');
    expect(screen.getByTestId('label-chip-前端构建')).toBeInTheDocument();
  });
});
