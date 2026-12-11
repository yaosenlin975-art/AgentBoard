// @vitest-environment jsdom
/**
 * 卡 ba9053d4：会话整页两栏布局——左列聊天列表（会话条目 + 新建入口），右侧通栏聊天界面。
 * 反向验证：未选中会话时右侧是占位而非空白；选中后聊天区（消息流 + 输入区）出现；
 * 空列表给空态文案；「＋ 新建」弹 NewChatDialog。
 */
import { describe, expect, it, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { server } from './server';
import { HttpResponse, http } from 'msw';
import { ChatPage } from '../components/chat/ChatPage';
import { useNavStore } from '../state/navStore';

const WS = 'ws-1';
const SESSION_A = 'cs-a';
const SESSION_B = 'cs-b';

// jsdom 未实现 Element.scrollTo（ChatMessages 跟随逻辑调用），全局 no-op 桩
HTMLDivElement.prototype.scrollTo = () => {};

function sessionOf(id: string, agentCli: string, createdAt: number) {
  return { id, workspace_id: WS, agent_cli: agentCli, model: null, created_at: createdAt };
}

function renderPage(): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ChatPage workspaceId={WS} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  useNavStore.setState({ view: 'chat', chatSessionFocus: null, boardFocus: null });
  server.use(
    http.get('/api/chat/sessions', () => HttpResponse.json({ sessions: [sessionOf(SESSION_A, 'codebuddy', 1000), sessionOf(SESSION_B, 'deepseek', 2000)] })),
    http.get('/api/chat/sessions/all', () => HttpResponse.json({ sessions: [sessionOf(SESSION_A, 'codebuddy', 1000), sessionOf(SESSION_B, 'deepseek', 2000)] })),
    http.get('/api/chat/sessions/:id/messages', () => HttpResponse.json({ messages: [] })),
    http.get('/api/clis', () => HttpResponse.json([])),
    http.get('/api/workspaces', () => HttpResponse.json([{ id: WS, name: '主项目', path: 'D:/demo', created_at: 1 }])),
  );
});

describe('会话整页两栏布局（卡 ba9053d4）', () => {
  it('左列列出会话（agent_cli + 元信息），右侧未选中时给占位', async () => {
    renderPage();
    const list = await screen.findByTestId('chat-session-list');
    expect(list).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByTestId('chat-session-item')).toHaveLength(2));
    expect(screen.getByTestId('chat-session-list')).toHaveTextContent('codebuddy');
    expect(screen.getByTestId('chat-session-list')).toHaveTextContent('deepseek');
    expect(screen.getByTestId('chat-session-list')).toHaveTextContent('默认模型');
    // 未选中：右侧占位，不渲染消息流与输入区
    expect(screen.getByTestId('chat-empty-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('chat-messages')).not.toBeInTheDocument();
    expect(screen.queryByTestId('chat-composer')).not.toBeInTheDocument();
  });

  it('点会话项：高亮切换 + 右侧渲染消息流与输入区', async () => {
    renderPage();
    await waitFor(() => expect(screen.getAllByTestId('chat-session-item')).toHaveLength(2));
    const [first, second] = screen.getAllByTestId('chat-session-item');
    await userEvent.click(second!);
    expect(second).toHaveAttribute('data-active', 'true');
    expect(first).toHaveAttribute('data-active', 'false');
    expect(await screen.findByTestId('chat-messages')).toBeInTheDocument();
    expect(screen.getByTestId('chat-composer')).toBeInTheDocument();
    expect(screen.queryByTestId('chat-empty-panel')).not.toBeInTheDocument();
  });

  it('空列表给空态文案；「＋ 新建」弹新建会话弹窗', async () => {
    server.use(http.get('/api/chat/sessions', () => HttpResponse.json({ sessions: [] })));
    server.use(http.get('/api/chat/sessions/all', () => HttpResponse.json({ sessions: [] })));
    renderPage();
    expect(await screen.findByTestId('chat-session-empty')).toHaveTextContent('暂无会话');
    await userEvent.click(screen.getByTestId('chat-new-session'));
    expect(await screen.findByTestId('chat-new-dialog')).toBeInTheDocument();
  });
});
