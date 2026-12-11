/**
 * e20aeaf9：快捷键唤起快速创建任务（App 级消费 new-issue）。
 * - home / decisions / knowledge / log / guide / chat 视图按 n 打开新建任务弹窗；
 * - board 视图保持 Board 内消费（既有行为，验证不回归）；
 * - 输入框聚焦时按 n 不触发（isEditableTarget 既有口径）；
 * - view!=='board' 时直接派发 SHORTCUT_EVENT 'new-issue' 也能弹出（去掉 App 级接线此用例必红）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import App from '../App';
import { server } from './server';
import { resetOverlays } from '../state/overlayStore';
import { useNavStore, type NavView } from '../state/navStore';
import { useAppStore } from '../state/appStore';
import { usePanelStore } from '../state/panelStore';
import { SHORTCUT_EVENT, type ShortcutEventDetail } from '../lib/shortcuts';

class InertWebSocket {
  close(): void {}
}

const NON_BOARD_VIEWS: NavView[] = ['home', 'decisions', 'knowledge', 'log', 'guide', 'chat'];

const workspaces = [{ id: 'ws-1', name: '主项目', path: 'D:\\demo', created_at: 1 }];

function renderApp() {
  vi.stubGlobal('WebSocket', InertWebSocket);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <App />
    </QueryClientProvider>,
  );
}

function dispatchShortcut(action: ShortcutEventDetail['action']): void {
  window.dispatchEvent(new CustomEvent<ShortcutEventDetail>(SHORTCUT_EVENT, { detail: { action } }));
}

beforeEach(() => {
  localStorage.clear();
  resetOverlays();
  useNavStore.setState({ view: 'board', drawer: null });
  useAppStore.setState({ workspaceId: 'ws-1', wsStatus: 'open' });
  usePanelStore.setState({ view: null, issueId: null, refPanel: null, rightOpen: false });
  server.use(
    http.get('/api/workspaces', () => HttpResponse.json(workspaces)),
    http.get('/api/systems/summary', () => HttpResponse.json({ items: [] })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('App 级新建任务快捷键（e20aeaf9）', () => {
  it.each(NON_BOARD_VIEWS)('%s 视图按 n：打开新建任务弹窗', async (view) => {
    useNavStore.setState({ view });
    renderApp();
    await waitFor(() => expect(screen.getByTestId('sidebar-workspace')).toHaveTextContent('主项目'));
    // 视图就绪（home 有骨架/错误态，等主内容出现稳定元素）
    await waitFor(() => {
      expect(screen.getByTestId('main-content')).toBeInTheDocument();
      if (view === 'home') expect(screen.getByTestId('home-view')).toBeInTheDocument();
    });
    fireEvent.keyDown(window, { key: 'n' });
    expect(await screen.findByTestId('new-issue-form')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByTestId('new-issue-form')).not.toBeInTheDocument());
  });

  it('knowledge 视图聚焦输入时按 n：不触发（输入豁免）', async () => {
    useNavStore.setState({ view: 'knowledge' });
    renderApp();
    await waitFor(() => expect(screen.getByTestId('sidebar-workspace')).toHaveTextContent('主项目'));
    // 知识库页搜索输入框
    const search = await waitFor(() => {
      const el = screen.queryByPlaceholderText(/搜索/);
      if (!el) throw new Error('搜索框未出现');
      return el as HTMLElement;
    });
    fireEvent.focus(search);
    fireEvent.keyDown(search, { key: 'n' });
    expect(screen.queryByTestId('new-issue-form')).not.toBeInTheDocument();
  });

  it('board 视图按 n：Board 既有实例打开，不出现第二个弹窗', async () => {
    useNavStore.setState({ view: 'board' });
    renderApp();
    await waitFor(() => expect(screen.getByTestId('sidebar-workspace')).toHaveTextContent('主项目'));
    fireEvent.keyDown(window, { key: 'n' });
    expect(await screen.findByTestId('new-issue-form')).toBeInTheDocument();
    expect(screen.getAllByTestId('new-issue-form')).toHaveLength(1);
  });

  it('view!==board 时直接派发 SHORTCUT_EVENT new-issue：App 消费并弹出（去接线必红）', async () => {
    useNavStore.setState({ view: 'home' });
    renderApp();
    await waitFor(() => expect(screen.getByTestId('sidebar-workspace')).toHaveTextContent('主项目'));
    dispatchShortcut('new-issue');
    expect(await screen.findByTestId('new-issue-form')).toBeInTheDocument();
  });

  it('快捷键入口与看板入口是同一个建任务窗口壳（xl 面板 + 遮罩层 60）', async () => {
    useNavStore.setState({ view: 'home' });
    renderApp();
    await waitFor(() => expect(screen.getByTestId('sidebar-workspace')).toHaveTextContent('主项目'));
    dispatchShortcut('new-issue');

    const dialog = await screen.findByRole('dialog', { name: '新建任务' });
    expect(dialog.className).toContain('max-w-3xl');
    expect(dialog.className).toContain('max-h-[85vh]');
    expect(dialog.className).toContain('overflow-y-auto');
    expect(screen.getByTestId('modal-overlay').style.zIndex).toBe('60');
    expect(screen.getByTestId('new-issue-form')).toBeInTheDocument();
  });
});
