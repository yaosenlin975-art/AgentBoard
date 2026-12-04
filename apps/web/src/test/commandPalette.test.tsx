/**
 * P3-16 命令面板（CommandPalette.tsx）：SHORTCUT_EVENT 'palette' 开关、issue/知识页搜索与执行、空态。
 * 直接渲染组件（App 壳集成在 shortcuts.test.tsx）；数据走 MSW（issues / knowledge search）。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import { CommandPalette } from '../components/shell/CommandPalette';
import { SHORTCUT_EVENT, type ShortcutEventDetail } from '../lib/shortcuts';
import { useNavStore } from '../state/navStore';
import { useAppStore } from '../state/appStore';
import { usePanelStore } from '../state/panelStore';
import { server } from './server';

const issues = [
  { id: 'i-1', workspace_id: 'ws-1', title: '修复登录闪退', status: '进行中' },
  { id: 'i-2', workspace_id: 'ws-1', title: '迁移数据库', status: '待规划' },
];
const kbHits = [{ page_id: 'p-9', title: '限流设计', snippet: '令牌桶 100rps' }];

function dispatchPalette() {
  act(() => {
    window.dispatchEvent(new CustomEvent<ShortcutEventDetail>(SHORTCUT_EVENT, { detail: { action: 'palette' } }));
  });
}

function renderPalette() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <CommandPalette />
    </QueryClientProvider>,
  );
}

function openPalette() {
  renderPalette();
  dispatchPalette();
  return screen.getByTestId('palette-input');
}

describe('CommandPalette', () => {
  beforeEach(() => {
    server.use(
      http.get('/api/issues', () => HttpResponse.json(issues)),
      http.get('/api/knowledge/search', () => HttpResponse.json([])),
    );
  });

  it('SHORTCUT_EVENT 开关；默认无搜索请求（needle 为空不发 kb 查询）', () => {
    renderPalette();
    expect(screen.queryByTestId('command-palette')).not.toBeInTheDocument();
    dispatchPalette();
    expect(screen.getByTestId('command-palette')).toBeInTheDocument();
    expect(screen.getByTestId('palette-item-view-board')).toBeInTheDocument();
    expect(screen.getByTestId('palette-item-new-issue')).toBeInTheDocument();
    expect(screen.getByTestId('palette-item-smart-create')).toBeInTheDocument();
    dispatchPalette();
    expect(screen.queryByTestId('command-palette')).not.toBeInTheDocument();
  });

  it('issue 搜索：输入过滤（客户端）+ 点击 → focusIssue 且面板关闭', async () => {
    server.use(
      http.get('/api/issues', ({ request }) => {
        expect(new URL(request.url).searchParams.get('workspace')).toBe('ws-1');
        return HttpResponse.json(issues);
      }),
    );
    useAppStore.setState({ workspaceId: 'ws-1', wsStatus: 'open' });
    const input = openPalette();
    fireEvent.change(input, { target: { value: '闪退' } });
    const item = await screen.findByTestId('palette-item-issue-i-1');
    fireEvent.click(item);
    expect(useNavStore.getState().boardFocus).toBe('i-1');
    expect(useNavStore.getState().view).toBe('board');
    expect(screen.queryByTestId('command-palette')).not.toBeInTheDocument();
    expect(usePanelStore.getState().refPanel).toBeNull();
  });

  it('知识页搜索：打 KB 端点 + 点击 → openRef 知识页', async () => {
    server.use(
      http.get('/api/knowledge/search', ({ request }) => {
        const params = new URL(request.url).searchParams;
        expect(params.get('q')).toBe('限流');
        expect(params.get('scope')).toBe('workspace');
        expect(params.get('workspace_id')).toBe('ws-1');
        return HttpResponse.json(kbHits);
      }),
    );
    useAppStore.setState({ workspaceId: 'ws-1', wsStatus: 'open' });
    const input = openPalette();
    fireEvent.change(input, { target: { value: '限流' } });
    const item = await screen.findByTestId('palette-item-kb-p-9');
    fireEvent.click(item);
    expect(usePanelStore.getState().refPanel).toEqual({ kind: 'knowledge', id: 'p-9', title: '限流设计' });
    expect(screen.queryByTestId('command-palette')).not.toBeInTheDocument();
  });

  it('无命中：显示空态；无工作区时 issue/知识组不出现', async () => {
    useAppStore.setState({ workspaceId: 'ws-1', wsStatus: 'open' });
    const input = openPalette();
    fireEvent.change(input, { target: { value: 'zzz-no-hit' } });
    await waitFor(() => expect(screen.getByTestId('palette-empty')).toBeInTheDocument());

    useAppStore.setState({ workspaceId: null, wsStatus: 'open' });
    fireEvent.change(input, { target: { value: '任意' } });
    expect(screen.queryByTestId('palette-item-issue-i-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('palette-item-kb-p-9')).not.toBeInTheDocument();
    expect(screen.getByTestId('palette-empty')).toBeInTheDocument();
  });
});
