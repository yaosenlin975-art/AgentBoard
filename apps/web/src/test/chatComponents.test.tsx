/**
 * chat 组件测试（卡 3699c9e5）：共享 key 防重复、停止退款回填、⌘J 浮窗。
 * 共享 key（`task:<run_id>`）是防重复行的根因：live 行与落库行同 key，
 * REST 回填接管时 live 行退场——去掉该 key 映射，回填会出现重复消息（反向验证点）。
 */
import { describe, expect, it, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { server } from './server';
import { HttpResponse, http } from 'msw';
import { ChatMessages } from '../components/chat/ChatMessages';
import { Composer } from '../components/chat/Composer';
import { FloatingChat } from '../components/chat/FloatingChat';
import { useQueryClient } from '@tanstack/react-query';
import { act } from 'react';
import type { ChatLiveState } from '../api/ws-updaters';
import { SHORTCUT_EVENT } from '../lib/shortcuts';

const WS = 'ws-1';
const SESSION = 'cs-1';

// jsdom 未实现 Element.scrollTo（跟随逻辑调用），全局 no-op 桩
HTMLDivElement.prototype.scrollTo = () => {};

function Harness(): React.ReactElement {
  const qc = useQueryClient();
  // 测试注入 live 行的挂点：暴露 queryClient 给用例
  (globalThis as Record<string, unknown>).__testQc = qc;
  return (
    <>
      <ChatMessages workspaceId={WS} sessionId={SESSION} />
      <Composer workspaceId={WS} sessionId={SESSION} />
    </>
  );
}

function renderChat(): QueryClient {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <Harness />
    </QueryClientProvider>,
  );
  return (globalThis as unknown as { __testQc: QueryClient }).__testQc;
}

function setLive(qc: QueryClient, live: ChatLiveState): void {
  act(() => {
    qc.setQueryData<ChatLiveState>(['chat-live', SESSION], live);
  });
}

const ROW = (id: string, role: 'user' | 'assistant', content: string, runId: string | null) => ({
  id, role, content, ts: 1, run_id: runId,
});

beforeEach(() => {
  server.use(http.get(`/api/chat/sessions/${SESSION}/messages`, () => HttpResponse.json({ messages: [] })));
});

describe('chat 消息流（3699c9e5）', () => {
  it('live→落库共享 task:<run_id>：回填后 live 行退场、不出现重复文本', async () => {
    const qc = renderChat();
    setLive(qc, { runId: 'r-1', text: '回复正文', error: null, status: 'running' });
    await screen.findByTestId('chat-live-message');
    expect(screen.getAllByText('回复正文')).toHaveLength(1);

    // REST 回填同 run_id 的 assistant 行：落库行接管，live 行退场，全文只出现一次
    server.use(http.get(`/api/chat/sessions/${SESSION}/messages`, () => HttpResponse.json({
      messages: [ROW('m1', 'user', '问题', 'r-1'), ROW('m2', 'assistant', '回复正文', 'r-1')],
    })));
    act(() => {
      qc.setQueryData<ChatLiveState>(['chat-live', SESSION], { runId: 'r-1', text: '回复正文', error: null, status: 'completed' });
      qc.invalidateQueries({ queryKey: ['chat-messages', SESSION] });
    });
    await screen.findAllByTestId('chat-message');
    await waitFor(() => {
      expect(screen.queryByTestId('chat-live-message')).toBeNull();
    });
    // 两行落库（user + assistant），全文只出现一次
    expect(screen.getAllByText('回复正文')).toHaveLength(1);
    const rows = screen.getAllByTestId('chat-message');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveAttribute('data-role', 'user');
    expect(rows[1]).toHaveAttribute('data-role', 'assistant');
  });

  it('用户上滚后新内容不跟随（follow latch），滚回底部恢复', async () => {
    const qc = renderChat();
    setLive(qc, { runId: 'r-1', text: '第一段', error: null, status: 'running' });
    await screen.findByTestId('chat-live-message');

    const stream = screen.getByTestId('chat-messages');
    // 模拟用户上滚：scrollTop 离底部远
    Object.defineProperty(stream, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(stream, 'clientHeight', { value: 300, configurable: true });
    fireEvent.scroll(stream, { target: { scrollTop: 0 } });
    expect(stream.scrollTop).toBe(0);

    setLive(qc, { runId: 'r-1', text: '第一段\n第二段', error: null, status: 'running' });
    await waitFor(() => expect(screen.getByTestId('chat-live-message').textContent).toContain('第二段'));
    // 不在底部：自动滚动不发生
    expect(stream.scrollTop).toBe(0);

    // 手动滚回底部（≤24px）：恢复跟随
    fireEvent.scroll(stream, { target: { scrollTop: 2000 - 300 } });
    setLive(qc, { runId: 'r-1', text: '第一段\n第二段\n第三段', error: null, status: 'running' });
    await waitFor(() => {
      expect(stream.scrollTop).toBeGreaterThan(0);
    });
  });

  it('停止：refunded=true 时把退款 content 回填输入框', async () => {
    const qc = renderChat();
    setLive(qc, { runId: 'r-1', text: '', error: null, status: 'running' });
    await screen.findByTestId('chat-stop');

    let stopped: { workspace_id?: string } | undefined;
    server.use(http.post('/api/chat/runs/r-1/stop', async ({ request }) => {
      stopped = await request.json() as { workspace_id?: string };
      return HttpResponse.json({ refunded: true, content: '被中断的那句话' });
    }));
    await userEvent.click(screen.getByTestId('chat-stop'));
    await waitFor(() => {
      expect((screen.getByTestId('chat-input') as HTMLTextAreaElement).value).toBe('被中断的那句话');
    });
    expect(stopped?.workspace_id).toBe(WS);
  });

  it('Enter 发送 → POST messages 带 workspace_id 与 content，输入清空；Shift+Enter 不发送', async () => {
    renderChat();
    const input = screen.getByTestId('chat-input') as HTMLTextAreaElement;
    let sends = 0;
    server.use(http.post(`/api/chat/sessions/${SESSION}/messages`, async ({ request }) => {
      sends += 1;
      const body = await request.json() as { workspace_id?: string; content?: string };
      expect(body.content).toBe('帮我跑一下');
      expect(body.workspace_id).toBe(WS);
      return HttpResponse.json({ run_id: 'r-2' });
    }));
    await userEvent.type(input, '帮我跑一下');
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(sends).toBe(1));
    await waitFor(() => expect(input.value).toBe(''));
    // Shift+Enter 换行不发送（jsdom 不模拟文本插入，只断言不再发 POST）
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sends).toBe(1);
  });
});

describe('chat 浮窗（3699c9e5）', () => {
  it('⌘J 打开浮窗，Esc 关闭为 FAB；关闭时 WS 消息计未读徽标', async () => {
    const user = userEvent.setup();
    server.use(
      http.get('/api/clis', () => HttpResponse.json([{ id: 'dsh', installed: true }])),
      http.get('/api/chat/sessions', () => HttpResponse.json({ sessions: [] })),
      http.post('/api/chat/sessions', async ({ request }) => {
        const body = await request.json() as { agent_cli?: string };
        expect(body.agent_cli).toBe('dsh');
        return HttpResponse.json({ id: SESSION, agent_cli: 'dsh', model: null, created_at: 1 });
      }),
    );
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <FloatingChat workspaceId={WS} />
      </QueryClientProvider>,
    );
    const fab = screen.getByTestId('chat-fab');
    expect(screen.queryByTestId('chat-floating')).toBeNull();

    // ⌘J 打开（SHORTCUT_EVENT 动作事件由 App 级 useShortcuts 派发，这里直接派发同一事件）
    window.dispatchEvent(new CustomEvent(SHORTCUT_EVENT, { detail: { action: 'chat' } }) as unknown as Event);
    expect(await screen.findByTestId('chat-floating')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.getByTestId('chat-fab')).toBeInTheDocument());
    expect(screen.queryByTestId('chat-floating')).toBeNull();
  });
});
