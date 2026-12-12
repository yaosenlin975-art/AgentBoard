/**
 * 会话列表测试（卡 30827ee1；卡 f57aac5a ②③⑦）：
 * - 分组：组序固定「置顶/今天/7 天内/更早/已归档」，组头可折叠只影响本组，已归档组默认折叠；
 * - 徽章：会话项带 harness 色点（codebuddy=sky、pi=rose）；
 * - 选中态强化：选中项 data-active + ring-accent；
 * - ⋯ 菜单：置顶/归档/重命名 → PATCH /api/chat/sessions/:id（body 带 workspace_id）；
 * - 顶部栏：标题 inline 改名 PATCH title；harness 下拉禁用并说明；模型下拉切换 PATCH model。
 */
import { describe, expect, it, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { server } from './server';
import { HttpResponse, http } from 'msw';
import { ChatPage } from '../components/chat/ChatPage';
import { useNavStore } from '../state/navStore';

const WS = 'ws-1';

// jsdom 未实现 Element.scrollTo（ChatMessages 跟随逻辑调用），全局 no-op 桩
HTMLDivElement.prototype.scrollTo = () => {};

/** 「今天」边界按本地日历日：today 取当日 00:00:01，week/earlier 相对日界倒推，避开运行时刻导致的分组漂移 */
const DAY_START = (() => {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  return date.getTime();
})();
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();

function sessionOf(id: string, agentCli: string, createdAt: number, extra: Record<string, unknown> = {}) {
  return { id, workspace_id: WS, agent_cli: agentCli, model: null, created_at: createdAt, ...extra };
}

const FIXTURE_SESSIONS = [
  sessionOf('cs-pin', 'codebuddy', NOW - 60 * 60 * 1000, { pinned: true, title: '置顶会话' }),
  sessionOf('cs-today', 'codebuddy', DAY_START + 60 * 1000, { title: '今天会话' }),
  sessionOf('cs-week', 'codex', DAY_START - 3 * DAY, { title: '本周会话' }),
  sessionOf('cs-earlier', 'pi', DAY_START - 30 * DAY, { title: '更早会话' }),
  sessionOf('cs-arch', 'opencode', NOW - 2 * 60 * 60 * 1000, { title: '已归档会话', archived: true }),
];

function renderPage(): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ChatPage workspaceId={WS} />
    </QueryClientProvider>,
  );
}

/** 按 item 文本找会话条目（列表条目唯一；顶栏标题用 chat-title，不冲突） */
function itemOf(name: string): HTMLButtonElement {
  const item = screen
    .getAllByTestId('chat-session-item')
    .find((el) => (el.textContent ?? '').includes(name));
  if (item === undefined) throw new Error(`会话条目未找到：${name}`);
  return item as HTMLButtonElement;
}

/** data-group 定位分组 section */
function sectionOf(key: string): HTMLElement {
  const section = screen
    .getAllByTestId('chat-session-group')
    .find((el) => el.getAttribute('data-group') === key);
  if (section === undefined) throw new Error(`分组未找到：${key}`);
  return section as HTMLElement;
}

beforeEach(() => {
  localStorage.clear();
  useNavStore.setState({ view: 'chat', chatSessionFocus: null, boardFocus: null });
  server.use(
    http.get('/api/chat/sessions', () => HttpResponse.json({ sessions: FIXTURE_SESSIONS })),
    http.get('/api/chat/sessions/all', () => HttpResponse.json({ sessions: FIXTURE_SESSIONS })),
    http.get('/api/chat/sessions/:id/messages', () => HttpResponse.json({ messages: [] })),
    http.get('/api/clis', () => HttpResponse.json([
      { id: 'codebuddy', displayName: 'CodeBuddy', installed: true, version: '1', supportsModelSelection: true },
    ])),
    http.get('/api/clis/codebuddy/models', () =>
      HttpResponse.json([
        { id: 'gpt-5', source: 'static' },
        { id: 'gpt-5-mini', source: 'static' },
      ]),
    ),
    http.get('/api/workspaces', () =>
      HttpResponse.json([{ id: WS, name: '主项目', path: 'D:/demo', created_at: 1 }]),
    ),
    http.patch('/api/chat/sessions/:id', async ({ request, params }) => {
      const body = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ id: params.id, workspace_id: WS, agent_cli: 'codebuddy', model: null, created_at: NOW, ...body });
    }),
  );
});

describe('会话列表分组（卡 30827ee1）', () => {
  it('组序固定「置顶/今天/7 天内/更早/已归档」，置顶会话排最前，归档默认折叠不出现', async () => {
    renderPage();
    await screen.findAllByTestId('chat-session-group');
    expect(screen.getAllByTestId('chat-session-group').map((el) => el.getAttribute('data-group'))).toEqual([
      'pinned',
      'today',
      'week',
      'earlier',
      'archived',
    ]);
    const items = screen.getAllByTestId('chat-session-item').map((el) => el.textContent ?? '');
    expect(items).toHaveLength(4); // 归档折叠 → 只见 4 条
    expect(items[0]).toContain('置顶会话');
    expect(items[1]).toContain('今天会话');
    expect(items[2]).toContain('本周会话');
    expect(items[3]).toContain('更早会话');
    expect(screen.queryByText('已归档会话')).toBeNull();
  });

  it('组头可折叠且只影响本组；已归档组展开后可见再折叠', async () => {
    renderPage();
    await screen.findAllByTestId('chat-session-group');

    const archivedHead = within(sectionOf('archived')).getByTestId('chat-session-group-head');
    expect(archivedHead).toHaveAttribute('aria-expanded', 'false'); // 默认折叠
    await userEvent.click(archivedHead);
    expect(within(sectionOf('archived')).getAllByTestId('chat-session-item')).toHaveLength(1);
    await userEvent.click(within(sectionOf('archived')).getByTestId('chat-session-group-head'));
    expect(within(sectionOf('archived')).queryByTestId('chat-session-item')).toBeNull();

    // 今天组折叠不影响置顶组
    await userEvent.click(within(sectionOf('today')).getByTestId('chat-session-group-head'));
    expect(within(sectionOf('today')).queryByTestId('chat-session-item')).toBeNull();
    expect(within(sectionOf('pinned')).getAllByTestId('chat-session-item')).toHaveLength(1);
  });

  it('harness 色点徽章 + 选中态强化（ring-accent）', async () => {
    renderPage();
    await screen.findAllByTestId('chat-session-item');
    expect(within(itemOf('置顶会话')).getByTestId('chat-session-badge').className).toContain('bg-sky-500'); // codebuddy
    expect(within(itemOf('更早会话')).getByTestId('chat-session-badge').className).toContain('bg-rose-500'); // pi

    expect(itemOf('置顶会话')).toHaveAttribute('data-active', 'false');
    await userEvent.click(itemOf('今天会话'));
    expect(itemOf('今天会话')).toHaveAttribute('data-active', 'true');
    expect(itemOf('今天会话').parentElement?.className).toContain('ring-accent');
    expect(itemOf('置顶会话')).toHaveAttribute('data-active', 'false');
  });
});

describe('会话 ⋯ 菜单（卡 f57aac5a ⑦）', () => {
  it('置顶/归档/重命名 → PATCH /api/chat/sessions/:id，body 带 workspace_id', async () => {
    renderPage();
    await screen.findAllByTestId('chat-session-item');
    const patches: Array<{ id: string; body: Record<string, unknown> }> = [];
    server.use(
      http.patch('/api/chat/sessions/:id', async ({ request, params }) => {
        const body = (await request.json()) as Record<string, unknown>;
        patches.push({ id: String(params.id), body });
        return HttpResponse.json({ id: params.id, workspace_id: WS, agent_cli: 'codebuddy', model: null, created_at: NOW, ...body });
      }),
    );

    // 置顶（未置顶会话 → 菜单项「置顶」→ PATCH pinned:true）
    await userEvent.click(screen.getByRole('button', { name: '会话操作：今天会话' }));
    expect(screen.getByTestId('chat-session-menu')).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('chat-session-menu-pin'));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toMatchObject({ id: 'cs-today', body: { workspace_id: WS, pinned: true } });

    // 归档 → PATCH archived:true
    await userEvent.click(screen.getByRole('button', { name: '会话操作：今天会话' }));
    await userEvent.click(screen.getByTestId('chat-session-menu-archive'));
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1]).toMatchObject({ id: 'cs-today', body: { workspace_id: WS, archived: true } });

    // 重命名 → 内联输入 → Enter → PATCH title
    await userEvent.click(screen.getByRole('button', { name: '会话操作：本周会话' }));
    await userEvent.click(screen.getByTestId('chat-session-menu-rename'));
    const renameInput = screen.getByTestId('chat-session-rename-input') as HTMLInputElement;
    expect(renameInput.value).toBe('本周会话');
    await userEvent.clear(renameInput);
    await userEvent.type(renameInput, '新名字{enter}');
    await waitFor(() => expect(patches).toHaveLength(3));
    expect(patches[2]).toMatchObject({ id: 'cs-week', body: { workspace_id: WS, title: '新名字' } });
  });
});

describe('顶部栏（卡 f57aac5a ②③）', () => {
  it.each([false, undefined])('能力位为 %s：历史 model 不冒充实际模型，不发 PATCH 且仍可续聊', async (capability) => {
    const stored = sessionOf('cs-dsh', 'dsh', NOW, { title: '历史 DSH', model: 'stored-not-effective' });
    let patches = 0;
    let modelRequests = 0;
    server.use(
      http.get('/api/chat/sessions', () => HttpResponse.json({ sessions: [stored] })),
      http.get('/api/chat/sessions/all', () => HttpResponse.json({ sessions: [stored] })),
      http.get('/api/clis', () => HttpResponse.json([
        { id: 'dsh', displayName: 'DSH', installed: true, version: '1', supportsModelSelection: capability },
      ])),
      http.get('/api/clis/dsh/models', () => {
        modelRequests += 1;
        return HttpResponse.json([{ id: 'deepseek-v4-flash', source: 'static' }]);
      }),
      http.patch('/api/chat/sessions/:id', () => {
        patches += 1;
        return HttpResponse.json(stored);
      }),
    );
    renderPage();
    await screen.findAllByTestId('chat-session-item');
    await userEvent.click(itemOf('历史 DSH'));
    const model = await screen.findByTestId<HTMLSelectElement>('chat-model-select');
    await waitFor(() => expect(model).toHaveTextContent(capability === false ? '由 profile 配置决定' : '模型能力加载中或未知'));
    expect(model).toBeDisabled();
    expect(model.value).toBe('');
    expect(model).not.toHaveTextContent('stored-not-effective');
    expect(model).not.toHaveTextContent('deepseek-v4-flash');
    fireEvent.change(model, { target: { value: 'ignored' } });
    expect(patches).toBe(0);
    expect(modelRequests).toBe(0);
    expect(screen.getByTestId('chat-title')).toHaveTextContent('历史 DSH');
    expect(screen.getByTestId('chat-composer')).toBeInTheDocument();
  });

  it('支持选择的 CLI 保留历史 model，即使当前目录没有该值也不自动覆写', async () => {
    const stored = sessionOf('cs-old', 'codebuddy', NOW, { title: '历史模型', model: 'previous-model' });
    let patches = 0;
    server.use(
      http.get('/api/chat/sessions', () => HttpResponse.json({ sessions: [stored] })),
      http.get('/api/chat/sessions/all', () => HttpResponse.json({ sessions: [stored] })),
      http.patch('/api/chat/sessions/:id', () => { patches += 1; return HttpResponse.json(stored); }),
    );
    renderPage();
    await screen.findAllByTestId('chat-session-item');
    await userEvent.click(itemOf('历史模型'));
    const model = await screen.findByTestId<HTMLSelectElement>('chat-model-select');
    await waitFor(() => expect(model).toBeEnabled());
    expect(model.value).toBe('previous-model');
    expect(patches).toBe(0);
  });

  it('支持选择但目录为空：禁用并显示空态，不自动 PATCH', async () => {
    server.use(http.get('/api/clis/codebuddy/models', () => HttpResponse.json([])));
    renderPage();
    await screen.findAllByTestId('chat-session-item');
    await userEvent.click(itemOf('置顶会话'));
    const model = await screen.findByTestId('chat-model-select');
    await waitFor(() => expect(model).toHaveTextContent('未发现可用模型'));
    expect(model).toBeDisabled();
  });
  it('选中会话后标题显示于顶部；点击 inline 改名 → PATCH title', async () => {
    renderPage();
    await screen.findAllByTestId('chat-session-item');
    const patches: Array<{ body: Record<string, unknown> }> = [];
    server.use(
      http.patch('/api/chat/sessions/:id', async ({ request }) => {
        patches.push({ body: (await request.json()) as Record<string, unknown> });
        return HttpResponse.json({ id: 'cs-pin', workspace_id: WS, agent_cli: 'codebuddy', model: null, created_at: NOW });
      }),
    );

    await userEvent.click(itemOf('置顶会话'));
    expect(await screen.findByTestId('chat-title')).toHaveTextContent('置顶会话');

    await userEvent.click(screen.getByTestId('chat-title'));
    const titleInput = screen.getByTestId('chat-title-input') as HTMLInputElement;
    expect(titleInput.value).toBe('置顶会话');
    await userEvent.clear(titleInput);
    await userEvent.type(titleInput, '顶部新标题{enter}');
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]?.body).toMatchObject({ workspace_id: WS, title: '顶部新标题' });
  });

  it('harness 下拉禁用并说明绑定；模型下拉切换 → PATCH model', async () => {
    renderPage();
    await screen.findAllByTestId('chat-session-item');
    const patches: Array<{ body: Record<string, unknown> }> = [];
    server.use(
      http.patch('/api/chat/sessions/:id', async ({ request }) => {
        patches.push({ body: (await request.json()) as Record<string, unknown> });
        return HttpResponse.json({ id: 'cs-pin', workspace_id: WS, agent_cli: 'codebuddy', model: null, created_at: NOW });
      }),
    );

    await userEvent.click(itemOf('置顶会话')); // codebuddy
    const harnessSelect = (await screen.findByTestId('chat-harness-select')) as HTMLSelectElement;
    expect(harnessSelect).toBeDisabled();
    expect(harnessSelect.getAttribute('title')).toContain('绑定');

    const modelSelect = (await screen.findByTestId('chat-model-select')) as HTMLSelectElement;
    await waitFor(() => expect(modelSelect).not.toBeDisabled());
    fireEvent.change(modelSelect, { target: { value: 'gpt-5-mini' } });
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]?.body).toMatchObject({ workspace_id: WS, model: 'gpt-5-mini' });
  });
});
