/**
 * SettingsDialog 测试（issue 65898a1b；32844d94 改自动保存）：打开拉取接口值回填、
 * 无保存/取消按钮、防抖自动 PATCH（含合并/非法拦截/关闭前落盘/失败确认/卸载 flush）、
 * 服务端 400 展示错误且不关闭、主题三选项即时生效（html.dark + localStorage）并同步选中态。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import { SettingsDialog } from '../components/topbar/SettingsDialog';
import { WEB_VERSION } from '../api/version';
import { setTheme } from '../theme';
import { server } from './server';

const settingsPayload = { port: 9000, dbPath: 'D:\\db\\a.db', maxConcurrentTurns: 2 };

function renderSettings(
  onClose = vi.fn(),
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
): ReturnType<typeof vi.fn> {
  render(
    <QueryClientProvider client={qc}>
      <SettingsDialog open onClose={onClose} />
    </QueryClientProvider>,
  );
  return onClose;
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  setTheme('system'); // 归一主题单一状态源（同步 currentTheme + 移除 dark class）
  // 账号管理区已随 W2 移除，无需再 mock /api/managed-accounts*
});

afterEach(() => {
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

function installShellCapture(initial: string): ReturnType<typeof vi.fn> {
  const invoke = vi.fn(async (command: string) => command === 'capture_get_shortcut' ? initial : undefined);
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = { invoke };
  return invoke;
}

describe('SettingsDialog', () => {
  it('打开拉取 GET /api/settings 并回填端口/并发上限；中心库路径不再重复给输入框', async () => {
    server.use(http.get('/api/settings', () => HttpResponse.json(settingsPayload)));
    renderSettings();

    expect(await screen.findByDisplayValue('9000')).toBeInTheDocument();
    expect(screen.getByDisplayValue('2')).toBeInTheDocument();
    // SETTINGS-DB-DEDUP：重复的「中心库路径」输入框已删除，改为指引小字（路径在「数据存储」分区维护）
    expect(screen.queryByLabelText('中心库路径')).toBeNull();
    expect(screen.queryByTestId('settings-db-path')).toBeNull();
    expect(screen.getByTestId('settings-db-path-hint')).toHaveTextContent('中心库路径与迁移见下方「数据存储」分区');
  });

  it('32844d94：无保存/取消按钮，改动防抖到期自动 PATCH（只含 port/maxConcurrentTurns）并给可见提示', async () => {
    let patched: unknown = null;
    server.use(
      http.get('/api/settings', () => HttpResponse.json(settingsPayload)),
      http.patch('/api/settings', async ({ request }) => {
        patched = await request.json();
        return HttpResponse.json({ ...settingsPayload, maxConcurrentTurns: 1 });
      }),
    );
    const onClose = renderSettings();
    await screen.findByDisplayValue('9000');
    expect(screen.queryByTestId('settings-save')).toBeNull();
    expect(screen.queryByRole('button', { name: '取消' })).toBeNull();
    expect(screen.queryByRole('button', { name: '保存' })).toBeNull();

    await userEvent.clear(screen.getByTestId('settings-max-turns'));
    await userEvent.type(screen.getByTestId('settings-max-turns'), '1');

    await waitFor(() =>
      // SETTINGS-DB-DEDUP：保存体只含 port / maxConcurrentTurns，**不再带 dbPath**（路径唯一写入口是迁移端点）
      expect(patched).toEqual({ port: 9000, maxConcurrentTurns: 1 }),
    { timeout: 2000 });
    expect(patched).not.toHaveProperty('dbPath');
    expect(await screen.findByTestId('settings-saved')).toHaveTextContent('并发上限立即生效');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('32844d94：防抖窗口内连续改动只发一次 PATCH，取最后一次值', async () => {
    const bodies: unknown[] = [];
    server.use(
      http.get('/api/settings', () => HttpResponse.json(settingsPayload)),
      http.patch('/api/settings', async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ ...settingsPayload, maxConcurrentTurns: 7 });
      }),
    );
    renderSettings();
    const input = await screen.findByTestId('settings-max-turns');
    await screen.findByDisplayValue('9000');
    fireEvent.change(input, { target: { value: '3' } });
    fireEvent.change(input, { target: { value: '7' } });
    expect(bodies).toHaveLength(0);
    await waitFor(() => expect(bodies).toHaveLength(1), { timeout: 2000 });
    expect(bodies[0]).toEqual({ port: 9000, maxConcurrentTurns: 7 });
  });

  it.each(['0', '65536', 'abc'])('32844d94：非法端口 %s 本地拦截 —— 就地报错且不发 PATCH', async (value) => {
    let calls = 0;
    server.use(
      http.get('/api/settings', () => HttpResponse.json(settingsPayload)),
      http.patch('/api/settings', () => {
        calls += 1;
        return HttpResponse.json(settingsPayload);
      }),
    );
    renderSettings();
    const portInput = await screen.findByTestId('settings-port');
    await screen.findByDisplayValue('9000');
    // type=number 下非数字会被输入框归一为空值，同样走本地拦截
    fireEvent.change(portInput, { target: { value } });
    expect(await screen.findByTestId('settings-error')).toHaveTextContent('端口必须为 1-65535 的整数');
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(calls).toBe(0);
  });

  it('32844d94：并发上限非法（0）本地拦截 —— 就地报错且不发 PATCH', async () => {
    let calls = 0;
    server.use(
      http.get('/api/settings', () => HttpResponse.json(settingsPayload)),
      http.patch('/api/settings', () => {
        calls += 1;
        return HttpResponse.json(settingsPayload);
      }),
    );
    renderSettings();
    const input = await screen.findByTestId('settings-max-turns');
    await screen.findByDisplayValue('9000');
    fireEvent.change(input, { target: { value: '0' } });
    expect(await screen.findByTestId('settings-error')).toHaveTextContent('并发上限必须为 ≥1 的整数');
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(calls).toBe(0);
  });

  it('32844d94：服务端 400 → 展示服务端错误信息且不关闭', async () => {
    server.use(
      http.get('/api/settings', () => HttpResponse.json(settingsPayload)),
      http.patch('/api/settings', () =>
        HttpResponse.json(
          { error: { code: 'VALIDATION_ERROR', message: 'port: 端口必须为 1-65535 的整数' } },
          { status: 400 },
        ),
      ),
    );
    const onClose = renderSettings();
    await screen.findByDisplayValue('9000');

    fireEvent.change(screen.getByTestId('settings-port'), { target: { value: '9001' } });

    await waitFor(() => expect(screen.getByTestId('settings-error')).toHaveTextContent('端口必须为 1-65535'), { timeout: 2000 });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('32844d94：防抖窗口内点关闭 → 先落盘成功才关（不丢改动）', async () => {
    const bodies: unknown[] = [];
    server.use(
      http.get('/api/settings', () => HttpResponse.json(settingsPayload)),
      http.patch('/api/settings', async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ ...settingsPayload, port: 9100 });
      }),
    );
    const onClose = renderSettings();
    await screen.findByDisplayValue('9000');
    fireEvent.change(screen.getByTestId('settings-port'), { target: { value: '9100' } });
    expect(bodies).toHaveLength(0);

    await userEvent.click(screen.getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(bodies).toEqual([{ port: 9100, maxConcurrentTurns: 2 }]), { timeout: 2000 });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('32844d94：关闭时落盘失败 → 不关闭、保留面板与错误提示（杜绝静默丢改动）', async () => {
    let calls = 0;
    server.use(
      http.get('/api/settings', () => HttpResponse.json(settingsPayload)),
      http.patch('/api/settings', () => {
        calls += 1;
        return HttpResponse.json({ error: { code: 'IO_ERROR', message: '写入失败' } }, { status: 500 });
      }),
    );
    const onClose = renderSettings();
    await screen.findByDisplayValue('9000');
    fireEvent.change(screen.getByTestId('settings-port'), { target: { value: '9100' } });

    await userEvent.click(screen.getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(calls).toBe(1), { timeout: 2000 });
    expect(await screen.findByTestId('settings-error')).toHaveTextContent('写入失败');
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('settings-port')).toHaveValue(9100);
  });

  it('32844d94：保存失败后关闭要确认 —— 拒绝不关，同意才关', async () => {
    server.use(
      http.get('/api/settings', () => HttpResponse.json(settingsPayload)),
      http.patch('/api/settings', () => HttpResponse.json({ error: { code: 'IO_ERROR', message: '写入失败' } }, { status: 500 })),
    );
    const onClose = renderSettings();
    await screen.findByDisplayValue('9000');
    fireEvent.change(screen.getByTestId('settings-max-turns'), { target: { value: '5' } });
    await waitFor(() => expect(screen.getByTestId('settings-error')).toHaveTextContent('写入失败'), { timeout: 2000 });

    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await userEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(confirmSpy).toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    confirmSpy.mockReturnValue(true);
    await userEvent.click(screen.getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    confirmSpy.mockRestore();
  });

  it('32844d94：卸载 flush —— 防抖窗口内卸载（抽屉 Esc/点外部）仍立即 PATCH', async () => {
    const bodies: unknown[] = [];
    server.use(
      http.get('/api/settings', () => HttpResponse.json(settingsPayload)),
      http.patch('/api/settings', async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ ...settingsPayload, maxConcurrentTurns: 6 });
      }),
    );
    renderSettings();
    await screen.findByDisplayValue('9000');
    fireEvent.change(screen.getByTestId('settings-max-turns'), { target: { value: '6' } });
    expect(bodies).toHaveLength(0);
    cleanup();
    await waitFor(() => expect(bodies).toEqual([{ port: 9000, maxConcurrentTurns: 6 }]), { timeout: 2000 });
  });

  it('32844d94：确认丢弃非法值后重新打开 → 回填持久化值，不残留草稿', async () => {
    server.use(http.get('/api/settings', () => HttpResponse.json(settingsPayload)));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onClose = vi.fn();
    const tree = (open: boolean): React.ReactElement => (
      <QueryClientProvider client={qc}>
        <SettingsDialog open={open} onClose={onClose} />
      </QueryClientProvider>
    );
    const { rerender } = render(tree(true));
    await screen.findByDisplayValue('9000');
    fireEvent.change(screen.getByTestId('settings-port'), { target: { value: '0' } });
    expect(await screen.findByTestId('settings-error')).toBeInTheDocument();

    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await userEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    rerender(tree(false));
    rerender(tree(true));

    await waitFor(() => expect(screen.getByTestId('settings-port')).toHaveValue(9000));
    expect(screen.queryByTestId('settings-error')).toBeNull();
    confirmSpy.mockRestore();
  });

  it('主题三选项即时切换、写 localStorage 且选中态同步', async () => {
    server.use(http.get('/api/settings', () => HttpResponse.json(settingsPayload)));
    renderSettings();
    await screen.findByDisplayValue('9000');

    await userEvent.click(screen.getByTestId('theme-dark'));
    expect(screen.getByTestId('theme-dark')).toHaveAttribute('aria-pressed', 'true');
    expect(localStorage.getItem('agentboard.theme')).toBe('dark');
    expect(document.documentElement).toHaveClass('dark');

    await userEvent.click(screen.getByTestId('theme-light'));
    expect(screen.getByTestId('theme-light')).toHaveAttribute('aria-pressed', 'true');
    expect(localStorage.getItem('agentboard.theme')).toBe('light');
    expect(document.documentElement).not.toHaveClass('dark');

    await userEvent.click(screen.getByTestId('theme-system'));
    expect(screen.getByTestId('theme-system')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('theme-dark')).toHaveAttribute('aria-pressed', 'false');
    expect(localStorage.getItem('agentboard.theme')).toBe('system');
    // jsdom matchMedia 不命中深色 → 跟随系统无 dark class
    expect(document.documentElement).not.toHaveClass('dark');
  });

  it('底部显示服务端版本（GET /api/version）与前端版本', async () => {
    server.use(
      http.get('/api/settings', () => HttpResponse.json(settingsPayload)),
      http.get('/api/version', () => HttpResponse.json({ name: 'agentboard-server', version: '0.1.0' })),
    );
    renderSettings();

    await waitFor(() =>
      expect(screen.getByTestId('settings-version')).toHaveTextContent(`服务端 0.1.0 · 前端 ${WEB_VERSION}`),
    );
  });

  it('版本接口失败 → 显示「服务端 ?」，设置照常读取且无错误提示', async () => {
    server.use(
      http.get('/api/settings', () => HttpResponse.json(settingsPayload)),
      // P1-02 已删「数据存储」分区与 /api/settings/storage 端点，不再需要其 mock
      http.get('/api/version', () =>
        HttpResponse.json({ error: { code: 'NOT_FOUND', message: '接口不存在' } }, { status: 404 }),
      ),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderSettings(vi.fn(), qc);

    expect(await screen.findByDisplayValue('9000')).toBeInTheDocument();
    await waitFor(() => expect(qc.getQueryState(['version'])?.status).toBe('error'));
    expect(screen.getByTestId('settings-version')).toHaveTextContent(`服务端 ? · 前端 ${WEB_VERSION}`);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
it('设置里不再混入账号管理内容（SETTINGS-CLEAN）：无 accounts-* 节点', async () => {
    server.use(http.get('/api/settings', () => HttpResponse.json(settingsPayload)));
    renderSettings();
    await screen.findByDisplayValue('9000');

    // 账号管理的唯一入口是顶栏「账号」按钮（TopBar ACCOUNT-ENTRY 用例覆盖）；
    // 设置弹窗内不得出现账号管理面板的任何节点
    expect(document.querySelectorAll('[data-testid^="accounts-"]').length).toBe(0);
    expect(screen.queryByTestId('accounts-one-click-checkin')).toBeNull();
    expect(screen.queryByTestId('accounts-import-local')).toBeNull();
    // 设置自身内容仍在（不是靠整块卸载来「清理」）；32844d94 后页脚无保存按钮，改断言服务字段
    expect(screen.getByTestId('settings-port')).toBeInTheDocument();
    expect(screen.getByTestId('settings-version')).toBeInTheDocument();
  });

  it('57b5f320：设置页显示截图热键并提供可见的立即截引入口', async () => {
    server.use(http.get('/api/settings', () => HttpResponse.json(settingsPayload)));
    const invoke = installShellCapture('alt+t');
    renderSettings();
    await screen.findByDisplayValue('9000');

    expect(screen.getByTestId('settings-section-capture-shortcut')).toBeInTheDocument();
    expect(await screen.findByTestId('settings-capture-shortcut-current')).toHaveTextContent('alt+t');
    await userEvent.click(screen.getByTestId('settings-capture-shortcut-trigger'));
    expect(invoke).toHaveBeenCalledWith('capture_start');
  });

  it('57b5f320：截图热键与应用内快捷键冲突时提示占用者且不写壳配置', async () => {
    server.use(http.get('/api/settings', () => HttpResponse.json(settingsPayload)));
    const invoke = installShellCapture('alt+t');
    renderSettings();
    await screen.findByDisplayValue('9000');

    await userEvent.click(screen.getByTestId('settings-capture-shortcut-edit'));
    fireEvent.keyDown(screen.getByTestId('settings-capture-shortcut-recording'), { key: 'k', code: 'KeyK', ctrlKey: true });
    expect(await screen.findByTestId('settings-capture-shortcut-error')).toHaveTextContent('命令面板');
    expect(invoke).not.toHaveBeenCalledWith('capture_set_shortcut', { shortcut: 'ctrl+k' });
  });

  it('57b5f320：无冲突的截图热键写壳配置并回显', async () => {
    server.use(http.get('/api/settings', () => HttpResponse.json(settingsPayload)));
    const invoke = installShellCapture('ctrl+shift+t');
    renderSettings();
    await screen.findByDisplayValue('9000');

    await userEvent.click(screen.getByTestId('settings-capture-shortcut-edit'));
    fireEvent.keyDown(screen.getByTestId('settings-capture-shortcut-recording'), { key: 't', code: 'KeyT', altKey: true });
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('capture_set_shortcut', { shortcut: 'alt+t' }));
    expect(await screen.findByTestId('settings-capture-shortcut-current')).toHaveTextContent('alt+t');
  });
});
