/**
 * 卡 5ca8b71f：首页「今日目标」区接入共享 PomodoroFocusBlock 与往返飞行的 UI 测试。
 * 真实渲染 HomeDailyGoalSection（经 usePomodoro / useDailyGoals），覆盖 idle 头部、四相位活动区、
 * 行内开始专注、圆环短按/长按、设置、IME 提交与飞行层清理。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  DEFAULT_SETTINGS,
  POMODORO_STORAGE_KEY,
  type PomodoroSession,
  type PomodoroStore,
} from '../lib/pomodoro';
import {
  DAILY_GOALS_STORAGE_KEY,
  type DailyGoalEntry,
  type DailyGoalStore,
} from '../lib/dailyGoal';
 import type { HomeDailyGoalSection as HomeDailyGoalSectionType } from '../components/home/HomeDailyGoalSection';

/**
 * usePomodoro / useDailyGoals 的模块级 store 在同文件各测试间共享，且不随 cleanup 重置。
 * 每个测试用 vi.resetModules() + 动态 import 拿到全新模块实例，等价于新窗口（与 pomodoroHook.test 同口径）。
 */
let HomeDailyGoalSection: typeof HomeDailyGoalSectionType;

const TODAY = '2026-12-15';

function entry(id: string, overrides: Partial<DailyGoalEntry> = {}): DailyGoalEntry {
  return {
    id,
    text: `目标 ${id}`,
    createdDate: TODAY,
    createdOrder: 1,
    done: false,
    doneDate: null,
    ...overrides,
  };
}

function session(overrides: Partial<PomodoroSession> = {}): PomodoroSession {
  const now = Date.now();
  return {
    id: 's1',
    goalId: 'g1',
    goalText: '目标 g1',
    round: 1,
    phase: 'focus',
    status: 'running',
    durationMs: 25 * 60 * 1000,
    phaseStartedAt: now,
    phaseEndsAt: now + 25 * 60 * 1000,
    remainingMs: 25 * 60 * 1000,
    startedAt: now,
    notifiedFor: null,
    ...overrides,
  };
}

function seedPomodoro(store: Partial<PomodoroStore> = {}): void {
  const full: PomodoroStore = {
    version: 1,
    settings: { ...DEFAULT_SETTINGS },
    session: null,
    focusCounts: {},
    lastCompletedAt: null,
    ...store,
  };
  window.localStorage.setItem(POMODORO_STORAGE_KEY, JSON.stringify(full));
}

function seedDailyGoals(entries: DailyGoalEntry[]): void {
  const store: DailyGoalStore = { version: 1, nextOrder: entries.length + 1, entries };
  window.localStorage.setItem(DAILY_GOALS_STORAGE_KEY, JSON.stringify(store));
}

function readStored(): PomodoroStore {
  return JSON.parse(window.localStorage.getItem(POMODORO_STORAGE_KEY) || '{}') as PomodoroStore;
}

function readDailyGoals(): DailyGoalStore {
  return JSON.parse(window.localStorage.getItem(DAILY_GOALS_STORAGE_KEY) || '{}') as DailyGoalStore;
}

function renderHome(entries: DailyGoalEntry[]): ReturnType<typeof render> {
  seedDailyGoals(entries);
  return render(<HomeDailyGoalSection />);
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

const REAL_RAF = window.requestAnimationFrame;
const REAL_CANCEL_RAF = window.cancelAnimationFrame;
const REAL_MATCH_MEDIA = window.matchMedia;
const REAL_GET_RECT = Element.prototype.getBoundingClientRect;

/** jsdom 的 rAF 不受 fake timers 控制：用 16ms setTimeout 模拟，让每帧写入可被 advanceTimersByTime 驱动。 */
function installRafStub(): void {
  let seq = 0;
  const timers = new Map<number, number>();
  window.requestAnimationFrame = (callback: FrameRequestCallback): number => {
    seq += 1;
    const id = seq;
    const timer = window.setTimeout(() => {
      timers.delete(id);
      callback(performance.now());
    }, 16);
    timers.set(id, timer);
    return id;
  };
  window.cancelAnimationFrame = (id: number): void => {
    const timer = timers.get(id);
    if (timer === undefined) return;
    window.clearTimeout(timer);
    timers.delete(id);
  };
}

/**
 * jsdom 不做布局，getBoundingClientRect 全为 0，飞行层会因缺 rect 静默不创建。
 * 只给「目标行文本输入」「#dg-focus」「li.dg-item」定向非零 rect；其余节点保持 0，
 * 以免用全局 mock 掩盖真实起点缺失。带 inline left/top/width/height 的占位元素按 inline 值返回，
 * 模拟真实布局对固定定位占位元素的测量结果。
 */
function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    top,
    left,
    right: left + width,
    bottom: top + height,
    width,
    height,
    toJSON: () => ({}),
  };
}

function measureRect(el: Element): DOMRect {
  const style = el instanceof HTMLElement ? el.style : null;
  const inlineLeft = style === null ? Number.NaN : Number.parseFloat(style.left);
  const inlineTop = style === null ? Number.NaN : Number.parseFloat(style.top);
  const inlineWidth = style === null ? Number.NaN : Number.parseFloat(style.width);
  const inlineHeight = style === null ? Number.NaN : Number.parseFloat(style.height);
  if (
    Number.isFinite(inlineLeft) &&
    Number.isFinite(inlineTop) &&
    Number.isFinite(inlineWidth) &&
    Number.isFinite(inlineHeight)
  ) {
    return makeRect(inlineLeft, inlineTop, inlineWidth, inlineHeight);
  }
  const testid = el.getAttribute('data-testid');
  if (testid !== null && testid.startsWith('daily-goal-text-')) {
    return makeRect(120, 240, 150, 20);
  }
  if (el.id === 'dg-focus') {
    return makeRect(40, 80, 320, 120);
  }
  if (el.classList.contains('dg-item')) {
    return makeRect(100, 200, 280, 28);
  }
  return makeRect(0, 0, 0, 0);
}

function installRectStub(): void {
  Element.prototype.getBoundingClientRect = function getBoundingClientRect(this: Element) {
    return measureRect(this);
  } as typeof Element.prototype.getBoundingClientRect;
}

function setReducedMotion(reduced: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: reduced,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

function flightLayer(mode: 'in' | 'out'): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-focus-fly="${mode}"]`);
}

beforeEach(async () => {
  vi.resetModules();
  const mod = await import('../components/home/HomeDailyGoalSection');
  HomeDailyGoalSection = mod.HomeDailyGoalSection;
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'Date', 'performance'],
  });
  vi.setSystemTime(new Date('2026-12-15T10:00:00'));
  window.localStorage.clear();
  installRafStub();
  installRectStub();
  setReducedMotion(false);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.requestAnimationFrame = REAL_RAF;
  window.cancelAnimationFrame = REAL_CANCEL_RAF;
  Element.prototype.getBoundingClientRect = REAL_GET_RECT;
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: REAL_MATCH_MEDIA,
  });
});

describe('首页今日目标 idle', () => {
  it('保留计数与目标日历入口，去掉番茄总数 pill、专注区与折叠按钮', () => {
    seedPomodoro({ focusCounts: { g1: { [TODAY]: 2 } } });
    renderHome([entry('g1'), entry('g2')]);

    expect(screen.getByTestId('home-daily-goal-count').textContent).toBe('2');
    expect(screen.getByTestId('home-daily-goal-review').getAttribute('href')).toBe('/daily-goal/calendar');
    expect(screen.queryByTestId('home-daily-goal-pomodoro-total')).toBeNull();
    expect(screen.queryByTestId('pomodoro-focus-block')).toBeNull();
    expect(screen.queryByTestId('pomodoro-collapse')).toBeNull();
  });

  it('首页目标行专注按钮显示 🍅，标题与语义不变，列表为紧凑行', () => {
    seedPomodoro();
    renderHome([entry('g1')]);

    const focus = screen.getByTestId('daily-goal-focus-g1');
    expect(focus.textContent).toBe('🍅');
    expect(focus.querySelector('svg')).toBeNull();
    expect(focus.getAttribute('aria-label')).toBe('开始专注目标：目标 g1');
    expect(focus.getAttribute('title')).toBe('开始专注：目标 g1');
    expect(focus.classList.contains('dg-focus')).toBe(true);
    expect(focus.closest('ul')?.classList.contains('is-compact')).toBe(true);
  });

  it('设置按钮是太阳图标，带 aria-label / title / aria-haspopup / aria-expanded', () => {
    seedPomodoro();
    renderHome([entry('g1')]);

    const gear = screen.getByTestId('pomodoro-settings-open');
    expect(gear.tagName).toBe('BUTTON');
    expect(gear.getAttribute('aria-label')).toBe('番茄钟设置');
    expect(gear.getAttribute('title')).toBe('番茄钟设置');
    expect(gear.getAttribute('aria-haspopup')).toBe('dialog');
    expect(gear.getAttribute('aria-expanded')).toBe('false');
    expect(gear.querySelector('svg')).not.toBeNull();
  });

  it('点击设置按钮打开弹层并置 aria-expanded=true，可改专注分钟', async () => {
    seedPomodoro();
    renderHome([entry('g1')]);

    const gear = screen.getByTestId('pomodoro-settings-open');
    fireEvent.click(gear);
    await flush();

    expect(screen.getByTestId('pomodoro-settings-popover').getAttribute('aria-label')).toBe('番茄钟设置');
    expect(gear.getAttribute('aria-expanded')).toBe('true');

    fireEvent.change(screen.getByTestId('pomodoro-setting-focus'), { target: { value: '30' } });
    await flush();
    expect(readStored().settings.focusMinutes).toBe(30);
  });

  it('设置改动不改进行中会话的 durationMs', async () => {
    seedPomodoro({ session: session() });
    renderHome([entry('g1'), entry('g2')]);

    fireEvent.click(screen.getByTestId('pomodoro-settings-open'));
    await flush();
    fireEvent.change(screen.getByTestId('pomodoro-setting-focus'), { target: { value: '45' } });
    await flush();

    expect(readStored().settings.focusMinutes).toBe(45);
    expect(readStored().session?.durationMs).toBe(25 * 60 * 1000);
  });

  // 卡 67a7af12：休息提示音设置（开关 / 音色 / 音量）落到 settings 并持久化
  it('声音设置：开关关闭、音色切换、音量调整都写进 settings 并持久化', async () => {
    seedPomodoro();
    renderHome([entry('g1')]);

    fireEvent.click(screen.getByTestId('pomodoro-settings-open'));
    await flush();

    expect(readStored().settings.soundEnabled).toBe(true);
    expect(readStored().settings.soundId).toBe('chime');
    expect(readStored().settings.soundVolume).toBe(60);

    fireEvent.click(screen.getByTestId('pomodoro-setting-sound-enabled'));
    await flush();
    expect(readStored().settings.soundEnabled).toBe(false);

    fireEvent.change(screen.getByTestId('pomodoro-setting-sound-id'), { target: { value: 'drop' } });
    await flush();
    expect(readStored().settings.soundId).toBe('drop');

    fireEvent.change(screen.getByTestId('pomodoro-setting-sound-volume'), { target: { value: '20' } });
    await flush();
    expect(readStored().settings.soundVolume).toBe(20);
  });
});

describe('首页活动会话', () => {
  it('focus running 渲染专注区、meta 与倒计时', () => {
    seedPomodoro({ session: session() });
    renderHome([entry('g1'), entry('g2')]);

    expect(screen.getByTestId('pomodoro-focus-block')).toBeTruthy();
    expect(document.getElementById('dg-focus')).not.toBeNull();
    expect(screen.getByTestId('pomodoro-round').textContent).toContain('第 1 轮 / 共 4 轮');
    expect(screen.getByTestId('pomodoro-round').textContent).toContain('完成后短休 5 分钟');
    expect(screen.getByTestId('pomodoro-countdown').textContent).toBe('25:00');
  });

  it('活动目标行被排除，其余行专注按钮禁用且删除按钮保留', () => {
    seedPomodoro({ session: session() });
    renderHome([entry('g1'), entry('g2'), entry('g3')]);

    expect(screen.queryByTestId('daily-goal-item-g1')).toBeNull();
    expect(screen.getByTestId('daily-goal-focus-g2').hasAttribute('disabled')).toBe(true);
    expect(screen.getByTestId('daily-goal-focus-g3').hasAttribute('disabled')).toBe(true);
    expect(screen.getByTestId('daily-goal-remove-g2')).toBeTruthy();
    expect(screen.getByTestId('daily-goal-remove-g3')).toBeTruthy();
    expect(screen.queryByTestId('daily-goal-remove-g1')).toBeNull();
  });

  it('focus paused 显示已暂停与继续按钮', () => {
    seedPomodoro({ session: session({ status: 'paused', phaseEndsAt: null }) });
    renderHome([entry('g1')]);

    expect(screen.getByTestId('pomodoro-round').textContent).toContain('已暂停');
    expect(screen.getByTestId('pomodoro-continue')).toBeTruthy();
  });

  it('shortBreak 显示短休 meta 与继续按钮', () => {
    seedPomodoro({
      session: session({ phase: 'shortBreak', round: 1, remainingMs: 5 * 60 * 1000, durationMs: 5 * 60 * 1000 }),
    });
    renderHome([entry('g1')]);

    expect(screen.getByTestId('pomodoro-round').textContent).toContain('第 1 轮完成 · 短休');
    expect(screen.getByTestId('pomodoro-round').textContent).toContain('短休 5 分钟');
    expect(screen.getByTestId('pomodoro-continue')).toBeTruthy();
  });

  it('longBreak 显示长休 meta', () => {
    seedPomodoro({
      session: session({ phase: 'longBreak', round: 4, remainingMs: 15 * 60 * 1000, durationMs: 15 * 60 * 1000 }),
    });
    renderHome([entry('g1')]);

    expect(screen.getByTestId('pomodoro-round').textContent).toContain('第 4 轮完成 · 长休');
    expect(screen.getByTestId('pomodoro-round').textContent).toContain('长休 15 分钟');
  });

  it('awaiting 显示待开始轮次与继续按钮', () => {
    seedPomodoro({ session: session({ phase: 'shortBreak', status: 'awaiting', remainingMs: 0, phaseEndsAt: null }) });
    renderHome([entry('g1')]);

    expect(screen.getByTestId('pomodoro-round').textContent).toContain('休息结束 · 第 2 轮待开始');
    expect(screen.getByTestId('pomodoro-round').textContent).toContain('随时继续');
    expect(screen.getByTestId('pomodoro-continue')).toBeTruthy();
  });
});

describe('行内开始专注与往返飞行', () => {
  it('点击目标行专注按钮开始会话并渲染专注区', async () => {
    seedPomodoro();
    renderHome([entry('g1'), entry('g2')]);

    fireEvent.click(screen.getByTestId('daily-goal-focus-g1'));
    await flush();

    expect(readStored().session?.goalId).toBe('g1');
    expect(screen.getByTestId('pomodoro-focus-block')).toBeTruthy();
  });

  it('开始专注创建 in 飞行层，约 320ms 后清理', async () => {
    seedPomodoro();
    renderHome([entry('g1'), entry('g2')]);

    fireEvent.click(screen.getByTestId('daily-goal-focus-g1'));
    await flush();
    const inLayer = flightLayer('in');
    expect(inLayer).not.toBeNull();
    // 入场 source 必须来自点击时目标行文本的实测 rect（非零），destination 是新的 #dg-focus。
    expect(inLayer?.style.getPropertyValue('--x0')).toBe('120px');
    expect(inLayer?.style.getPropertyValue('--y0')).toBe('240px');
    expect(inLayer?.style.getPropertyValue('--w0')).toBe('150px');
    expect(inLayer?.style.getPropertyValue('--h0')).toBe('20px');
    expect(inLayer?.style.getPropertyValue('--x1')).toBe('40px');
    expect(inLayer?.style.getPropertyValue('--y1')).toBe('80px');

    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(flightLayer('in')).toBeNull();
    expect(screen.getByTestId('pomodoro-focus-block')).toBeTruthy();
  });

  it('reduced-motion 下开始专注不创建飞行层', async () => {
    setReducedMotion(true);
    seedPomodoro();
    renderHome([entry('g1')]);

    fireEvent.click(screen.getByTestId('daily-goal-focus-g1'));
    await flush();
    act(() => {
      vi.advanceTimersByTime(400);
    });

    expect(flightLayer('in')).toBeNull();
    expect(screen.getByTestId('pomodoro-focus-block')).toBeTruthy();
  });
  it('长按 1 秒直接停止，无二次确认，并创建 out 飞行层', async () => {
    seedPomodoro({ session: session() });
    renderHome([entry('g1'), entry('g2')]);

    const ring = screen.getByTestId('pomodoro-toggle');
    fireEvent.pointerDown(ring, { button: 0, pointerId: 1 });
    act(() => {
      vi.advanceTimersByTime(1010);
    });
    fireEvent.pointerUp(ring, { button: 0, pointerId: 1 });
    await flush();

    expect(readStored().session).toBeNull();
    const outLayer = flightLayer('out');
    expect(outLayer).not.toBeNull();
    // 排序握柄加入后，飞行仍只落到目标文字，不包含行内操作区。
    expect(outLayer?.style.getPropertyValue('--x1')).toBe('120px');
    expect(outLayer?.style.getPropertyValue('--y1')).toBe('240px');
    expect(outLayer?.style.getPropertyValue('--w1')).toBe('150px');
    expect(outLayer?.style.getPropertyValue('--h1')).toBe('20px');

    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(flightLayer('out')).toBeNull();
    expect(document.getElementById('dg-focus')).toBeNull();
  });
});

describe('圆环短按', () => {
  it('running → paused', async () => {
    seedPomodoro({ session: session() });
    renderHome([entry('g1')]);

    fireEvent.click(screen.getByTestId('pomodoro-toggle'));
    await flush();
    expect(readStored().session?.status).toBe('paused');
  });

  it('paused → running', async () => {
    seedPomodoro({ session: session({ status: 'paused', phaseEndsAt: null }) });
    renderHome([entry('g1')]);

    fireEvent.click(screen.getByTestId('pomodoro-toggle'));
    await flush();
    expect(readStored().session?.status).toBe('running');
  });

  it('shortBreak running → 开始下一轮 focus', async () => {
    seedPomodoro({
      session: session({ phase: 'shortBreak', round: 1, remainingMs: 5 * 60 * 1000, durationMs: 5 * 60 * 1000 }),
    });
    renderHome([entry('g1')]);

    fireEvent.click(screen.getByTestId('pomodoro-toggle'));
    await flush();
    expect(readStored().session?.phase).toBe('focus');
    expect(readStored().session?.round).toBe(2);
  });

  it('awaiting → 开始下一轮 focus', async () => {
    seedPomodoro({ session: session({ phase: 'shortBreak', status: 'awaiting', remainingMs: 0, phaseEndsAt: null }) });
    renderHome([entry('g1')]);

    fireEvent.click(screen.getByTestId('pomodoro-toggle'));
    await flush();
    expect(readStored().session?.phase).toBe('focus');
    expect(readStored().session?.status).toBe('running');
  });

  it('活动相位之间切换不创建飞行层', async () => {
    seedPomodoro({ session: session() });
    renderHome([entry('g1'), entry('g2')]);

    fireEvent.click(screen.getByTestId('pomodoro-toggle'));
    await flush();

    expect(readStored().session?.status).toBe('paused');
    expect(document.querySelector('[data-focus-fly]')).toBeNull();
  });
});

describe('目标文本 IME 提交', () => {
  it('组词态回车不提交；组词结束后的回车提交', async () => {
    seedPomodoro();
    renderHome([entry('g1')]);

    const text = screen.getByTestId('daily-goal-text-g1');
    text.focus();
    fireEvent.change(text, { target: { value: '新文本' } });
    fireEvent.keyDown(text, { key: 'Enter', isComposing: true });
    await flush();
    expect(readDailyGoals().entries.find((item) => item.id === 'g1')?.text).toBe('目标 g1');

    fireEvent.keyDown(text, { key: 'Enter' });
    await flush();
    expect(readDailyGoals().entries.find((item) => item.id === 'g1')?.text).toBe('新文本');
  });
});
