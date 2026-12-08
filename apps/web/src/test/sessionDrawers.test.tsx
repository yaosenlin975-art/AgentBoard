// @vitest-environment jsdom
/**
 * 卡 77d1a6b5：左栏会话抽屉 + 新建会话弹窗（用户 5 项拍板的组件级验证）。
 * 拍板① 手风琴：点某工作区 = 展开它并切换当前工作区；再点同一个 = 全收起且不切走；
 * 拍板② 无聊天工作区不渲染；全空时空态文案「暂无会话，点「＋ 新建会话」开始」；
 * 拍板③ 三 dropdown（CLI / 该 CLI 模型 / 目标工作区），模型来自 GET /api/clis/:id/models（禁止硬编码映射）；
 * 反向验证：错误态可重试、会话点击定位（chatSessionFocus）。
 */
import { describe, expect, it, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { server } from './server';
import { HttpResponse, http } from 'msw';
import { SessionDrawers } from '../components/chat/SessionDrawers';
import { NewChatDialog } from '../components/chat/NewChatDialog';
import { useAppStore } from '../state/appStore';
import { useNavStore } from '../state/navStore';

const WS_A = 'ws-a';
const WS_B = 'ws-b';
const SESSION_A1 = 'cs-a1';

const WORKSPACES = [
  { id: WS_A, name: '工作区甲', path: 'C:/a', created_at: 1 },
  { id: WS_B, name: '工作区乙', path: 'C:/b', created_at: 2 },
];

/** 按 data-ws-id 取抽屉 li（data-testid 是精确匹配，工作区维筛选用 dataset 过滤） */
function drawerOf(wsId: string): HTMLElement {
  const drawer = screen.getAllByTestId('session-drawer').find((el) => el.dataset.wsId === wsId);
  expect(drawer, `抽屉 ${wsId} 应存在`).toBeDefined();
  return drawer!;
}

function drawerHeadOf(wsId: string): HTMLElement {
  return within(drawerOf(wsId)).getByTestId('session-drawer-head');
}

/** SessionDrawers 的会话行（ChatSessionRow 形状） */
function sessionOf(wsId: string, id: string, createdAt: number) {
  return { id, workspace_id: wsId, agent_cli: 'dsh', model: null, created_at: createdAt };
}

function renderWith(wsId: string | null = WS_A): QueryClient {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <SessionDrawers currentWorkspaceId={wsId} />
    </QueryClientProvider>,
  );
  return qc;
}

beforeEach(() => {
  localStorage.clear();
  useAppStore.setState({ workspaceId: WS_A });
  useNavStore.setState({ view: 'board', chatSessionFocus: null, boardFocus: null });
  server.use(
    http.get('/api/workspaces', () => HttpResponse.json(WORKSPACES)),
    http.get('/api/chat/sessions/all', () =>
      HttpResponse.json({
        sessions: [
          sessionOf(WS_A, SESSION_A1, 100),
          sessionOf(WS_A, 'cs-a2', 200),
          sessionOf(WS_B, 'cs-b1', 300),
        ],
      }),
    ),
  );
});

describe('会话抽屉（拍板①②）', () => {
  it('拍板②：无聊天的工作区不渲染，有聊天的按工作区分抽屉', async () => {
    // 只返回 ws-a 的会话——ws-b 无聊天，抽屉不渲染
    server.use(
      http.get('/api/chat/sessions/all', () =>
        HttpResponse.json({ sessions: [sessionOf(WS_A, SESSION_A1, 100)] }),
      ),
    );
    renderWith(WS_A);
    await waitFor(() => expect(screen.getAllByTestId('session-drawer')).toHaveLength(1));
    expect(drawerOf(WS_A)).toBeInTheDocument();
    expect(screen.queryByTestId('session-drawer')).not.toBeNull();
  });

  it('拍板①：初始展开当前工作区；点另一抽屉 = 展开它并切换当前工作区（手风琴）', async () => {
    renderWith(WS_A);
    await waitFor(() => expect(screen.getAllByTestId('session-drawer')).toHaveLength(2));
    expect(drawerOf(WS_A).dataset.expanded).toBe('true');
    expect(drawerOf(WS_B).dataset.expanded).toBe('false');

    await userEvent.click(drawerHeadOf(WS_B));
    // 手风琴：ws-b 展开、ws-a 收起；同时当前工作区切到 ws-b（拍板①）
    expect(drawerOf(WS_B).dataset.expanded).toBe('true');
    expect(drawerOf(WS_A).dataset.expanded).toBe('false');
    expect(useAppStore.getState().workspaceId).toBe(WS_B);
  });

  it('拍板①：点当前已展开的抽屉 → 全收起（手风琴），当前工作区不切走', async () => {
    useAppStore.setState({ workspaceId: WS_B });
    renderWith(WS_B);
    await waitFor(() => expect(screen.getAllByTestId('session-drawer')).toHaveLength(2));
    await userEvent.click(drawerHeadOf(WS_B));
    expect(drawerOf(WS_B).dataset.expanded).toBe('false');
    expect(drawerOf(WS_A).dataset.expanded).toBe('false');
    expect(useAppStore.getState().workspaceId).toBe(WS_B);
  });
  it('拍板②：全部工作区无会话时空态文案', async () => {
    server.use(http.get('/api/chat/sessions/all', () => HttpResponse.json({ sessions: [] })));
    renderWith(WS_A);
    await waitFor(() => expect(screen.getByTestId('session-drawers-empty')).toBeInTheDocument());
    expect(screen.getByTestId('session-drawers-empty').textContent).toBe('暂无会话，点「＋ 新建会话」开始');
    expect(screen.queryByTestId('session-drawer')).toBeNull();
  });

  it('反向：加载失败给错误态 + 重试恢复', async () => {
    server.use(http.get('/api/chat/sessions/all', () => HttpResponse.json({}, { status: 500 })));
    renderWith(WS_A);
    await waitFor(() => expect(screen.getByTestId('session-drawers-error')).toBeInTheDocument());
    server.use(
      http.get('/api/chat/sessions/all', () =>
        HttpResponse.json({ sessions: [sessionOf(WS_A, SESSION_A1, 100)] }),
      ),
    );
    await userEvent.click(screen.getByTestId('session-drawers-retry'));
    await waitFor(() => expect(screen.getAllByTestId('session-drawer')).toHaveLength(1));
  });

  it('会话项点击：切到该工作区并 focus 定位（navStore.chatSessionFocus）', async () => {
    renderWith(WS_A);
    await waitFor(() => expect(screen.getAllByTestId('session-drawer')).toHaveLength(2));
    await userEvent.click(drawerHeadOf(WS_B));
    const itemB = within(drawerOf(WS_B)).getByTestId('session-item');
    await userEvent.click(itemB);
    expect(useAppStore.getState().workspaceId).toBe(WS_B);
    expect(useNavStore.getState().chatSessionFocus).toBe('cs-b1');
  });
});

describe('新建会话弹窗（拍板③）', () => {
  const POST_BODIES: Array<{ workspace_id?: string; agent_cli?: string; model?: string }> = [];
  const MODELS: Record<string, Array<{ id: string; source: string }>> = {
    dsh: [{ id: 'dsh-chat', source: 'probed' }, { id: 'dsh-reason', source: 'probed' }],
    codex: [{ id: 'gpt-x', source: 'probed' }],
  };

  function renderDialog(): void {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <NewChatDialog open onClose={() => undefined} />
      </QueryClientProvider>,
    );
  }

  beforeEach(() => {
    POST_BODIES.length = 0;
    server.use(
      http.get('/api/workspaces', () => HttpResponse.json(WORKSPACES)),
      http.get('/api/clis', () =>
        HttpResponse.json([
          { id: 'dsh', displayName: 'DSH', installed: true, version: '1' },
          { id: 'codex', displayName: 'Codex', installed: true, version: '1' },
        ]),
      ),
      http.get('/api/clis/:id/models', ({ params }) =>
        HttpResponse.json(MODELS[params.id as string] ?? []),
      ),
      http.post('/api/chat/sessions', async ({ request }) => {
        POST_BODIES.push((await request.json()) as { workspace_id?: string; agent_cli?: string; model?: string });
        return HttpResponse.json(sessionOf(WS_A, 'cs-new', 400), { status: 201 });
      }),
    );
  });

  it('三 dropdown 默认值：CLI=首个已安装、模型=能力接口首个（非硬编码）、工作区=当前（带「（当前）」）', async () => {
    renderDialog();
    const cli = await screen.findByTestId<HTMLSelectElement>('chat-new-cli');
    await waitFor(() => expect(cli.options.length).toBe(2));
    expect(cli.value).toBe('dsh');
    // 两个已安装 CLI 都在选项里；模型来自能力接口首项
    expect([...cli.options].map((o) => o.value)).toEqual(['dsh', 'codex']);
    const model = screen.getByTestId<HTMLSelectElement>('chat-new-model');
    await waitFor(() => expect(model.value).toBe('dsh-chat'));
    const ws = screen.getByTestId<HTMLSelectElement>('chat-new-workspace');
    expect(ws.value).toBe(WS_A);
    expect(ws.selectedOptions[0]?.textContent).toBe('工作区甲（当前）');
  });

  it('切换 CLI：模型清单随新 CLI 的能力接口级联重置（数据全来自端点，无前端映射）', async () => {
    renderDialog();
    const model = await screen.findByTestId<HTMLSelectElement>('chat-new-model');
    await waitFor(() => expect(model.value).toBe('dsh-chat'));
    await userEvent.selectOptions(screen.getByTestId('chat-new-cli'), 'codex');
    await waitFor(() => expect(model.value).toBe('gpt-x'));
  });

  it('创建成功：POST 带 model，切到目标工作区并 focusChatSession 定位新会话', async () => {
    renderDialog();
    await screen.findByTestId<HTMLSelectElement>('chat-new-cli');
    await waitFor(() => expect(screen.getByTestId<HTMLSelectElement>('chat-new-model').value).toBe('dsh-chat'));
    await userEvent.click(screen.getByTestId('chat-new-submit'));
    await waitFor(() => expect(POST_BODIES).toHaveLength(1));
    expect(POST_BODIES[0]).toMatchObject({ workspace_id: WS_A, agent_cli: 'dsh', model: 'dsh-chat' });
    expect(useAppStore.getState().workspaceId).toBe(WS_A);
    expect(useNavStore.getState().chatSessionFocus).toBe('cs-new');
  });

  it('反向：能力接口失败给重试，恢复后模型可选', async () => {
    let failModels = true;
    server.use(http.get('/api/clis/dsh/models', () =>
      failModels ? HttpResponse.json({}, { status: 500 }) : HttpResponse.json(MODELS.dsh),
    ));
    renderDialog();
    const retry = await screen.findByTestId('chat-model-retry');
    failModels = false;
    await userEvent.click(retry);
    await waitFor(() => expect(screen.getByTestId<HTMLSelectElement>('chat-new-model').value).toBe('dsh-chat'));
  });

  it('模型清单为空：select 提示「未发现可用模型」且仍可创建（POST 不带 model）', async () => {
    server.use(http.get('/api/clis/dsh/models', () => HttpResponse.json([])));
    renderDialog();
    const model = await screen.findByTestId<HTMLSelectElement>('chat-new-model');
    await waitFor(() => expect(model.selectedOptions[0]?.textContent).toBe('未发现可用模型'));
    await userEvent.click(screen.getByTestId('chat-new-submit'));
    await waitFor(() => expect(POST_BODIES).toHaveLength(1));
    expect(POST_BODIES[0]).not.toHaveProperty('model');
    expect(useNavStore.getState().chatSessionFocus).toBe('cs-new');
  });
});
