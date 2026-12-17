/**
 * 卡2（b6a368ff）验收：usePomodoro 共享状态 hook。
 * 依据 Docs/design-pomodoro.md §5.1 / §5.2 / §6.4 / §7 / §10.7 / §11.4。
 * 隔离方式：vi.resetModules() + 动态 import —— 每次加载得到全新模块实例，等价于一个新窗口。
 * 静态 import 的 lib/pomodoro 是纯函数，resetModules 不影响已绑定引用，可用来构造合法种子。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import {
  DEFAULT_SETTINGS,
  EMPTY_STORE,
  POMODORO_STORAGE_KEY,
  phaseKey,
  startFocus,
  type PomodoroStore,
} from '../lib/pomodoro';

const MIN = 60_000;
const FOCUS_MS = 25 * MIN;
const BREAK_MS = 5 * MIN;
const GOAL = { id: 'goal-1', text: '写番茄钟测试', done: false } as const;

type PomodoroHookModule = typeof import('../components/pomodoro/usePomodoro');

async function loadHookModule(): Promise<PomodoroHookModule> {
  vi.resetModules();
  return await import('../components/pomodoro/usePomodoro');
}

/** 种子：保证过 sanitize 的合法 store，直接写盘供挂载 reread 读取。 */
function seedDisk(store: PomodoroStore): void {
  window.localStorage.setItem(POMODORO_STORAGE_KEY, JSON.stringify(store));
}

function focusStoreAt(now: number): PomodoroStore {
  const started = startFocus(EMPTY_STORE, GOAL, now);
  if (started.session === null) throw new Error('seed: startFocus 应产出会话');
  return started;
}

function totalFocusCount(counts: PomodoroStore['focusCounts']): number {
  return Object.values(counts).reduce(
    (sum, perGoal) => sum + Object.values(perGoal).reduce((a, b) => a + b, 0),
    0,
  );
}

/** 假 Web Locks：跨请求链式串行，模拟浏览器实现；cb 同步执行保证 commit 顺序可判定。 */
function installFakeLocks(): void {
  let chain: Promise<void> = Promise.resolve();
  const locks = {
    request(_name: string, grantedCallback: () => void): Promise<void> {
      const run = chain.then(() => {
        grantedCallback();
      });
      chain = run.catch(() => {});
      return run;
    },
  };
  Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
}

beforeEach(() => {
  // jsdom 的 localStorage 在同文件各测试间共享：不清盘会让上一测试的会话污染下一测试
  window.localStorage.clear();
});

afterEach(() => {
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  delete (window as unknown as { Notification?: unknown }).Notification;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('usePomodoro', () => {
  it('同窗两个 hook 实例共享同一份状态（§5.1）', async () => {
    vi.useFakeTimers();
    const mod = await loadHookModule();
    const a = renderHook(() => mod.usePomodoro());
    const b = renderHook(() => mod.usePomodoro());

    expect(a.result.current.store).toBe(b.result.current.store);
    expect(a.result.current.session).toBe(b.result.current.session);

    await act(async () => {
      a.result.current.startFocus(GOAL);
    });

    expect(a.result.current.store).toBe(b.result.current.store);
    expect(a.result.current.session).toBe(b.result.current.session);
    expect(b.result.current.session?.goalId).toBe(GOAL.id);
    expect(b.result.current.isRunning).toBe(true);
    expect(b.result.current.isPaused).toBe(false);
    expect(b.result.current.isActive).toBe(true);
    expect(b.result.current.round).toBe(1);
    expect(b.result.current.phase).toBe('focus');
    expect(b.result.current.remainingMs).toBe(FOCUS_MS);
    expect(b.result.current.countdown).toBe('25:00');
    expect(b.result.current.settings).toEqual(DEFAULT_SETTINGS);
  });

  it('跨窗 storage 事件同步：key 命中与 key 为 null 两路都触发重读（§7.1）', async () => {
    vi.useFakeTimers();
    const modA = await loadHookModule();
    const a = renderHook(() => modA.usePomodoro());

    // B 是 resetModules 后的新模块实例：模拟另一个窗口，先挂载（此时盘上还是空库）
    const modB = await loadHookModule();
    const b = renderHook(() => modB.usePomodoro());
    expect(b.result.current.session).toBeNull();

    await act(async () => {
      a.result.current.startFocus(GOAL);
    });
    expect(a.result.current.session?.goalId).toBe(GOAL.id);

    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: POMODORO_STORAGE_KEY }));
    });
    expect(b.result.current.session?.goalId).toBe(GOAL.id);

    await act(async () => {
      a.result.current.stop();
    });
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: null }));
    });
    expect(b.result.current.session).toBeNull();
    // stop 只清会话，settings / focusCounts 保留（§7.2 状态机）
    expect(b.result.current.settings).toEqual(DEFAULT_SETTINGS);
  });

  it('两窗并发到期：Web Locks 串行后番茄只加一次，恰一窗出通知（§6.4）', async () => {
    vi.useFakeTimers();
    const t0 = Date.now();
    installFakeLocks();
    seedDisk(focusStoreAt(t0));

    const modA = await loadHookModule();
    const a = renderHook(() => modA.usePomodoro());
    const modB = await loadHookModule();
    const b = renderHook(() => modB.usePomodoro());
    expect(a.result.current.session?.phase).toBe('focus');
    expect(b.result.current.session?.phase).toBe('focus');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(FOCUS_MS + 300);
    });

    // 后进窗内存还是旧会话：storage 事件后两窗与盘收敛，再取快照断言
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: POMODORO_STORAGE_KEY }));
    });

    const storeA = a.result.current.store;
    const storeB = b.result.current.store;
    expect(totalFocusCount(storeA.focusCounts)).toBe(1);
    expect(totalFocusCount(storeB.focusCounts)).toBe(1);

    // 推进只发生在一窗：先到者出 focusEnded 通知，后到者 no-op 无通知
    const noticed = [a.result.current.notice, b.result.current.notice];
    expect(noticed.filter((n) => n !== null && n.notice.kind === 'focusEnded')).toHaveLength(1);
    expect(noticed.filter((n) => n === null)).toHaveLength(1);
    expect(b.result.current.phase).toBe('shortBreak');
    expect(a.result.current.phase).toBe('shortBreak');
  });

  it('250ms tick 到期推进幂等：只加一次番茄，notice id 唯一（§5.2 / §6.4）', async () => {
    vi.useFakeTimers();
    const t0 = Date.now();
    const seeded = focusStoreAt(t0);
    seedDisk(seeded);
    const focusSession = seeded.session;
    if (focusSession === null) throw new Error('seed: 会话缺失');

    const mod = await loadHookModule();
    const { result } = renderHook(() => mod.usePomodoro());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(FOCUS_MS + 300);
    });

    expect(result.current.phase).toBe('shortBreak');
    expect(result.current.status).toBe('running');
    expect(totalFocusCount(result.current.focusCounts)).toBe(1);
    expect(result.current.notice?.id).toBe(phaseKey(focusSession));
    expect(result.current.notice?.notice).toEqual({ kind: 'focusEnded', nextPhase: 'shortBreak', round: 1 });

    const noticeBefore = result.current.notice;
    const sessionBefore = result.current.session;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });

    expect(result.current.phase).toBe('shortBreak');
    expect(result.current.session).toBe(sessionBefore);
    expect(result.current.notice).toBe(noticeBefore);
    expect(totalFocusCount(result.current.focusCounts)).toBe(1);
  });

  it('暂停冻结剩余时间，推进不减少 remainingMs（T2）', async () => {
    vi.useFakeTimers();
    const mod = await loadHookModule();
    const { result } = renderHook(() => mod.usePomodoro());
    await act(async () => {
      result.current.startFocus(GOAL);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MIN);
    });
    expect(result.current.remainingMs).toBe(24 * MIN);

    await act(async () => {
      result.current.pause();
    });
    expect(result.current.isPaused).toBe(true);
    expect(result.current.remainingMs).toBe(24 * MIN);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * MIN);
    });
    expect(result.current.status).toBe('paused');
    expect(result.current.remainingMs).toBe(24 * MIN);
    expect(result.current.countdown).toBe('24:00');
  });

  it('恢复后不含暂停时长：暂停 5 分钟不吞掉倒计时（T3）', async () => {
    vi.useFakeTimers();
    const mod = await loadHookModule();
    const { result } = renderHook(() => mod.usePomodoro());
    await act(async () => {
      result.current.startFocus(GOAL);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MIN);
    });
    await act(async () => {
      result.current.pause();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * MIN);
    });
    await act(async () => {
      result.current.resume();
    });

    expect(result.current.isRunning).toBe(true);
    expect(result.current.remainingMs).toBe(24 * MIN);
    const endsAt = result.current.session?.phaseEndsAt;
    expect(endsAt).toBe(Date.now() + 24 * MIN);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(MIN);
    });
    expect(result.current.remainingMs).toBe(23 * MIN);
    expect(result.current.countdown).toBe('23:00');
  });

  it('localStorage 不可用降级内存态：写盘失败后 tick 仍能推进，不被盘上旧状态回滚（§7.4 / §6.4 第 4 步）', async () => {
    vi.useFakeTimers();
    vi.spyOn(window.localStorage, 'getItem').mockImplementation(() => {
      throw new Error('storage disabled');
    });
    vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('storage disabled');
    });

    const mod = await loadHookModule();
    const { result } = renderHook(() => mod.usePomodoro());
    await act(async () => {
      result.current.startFocus(GOAL);
    });
    expect(result.current.session?.goalId).toBe(GOAL.id);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(FOCUS_MS + 300);
    });

    expect(result.current.session).not.toBeNull();
    expect(result.current.phase).toBe('shortBreak');
    expect(totalFocusCount(result.current.focusCounts)).toBe(1);
  });

  it('盘上损坏 JSON 不抛错，回落空库（§7.5）', async () => {
    vi.useFakeTimers();
    window.localStorage.setItem(POMODORO_STORAGE_KEY, '{oops not json');
    const mod = await loadHookModule();
    const { result } = renderHook(() => mod.usePomodoro());

    expect(result.current.session).toBeNull();
    expect(result.current.store).toEqual(EMPTY_STORE);
    expect(result.current.settings).toEqual(DEFAULT_SETTINGS);
    expect(result.current.notice).toBeNull();
  });

  it('重启后过期 running 会话只推进一步：round 保持、新相位在未来（§7.3 / I6）', async () => {
    vi.useFakeTimers();
    const t0 = Date.now();
    const stale = focusStoreAt(t0);
    if (stale.session === null) throw new Error('seed: 会话缺失');
    const seeded: PomodoroStore = {
      ...stale,
      // sanitize 自洽约束：running 必须 phaseEndsAt > phaseStartedAt，过期会话的起点也要同步前移
      session: {
        ...stale.session,
        round: 2,
        startedAt: t0 - 91 * MIN,
        phaseStartedAt: t0 - 91 * MIN,
        phaseEndsAt: t0 - 90 * MIN,
      },
    };
    seedDisk(seeded);

    const mod = await loadHookModule();
    const { result } = renderHook(() => mod.usePomodoro());
    // 挂载推进走异步 commit：先冲刷微任务再断言
    await act(async () => {});

    // 挂载第一次 tick：推进一步进入休息，不追 90 分钟的账
    expect(result.current.phase).toBe('shortBreak');
    expect(result.current.status).toBe('running');
    expect(result.current.round).toBe(2);
    expect(result.current.session?.phaseEndsAt).toBe(t0 + BREAK_MS);
    expect(totalFocusCount(result.current.focusCounts)).toBe(1);
    expect(result.current.notice?.notice).toEqual({ kind: 'focusEnded', nextPhase: 'shortBreak', round: 2 });

    const afterStep = JSON.stringify(result.current.session);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(JSON.stringify(result.current.session)).toBe(afterStep);
  });

  it('原生活动标记：挂载 false、开会话 true、停止 false，恰好三次 invoke（§10.7）', async () => {
    vi.useFakeTimers();
    const invoke = vi.fn(async (command: string, _args?: Record<string, unknown>) => {
      if (command === 'plugin:notification|is_permission_granted') return true;
      return null;
    });
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      value: { invoke },
      configurable: true,
    });

    const mod = await loadHookModule();
    const { result } = renderHook(() => mod.usePomodoro());
    await act(async () => {
      result.current.startFocus(GOAL);
    });
    await act(async () => {
      result.current.stop();
    });

    const activeCalls = invoke.mock.calls
      .filter(([cmd]) => cmd === 'set_pomodoro_active')
      .map(([, args]) => args);
    expect(activeCalls).toEqual([{ active: false }, { active: true }, { active: false }]);
  });

  it('通知权限：拒绝后同窗不再重复询问，会话照常开始（§11.4）', async () => {
    vi.useFakeTimers();
    class FakeNotification {
      static permission: 'default' | 'granted' | 'denied' = 'default';
      static requestPermission = vi.fn(async () => {
        FakeNotification.permission = 'denied';
        return 'denied' as NotificationPermission;
      });
    }
    Object.defineProperty(window, 'Notification', {
      value: FakeNotification,
      configurable: true,
    });

    const mod = await loadHookModule();
    const { result } = renderHook(() => mod.usePomodoro());
    await act(async () => {
      result.current.startFocus(GOAL);
    });
    expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1);
    expect(result.current.session?.goalId).toBe(GOAL.id);

    await act(async () => {
      result.current.stop();
    });
    await act(async () => {
      result.current.startFocus(GOAL);
    });
    expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1);
    expect(result.current.session?.goalId).toBe(GOAL.id);
  });

  it('awaiting 会话挂载后不自动推进（§7.3）', async () => {
    vi.useFakeTimers();
    const t0 = Date.now();
    const started = focusStoreAt(t0);
    if (started.session === null) throw new Error('seed: 会话缺失');
    const awaiting: PomodoroStore = {
      ...started,
      // awaiting 相位必须是刚结束的休息相位（sanitize：awaiting + focus 非法），phaseEndsAt null、remainingMs 0
      session: { ...started.session, phase: 'shortBreak', status: 'awaiting', phaseEndsAt: null, remainingMs: 0 },
    };
    seedDisk(awaiting);

    const mod = await loadHookModule();
    const { result } = renderHook(() => mod.usePomodoro());
    expect(result.current.status).toBe('awaiting');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30 * MIN);
    });

    expect(result.current.status).toBe('awaiting');
    expect(result.current.session?.phaseEndsAt).toBeNull();
    expect(result.current.remainingMs).toBe(0);
    expect(result.current.notice).toBeNull();
  });

  it('updateSettings 不改进行中相位的 durationMs（I9）', async () => {
    vi.useFakeTimers();
    const mod = await loadHookModule();
    const { result } = renderHook(() => mod.usePomodoro());
    await act(async () => {
      result.current.startFocus(GOAL);
    });

    await act(async () => {
      result.current.updateSettings({ focusMinutes: 50 });
    });

    expect(result.current.settings.focusMinutes).toBe(50);
    expect(result.current.session?.durationMs).toBe(FOCUS_MS);
    expect(result.current.session?.phaseEndsAt).toBe(Date.now() + FOCUS_MS);
  });

  it('派生展示字段：displaySession / timer* / flightSource / phaseState 与休息 countdown', async () => {
    vi.useFakeTimers();
    const t0 = Date.now();
    installFakeLocks();
    const mod = await loadHookModule();
    const { result } = renderHook(() => mod.usePomodoro());

    expect(result.current.displaySession).toBeNull();
    expect(result.current.phaseState).toBeNull();
    expect(result.current.timerAction).toBe('continue');
    expect(result.current.timerFaceMode).toBe('countdown');
    expect(result.current.timerIconMode).toBe('play');
    expect(result.current.flightSource).toBe('home');

    await act(async () => {
      result.current.startFocus(GOAL);
    });
    expect(result.current.displaySession).toMatchObject({ phase: 'focus', remainingMs: FOCUS_MS });
    expect(result.current.phaseState).toEqual({ phase: 'focus', status: 'running', round: 1 });
    expect(result.current.timerAction).toBe('toggle');
    expect(result.current.timerIconMode).toBe('pause');
    expect(result.current.timerLabel).toContain('单击暂停');
    expect(result.current.countdown).toBe('25:00');

    // 休息 running：countdown 显示已过时间（向下取整）
    const started = startFocus(EMPTY_STORE, GOAL, t0);
    const breakStore: PomodoroStore = {
      ...started,
      session: {
        ...started.session!,
        phase: 'shortBreak',
        status: 'running',
        durationMs: BREAK_MS,
        phaseStartedAt: t0 + FOCUS_MS,
        phaseEndsAt: t0 + FOCUS_MS + BREAK_MS,
        remainingMs: BREAK_MS,
      },
    };
    seedDisk(breakStore);
    vi.setSystemTime(t0 + FOCUS_MS + 90_000);
    const mod2 = await loadHookModule();
    const second = renderHook(() => mod2.usePomodoro());
    expect(second.result.current.countdown).toBe('01:30');
    expect(second.result.current.displaySession?.remainingMs).toBe(BREAK_MS - 90_000);
    expect(second.result.current.phaseState).toEqual({ phase: 'shortBreak', status: 'running', round: 1 });
    expect(second.result.current.timerAction).toBe('next');
    expect(second.result.current.timerIconMode).toBe('play');
    expect(second.result.current.timerFaceMode).toBe('countdown');
  });
});
