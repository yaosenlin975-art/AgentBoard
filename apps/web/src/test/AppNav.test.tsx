/**
 * S2a：左栏是唯一导航，App 的视图切换全部由 navStore 驱动（不再有/knowledgeOpen/logOpen 三态）。
 * 覆盖：五入口逐一点切、选中态、幂等、刷新后保持、工具条入口与左栏写同一份 store。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import App from '../App';
import { server } from './server';
import { resetOverlays } from '../state/overlayStore';
import { usePanelStore } from '../state/panelStore';
import { NAV_STORAGE_KEY, useNavStore } from '../state/navStore';
import { useAppStore } from '../state/appStore';

class InertWebSocket {
  close(): void {}
}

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

beforeEach(() => {
  localStorage.clear();
  resetOverlays();
  useNavStore.setState({ view: 'board', drawer: null });
  useAppStore.setState({ workspaceId: 'ws-1', wsStatus: 'open' });
  usePanelStore.setState({
    view: null,
    issueId: null,
    refPanel: null,
    rightOpen: false,
  });
  server.use(
    http.get('/api/workspaces', () => HttpResponse.json(workspaces)),
    http.get('/api/systems/summary', () => HttpResponse.json({ items: [] })),
    http.get('/api/issues', () => HttpResponse.json([])),
    http.get('/api/sessions', () => HttpResponse.json([])),
    http.get('/api/clis', () => HttpResponse.json([])),
    http.get('/api/workspaces/:id/statuses', () => HttpResponse.json([])),
    http.get('/api/workspaces/:id/changelog', () => HttpResponse.json({ items: [], next_offset: null })),
    http.get('/api/knowledge/pages', () => HttpResponse.json({ items: [], next_offset: null })),
    http.get('/api/knowledge/search', () => HttpResponse.json([])),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('S2a 左栏导航（navStore 驱动）', () => {
  it('默认渲染左栏：六入口 + 工作区名/路径 + 当前视图选中态', async () => {
    renderApp();
    expect(screen.getByTestId('sidebar')).toBeInTheDocument();
    for (const view of ['home', 'board', 'decisions', 'knowledge', 'log', 'guide']) {
      expect(screen.getByTestId(`sidebar-entry-${view}`)).toBeInTheDocument();
    }
    expect(screen.queryByTestId('sidebar-entry-tree')).not.toBeInTheDocument();
    expect(screen.getByTestId('sidebar-entry-board')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('sidebar-entry-knowledge')).not.toHaveAttribute('aria-current');
    return waitFor(() => {
      expect(screen.getByTestId('sidebar-workspace')).toHaveTextContent('主项目');
      expect(screen.getByTestId('sidebar-workspace-path')).toHaveTextContent('D:\\demo');
    });
  });

  // 六视图逐个完整挂载（knowledge 内部 waitFor 上限 5000ms），负载下总耗时可超默认 5000ms，单独放宽
  it('逐个点入口：navStore.view 跟着变，main 渲染对应视图', async () => {
    renderApp();

    fireEvent.click(screen.getByTestId('sidebar-entry-home'));
    expect(useNavStore.getState().view).toBe('home');
    await waitFor(() => expect(screen.getByTestId('home-view')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('sidebar-entry-decisions'));
    expect(useNavStore.getState().view).toBe('decisions');
    expect(screen.getByTestId('sidebar-entry-decisions')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('sidebar-entry-board')).not.toHaveAttribute('aria-current');

    fireEvent.click(screen.getByTestId('sidebar-entry-knowledge'));
    expect(useNavStore.getState().view).toBe('knowledge');
    await waitFor(() => expect(screen.getByRole('region', { name: '共享知识库' })).toBeInTheDocument(), { timeout: 5000 });

    fireEvent.click(screen.getByTestId('sidebar-entry-log'));
    expect(useNavStore.getState().view).toBe('log');
    await waitFor(() => expect(screen.getByTestId('changelog-panel')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('sidebar-entry-guide'));
    expect(useNavStore.getState().view).toBe('guide');
    await waitFor(() => expect(screen.getByTestId('guide-view')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('sidebar-entry-board'));
    expect(useNavStore.getState().view).toBe('board');
    expect(screen.getByTestId('board-columns')).toBeInTheDocument();
  }, 15000);

  it('再点已激活入口保持该视图（导航语义是「选一个」，不是 toggle）', () => {
    useNavStore.setState({ view: 'knowledge' });
    renderApp();
    fireEvent.click(screen.getByTestId('sidebar-entry-knowledge'));
    expect(useNavStore.getState().view).toBe('knowledge');
  });

  it('刷新后回到同一视图（view 持久化）', async () => {
    localStorage.setItem(NAV_STORAGE_KEY, JSON.stringify({ state: { view: 'knowledge' }, version: 0 }));
    await act(async () => {
      await useNavStore.persist.rehydrate();
    });
    expect(useNavStore.getState().view).toBe('knowledge');

    renderApp();
    expect(screen.getByTestId('sidebar-entry-knowledge')).toHaveAttribute('aria-current', 'page');
    await waitFor(() => expect(screen.getByRole('region', { name: '共享知识库' })).toBeInTheDocument(), { timeout: 5000 });
  });

  it('FIX-2 后视图切换只走左栏入口（工具条不再有 ViewSwitcher）', async () => {
    renderApp();
    // 工具条与左栏都不再有任务树入口
    const main = screen.getByTestId('main-content');
    expect(within(main).queryByRole('button', { name: '任务树' })).toBeNull();
    expect(screen.queryByTestId('sidebar-entry-tree')).not.toBeInTheDocument();
    // 左栏入口负责切换，状态写同一份 navStore
    fireEvent.click(screen.getByTestId('sidebar-entry-decisions'));
    expect(useNavStore.getState().view).toBe('decisions');
    expect(screen.getByTestId('sidebar-entry-decisions')).toHaveAttribute('aria-current', 'page');
  });
});
