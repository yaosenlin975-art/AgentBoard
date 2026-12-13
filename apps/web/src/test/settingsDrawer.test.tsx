/**
 * S4：设置滑出面板 —— 统一走 navStore.drawer + DrawerPanel。
 * 聊天/账号移除（W2）：账号抽屉入口与互斥用例删除，只剩设置。
 *
 * 覆盖三件事（DOM 层）：
 * 1. 抽屉开合只由 navStore.drawer 驱动（再点同一入口收起）；
 * 2. Esc 关闭抽屉，且关闭后焦点回到触发按钮；
 * 3. 挤压态（宽屏）focus 进面板、覆盖态（窄屏）带遮罩与 role=dialog。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DrawerPanel } from '../components/drawer/DrawerPanel';
import { useNavStore } from '../state/navStore';
import { HttpResponse, http } from 'msw';
import { server } from './server';

const settingsPayload = { port: 9000, dbPath: 'D:/db/a.db', maxConcurrentTurns: 2 };
const closeEntrances = ['Esc', '点外部', '遮罩', '标题按钮'] as const;
type CloseEntrance = typeof closeEntrances[number];

function dismiss(entrance: CloseEntrance): void {
  if (entrance === 'Esc') fireEvent.keyDown(document, { key: 'Escape' });
  else if (entrance === '点外部') fireEvent.pointerDown(document.body);
  else if (entrance === '遮罩') {
    const backdrop = screen.getByTestId('drawer-backdrop');
    fireEvent.pointerDown(backdrop);
    fireEvent.click(backdrop);
  } else fireEvent.click(screen.getByTestId('drawer-close'));
}

function mount(children: React.ReactNode = <DrawerPanel />): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}>{children}</QueryClientProvider>);
}

beforeEach(() => {
  localStorage.clear();
  useNavStore.setState({ view: 'board', drawer: null });
  server.use(http.get('/api/settings', () => HttpResponse.json(settingsPayload)));
});

afterEach(() => {
  document.body.style.overflow = '';
  vi.unstubAllGlobals();
});

describe('drawer 语义（navStore）', () => {
  it('打开设置抽屉；再点同一入口收起', () => {
    useNavStore.getState().openDrawer('settings');
    expect(useNavStore.getState().drawer).toBe('settings');
    useNavStore.getState().toggleDrawer('settings');
    expect(useNavStore.getState().drawer).toBeNull();
  });
});

describe('32844d94：inline 四个真实关闭入口共用落盘门禁', () => {
  function mountInline(): void {
    // 窄屏暴露遮罩入口；其他三入口也在同一个真实宿主上操作
    vi.stubGlobal('innerWidth', 600);
    vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
      matches: false, media: query, onchange: null,
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
      addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
    })));
    mount();
    act(() => useNavStore.getState().openDrawer('settings'));
  }

  it.each(closeEntrances)('%s：防抖窗口内关闭且 PATCH 失败 → 不关、错误可见、输入保留', async (entrance) => {
    let calls = 0;
    server.use(http.patch('/api/settings', () => {
      calls += 1;
      return HttpResponse.json({ error: { code: 'IO_ERROR', message: '写入失败' } }, { status: 500 });
    }));
    mountInline();
    await screen.findByDisplayValue('9000');
    fireEvent.change(screen.getByTestId('settings-port'), { target: { value: '9100' } });
    dismiss(entrance);

    expect(await screen.findByTestId('settings-error')).toHaveTextContent('写入失败');
    expect(useNavStore.getState().drawer).toBe('settings');
    expect(screen.getByTestId('settings-port')).toHaveValue(9100);
    expect(calls).toBe(1);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    dismiss(entrance);
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(useNavStore.getState().drawer).toBe('settings');
    confirm.mockRestore();
  });

  it.each(closeEntrances)('%s：防抖窗口内关闭 → 等落盘成功才关，卸载 flush 不重复 PATCH', async (entrance) => {
    let calls = 0;
    let release!: () => void;
    const disk = new Promise<void>((resolve) => { release = resolve; });
    server.use(http.patch('/api/settings', async ({ request }) => {
      calls += 1;
      expect(await request.json()).toEqual({ port: 9100, maxConcurrentTurns: 2 });
      await disk;
      return HttpResponse.json({ ...settingsPayload, port: 9100 });
    }));
    mountInline();
    await screen.findByDisplayValue('9000');
    fireEvent.change(screen.getByTestId('settings-port'), { target: { value: '9100' } });
    dismiss(entrance);
    await waitFor(() => expect(calls).toBe(1));
    expect(useNavStore.getState().drawer).toBe('settings');
    expect(screen.getByTestId('settings-port')).toHaveValue(9100);
    dismiss(entrance);
    release();
    await waitFor(() => expect(useNavStore.getState().drawer).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 650));
    expect(calls).toBe(1);
  });
});

describe('DrawerPanel 开合 / Esc / 焦点（S4）', () => {
  it('打开设置抽屉：面板出现、焦点进入面板；Esc 关闭后焦点回到触发按钮', async () => {
    const trigger = document.createElement('button');
    trigger.textContent = '设置触发';
    document.body.appendChild(trigger);
    trigger.focus();
    mount();

    act(() => useNavStore.getState().openDrawer('settings'));
    const panel = await screen.findByTestId('drawer-panel');
    expect(panel).toHaveAttribute('data-drawer', 'settings');
    await waitFor(() => expect(document.activeElement).toBe(panel));

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(useNavStore.getState().drawer).toBeNull());
    // 焦点回归触发元素（关闭后不再停在已卸载的面板上）
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    trigger.remove();
  });

  it('账号抽屉入口已移除（W2）：drawer 只渲染设置内容', async () => {
    mount();
    act(() => useNavStore.getState().openDrawer('settings'));
    expect(await screen.findByTestId('drawer-panel')).toHaveAttribute('data-drawer', 'settings');
    expect(screen.queryByTestId('accounts-overview')).toBeNull();
  });
});
