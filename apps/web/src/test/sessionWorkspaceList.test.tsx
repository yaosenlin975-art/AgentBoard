// @vitest-environment jsdom
/**
 * 卡 773197df：会话页左栏列表按工作区 dropdown 分组（用户 4 项拍板的组件级验证）。
 * 拍板① 工作区为一级 dropdown，组内沿用「置顶/今天/7 天内/更早/已归档」；
 * 拍板② 点其他工作区的会话 = 切到该工作区并打开（一次点击可达）；
 * 拍板③ 当前工作区默认展开，切工作区自动展开新的当前工作区，其余保持手动状态、不持久化；
 * 拍板④ 组头只折叠/展开，不再承担切换工作区（旧抽屉语义已废弃）。
 * 反向验证：无会话工作区不渲染、全空空态、加载失败可重试。
 */
import { describe, expect, it, beforeEach, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import { server } from './server';
import { SessionWorkspaceList } from '../components/chat/SessionWorkspaceList';

const WS_A = 'ws-a';
const WS_B = 'ws-b';
const WS_EMPTY = 'ws-empty';
const NOW = Date.now();

const WORKSPACES = [
  { id: WS_A, name: '工作区甲', path: 'C:/a', created_at: 1 },
  { id: WS_B, name: '工作区乙', path: 'C:/b', created_at: 2 },
  { id: WS_EMPTY, name: '空工作区', path: 'C:/c', created_at: 3 },
];

function sessionOf(wsId: string, id: string, createdAt: number, extra: Record<string, unknown> = {}) {
  return { id, workspace_id: wsId, agent_cli: 'codebuddy', model: null, created_at: createdAt, ...extra };
}

const SESSIONS = [
  sessionOf(WS_A, 'cs-a1', NOW - 60_000, { title: '甲的会话' }),
  sessionOf(WS_B, 'cs-b1', NOW - 120_000, { title: '乙的会话' }),
];

function renderList(currentWorkspaceId: string | null, onSelect = vi.fn()): { onSelect: ReturnType<typeof vi.fn> } {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <SessionWorkspaceList currentWorkspaceId={currentWorkspaceId} activeId={null} onSelect={onSelect} />
    </QueryClientProvider>,
  );
  return { onSelect };
}

function wsGroupOf(wsId: string): HTMLElement {
  const group = screen.getAllByTestId('chat-session-ws-group').find((el) => el.dataset.wsId === wsId);
  expect(group, `工作区组 ${wsId} 应存在`).toBeDefined();
  return group!;
}

beforeEach(() => {
  server.use(
    http.get('/api/chat/sessions/all', () => HttpResponse.json({ sessions: SESSIONS })),
    http.get('/api/workspaces', () => HttpResponse.json(WORKSPACES)),
  );
});

describe('会话页左栏按工作区 dropdown 分组（卡 773197df）', () => {
  it('当前工作区默认展开、其余收起；组头只折叠/展开，不触发切工作区', async () => {
    const { onSelect } = renderList(WS_A);

    await waitFor(() => expect(screen.getAllByTestId('chat-session-ws-group')).toHaveLength(2));
    expect(wsGroupOf(WS_A)).toHaveAttribute('data-expanded', 'true');
    expect(wsGroupOf(WS_B)).toHaveAttribute('data-expanded', 'false');
    expect(within(wsGroupOf(WS_A)).getByText('甲的会话')).toBeInTheDocument();
    expect(within(wsGroupOf(WS_B)).queryByText('乙的会话')).not.toBeInTheDocument();

    await userEvent.click(within(wsGroupOf(WS_B)).getByTestId('chat-session-ws-head'));
    expect(wsGroupOf(WS_B)).toHaveAttribute('data-expanded', 'true');
    expect(within(wsGroupOf(WS_B)).getByText('乙的会话')).toBeInTheDocument();
    expect(onSelect).not.toHaveBeenCalled();

    await userEvent.click(within(wsGroupOf(WS_B)).getByTestId('chat-session-ws-head'));
    expect(wsGroupOf(WS_B)).toHaveAttribute('data-expanded', 'false');
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('点其他工作区的会话：onSelect 带该工作区 id（跨区一次点击可达）', async () => {
    const { onSelect } = renderList(WS_A);
    await waitFor(() => expect(screen.getAllByTestId('chat-session-ws-group')).toHaveLength(2));

    await userEvent.click(within(wsGroupOf(WS_B)).getByTestId('chat-session-ws-head'));
    await userEvent.click(within(wsGroupOf(WS_B)).getByText('乙的会话'));

    expect(onSelect).toHaveBeenCalledWith(WS_B, 'cs-b1');
  });

  it('组头显示工作区名与会话数；无会话的工作区不渲染', async () => {
    renderList(WS_A);
    await waitFor(() => expect(screen.getAllByTestId('chat-session-ws-group')).toHaveLength(2));

    expect(within(wsGroupOf(WS_A)).getByTestId('chat-session-ws-count')).toHaveTextContent('1');
    expect(within(wsGroupOf(WS_A)).getByTestId('chat-session-ws-head')).toHaveTextContent('工作区甲');
    expect(screen.getAllByTestId('chat-session-ws-group').some((el) => el.dataset.wsId === WS_EMPTY)).toBe(false);
  });

  it('三级元素带 data-level 且逐级嵌套：工作区 1 > 时间分组 2 > 会话 3', async () => {
    renderList(WS_A);
    await waitFor(() => expect(screen.getAllByTestId('chat-session-ws-group')).toHaveLength(2));

    const wsSection = wsGroupOf(WS_A);
    const wsHead = within(wsSection).getByTestId('chat-session-ws-head');
    const groupHead = within(wsSection).getByTestId('chat-session-group-head');
    const item = within(wsSection).getByTestId('chat-session-item-wrap');

    expect(wsHead).toHaveAttribute('data-level', '1');
    expect(groupHead).toHaveAttribute('data-level', '2');
    expect(item).toHaveAttribute('data-level', '3');

    expect(item.closest('[data-testid="chat-session-group"]')).toContainElement(groupHead);
    expect(item.closest('[data-testid="chat-session-ws-group"]')).toBe(wsSection);
  });

  it('会话条目挂在缩进引导线容器内（2/3 级各一层左边线）', async () => {
    renderList(WS_A);
    await waitFor(() => expect(screen.getAllByTestId('chat-session-ws-group')).toHaveLength(2));

    const item = within(wsGroupOf(WS_A)).getByTestId('chat-session-item-wrap');
    const guides: Element[] = [];
    for (let el = item.parentElement; el !== null; el = el.parentElement) {
      if (el.className.includes('border-l')) guides.push(el);
    }
    expect(guides).toHaveLength(2);
  });
  it('切到新的当前工作区时自动展开它，并保留用户对其它组的折叠选择', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (currentWorkspaceId: string) => (
      <QueryClientProvider client={qc}>
        <SessionWorkspaceList currentWorkspaceId={currentWorkspaceId} activeId={null} onSelect={vi.fn()} />
      </QueryClientProvider>
    );
    const { rerender } = render(view(WS_A));
    await waitFor(() => expect(screen.getAllByTestId('chat-session-ws-group')).toHaveLength(2));

    await userEvent.click(within(wsGroupOf(WS_A)).getByTestId('chat-session-ws-head'));
    expect(wsGroupOf(WS_A)).toHaveAttribute('data-expanded', 'false');

    rerender(view(WS_B));
    await waitFor(() => expect(wsGroupOf(WS_B)).toHaveAttribute('data-expanded', 'true'));
    expect(wsGroupOf(WS_A)).toHaveAttribute('data-expanded', 'false');
  });

  it('全部工作区都没有会话：空态文案', async () => {
    server.use(http.get('/api/chat/sessions/all', () => HttpResponse.json({ sessions: [] })));
    renderList(WS_A);
    expect(await screen.findByTestId('chat-session-empty')).toHaveTextContent('暂无会话');
    expect(screen.queryAllByTestId('chat-session-ws-group')).toHaveLength(0);
  });

  it('加载失败给错误态，点重试后恢复列表', async () => {
    let failed = false;
    server.use(
      http.get('/api/chat/sessions/all', () => {
        if (!failed) {
          failed = true;
          return HttpResponse.json({ error: 'boom' }, { status: 500 });
        }
        return HttpResponse.json({ sessions: SESSIONS });
      }),
    );
    renderList(WS_A);

    await userEvent.click(await screen.findByTestId('chat-session-list-retry'));
    await waitFor(() => expect(screen.getAllByTestId('chat-session-ws-group')).toHaveLength(2));
  });
});
