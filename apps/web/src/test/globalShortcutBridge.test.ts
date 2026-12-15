/**
 * 卡 3cbba66f：带修饰键的应用组合键同步为壳侧全局热键。
 * 覆盖：映射规则（裸键/标点不注册）、同步回执归一化、无壳时退回窗口内 keydown、动作分发两条出口。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SHELL_SHORTCUT_EVENT,
  bindingToAccelerator,
  globalShortcutEntries,
  syncGlobalShortcuts,
} from '../lib/globalShortcutBridge';
import { DEFAULT_BINDINGS, SHORTCUT_EVENT, dispatchShortcut, isShortcutAction } from '../lib/shortcuts';
import { useNavStore } from '../state/navStore';

type Internals = { invoke: (command: string, args?: unknown) => Promise<unknown> };

function installShell(invoke: Internals['invoke']): void {
  (window as unknown as { __TAURI_INTERNALS__?: Internals }).__TAURI_INTERNALS__ = { invoke };
}

afterEach(() => {
  delete (window as unknown as { __TAURI_INTERNALS__?: Internals }).__TAURI_INTERNALS__;
  vi.restoreAllMocks();
});

describe('组合键映射', () => {
  const binding = (over: Partial<typeof DEFAULT_BINDINGS['palette']>) => ({ ...DEFAULT_BINDINGS.palette, ...over });

  it('裸键与仅 Shift 的组合不进全局注册（会抢系统输入）', () => {
    expect(bindingToAccelerator(binding({ key: 'n', ctrl: false }))).toBeNull();
    expect(bindingToAccelerator(binding({ key: 'k', ctrl: false, shift: true }))).toBeNull();
  });

  it('Ctrl / Alt / Cmd 组合映射成壳侧加速键，Cmd 记为 super', () => {
    expect(bindingToAccelerator(binding({ key: 'k' }))).toBe('ctrl+k');
    expect(bindingToAccelerator(binding({ key: 'K', ctrl: false, alt: true }))).toBe('alt+k');
    expect(bindingToAccelerator(binding({ key: 'j', ctrl: true, shift: true }))).toBe('ctrl+shift+j');
    expect(bindingToAccelerator(binding({ key: 'j', ctrl: false, meta: true }))).toBe('super+j');
    expect(bindingToAccelerator(binding({ key: '5', ctrl: true }))).toBe('ctrl+5');
    expect(bindingToAccelerator(binding({ key: 'f5', ctrl: true }))).toBe('ctrl+f5');
  });

  it('壳解析不了的键形（标点）留给窗口内 keydown', () => {
    expect(bindingToAccelerator(binding({ key: '/', ctrl: true }))).toBeNull();
    expect(bindingToAccelerator(binding({ key: '?', ctrl: true }))).toBeNull();
    expect(bindingToAccelerator(binding({ key: 'enter', ctrl: true }))).toBeNull();
  });

  it('默认表只同步 Ctrl+J / Ctrl+K 两条，重复加速键只保留先出现的动作', () => {
    expect(globalShortcutEntries()).toEqual([
      { action: 'chat', accelerator: 'ctrl+j' },
      { action: 'palette', accelerator: 'ctrl+k' },
    ]);

    // 重复加速键只保留先出现的动作（设置页已拦冲突，这里兜底）
    const duplicated = { ...DEFAULT_BINDINGS, palette: { ...DEFAULT_BINDINGS.chat } };
    expect(globalShortcutEntries(duplicated)).toEqual([{ action: 'chat', accelerator: 'ctrl+j' }]);
  });
});

describe('壳侧同步', () => {
  it('没有壳时返回 null，不假装注册成功', async () => {
    await expect(syncGlobalShortcuts()).resolves.toBeNull();
  });

  it('把条目交给 app_shortcuts_sync 并归一化回执', async () => {
    const invoke = vi.fn(async () => ({
      registered: ['ctrl+k', 42],
      failed: [
        { action: 'chat', accelerator: 'ctrl+j', reason: '系统拒绝注册：hotkey in use' },
        { action: 'palette' },
      ],
    }));
    installShell(invoke);

    const report = await syncGlobalShortcuts(DEFAULT_BINDINGS);

    expect(invoke).toHaveBeenCalledWith('app_shortcuts_sync', {
      entries: [
        { action: 'chat', accelerator: 'ctrl+j' },
        { action: 'palette', accelerator: 'ctrl+k' },
      ],
    });
    expect(report).toEqual({
      registered: ['ctrl+k'],
      failed: [{ action: 'chat', accelerator: 'ctrl+j', reason: '系统拒绝注册：hotkey in use' }],
    });
  });

  it('壳命令报错时返回 null，让界面退回窗口前置口径', async () => {
    installShell(async () => {
      throw new Error('not allowed');
    });
    await expect(syncGlobalShortcuts()).resolves.toBeNull();
  });
});

describe('动作分发', () => {
  it('视图动作直接切视图，不派发事件', () => {
    useNavStore.setState({ view: 'home' });
    const listener = vi.fn();
    window.addEventListener(SHORTCUT_EVENT, listener);

    dispatchShortcut('view:board');

    expect(useNavStore.getState().view).toBe('board');
    expect(listener).not.toHaveBeenCalled();
    window.removeEventListener(SHORTCUT_EVENT, listener);
  });

  it('非视图动作派发 SHORTCUT_EVENT（壳侧全局热键与窗口内 keydown 同一出口）', () => {
    const listener = vi.fn();
    window.addEventListener(SHORTCUT_EVENT, listener);

    dispatchShortcut('palette');

    expect(listener).toHaveBeenCalledTimes(1);
    expect((listener.mock.calls[0]![0] as CustomEvent).detail).toEqual({ action: 'palette' });
    window.removeEventListener(SHORTCUT_EVENT, listener);
  });

  it('只接受登记过的动作名，壳侧事件里的脏数据被忽略', () => {
    expect(isShortcutAction('palette')).toBe(true);
    expect(isShortcutAction('view:board')).toBe(true);
    expect(isShortcutAction("palette');alert(1);//")).toBe(false);
    expect(isShortcutAction(undefined)).toBe(false);
    expect(SHELL_SHORTCUT_EVENT).toBe('agentboard:shell-shortcut');
  });
});
