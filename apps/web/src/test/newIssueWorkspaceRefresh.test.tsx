/**
 * 卡 7f40de50：new-issue 独立浮窗存续期间，主窗新增工作区后下拉即时刷新。
 * 链路：主窗写跨窗 storage 信号 → 浮窗失效 ['workspaces'] 重取 → 新工作区出现在下拉 →
 * 可选中并建单，POST /api/issues 关联新工作区真实 ID。
 * 去掉浮窗侧订阅（修复前）本用例必红：信号无人消费，下拉停留在旧列表。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import type { Workspace } from '@agentboard/shared';
import { NewIssueWindow } from '../components/newIssue/NewIssueWindow';
import { useAppStore } from '../state/appStore';
import { resetOverlays } from '../state/overlayStore';
import { WORKSPACES_CHANGED_KEY, notifyWorkspacesChanged } from '../lib/workspaceEvents';
import { server } from './server';

const INITIAL: Workspace[] = [
  { id: 'ws-1', name: '主项目', path: 'D:/main', created_at: 1 },
];

function renderWindow() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <NewIssueWindow />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  resetOverlays();
  useAppStore.setState({ workspaceId: null });
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = { invoke: vi.fn(async () => undefined) };
});

afterEach(() => {
  window.history.replaceState({}, '', '/');
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  vi.restoreAllMocks();
});

describe('卡 7f40de50：new-issue 浮窗工作区下拉跨窗刷新', () => {
  it('浮窗打开后主窗新增工作区：下拉即时出现新工作区，可选中并建单关联真实 ID', async () => {
    let list: Workspace[] = INITIAL;
    server.use(http.get('/api/workspaces', () => HttpResponse.json(list)));
    const created: Array<Record<string, unknown>> = [];
    server.use(http.post('/api/issues', async ({ request }) => {
      created.push(await request.json() as Record<string, unknown>);
      return HttpResponse.json({
        id: 'issue-new', workspace_id: 'ws-new', title: '新工作区里的任务', description: '',
        priority: '中', labels: [], status: '待规划', created_at: 1, updated_at: 1,
      });
    }));

    renderWindow();
    const select = screen.getByTestId('new-issue-workspace') as HTMLSelectElement;
    expect(await within(select).findByText('主项目')).toBeTruthy();
    expect(select).not.toBeDisabled();
    expect(within(select).queryByText('新工作区')).toBeNull();

    // 主窗创建新工作区：写跨窗信号（写入方自己收不到 storage 事件，这里手动派发模拟另一窗口收到）
    act(() => {
      list = [...INITIAL, { id: 'ws-new', name: '新工作区', path: 'D:/new', created_at: 2 }];
      notifyWorkspacesChanged();
      window.dispatchEvent(new StorageEvent('storage', {
        key: WORKSPACES_CHANGED_KEY,
        newValue: localStorage.getItem(WORKSPACES_CHANGED_KEY),
      }));
    });

    expect(await within(select).findByText('新工作区')).toBeTruthy();
    await userEvent.selectOptions(select, 'ws-new');
    await userEvent.type(screen.getByTestId('new-issue-title'), '新工作区里的任务');
    await userEvent.click(screen.getByTestId('new-issue-submit'));

    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]).toMatchObject({ workspace_id: 'ws-new', title: '新工作区里的任务' });
  });
});
