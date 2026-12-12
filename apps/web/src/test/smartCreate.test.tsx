/**
 * SMART-CREATE-UI 用例：手动/智能切换不丢内容、生成中态与取消、成功进可编辑草稿、
 * 三种错误码回退手动表单并保留需求原文、warnings 清单展示。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import { NewIssueDialog } from '../components/topbar/NewIssueDialog';
import { server } from './server';

function renderDialog(): { created: Array<Record<string, unknown>> } {
  const created: Array<Record<string, unknown>> = [];
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  server.use(
    http.post('/api/issues', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      created.push(body);
      return HttpResponse.json({ id: 'new-1', ...body }, { status: 200 });
    }),
    http.get('/api/clis', () => HttpResponse.json([
      { id: 'dsh', displayName: 'DSH', installed: false, version: null },
      { id: 'codex', displayName: 'Codex', installed: true, version: '1.0.0' },
      { id: 'opencode', displayName: 'OpenCode', installed: true, version: '1.0.0' },
    ])),
  );
  render(
    <QueryClientProvider client={qc}>
      <NewIssueDialog open workspaceId="ws-1" onClose={() => undefined} />
    </QueryClientProvider>,
  );
  return { created };
}

beforeEach(() => {
  localStorage.clear();
});

describe('智能创建（SMART-CREATE-UI）', () => {
  it('手动/智能切换不丢已填内容', async () => {
    renderDialog();
    await userEvent.type(screen.getByTestId('new-issue-title'), '手动标题');
    await userEvent.type(screen.getByTestId('new-issue-description'), '手动描述');

    await userEvent.click(screen.getByTestId('mode-smart'));
    await userEvent.type(screen.getByTestId('smart-requirement'), '一段需求');
    await userEvent.click(screen.getByTestId('mode-manual'));
    expect(screen.getByTestId('new-issue-title')).toHaveValue('手动标题');
    expect(screen.getByTestId('new-issue-description')).toHaveValue('手动描述');

    await userEvent.click(screen.getByTestId('mode-smart'));
    expect(screen.getByTestId('smart-requirement')).toHaveValue('一段需求');
  });

  it('dsh 本机不可用 → 面板给出可读提示', async () => {
    renderDialog();
    await userEvent.click(screen.getByTestId('mode-smart'));
    await waitFor(() => expect(screen.getByTestId('smart-adapter')).toHaveValue('codex'));
    expect(screen.queryByTestId('smart-adapter-hint')).toBeNull();
    // CHAT-…→c9505527：不可用的执行方式直接在 option 上禁用（点都点不到），并给出原因
    const dshOption = Array.from((screen.getByTestId('smart-adapter') as HTMLSelectElement).options).find((o) => o.value === 'dsh');
    expect(dshOption?.disabled).toBe(true);
    expect(dshOption?.textContent).toContain('本机不可用');
    // 历史状态（已选中不可用项）时仍要给出提示 + 禁用生成
    fireEvent.change(screen.getByTestId('smart-adapter'), { target: { value: 'dsh' } });
    expect(await screen.findByTestId('smart-adapter-hint')).toHaveTextContent('在本机不可用');
  });

  it('生成中显示进度，成功进可编辑草稿，确认后才落库（值来自草稿）', async () => {
    let resolveDraft!: () => void;
    const { created } = renderDialog();
    server.use(
      http.post('/api/issues/draft', async () => {
        await new Promise<void>((r) => { resolveDraft = r; });
        return HttpResponse.json({
          title: '草稿标题',
          description: '## 背景\n…\n## 要求\n…\n## 验收\n…',
          labels: ['web', '缺陷'],
          warnings: ['『本周任务』的筛选依据未明确'],
        });
      }),
    );

    await userEvent.click(screen.getByTestId('mode-smart'));
    await userEvent.type(screen.getByTestId('smart-requirement'), '把列滚动修好');
    await userEvent.click(screen.getByTestId('smart-generate'));

    // 生成中：进度 + 取消按钮
    expect(await screen.findByTestId('smart-progress')).toHaveTextContent('正在生成草稿');
    expect(screen.getByTestId('smart-cancel')).toBeInTheDocument();
    expect(screen.queryByTestId('smart-generate')).toBeNull();

    resolveDraft();
    await waitFor(() => expect(screen.queryByTestId('smart-progress')).toBeNull());
    // 现场：草稿落进可编辑表单 + warning 清单
    expect(await screen.findByTestId('draft-status')).toBeInTheDocument();
    expect(screen.getByTestId('new-issue-title')).toHaveValue('草稿标题');
    expect(screen.getByTestId('label-chip-web')).toBeInTheDocument();
    expect(screen.getByTestId('label-chip-缺陷')).toBeInTheDocument();
    const warnings = screen.getByTestId('draft-warnings');
    expect(within(warnings).getByTestId('draft-warning-0')).toHaveTextContent('『本周任务』的筛选依据未明确');
    expect(created).toHaveLength(0); // 未确认不落库

    // 编辑草稿后创建
    await userEvent.clear(screen.getByTestId('new-issue-title'));
    await userEvent.type(screen.getByTestId('new-issue-title'), '改后的标题');
    await userEvent.click(screen.getByTestId('new-issue-submit'));
    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]).toMatchObject({ title: '改后的标题', labels: ['web', '缺陷'] });
  });

  it('已粘贴的图片随需求进入草稿请求（payload 带图片说明块，且不伪造视觉能力）', async () => {
    const drafts: Array<Record<string, unknown>> = [];
    renderDialog();
    server.use(
      http.post('/api/workspaces/:workspaceId/attachments', () =>
        HttpResponse.json({
          id: 'att-9',
          workspace_id: 'ws-1',
          file_name: 'shot.png',
          mime_type: 'image/png',
          size_bytes: 12,
          status: 'staged',
          expires_at: Date.now() + 60_000,
          download_url: '/api/workspaces/ws-1/attachments/att-9',
        }, { status: 201 }),
      ),
      http.post('/api/issues/draft', async ({ request }) => {
        drafts.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({ title: '草稿', description: '正文', labels: [], warnings: [] });
      }),
    );

    await userEvent.click(screen.getByTestId('mode-smart'));
    await userEvent.type(screen.getByTestId('smart-requirement'), '把列滚动修好');
    fireEvent.paste(screen.getByTestId('smart-requirement'), {
      clipboardData: { items: [{ kind: 'file', getAsFile: () => new File([new Uint8Array(12)], 'shot.png', { type: 'image/png' }) }] },
    });
    await screen.findByText('已上传');
    await userEvent.click(screen.getByTestId('smart-generate'));

    await waitFor(() => expect(drafts).toHaveLength(1));
    const requirement = String(drafts[0]!.requirement);
    // 原始需求在前，图片说明块在后
    expect(requirement.startsWith('把列滚动修好')).toBe(true);
    expect(requirement).toContain('[需求图片 1 张]');
    expect(requirement).toContain('模型无法读取图片像素');
    expect(requirement).toContain('1. shot.png · image/png · attachment_id=att-9');
    // 不把二进制/base64 塞进文本
    expect(requirement).not.toContain('data:image');
  });

  it('三种错误码 → 中文文案 + 回退手动表单 + 需求原文保留', async () => {
    const cases: Array<{ code: string; status: number; expect: RegExp }> = [
      { code: 'DRAFT_ADAPTER_FAILED', status: 502, expect: /生成失败：适配器进程退出/ },
      { code: 'DRAFT_INVALID_OUTPUT', status: 422, expect: /草稿格式不合法/ },
      { code: 'DRAFT_TIMEOUT', status: 504, expect: /生成超时/ },
    ];
    for (const item of cases) {
      // 先注册 msw 再 render：/api/clis 必须在首帧查询前就返回可用列表，否则生成按钮被禁
      server.use(
        http.get('/api/clis', () => HttpResponse.json([
          { id: 'dsh', displayName: 'DSH', installed: false, version: null },
          { id: 'codex', displayName: 'Codex', installed: true, version: '1.0.0' },
          { id: 'opencode', displayName: 'OpenCode', installed: true, version: '1.0.0' },
          { id: 'codebuddy', displayName: 'CodeBuddy', installed: true, version: '2.179.2' },
        ])),
        http.post('/api/issues/draft', () =>
          HttpResponse.json({ error: { code: item.code, message: '适配器进程退出' } }, { status: item.status }),
        ),
      );
      const { unmount } = render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <NewIssueDialog open workspaceId="ws-1" onClose={() => undefined} />
        </QueryClientProvider>,
      );
      await userEvent.click(screen.getByTestId('mode-smart'));
      await userEvent.type(screen.getByTestId('smart-requirement'), '原始需求文本');
      await userEvent.click(screen.getByTestId('smart-generate'));

      const message = await screen.findByTestId('smart-message');
      expect(message).toHaveTextContent(item.expect);
      expect(message).toHaveTextContent(/已回退到手动创建/);
      // 回退后是手动表单，且需求原文进了描述
      expect(screen.getByTestId('new-issue-title')).toBeInTheDocument();
      expect(screen.getByTestId('new-issue-description')).toHaveValue('原始需求文本');
      unmount();
    }
  });

it('执行方式含 CodeBuddy，且按 /api/clis 实时判断可用性（不可用禁用 + 给原因）', async () => {
    renderDialog();
    await userEvent.click(screen.getByTestId('mode-smart'));
    const select = screen.getByTestId('smart-adapter') as HTMLSelectElement;
    await waitFor(() => expect(select).toHaveValue('codex'));
    // 选项里出现 CodeBuddy（/api/clis 里 installed=true）
    const options = Array.from(select.options).map((o) => ({ value: o.value, text: o.textContent, disabled: o.disabled }));
    expect(options.find((o) => o.value === 'codebuddy')).toMatchObject({ disabled: false });
    expect(options.find((o) => o.value === 'codebuddy')?.text).toContain('CodeBuddy');
    // dsh 在 mock 里 installed=false → 选项禁用
    expect(options.find((o) => o.value === 'dsh')).toMatchObject({ disabled: true });
  });

  it('所选执行方式不可用：生成按钮禁用并显示原因', async () => {
    renderDialog();
    await userEvent.click(screen.getByTestId('mode-smart'));
    const select = screen.getByTestId('smart-adapter') as HTMLSelectElement;
    await waitFor(() => expect(select).toHaveValue('codex'));
    // 强制选中不可用的 dsh（option 禁用时用户点不到，这里直接派发 change 模拟历史状态）
    const dshOption = Array.from(select.options).find((o) => o.value === 'dsh');
    expect(dshOption?.disabled).toBe(true);
    fireEvent.change(select, { target: { value: 'dsh' } });
    await userEvent.type(screen.getByTestId('smart-requirement'), '把列滚动修好');
    expect(await screen.findByTestId('smart-adapter-hint')).toHaveTextContent('本机不可用');
    expect(screen.getByTestId('smart-generate')).toBeDisabled();
  });

  it('取消生成：不按失败回退，需求原文留在智能面板', async () => {
    renderDialog();
    server.use(
      http.post('/api/issues/draft', async ({ request }) => {
        const signal = request.signal;
        await new Promise<void>((resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          setTimeout(resolve, 3000);
        });
        return HttpResponse.json({ title: 't', description: 'd', labels: [], warnings: [] });
      }),
    );
    await userEvent.click(screen.getByTestId('mode-smart'));
    await userEvent.type(screen.getByTestId('smart-requirement'), '会被取消的需求');
    await userEvent.click(screen.getByTestId('smart-generate'));
    await screen.findByTestId('smart-progress');
    await userEvent.click(screen.getByTestId('smart-cancel'));

    await waitFor(() => expect(screen.queryByTestId('smart-progress')).toBeNull());
    expect(screen.getByTestId('smart-requirement')).toHaveValue('会被取消的需求');
    expect(screen.getByTestId('smart-message')).toHaveTextContent('已取消生成');
  });
});
