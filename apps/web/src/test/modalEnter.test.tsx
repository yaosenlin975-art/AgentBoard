/**
 * Modal 回车确认（87ded20c）：统一在 Modal 收口，只有最顶层浮层响应。
 * 覆盖原 bug 路径（工作区归档弹窗的说明文字上回车）、textarea 换行、取消按钮原生语义、
 * 无 form 的 [data-modal-primary] 回退与嵌套层级。
 */
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import type { Workspace } from '@agentboard/shared';
import { Modal } from '../components/ui/Modal';
import { WorkspaceList } from '../components/workspace/WorkspaceList';
import { useAppStore } from '../state/appStore';
import { server } from './server';

const ws: Workspace = { id: 'ws-1', name: '主项目', path: 'D:/WorkSpaces/main', created_at: 1 };

function renderWithQuery(node: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
}

describe('Modal 回车确认', () => {
  it('归档弹窗：真实默认焦点在主按钮，Enter 即归档（原 bug 路径）', async () => {
    useAppStore.setState({ workspaceId: null });
    const patched: { id: string; body: unknown }[] = [];
    server.use(
      http.get('/api/workspaces', () => HttpResponse.json([ws])),
      http.get('/api/issues/counts', ({ request }) => {
        const ids = new URL(request.url).searchParams.get('workspace_ids')?.split(',') ?? [];
        return HttpResponse.json({ items: ids.map((id) => ({ workspace_id: id, total: 0, counts: {} })) });
      }),
      http.patch('/api/workspaces/:id', async ({ request, params }) => {
        patched.push({ id: String(params.id), body: await request.json() });
        return HttpResponse.json({ ...ws, archived_at: 2 });
      }),
    );
    const user = userEvent.setup();
    renderWithQuery(<WorkspaceList />);

    await user.click(await screen.findByTestId('workspace-card-menu-ws-1'));
    await user.click(screen.getByRole('menuitem', { name: '归档…' }));
    const focused = document.activeElement as HTMLElement | null;
    console.log(`DEFAULT_FOCUS=${focused?.tagName ?? 'NONE'}|${focused?.textContent?.trim() ?? ''}`);
    expect(focused).toBe(screen.getByRole('button', { name: '归档' }));
    expect(focused).not.toBe(screen.getByRole('button', { name: '取消' }));
    expect(screen.getByRole('dialog', { name: '归档工作区' })).toBeInTheDocument();

    await user.keyboard('{Enter}');
    await waitFor(() => expect(patched).toEqual([{ id: 'ws-1', body: { archived: true } }]));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '归档工作区' })).not.toBeInTheDocument());
  });

  it('textarea 里的 Enter 只换行，不提交', () => {
    const submit = vi.fn();
    render(
      <Modal open title="备注" onClose={vi.fn()}>
        <form onSubmit={(event) => { event.preventDefault(); submit(); }}>
          <textarea aria-label="备注内容" />
          <button type="submit">保存</button>
        </form>
      </Modal>,
    );
    const textarea = screen.getByLabelText('备注内容');
    textarea.focus();
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(submit).not.toHaveBeenCalled();
  });

  it('焦点在取消按钮时 Enter 走取消的原生语义，不触发主操作', async () => {
    const submit = vi.fn();
    const cancel = vi.fn();
    render(
      <Modal open title="确认" onClose={vi.fn()}>
        <button type="button" onClick={cancel}>取消</button>
        <button type="submit" onClick={submit}>确定</button>
      </Modal>,
    );
    screen.getByRole('button', { name: '取消' }).focus();
    const user = userEvent.setup();
    await user.keyboard('{Enter}');
    expect(submit).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('无 form 的弹窗走 [data-modal-primary] 回退', () => {
    const primary = vi.fn();
    render(
      <Modal open title="无表单" onClose={vi.fn()}>
        <p>说明文字</p>
        <button type="button" data-modal-primary onClick={primary}>确认导入</button>
      </Modal>,
    );
    fireEvent.keyDown(document, { key: 'Enter' });
    expect(primary).toHaveBeenCalledTimes(1);
  });

  it('嵌套两层 Modal：Enter 只作用最上层', () => {
    const outer = vi.fn();
    const inner = vi.fn();
    render(
      <>
        <Modal open title="外层" onClose={vi.fn()}>
          <button type="button" data-modal-primary onClick={outer}>外层确认</button>
        </Modal>
        <Modal open title="内层" onClose={vi.fn()}>
          <button type="button" data-modal-primary onClick={inner}>内层确认</button>
        </Modal>
      </>,
    );
    fireEvent.keyDown(document, { key: 'Enter' });
    expect(inner).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
  });

  it('有输入字段时焦点仍落在首字段', () => {
    render(
      <Modal open title="新建" onClose={vi.fn()}>
        <form onSubmit={(event) => event.preventDefault()}>
          <input aria-label="名称" />
          <button type="submit">保存</button>
        </form>
      </Modal>,
    );
    expect(document.activeElement).toBe(screen.getByLabelText('名称'));
  });

  it('主按钮 disabled 时不聚焦它，退回现有逻辑且不抛错', () => {
    render(
      <Modal open title="归档" onClose={vi.fn()}>
        <form onSubmit={(event) => event.preventDefault()}>
          <p>说明文字</p>
          <button type="button">取消</button>
          <button type="submit" disabled>归档</button>
        </form>
      </Modal>,
    );
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: '归档' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '取消' }));
  });
});
