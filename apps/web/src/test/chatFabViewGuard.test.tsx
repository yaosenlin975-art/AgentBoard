// @vitest-environment jsdom
/**
 * 卡 c0d784b4：全页会话（navStore.view==='chat'）内右下角聊天 FAB 隐藏；其他视图照常显示。
 * 反向验证：board 视图 FAB 仍在；view==='chat' 下 ⌘J 浮窗仍可打开（只隐藏 FAB，不改浮窗行为）。
 * 卡 77d1a6b5 拍板④：新增「创建任务」浮标——存在性、位置不重叠、点击弹 NewIssueDialog、
 * chat 整页与无工作区时的反向隐藏。
 */
import { describe, expect, it, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { server } from './server';
import { HttpResponse, http } from 'msw';
import { FloatingChat } from '../components/chat/FloatingChat';
import { useNavStore } from '../state/navStore';
import { SHORTCUT_EVENT } from '../lib/shortcuts';

const WS = 'ws-1';

function renderFab(workspaceId: string | null = WS) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <FloatingChat workspaceId={workspaceId} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  useNavStore.setState({ view: 'board', drawer: null });
  server.use(
    http.get('/api/clis', () => HttpResponse.json([{ id: 'dsh', installed: true }])),
    http.get('/api/chat/sessions', () => HttpResponse.json({ sessions: [] })),
  );
});

describe('chat FAB 视图守卫（c0d784b4）', () => {
  it('view===chat：FAB 隐藏', () => {
    useNavStore.setState({ view: 'chat' });
    renderFab();
    expect(screen.queryByTestId('chat-fab')).toBeNull();
    expect(screen.queryByTestId('chat-floating')).toBeNull();
  });

  it('反向：view===board 时 FAB 正常显示', () => {
    renderFab();
    expect(screen.getByTestId('chat-fab')).toBeInTheDocument();
  });

  it('view===chat 下 ⌘J 浮窗仍可打开（只隐藏 FAB）', async () => {
    useNavStore.setState({ view: 'chat' });
    renderFab();
    window.dispatchEvent(new CustomEvent(SHORTCUT_EVENT, { detail: { action: 'chat' } }) as unknown as Event);
    expect(await screen.findByTestId('chat-floating')).toBeInTheDocument();
  });
});

describe('创建任务浮标（77d1a6b5 拍板④）', () => {
  it('有工作区时浮标存在且位于 chat FAB 上方（bottom 84px > 24px，不重叠）', () => {
    renderFab();
    const taskFab = screen.getByTestId('chat-task-fab');
    expect(taskFab).toBeInTheDocument();
    expect(taskFab.className).toContain('bottom-[84px]');
    expect(screen.getByTestId('chat-fab').className).toContain('bottom-6');
    expect(taskFab.getAttribute('aria-label')).toBe('创建任务');
  });

  it('点击浮标弹 NewIssueDialog（含标题输入框），关闭后弹窗消失', async () => {
    const user = userEvent.setup();
    renderFab();
    await user.click(screen.getByTestId('chat-task-fab'));
    expect(await screen.findByTestId('new-issue-title')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByTestId('new-issue-title')).toBeNull());
  });

  it('反向：view===chat 时整页聊天即界面，任务浮标与 FAB 一并隐藏', () => {
    useNavStore.setState({ view: 'chat' });
    renderFab();
    expect(screen.queryByTestId('chat-task-fab')).toBeNull();
    expect(screen.queryByTestId('chat-fab')).toBeNull();
  });

  it('反向：无工作区（workspaceId=null）不渲染任务浮标', () => {
    renderFab(null);
    expect(screen.queryByTestId('chat-task-fab')).toBeNull();
    expect(screen.getByTestId('chat-fab')).toBeInTheDocument();
  });
});
