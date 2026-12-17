/**
 * 卡6：相位通知分发与降级（Docs/design-pomodoro.md §11）。
 *
 * 隔离方式：vi.resetModules() + 动态 import —— 每次得到全新 notifyPhase 模块实例
 * （dispatchedNoticeIds 也随之重置，等价于一个新窗口）。
 * 环境注入：tauri 走 window.__TAURI_INTERNALS__.invoke stub；web 走 window.Notification stub。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../lib/pomodoro';
import { TOAST_CHANNEL_KEY } from '../lib/toast';
import type { PomodoroNoticeView } from '../components/pomodoro/usePomodoro';

type NotifyModule = typeof import('../components/pomodoro/notifyPhase');

const SESSION_ID = 'session-1';

async function loadModule(): Promise<NotifyModule> {
  vi.resetModules();
  return await import('../components/pomodoro/notifyPhase');
}

/** consume 内部 void 了 async 分发：等一个宏任务让微任务链跑完 */
async function flushAsync(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

const FOCUS_NOTICE: PomodoroNoticeView = {
  id: 'session-1:focus:1000',
  notice: { kind: 'focusEnded', nextPhase: 'shortBreak', round: 2 },
};
const FOCUS_LONG_NOTICE: PomodoroNoticeView = {
  id: 'session-1:focus:2000',
  notice: { kind: 'focusEnded', nextPhase: 'longBreak', round: 4 },
};
const BREAK_NOTICE: PomodoroNoticeView = {
  id: 'session-1:shortBreak:3000',
  notice: { kind: 'breakEnded', nextRound: 3 },
};

const SETTINGS = { ...DEFAULT_SETTINGS, shortBreakMinutes: 5, longBreakMinutes: 15 };

class StubNotification {
  static permission: NotificationPermission = 'granted';
  static instances: StubNotification[] = [];
  static requestPermission = vi.fn(async () => 'denied' as NotificationPermission);
  onclick: (() => void) | null = null;
  constructor(
    public title: string,
    public options?: NotificationOptions,
  ) {
    StubNotification.instances.push(this);
  }
  static reset(permission: NotificationPermission): void {
    StubNotification.permission = permission;
    StubNotification.instances = [];
  }
}

function installWebNotification(permission: NotificationPermission): void {
  window.Notification = StubNotification as unknown as typeof Notification;
  StubNotification.reset(permission);
}

function installTauri(grant: boolean, notify?: () => Promise<unknown>): ReturnType<typeof vi.fn> {
  const invoke = vi.fn(async (command: string) => {
    if (command === 'plugin:notification|is_permission_granted') return grant;
    if (command === 'plugin:notification|notify') {
      if (notify) return notify();
      return undefined;
    }
    return undefined;
  });
  (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = { invoke };
  return invoke;
}

function clearShell(): void {
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  delete (window as unknown as { Notification?: unknown }).Notification;
}

function notifyCalls(invoke: ReturnType<typeof vi.fn>): unknown[][] {
  return invoke.mock.calls.filter((call) => call[0] === 'plugin:notification|notify');
}

/** 统计 postToastToOtherWindows 对 TOAST_CHANNEL_KEY 的写入次数（卡 cccf281b）。 */
function trackToastWrites(): { count: () => number } {
  const spy = vi.spyOn(Storage.prototype, 'setItem');
  return { count: () => spy.mock.calls.filter((call) => call[0] === TOAST_CHANNEL_KEY).length };
}

beforeEach(() => {
  localStorage.clear();
  clearShell();
});

afterEach(() => {
  clearShell();
  vi.restoreAllMocks();
});

describe('§11.2 通道：tauri', () => {
  it('已授权：invoke plugin:notification|notify 恰一次，文案按 settings 生成', async () => {
    const invoke = installTauri(true);
    const mod = await loadModule();
    const toast = vi.fn();
    await mod.dispatchPomodoroNotice(FOCUS_NOTICE, {
      settings: SETTINGS,
      sessionId: SESSION_ID,
      surface: 'mainWindow',
      toast,
    });
    const calls = notifyCalls(invoke);
    expect(calls).toHaveLength(1);
    expect(calls[0]![1]).toEqual({
      options: { title: '第 2 轮专注完成', body: '休息一下：短休 5 分钟' },
    });
    // 卡 cccf281b：系统通知成功也要发一次应用内提示，不能因 Toast 已接收就省略。
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith('第 2 轮专注完成，开始短休 5 分钟');
  });

  it('文案时长从 settings 取：长休与自定义分钟数不写死', async () => {
    const invoke = installTauri(true);
    const mod = await loadModule();
    const custom = { ...SETTINGS, shortBreakMinutes: 7, longBreakMinutes: 13 };
    await mod.dispatchPomodoroNotice(FOCUS_LONG_NOTICE, {
      settings: custom,
      sessionId: SESSION_ID,
      surface: 'mainWindow',
      toast: vi.fn(),
    });
    expect(notifyCalls(invoke)[0]![1]).toEqual({
      options: { title: '第 4 轮专注完成', body: '休息一下：长休 13 分钟' },
    });
  });

  it('未授权：降级主窗 toast，不发 notify 也不二次求权', async () => {
    const invoke = installTauri(false);
    const mod = await loadModule();
    const toast = vi.fn();
    await mod.dispatchPomodoroNotice(FOCUS_NOTICE, {
      settings: SETTINGS,
      sessionId: SESSION_ID,
      surface: 'mainWindow',
      toast,
    });
    expect(notifyCalls(invoke)).toHaveLength(0);
    expect(
      invoke.mock.calls.some((call) => call[0] === 'plugin:notification|request_permission'),
    ).toBe(false);
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith('第 2 轮专注完成，开始短休 5 分钟');
  });

  it('notify 抛错：降级主窗 toast', async () => {
    installTauri(true, () => Promise.reject(new Error('boom')));
    const mod = await loadModule();
    const toast = vi.fn();
    await mod.dispatchPomodoroNotice(FOCUS_NOTICE, {
      settings: SETTINGS,
      sessionId: SESSION_ID,
      surface: 'mainWindow',
      toast,
    });
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith('第 2 轮专注完成，开始短休 5 分钟');
  });
});

describe('§11.2 通道：web', () => {
  it('granted：new Notification（tag=pomodoro-会话 id），onclick 调 window.focus', async () => {
    installWebNotification('granted');
    const focusSpy = vi.spyOn(window, 'focus').mockImplementation(() => {});
    const mod = await loadModule();
    const toast = vi.fn();
    await mod.dispatchPomodoroNotice(FOCUS_NOTICE, {
      settings: SETTINGS,
      sessionId: SESSION_ID,
      surface: 'mainWindow',
      toast,
    });
    expect(StubNotification.instances).toHaveLength(1);
    const shown = StubNotification.instances[0]!;
    expect(shown.title).toBe('第 2 轮专注完成');
    expect(shown.options?.body).toBe('休息一下：短休 5 分钟');
    expect(shown.options?.tag).toBe(`pomodoro-${SESSION_ID}`);
    shown.onclick?.();
    expect(focusSpy).toHaveBeenCalledTimes(1);
    // 卡 cccf281b：web granted 成功同样保留一次应用内提示。
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith('第 2 轮专注完成，开始短休 5 分钟');
  });

  it('未授权（default）：降级主窗 toast，不创建 Notification 也不求权', async () => {
    installWebNotification('default');
    const mod = await loadModule();
    const toast = vi.fn();
    const sent = mod.consumePomodoroNotice(FOCUS_NOTICE, {
      settings: SETTINGS,
      sessionId: SESSION_ID,
      surface: 'mainWindow',
      toast,
    });
    expect(sent).toBe(true);
    await flushAsync();
    expect(StubNotification.instances).toHaveLength(0);
    expect(StubNotification.requestPermission).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith('第 2 轮专注完成，开始短休 5 分钟');
  });
});

describe('§11.1 幂等与归属', () => {
  it('consumePomodoroNotice 按 id 去重：同一 id 只发一次；null 直接跳过', async () => {
    installWebNotification('granted');
    const mod = await loadModule();
    const toast = vi.fn();
    const ctx = { settings: SETTINGS, sessionId: SESSION_ID, surface: 'mainWindow' as const, toast };
    expect(mod.consumePomodoroNotice(FOCUS_NOTICE, ctx)).toBe(true);
    expect(mod.consumePomodoroNotice(FOCUS_NOTICE, ctx)).toBe(false);
    await flushAsync();
    expect(StubNotification.instances).toHaveLength(1);
    expect(toast).toHaveBeenCalledTimes(1);
    expect(mod.consumePomodoroNotice(null, ctx)).toBe(false);
  });
});

describe('§11.2 浮窗跨窗投递（卡 cccf281b）', () => {
  it('otherWindow：未授权时经 postToastToOtherWindows 恰投递一次', async () => {
    installWebNotification('default');
    const mod = await loadModule();
    const writes = trackToastWrites();
    const sent = mod.consumePomodoroNotice(FOCUS_NOTICE, {
      settings: SETTINGS,
      sessionId: SESSION_ID,
      surface: 'otherWindow',
    });
    expect(sent).toBe(true);
    await flushAsync();
    expect(StubNotification.instances).toHaveLength(0);
    expect(writes.count()).toBe(1);
    const raw = localStorage.getItem(TOAST_CHANNEL_KEY);
    expect(raw).not.toBeNull();
    expect((JSON.parse(raw as string) as { message: string }).message).toBe(
      '第 2 轮专注完成，开始短休 5 分钟',
    );
  });

  it('otherWindow：系统通知成功仍只经 postToastToOtherWindows 投递一次', async () => {
    installWebNotification('granted');
    const mod = await loadModule();
    const writes = trackToastWrites();
    const sent = mod.consumePomodoroNotice(FOCUS_NOTICE, {
      settings: SETTINGS,
      sessionId: SESSION_ID,
      surface: 'otherWindow',
    });
    expect(sent).toBe(true);
    await flushAsync();
    expect(StubNotification.instances).toHaveLength(1);
    expect(writes.count()).toBe(1);
  });
});

describe('U1：休息结束只发应用内提示', () => {
  it('web granted 下 breakEnded 也不创建系统通知', async () => {
    installWebNotification('granted');
    const mod = await loadModule();
    const toast = vi.fn();
    await mod.dispatchPomodoroNotice(BREAK_NOTICE, {
      settings: SETTINGS,
      sessionId: SESSION_ID,
      surface: 'mainWindow',
      toast,
    });
    expect(StubNotification.instances).toHaveLength(0);
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith('休息结束，随时开始第 3 轮');
  });

  it('tauri 授权下 breakEnded 不 invoke notify', async () => {
    const invoke = installTauri(true);
    const mod = await loadModule();
    const toast = vi.fn();
    await mod.dispatchPomodoroNotice(BREAK_NOTICE, {
      settings: SETTINGS,
      sessionId: SESSION_ID,
      surface: 'mainWindow',
      toast,
    });
    expect(notifyCalls(invoke)).toHaveLength(0);
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith('休息结束，随时开始第 3 轮');
  });
});
