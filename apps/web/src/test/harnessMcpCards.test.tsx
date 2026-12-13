/**
 * MCP-HARNESS（卡 77d25bd6）HarnessMcpCards 契约测试（msw）：
 * - 初始态：全部卡片、label / configPath（长路径中间截断、title 全量）/ 状态徽章（exists+configured 推导）/ 一键配置按钮；
 * - install：点击 → POST /api/system/mcp-targets/:id/install 恰一次，成功后徽章变「已配置」、
 *   出现行内成功文案与「移除」按钮（响应 target 就地替换，无需 refetch）；
 * - 已配置初始态：按钮文案「重新写入」；uninstall 点击 → POST uninstall，徽章变回「未配置」；
 * - 幂等 changed=false：成功文案「配置已是最新」且徽章不变；
 * - 请求失败：行内失败文案（不弹 alert），徽章保持；
 * - GET 失败：整区错误态 + 重试按钮，重试成功后卡片出现。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import { HarnessMcpCards, McpTargetStatus } from '../components/settings/HarnessMcpCards';
import { server } from './server';

interface TargetFixture extends McpTargetStatus {
  format?: string;
}

const BASE_TARGETS: TargetFixture[] = [
  { id: 'pi', label: 'Pi Desktop', configPath: 'C:/Users/u/.pi/agent/mcp.json', exists: true, configured: false, error: null },
  { id: 'codex', label: 'Codex', configPath: 'C:/Users/u/.codex/config.toml', exists: false, configured: false, error: null },
  { id: 'deepseek', label: 'Deepseek', configPath: 'C:/Users/u/.deepseek/mcp.json', exists: false, configured: false, error: null },
  { id: 'zcode', label: 'ZCode', configPath: 'C:/Users/u/.zcode/cli/config.json', exists: false, configured: false, error: null },
  { id: 'workbuddy', label: 'WorkBuddy', configPath: 'C:/Users/u/.workbuddy/mcp.json', exists: true, configured: false, error: null },
  { id: 'qoder', label: 'Qoder CN', configPath: 'C:/Users/u/.qoder-cn/settings.json', exists: true, configured: false, error: null },
  { id: 'trae', label: 'Trae CN', configPath: 'C:/Users/u/AppData/Roaming/Trae CN/User/mcp.json', exists: false, configured: false, error: null },
];

const LONG_PATH = 'C:/Users/somebody-with-long-name/.zcode/cli/config.json';

function targetsWith(over: Partial<Record<string, Partial<TargetFixture>>>): TargetFixture[] {
  return BASE_TARGETS.map((t) => ({ ...t, ...(over[t.id] ?? {}) }));
}

function mockTargets(list: TargetFixture[] = BASE_TARGETS): void {
  server.use(
    http.get('/api/system/mcp-targets', () =>
      HttpResponse.json({
        server_name: 'agentboard',
        mcp: { entry_path: 'D:/repo/apps/mcp/dist/index.js', entry_missing: false, command: 'node', args: [], env: {} },
        targets: list,
      }),
    ),
  );
}

function mockMutate(action: 'install' | 'uninstall', target: TargetFixture, extra: Record<string, unknown> = {}): { posts: () => number } {
  let posts = 0;
  server.use(
    http.post(`/api/system/mcp-targets/:id/${action}`, () => {
      posts += 1;
      return HttpResponse.json({ ok: true, target, changed: true, backup_path: `${target.configPath}.bak-agentboard`, backup_created: true, ...extra });
    }),
  );
  return { posts: () => posts };
}

function renderCards(): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <HarnessMcpCards />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('HarnessMcpCards（MCP-HARNESS）', () => {
  it('初始态：全部 7 张卡片，label / 状态徽章（exists=false→「未安装配置文件」）/「一键配置」；长路径中间截断且 title 全量', async () => {
    const longTargets = targetsWith({ zcode: { configPath: LONG_PATH } });
    mockTargets(longTargets);
    renderCards();

    for (const t of longTargets) {
      const card = await screen.findByTestId(`harness-mcp-card-${t.id}`);
      expect(card).toHaveTextContent(t.label);
      expect(screen.getByTestId(`harness-mcp-status-${t.id}`)).toHaveTextContent(t.exists ? (t.configured ? '已配置' : '未配置') : '未安装配置文件');
      expect(screen.getByTestId(`harness-mcp-install-${t.id}`)).toHaveTextContent('一键配置');
      expect(screen.queryByTestId(`harness-mcp-uninstall-${t.id}`)).toBeNull();
    }
    expect(screen.queryByTestId('settings-harness-error')).toBeNull();

    const pathEl = screen.getByTestId('harness-mcp-card-zcode').querySelector('[title]') as HTMLElement;
    expect(pathEl.getAttribute('title')).toBe(LONG_PATH);
    expect(pathEl.textContent).toBe(`${LONG_PATH.slice(0, 20)}…${LONG_PATH.slice(-20)}`);
    // 短路径原样显示
    expect(screen.getByTestId('harness-mcp-card-pi').textContent).toContain('C:/Users/u/.pi/agent/mcp.json');
  });

  it('install 成功：恰发一次 POST，徽章变「已配置」，出现成功文案（含备份路径）与「移除」按钮', async () => {
    const user = userEvent.setup();
    mockTargets();
    const install = mockMutate('install', { ...BASE_TARGETS[0], id: 'pi', label: 'Pi Desktop', configPath: 'C:/Users/u/.pi/agent/mcp.json', exists: true, configured: true, error: null });
    renderCards();

    await screen.findByTestId('harness-mcp-card-pi');
    expect(screen.getByTestId('harness-mcp-install-pi')).not.toBeDisabled();
    await user.click(screen.getByTestId('harness-mcp-install-pi'));

    await waitFor(() => expect(install.posts()).toBe(1));
    await waitFor(() => expect(screen.getByTestId('harness-mcp-status-pi')).toHaveTextContent('已配置'));
    expect(screen.getByTestId('harness-mcp-feedback-pi')).toHaveTextContent('已写入 agentboard 配置');
    expect(screen.getByTestId('harness-mcp-feedback-pi').textContent).toContain('备份');
    expect(screen.getByTestId('harness-mcp-install-pi')).toHaveTextContent('重新写入');
    expect(screen.getByTestId('harness-mcp-uninstall-pi')).toHaveTextContent('移除');
  });

  it('已配置初始态：按钮「重新写入」+「移除」；uninstall 成功后徽章变回「未配置」且移除按钮消失', async () => {
    const user = userEvent.setup();
    mockTargets(targetsWith({ pi: { exists: true, configured: true } }));
    const uninstall = mockMutate('uninstall', { ...BASE_TARGETS[0], id: 'pi', label: 'Pi Desktop', configPath: 'C:/Users/u/.pi/agent/mcp.json', exists: true, configured: false, error: null });
    renderCards();

    await screen.findByTestId('harness-mcp-card-pi');
    expect(screen.getByTestId('harness-mcp-status-pi')).toHaveTextContent('已配置');
    expect(screen.getByTestId('harness-mcp-install-pi')).toHaveTextContent('重新写入');
    expect(screen.getByTestId('harness-mcp-uninstall-pi')).toBeInTheDocument();

    await user.click(screen.getByTestId('harness-mcp-uninstall-pi'));
    await waitFor(() => expect(uninstall.posts()).toBe(1));
    await waitFor(() => expect(screen.getByTestId('harness-mcp-status-pi')).toHaveTextContent('未配置'));
    expect(screen.getByTestId('harness-mcp-feedback-pi')).toHaveTextContent('已移除 agentboard 配置');
    expect(screen.queryByTestId('harness-mcp-uninstall-pi')).toBeNull();
  });

  it('幂等 changed=false：成功文案「配置已是最新，无需改动」，徽章不变', async () => {
    const user = userEvent.setup();
    mockTargets();
    let posts = 0;
    server.use(
      http.post('/api/system/mcp-targets/pi/install', () => {
        posts += 1;
        return HttpResponse.json({ ok: true, target: BASE_TARGETS[0], changed: false, backup_path: null, backup_created: false });
      }),
    );
    renderCards();

    await screen.findByTestId('harness-mcp-card-pi');
    await user.click(screen.getByTestId('harness-mcp-install-pi'));
    await waitFor(() => expect(posts).toBe(1));
    await waitFor(() => expect(screen.getByTestId('harness-mcp-feedback-pi')).toHaveTextContent('配置已是最新，无需改动'));
    expect(screen.getByTestId('harness-mcp-status-pi')).toHaveTextContent('未配置');
  });

  it('install 失败（500 CONFIG_PARSE_ERROR）：行内失败文案、徽章保持「未配置」，无 role=alert', async () => {
    const user = userEvent.setup();
    mockTargets();
    server.use(
      http.post('/api/system/mcp-targets/pi/install', () =>
        HttpResponse.json({ error: { code: 'CONFIG_PARSE_ERROR', message: 'mcp.json 不是合法 JSON：拒绝覆盖' } }, { status: 500 }),
      ),
    );
    renderCards();

    await screen.findByTestId('harness-mcp-card-pi');
    await user.click(screen.getByTestId('harness-mcp-install-pi'));

    await waitFor(() => expect(screen.getByTestId('harness-mcp-feedback-pi')).toHaveTextContent('写入失败：mcp.json 不是合法 JSON：拒绝覆盖'));
    expect(screen.getByTestId('harness-mcp-status-pi')).toHaveTextContent('未配置');
    expect(screen.queryByRole('alert')).toBeNull();
    // 失败后按钮恢复可点（可重试）
    expect(screen.getByTestId('harness-mcp-install-pi')).not.toBeDisabled();
  });

  it('GET 失败：整区错误态 + 重试按钮，重试成功后卡片出现', async () => {
    const user = userEvent.setup();
    let failGet = true;
    server.use(
      http.get('/api/system/mcp-targets', () =>
        failGet
          ? HttpResponse.json({ error: { code: 'INTERNAL', message: '服务内部错误' } }, { status: 500 })
          : HttpResponse.json({ server_name: 'agentboard', mcp: { entry_missing: false }, targets: BASE_TARGETS }),
      ),
    );
    renderCards();

    expect(await screen.findByTestId('settings-harness-error')).toHaveTextContent('读取 Harness 配置状态失败：服务内部错误');
    expect(screen.queryByTestId('harness-mcp-card-pi')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();

    failGet = false;
    await user.click(screen.getByTestId('settings-harness-retry'));
    expect(await screen.findByTestId('harness-mcp-card-pi')).toBeInTheDocument();
    expect(screen.queryByTestId('settings-harness-error')).toBeNull();
  });
});

describe('HarnessMcpCards · DeepSeek Harness profile 卡片（96863651）', () => {
  const DSH_PREVIEW = [
    '- insert:',
    '    - id: agentboard-mcp',
    '      name: "@deepseek-ai/dsh-mcp-client"',
    '      config:',
    '        serverName: "agentboard"',
    '        transport: "stdio"',
    '        command: "node"',
    '        args: [ "D:/repo/apps/mcp/dist/index.js" ]',
    '        env:',
    '          AGENTBOARD_BASE_URL: "http://127.0.0.1:8787"',
    '',
  ].join('\n');
  const dshTarget: TargetFixture = {
    id: 'dsh',
    label: 'DeepSeek Harness',
    configPath: 'C:/Users/u/.dsh/profiles/desktop/cordis.patch.yml',
    exists: true,
    configured: false,
    error: null,
    preview: DSH_PREVIEW,
    requiresRestart: true,
  };

  it('展示补丁片段原文、「写入 profile」按钮与重启提示；点击恰发一次 POST 并回显完整备份路径', async () => {
    const user = userEvent.setup();
    mockTargets([...BASE_TARGETS, dshTarget]);
    const backupPath = `${dshTarget.configPath}.bak-agentboard-20261213093005`;
    const install = mockMutate('install', { ...dshTarget, configured: true }, { backup_path: backupPath });
    renderCards();

    await screen.findByTestId('harness-mcp-card-dsh');
    expect(screen.getByTestId('harness-mcp-preview-dsh').textContent).toBe(DSH_PREVIEW);
    expect(screen.getByTestId('harness-mcp-restart-dsh').textContent).toContain('自行重启 DeepSeek Harness');
    expect(screen.getByTestId('harness-mcp-install-dsh')).toHaveTextContent('写入 profile');

    await user.click(screen.getByTestId('harness-mcp-install-dsh'));
    await waitFor(() => expect(install.posts()).toBe(1));
    await waitFor(() => expect(screen.getByTestId('harness-mcp-status-dsh')).toHaveTextContent('已配置'));
    expect(screen.getByTestId('harness-mcp-feedback-dsh').textContent).toContain(backupPath);
    expect(screen.getByTestId('harness-mcp-uninstall-dsh')).toHaveTextContent('移除');
  });

  it('MCP 入口缺失：显示先构建提示并禁用写入 profile，不发 install 请求', async () => {
    const user = userEvent.setup();
    let posts = 0;
    server.use(
      http.get('/api/system/mcp-targets', () => HttpResponse.json({
        server_name: 'agentboard',
        mcp: { entry_missing: true, entry_path: 'D:/repo/apps/mcp/dist/index.js' },
        targets: [dshTarget],
      })),
      http.post('/api/system/mcp-targets/dsh/install', () => { posts += 1; return HttpResponse.json({}); }),
    );
    renderCards();
    expect(await screen.findByTestId('settings-harness-entry-missing')).toHaveTextContent('请先构建 apps/mcp');
    const button = screen.getByTestId('harness-mcp-install-dsh');
    expect(button).toBeDisabled();
    await user.click(button);
    expect(posts).toBe(0);
  });

  it('非 cordis 目标：不显示片段与重启提示，按钮仍为「一键配置」', async () => {
    mockTargets();
    renderCards();
    await screen.findByTestId('harness-mcp-card-pi');
    expect(screen.queryByTestId('harness-mcp-preview-pi')).toBeNull();
    expect(screen.queryByTestId('harness-mcp-restart-pi')).toBeNull();
    expect(screen.getByTestId('harness-mcp-install-pi')).toHaveTextContent('一键配置');
  });

  it('dsh 写入失败：行内失败文案、无 alert、徽章保持未配置', async () => {
    const user = userEvent.setup();
    mockTargets([...BASE_TARGETS, dshTarget]);
    server.use(
      http.post('/api/system/mcp-targets/dsh/install', () =>
        HttpResponse.json({ error: { code: 'CONFIG_WRITE_FAILED', message: '写入失败，已回滚' } }, { status: 500 }),
      ),
    );
    renderCards();
    await screen.findByTestId('harness-mcp-card-dsh');
    await user.click(screen.getByTestId('harness-mcp-install-dsh'));
    expect(await screen.findByTestId('harness-mcp-feedback-dsh')).toHaveTextContent('写入失败');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByTestId('harness-mcp-status-dsh')).toHaveTextContent('未配置');
  });
});
