// @vitest-environment jsdom
/**
 * 卡 c0d784b4：全页私聊（navStore.view==='chat'）内右下角聊天 FAB 隐藏；其他视图照常显示。
 * 反向验证：board 视图 FAB 仍在；view==='chat' 下 ⌘J 浮窗仍可打开（只隐藏 FAB，不改浮窗行为）。
 */
import { describe, expect, it, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { server } from './server';
import { HttpResponse, http } from 'msw';
import { FloatingChat } from '../components/chat/FloatingChat';
import { useNavStore } from '../state/navStore';
import { SHORTCUT_EVENT } from '../lib/shortcuts';

const WS = 'ws-1';

function renderFab() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <FloatingChat workspaceId={WS} />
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
