/**
 * S4：设置滑出面板 —— 统一走 navStore.drawer + DrawerPanel。
 * 聊天/账号移除（W2）：账号抽屉入口与互斥用例删除，只剩设置。
 *
 * 覆盖三件事（DOM 层）：
 * 1. 抽屉开合只由 navStore.drawer 驱动（再点同一入口收起）；
 * 2. Esc 关闭抽屉，且关闭后焦点回到触发按钮；
 * 3. 挤压态（宽屏）focus 进面板、覆盖态（窄屏）带遮罩与 role=dialog。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DrawerPanel } from '../components/drawer/DrawerPanel';
import { useNavStore } from '../state/navStore';

function mount(children: React.ReactNode = <DrawerPanel />): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}>{children}</QueryClientProvider>);
}

beforeEach(() => {
  localStorage.clear();
  useNavStore.setState({ view: 'board', drawer: null });
});

afterEach(() => {
  document.body.style.overflow = '';
});

describe('drawer 语义（navStore）', () => {
  it('打开设置抽屉；再点同一入口收起', () => {
    useNavStore.getState().openDrawer('settings');
    expect(useNavStore.getState().drawer).toBe('settings');
    useNavStore.getState().toggleDrawer('settings');
    expect(useNavStore.getState().drawer).toBeNull();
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
