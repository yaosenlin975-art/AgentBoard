// @vitest-environment jsdom
/**
 * 卡 77d1a6b5：新建会话弹窗（用户拍板③的组件级验证）。
 * 三 dropdown（CLI / 该 CLI 模型 / 目标工作区），模型来自 GET /api/clis/:id/models（禁止硬编码映射）。
 * 反向验证：能力接口失败可重试、模型清单为空仍可创建。
 * 原会话抽屉的用例已随列表迁入会话页，见 sessionWorkspaceList.test.tsx（卡 773197df）。
 */
import { describe, expect, it, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { server } from './server';
import { HttpResponse, http } from 'msw';
import { NewChatDialog } from '../components/chat/NewChatDialog';
import { useAppStore } from '../state/appStore';
import { useNavStore } from '../state/navStore';

const WS_A = 'ws-a';
const WS_B = 'ws-b';

const WORKSPACES = [
  { id: WS_A, name: '工作区甲', path: 'C:/a', created_at: 1 },
  { id: WS_B, name: '工作区乙', path: 'C:/b', created_at: 2 },
];

function sessionOf(wsId: string, id: string, createdAt: number) {
  return { id, workspace_id: wsId, agent_cli: 'dsh', model: null, created_at: createdAt };
}

beforeEach(() => {
  localStorage.clear();
  useAppStore.setState({ workspaceId: WS_A });
  useNavStore.setState({ view: 'board', chatSessionFocus: null, boardFocus: null });
});

describe('新建会话弹窗（拍板③）', () => {
  const POST_BODIES: Array<{ workspace_id?: string; agent_cli?: string; model?: string }> = [];
  const MODELS: Record<string, Array<{ id: string; source: string }>> = {
    codebuddy: [{ id: 'buddy-chat', source: 'probed' }, { id: 'buddy-reason', source: 'probed' }],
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
          { id: 'codebuddy', displayName: 'CodeBuddy', installed: true, version: '1', supportsModelSelection: true },
          { id: 'codex', displayName: 'Codex', installed: true, version: '1', supportsModelSelection: true },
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
    expect(cli.value).toBe('codebuddy');
    expect([...cli.options].map((o) => o.value)).toEqual(['codebuddy', 'codex']);
    const model = screen.getByTestId<HTMLSelectElement>('chat-new-model');
    await waitFor(() => expect(model.value).toBe('buddy-chat'));
    const ws = screen.getByTestId<HTMLSelectElement>('chat-new-workspace');
    expect(ws.value).toBe(WS_A);
    expect(ws.selectedOptions[0]?.textContent).toBe('工作区甲（当前）');
  });

  it('切换 CLI：模型清单随新 CLI 的能力接口级联重置（数据全来自端点，无前端映射）', async () => {
    renderDialog();
    const model = await screen.findByTestId<HTMLSelectElement>('chat-new-model');
    await waitFor(() => expect(model.value).toBe('buddy-chat'));
    await userEvent.selectOptions(screen.getByTestId('chat-new-cli'), 'codex');
    await waitFor(() => expect(model.value).toBe('gpt-x'));
  });

  it('创建成功：POST 带 model，切到目标工作区并 focusChatSession 定位新会话', async () => {
    renderDialog();
    await screen.findByTestId<HTMLSelectElement>('chat-new-cli');
    await waitFor(() => expect(screen.getByTestId<HTMLSelectElement>('chat-new-model').value).toBe('buddy-chat'));
    await userEvent.click(screen.getByTestId('chat-new-submit'));
    await waitFor(() => expect(POST_BODIES).toHaveLength(1));
    expect(POST_BODIES[0]).toMatchObject({ workspace_id: WS_A, agent_cli: 'codebuddy', model: 'buddy-chat' });
    expect(useAppStore.getState().workspaceId).toBe(WS_A);
    expect(useNavStore.getState().chatSessionFocus).toBe('cs-new');
  });

  it('反向：能力接口失败给重试，恢复后模型可选', async () => {
    let failModels = true;
    server.use(http.get('/api/clis/codebuddy/models', () =>
      failModels ? HttpResponse.json({}, { status: 500 }) : HttpResponse.json(MODELS.codebuddy),
    ));
    renderDialog();
    const retry = await screen.findByTestId('chat-model-retry');
    failModels = false;
    await userEvent.click(retry);
    await waitFor(() => expect(screen.getByTestId<HTMLSelectElement>('chat-new-model').value).toBe('buddy-chat'));
  });

  it('模型清单为空：select 提示「未发现可用模型」且仍可创建（POST 不带 model）', async () => {
    server.use(http.get('/api/clis/codebuddy/models', () => HttpResponse.json([])));
    renderDialog();
    const model = await screen.findByTestId<HTMLSelectElement>('chat-new-model');
    await waitFor(() => expect(model.selectedOptions[0]?.textContent).toBe('未发现可用模型'));
    await userEvent.click(screen.getByTestId('chat-new-submit'));
    await waitFor(() => expect(POST_BODIES).toHaveLength(1));
    expect(POST_BODIES[0]).not.toHaveProperty('model');
    expect(useNavStore.getState().chatSessionFocus).toBe('cs-new');
  });

  it('DSH 实况（卡 6c441e16）：installed=true 即出现在 CLI 下拉，选中后可创建', async () => {
    // 现场复刻用户截图场景：/api/clis 返回 codebuddy/opencode/dsh 三者已安装。
    // 修复前 dsh 探测 installed=false 被过滤，下拉只剩 CodeBuddy/OpenCode（截图所示缺口）。
    server.use(
      http.get('/api/clis', () =>
        HttpResponse.json([
          { id: 'codebuddy', displayName: 'CodeBuddy', installed: true, version: '2.191.0', supportsModelSelection: true },
          { id: 'opencode', displayName: 'OpenCode', installed: true, version: 'v2.5.1', supportsModelSelection: true },
          { id: 'dsh', displayName: 'DSH', installed: true, version: '0.2.2-rc.5', supportsModelSelection: false },
        ]),
      ),
      http.get('/api/clis/:id/models', ({ params }) =>
        HttpResponse.json(params.id === 'dsh'
          ? [{ id: 'deepseek-v4-flash', source: 'static' }, { id: 'deepseek-v4-pro', source: 'static' }]
          : [{ id: 'm1', source: 'probed' }]),
      ),
    );
    renderDialog();
    const cli = await screen.findByTestId<HTMLSelectElement>('chat-new-cli');
    await waitFor(() => expect(cli).toHaveTextContent('DSH'));
    await userEvent.selectOptions(cli, 'dsh');
    const model = screen.getByTestId<HTMLSelectElement>('chat-new-model');
    expect(model).toBeDisabled();
    expect(model).toHaveTextContent('由 profile 配置决定');
    expect([...model.options].map((option) => option.value)).toEqual(['']);
    await userEvent.click(screen.getByTestId('chat-new-submit'));
    await waitFor(() => expect(POST_BODIES).toHaveLength(1));
    expect(POST_BODIES[0]).toMatchObject({ agent_cli: 'dsh', workspace_id: WS_A });
    expect(POST_BODIES[0]).not.toHaveProperty('model');
  });

  it.each([false, undefined])('能力位为 %s：禁用模型，忽略静态清单且创建不带 model', async (capability) => {
    let modelRequests = 0;
    server.use(
      http.get('/api/clis', () => HttpResponse.json([
        { id: 'dsh', displayName: 'DSH', installed: true, version: '1', supportsModelSelection: capability },
      ])),
      http.get('/api/clis/dsh/models', () => {
        modelRequests += 1;
        return HttpResponse.json([{ id: 'static-is-not-effective', source: 'static' }]);
      }),
    );
    renderDialog();
    await waitFor(() => expect(screen.getByTestId<HTMLSelectElement>('chat-new-cli').value).toBe('dsh'));
    const model = screen.getByTestId<HTMLSelectElement>('chat-new-model');
    expect(model).toBeDisabled();
    expect(model.value).toBe('');
    expect(model).toHaveTextContent(capability === false ? '由 profile 配置决定' : '模型能力加载中或未知');
    await userEvent.click(screen.getByTestId('chat-new-submit'));
    await waitFor(() => expect(POST_BODIES).toHaveLength(1));
    expect(POST_BODIES[0]).not.toHaveProperty('model');
    expect(modelRequests).toBe(0);
  });

  it('可选 CLI 切到只读 CLI 不泄漏上次模型，切回后恢复目录', async () => {
    server.use(http.get('/api/clis', () => HttpResponse.json([
      { id: 'codebuddy', displayName: 'CodeBuddy', installed: true, version: '1', supportsModelSelection: true },
      { id: 'dsh', displayName: 'DSH', installed: true, version: '1', supportsModelSelection: false },
    ])));
    renderDialog();
    const model = await screen.findByTestId<HTMLSelectElement>('chat-new-model');
    await waitFor(() => expect(model.value).toBe('buddy-chat'));
    await userEvent.selectOptions(model, 'buddy-reason');
    await userEvent.selectOptions(screen.getByTestId('chat-new-cli'), 'dsh');
    expect(model).toBeDisabled();
    expect(model.value).toBe('');
    await userEvent.click(screen.getByTestId('chat-new-submit'));
    await waitFor(() => expect(POST_BODIES).toHaveLength(1));
    expect(POST_BODIES[0]).not.toHaveProperty('model');
    await userEvent.selectOptions(screen.getByTestId('chat-new-cli'), 'codebuddy');
    await waitFor(() => expect(model).toBeEnabled());
    expect(model.value).toBe('buddy-chat');
  });

  it('CLI 能力仍加载时先禁用模型，加载为支持选择后再启用', async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    server.use(http.get('/api/clis', async () => {
      await pending;
      return HttpResponse.json([
        { id: 'codebuddy', displayName: 'CodeBuddy', installed: true, version: '1', supportsModelSelection: true },
      ]);
    }));
    renderDialog();
    expect(screen.getByTestId('chat-new-model')).toBeDisabled();
    release();
    await waitFor(() => expect(screen.getByTestId<HTMLSelectElement>('chat-new-model').value).toBe('buddy-chat'));
    expect(screen.getByTestId('chat-new-model')).toBeEnabled();
  });

  it('installed=false 的 CLI 不进下拉（截图反例：探测失败的 dsh 不出现）', async () => {
    server.use(
      http.get('/api/clis', () =>
        HttpResponse.json([
          { id: 'codebuddy', displayName: 'CodeBuddy', installed: true, version: '2.191.0' },
          { id: 'dsh', displayName: 'DSH', installed: false, version: null },
        ]),
      ),
    );
    renderDialog();
    const cli = await screen.findByTestId<HTMLSelectElement>('chat-new-cli');
    await waitFor(() => expect(cli).toHaveTextContent('CodeBuddy'));
    expect(cli).not.toHaveTextContent('DSH');
  });
});
