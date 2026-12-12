/**
 * 卡 6338c169：new-issue 独立浮窗（/new-issue）。
 * - 默认工作区取 localStorage 持久化选中；无选中/已归档回退第一个未归档（属性穷举）；
 * - 复用共享 NewIssueDialog 表单（new-issue-form 可见、可输入标题）；
 * - ✕ / 表单取消 / Esc → invoke close_new_issue_window（销毁窗，下次热键全新表单）；
 * - 加载态 / 错误态（可重试）/ 全归档空态覆盖。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import type { Workspace } from '@agentboard/shared';
import { NewIssueWindow, pickDefaultWorkspace } from '../components/newIssue/NewIssueWindow';
import { useAppStore } from '../state/appStore';
import { resetOverlays } from '../state/overlayStore';
import { server } from './server';

let invokeMock: ReturnType<typeof vi.fn>;

function installTauri(): void {
  invokeMock = vi.fn(async () => undefined);
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = { invoke: invokeMock };
}

const WS: Workspace[] = [
  { id: 'ws-1', name: '主项目', path: 'D:/main', created_at: 1 },
  { id: 'ws-2', name: '第二个', path: 'D:/second', created_at: 2 },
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
  installTauri();
  server.use(http.get('/api/workspaces', () => HttpResponse.json(WS)));
});

afterEach(() => {
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  vi.restoreAllMocks();
});

describe('pickDefaultWorkspace（属性穷举：persisted × 归档组合）', () => {
  const archived = (w: Workspace): Workspace => ({ ...w, archived_at: 5 });
  const cases: Array<{ list: Workspace[]; persisted: string | null; expected: string }> = [
    { list: WS, persisted: 'ws-2', expected: 'ws-2' }, // 持久化命中且未归档 → 用它
    { list: WS, persisted: 'ws-1', expected: 'ws-1' },
    { list: WS, persisted: null, expected: 'ws-1' }, // 无持久化 → 第一个未归档
    { list: WS, persisted: 'gone', expected: 'ws-1' }, // 持久化 id 不在列表 → 回退
    { list: [archived(WS[0]!), WS[1]!], persisted: 'ws-1', expected: 'ws-2' }, // 持久化已归档 → 跳过
    { list: [archived(WS[0]!), archived(WS[1]!)], persisted: 'ws-1', expected: '' }, // 全归档 → 空
    { list: [], persisted: 'ws-1', expected: '' }, // 空列表 → 空
    { list: [], persisted: null, expected: '' },
  ];
  for (const { list, persisted, expected } of cases) {
    it(`persisted=${persisted} active=${list.filter((w) => w.archived_at == null).length}/${list.length} → ${expected || "''"}`, () => {
      expect(pickDefaultWorkspace(list, persisted)).toBe(expected);
    });
  }
});

describe('NewIssueWindow', () => {
  it('挂载后复用共享表单：默认工作区回填持久化选中，标题可输入', async () => {
    useAppStore.setState({ workspaceId: 'ws-2' });
    renderWindow();
    await waitFor(() => expect(screen.getByTestId('new-issue-form')).toBeInTheDocument());
    expect(screen.getByTestId('new-issue-workspace')).toHaveValue('ws-2');
    await userEvent.type(screen.getByTestId('new-issue-title'), '热键建单草稿');
    expect(screen.getByTestId('new-issue-title')).toHaveValue('热键建单草稿');
    // 挂载不触发任何壳侧关闭
    expect(invokeMock).not.toHaveBeenCalledWith('close_new_issue_window');
  });

  it('✕ 关闭浮窗：invoke close_new_issue_window（销毁，非隐藏）', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByTestId('new-issue-form')).toBeInTheDocument());
    await userEvent.click(screen.getByTestId('new-issue-window-close'));
    expect(invokeMock).toHaveBeenCalledWith('close_new_issue_window');
  });

  it('表单 Esc（Modal 顶层）同样销毁浮窗', async () => {
    renderWindow();
    await waitFor(() => expect(screen.getByTestId('new-issue-form')).toBeInTheDocument());
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('close_new_issue_window'));
  });

  it('加载中显示加载态；失败显示错误态并可重试', async () => {
    let fail = true;
    server.use(http.get('/api/workspaces', () => fail
      ? HttpResponse.json({ error: 'boom' }, { status: 500 })
      : HttpResponse.json(WS)));
    renderWindow();
    expect(screen.getByTestId('new-issue-window-loading')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('new-issue-window-error')).toBeInTheDocument());
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => expect(screen.getByTestId('new-issue-form')).toBeInTheDocument());
  });

  it('全部工作区已归档：空态提示，不出表单', async () => {
    server.use(http.get('/api/workspaces', () => HttpResponse.json(WS.map((w) => ({ ...w, archived_at: 9 })))));
    renderWindow();
    await waitFor(() => expect(screen.getByTestId('new-issue-window-empty')).toBeInTheDocument());
    expect(screen.queryByTestId('new-issue-form')).toBeNull();
  });
});