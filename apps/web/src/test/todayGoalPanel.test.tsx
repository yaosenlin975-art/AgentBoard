/**
 * 卡 d6b1c0e7：共享 TodayGoalPanel 契约探针。
 * 真实 DOM 挂载面板本体，断言 props 回调、唯一 testid、四活动相位、目标行 CRUD、
 * 设置弹层与 reduced-motion 飞行终态；首页宿主接线断言日历/CRUD/专注/设置回调与「无第二份卡 DOM」。
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DAILY_GOALS_STORAGE_KEY,
  type DailyGoalEntry,
  type DailyGoalStore,
} from '../lib/dailyGoal';
import {
  DEFAULT_SETTINGS,
  POMODORO_STORAGE_KEY,
  type PomodoroSession,
  type PomodoroStore,
} from '../lib/pomodoro';
import { useNavStore } from '../state/navStore';
import { HomeDailyGoalSection } from '../components/home/HomeDailyGoalSection';
import { TodayGoalPanel, type TodayGoalPanelProps } from '../components/dailyGoal/TodayGoalPanel';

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

function seedDailyGoals(entries: DailyGoalEntry[]): void {
  const store: DailyGoalStore = { version: 1, nextOrder: entries.length + 1, entries };
  window.localStorage.setItem(DAILY_GOALS_STORAGE_KEY, JSON.stringify(store));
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

function readStored(): PomodoroStore {
  return JSON.parse(window.localStorage.getItem(POMODORO_STORAGE_KEY) || '{}') as PomodoroStore;
}

function readDailyGoals(): DailyGoalStore {
  return JSON.parse(window.localStorage.getItem(DAILY_GOALS_STORAGE_KEY) || '{}') as DailyGoalStore;
}

const REAL_GET_RECT = Element.prototype.getBoundingClientRect;
const REAL_RAF = window.requestAnimationFrame;
const REAL_CANCEL_RAF = window.cancelAnimationFrame;
const REAL_MATCH_MEDIA = window.matchMedia;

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

/** jsdom 无布局：只给目标行文本、#dg-focus 与 .dg-item 定向非零 rect，其余保持 0。 */
function installRectStub(): void {
  Element.prototype.getBoundingClientRect = function getBoundingClientRect(this: Element): DOMRect {
    const style = this instanceof HTMLElement ? this.style : null;
    const inline = (value: string): number =>
      style === null ? Number.NaN : Number.parseFloat(style.getPropertyValue(value));
    if (
      Number.isFinite(inline('left')) &&
      Number.isFinite(inline('top')) &&
      Number.isFinite(inline('width')) &&
      Number.isFinite(inline('height'))
    ) {
      return makeRect(inline('left'), inline('top'), inline('width'), inline('height'));
    }
    const testid = this.getAttribute('data-testid');
    if (testid !== null && testid.startsWith('daily-goal-text-')) return makeRect(120, 240, 150, 20);
    if (this.id === 'dg-focus') return makeRect(40, 80, 320, 120);
    if (this.classList.contains('dg-item')) return makeRect(100, 200, 280, 28);
    return makeRect(0, 0, 0, 0);
  } as typeof Element.prototype.getBoundingClientRect;
}

/** jsdom 的 rAF 不受 fake timers 控制：用 16ms setTimeout 模拟。 */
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
    if (timer !== undefined) window.clearTimeout(timer);
    timers.delete(id);
  };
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

function panelProps(overrides: Partial<TodayGoalPanelProps> = {}): TodayGoalPanelProps {
  const pomodoroSession = overrides.session ?? null;
  return {
    viewDate: TODAY,
    today: TODAY,
    entries: [entry('g1'), entry('g2')],
    onAdd: vi.fn(),
    onToggle: vi.fn(),
    onEditText: vi.fn(),
    onRemove: vi.fn(),
    onReorder: vi.fn(),
    pomodoroCounts: {},
    session: pomodoroSession,
    displaySession: pomodoroSession === null ? null : { ...pomodoroSession, remainingMs: pomodoroSession.remainingMs },
    remainingMs: pomodoroSession?.remainingMs ?? 0,
    settings: DEFAULT_SETTINGS,
    activePomodoroGoalId: pomodoroSession?.goalId ?? null,
    hasActivePomodoro: pomodoroSession !== null,
    onStartFocus: vi.fn(),
    onToggleFocus: vi.fn(),
    onStopFocus: vi.fn(),
    onOpenCalendar: vi.fn(),
    onUpdateSettings: vi.fn(),
    onResetSettings: vi.fn(),
    ...overrides,
  };
}

function mountPanel(overrides: Partial<TodayGoalPanelProps> = {}): ReturnType<typeof render> {
  return render(<TodayGoalPanel {...panelProps(overrides)} />);
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'Date', 'performance'],
  });
  vi.setSystemTime(new Date('2026-12-15T10:00:00'));
  window.localStorage.clear();
  installRafStub();
  installRectStub();
  setReducedMotion(false);
  useNavStore.setState({ view: 'board', drawer: null });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.requestAnimationFrame = REAL_RAF;
  window.cancelAnimationFrame = REAL_CANCEL_RAF;
  Element.prototype.getBoundingClientRect = REAL_GET_RECT;
  Object.defineProperty(window, 'matchMedia', { writable: true, configurable: true, value: REAL_MATCH_MEDIA });
});

describe('TodayGoalPanel 唯一卡片结构', () => {
  it('只输出一份 head/button/add/list 结构，无第二份卡 DOM', () => {
    mountPanel();

    expect(screen.getAllByTestId('home-daily-goal')).toHaveLength(1);
    expect(screen.getByTestId('home-daily-goal-count').textContent).toBe('2');
    expect(screen.getByTestId('home-daily-goal-review')).toBeTruthy();
    expect(screen.getByTestId('pomodoro-settings-open')).toBeTruthy();
    expect(screen.getByTestId('daily-goal-add-input')).toBeTruthy();
    expect(screen.getByTestId('daily-goal-add-button')).toBeTruthy();
    expect(screen.getByTestId('daily-goal-list')).toBeTruthy();
    expect(screen.queryByTestId('today-goal-panel')).toBeNull();
    expect(screen.queryByTestId('home-daily-goal-pomodoro-total')).toBeNull();
    // idle 不渲染专注块。
    expect(screen.queryByTestId('pomodoro-focus-block')).toBeNull();
  });

  it('无目标时输出空状态，不输出列表', () => {
    mountPanel({ entries: [] });

    expect(screen.getByTestId('daily-goal-empty')).toBeTruthy();
    expect(screen.queryByTestId('daily-goal-list')).toBeNull();
    expect(screen.getByTestId('home-daily-goal-count').textContent).toBe('0');
  });
});

describe('TodayGoalPanel props 回调', () => {
  it('日历入口只回调 onOpenCalendar，不提交文档导航', () => {
    const onOpenCalendar = vi.fn();
    const view = mountPanel({ onOpenCalendar });
    const calendar = view.getByTestId('home-daily-goal-review');

    expect(calendar).toHaveAttribute('href', '/daily-goal/calendar');
    expect(fireEvent.click(calendar)).toBe(false);
    expect(onOpenCalendar).toHaveBeenCalledTimes(1);
    expect(view.container.querySelector('[data-focus-fly]')).toBeNull();
    expect(screen.getAllByTestId('home-daily-goal-review')).toHaveLength(1);
  });

  it('回车添加、勾选完成、行内编辑、删除与排序回调透传', () => {
    const onAdd = vi.fn();
    const onToggle = vi.fn();
    const onEditText = vi.fn();
    const onRemove = vi.fn();
    const onReorder = vi.fn();
    mountPanel({ onAdd, onToggle, onEditText, onRemove, onReorder });

    const input = screen.getByTestId('daily-goal-add-input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '新目标' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onAdd).toHaveBeenCalledWith('新目标');

    fireEvent.click(screen.getByTestId('daily-goal-toggle-g1'));
    expect(onToggle).toHaveBeenCalledWith('g1');

    fireEvent.change(screen.getByTestId('daily-goal-text-g1'), { target: { value: '改名目标' } });
    fireEvent.blur(screen.getByTestId('daily-goal-text-g1'));
    expect(onEditText).toHaveBeenCalledWith('g1', '改名目标');

    fireEvent.click(screen.getByTestId('daily-goal-remove-g1'));
    expect(onRemove).toHaveBeenCalledWith('g1');

    // 排序握柄渲染且键盘改序透传可见 ID。
    fireEvent.keyDown(screen.getByTestId('daily-goal-grip-g2'), { key: 'ArrowUp' });
    expect(onReorder).toHaveBeenCalledWith(['g2', 'g1']);
  });

  it('目标行专注启动回调透传目标条目，圆环单击/长按停止回调透传', () => {
    const onStartFocus = vi.fn();
    const onToggleFocus = vi.fn();
    const onStopFocus = vi.fn();
    const view = mountPanel({ onStartFocus, onToggleFocus, onStopFocus });

    fireEvent.click(screen.getByTestId('daily-goal-focus-g1'));
    expect(onStartFocus).toHaveBeenCalledWith(entry('g1'));

    // 活动会话渲染圆环后，单击透传 toggle、长按 1 秒透传 stop。
    const running = session();
    view.rerender(<TodayGoalPanel {...panelProps({ onStartFocus, onToggleFocus, onStopFocus, session: running, displaySession: running, activePomodoroGoalId: 'g1', hasActivePomodoro: true })} />);

    fireEvent.click(screen.getByTestId('pomodoro-toggle'));
    expect(onToggleFocus).toHaveBeenCalledTimes(1);

    const ring = screen.getByTestId('pomodoro-toggle');
    fireEvent.pointerDown(ring, { button: 0, pointerId: 1 });
    act(() => {
      vi.advanceTimersByTime(1010);
    });
    fireEvent.pointerUp(ring, { button: 0, pointerId: 1 });
    expect(onStopFocus).toHaveBeenCalledTimes(1);
  });

  it('设置弹层打开、更新与重置回调透传', () => {
    const onUpdateSettings = vi.fn();
    const onResetSettings = vi.fn();
    mountPanel({ onUpdateSettings, onResetSettings });

    fireEvent.click(screen.getByTestId('pomodoro-settings-open'));
    expect(screen.getByTestId('pomodoro-settings-popover')).toBeTruthy();
    expect(screen.getByTestId('pomodoro-settings-open').getAttribute('aria-expanded')).toBe('true');

    fireEvent.change(screen.getByTestId('pomodoro-setting-focus'), { target: { value: '30' } });
    expect(onUpdateSettings).toHaveBeenCalledWith({ focusMinutes: 30 });

    fireEvent.click(screen.getByTestId('pomodoro-settings-reset'));
    expect(onResetSettings).toHaveBeenCalledTimes(1);
  });
});

describe('TodayGoalPanel 四活动相位', () => {
  it('focus running 渲染专注区、meta 与倒计时', () => {
    mountPanel({ session: session(), displaySession: session() });

    expect(screen.getByTestId('pomodoro-focus-block')).toBeTruthy();
    expect(document.getElementById('dg-focus')).not.toBeNull();
    expect(screen.getByTestId('pomodoro-round').textContent).toContain('第 1 轮 / 共 4 轮');
    expect(screen.getByTestId('pomodoro-countdown').textContent).toBe('25:00');
  });

  it('focus paused 显示已暂停与继续按钮', () => {
    const paused = session({ status: 'paused', phaseEndsAt: null });
    mountPanel({ session: paused, displaySession: paused });

    expect(screen.getByTestId('pomodoro-round').textContent).toContain('已暂停');
    expect(screen.getByTestId('pomodoro-continue')).toBeTruthy();
  });

  it('shortBreak 显示短休 meta 与继续按钮', () => {
    const shortBreak = session({ phase: 'shortBreak', round: 1, remainingMs: 5 * 60 * 1000, durationMs: 5 * 60 * 1000 });
    mountPanel({ session: shortBreak, displaySession: shortBreak });

    expect(screen.getByTestId('pomodoro-round').textContent).toContain('第 1 轮完成 · 短休');
    expect(screen.getByTestId('pomodoro-round').textContent).toContain('短休 5 分钟');
    expect(screen.getByTestId('pomodoro-continue')).toBeTruthy();
  });

  it('longBreak 显示长休 meta', () => {
    const longBreak = session({ phase: 'longBreak', round: 4, remainingMs: 15 * 60 * 1000, durationMs: 15 * 60 * 1000 });
    mountPanel({ session: longBreak, displaySession: longBreak });

    expect(screen.getByTestId('pomodoro-round').textContent).toContain('长休 15 分钟');
  });

  it('awaiting 显示继续按钮', () => {
    const awaiting = session({ phase: 'shortBreak', status: 'awaiting', remainingMs: 0, phaseEndsAt: null });
    mountPanel({ session: awaiting, displaySession: awaiting });

    expect(screen.getByTestId('pomodoro-continue')).toBeTruthy();
  });

  it('活动目标行被排除，其余行专注按钮禁用且删除保留', () => {
    mountPanel({
      entries: [entry('g1'), entry('g2'), entry('g3')],
      session: session(),
      displaySession: session(),
    });

    expect(screen.queryByTestId('daily-goal-item-g1')).toBeNull();
    expect(screen.getByTestId('daily-goal-focus-g2').hasAttribute('disabled')).toBe(true);
    expect(screen.getByTestId('daily-goal-focus-g3').hasAttribute('disabled')).toBe(true);
    expect(screen.getByTestId('daily-goal-remove-g2')).toBeTruthy();
    expect(screen.queryByTestId('daily-goal-remove-g1')).toBeNull();
  });
});

describe('专注飞行动画', () => {
  it('直接挂载活动会话时无可见源行，不创建入场飞行层，专注区仍渲染', () => {
    mountPanel({ session: session(), displaySession: session() });

    expect(flightLayer('in')).toBeNull();
    expect(screen.getByTestId('pomodoro-focus-block')).toBeTruthy();
  });

  it('目标行启动捕获 .dg-text rect 作为入场 source（--x0），destination 为 #dg-focus（--x1）', () => {
    const onStartFocus = vi.fn();
    const view = render(<TodayGoalPanel {...panelProps({ onStartFocus })} />);

    fireEvent.click(screen.getByTestId('daily-goal-focus-g1'));
    expect(onStartFocus).toHaveBeenCalledWith(entry('g1'));

    const running = session();
    view.rerender(
      <TodayGoalPanel
        {...panelProps({
          onStartFocus,
          session: running,
          displaySession: running,
          activePomodoroGoalId: 'g1',
          hasActivePomodoro: true,
        })}
      />,
    );

    const layer = flightLayer('in');
    expect(layer).not.toBeNull();
    // source 是点击时捕获的目标行文本实测 rect（120,240,150,20），destination 是 #dg-focus（40,80,320,120）。
    expect(layer?.style.getPropertyValue('--x0')).toBe('120px');
    expect(layer?.style.getPropertyValue('--y0')).toBe('240px');
    expect(layer?.style.getPropertyValue('--w0')).toBe('150px');
    expect(layer?.style.getPropertyValue('--h0')).toBe('20px');
    expect(layer?.style.getPropertyValue('--x1')).toBe('40px');

    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(flightLayer('in')).toBeNull();
  });

  it('focus→idle 创建退场飞行层（source #dg-focus，destination 目标行文本），结束后专注区卸载', () => {
    const view = mountPanel({ session: session(), displaySession: session() });
    act(() => {
      vi.advanceTimersByTime(400);
    });

    view.rerender(<TodayGoalPanel {...panelProps({ session: null, displaySession: null })} />);

    const layer = flightLayer('out');
    expect(layer).not.toBeNull();
    expect(layer?.style.getPropertyValue('--x0')).toBe('40px');
    expect(layer?.style.getPropertyValue('--y0')).toBe('80px');
    expect(layer?.style.getPropertyValue('--x1')).toBe('120px');
    expect(layer?.style.getPropertyValue('--y1')).toBe('240px');
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(flightLayer('out')).toBeNull();
    // 退场飞行结束（onDone）后 #dg-focus 卸载。
    expect(document.getElementById('dg-focus')).toBeNull();
  });
});

describe('reduced-motion 飞行终态', () => {
  it('reduced-motion 下开始专注不创建飞行层且专注区立即可见', () => {
    setReducedMotion(true);
    mountPanel({ session: session(), displaySession: session() });

    expect(flightLayer('in')).toBeNull();
    expect(screen.getByTestId('pomodoro-focus-block')).toBeTruthy();
  });

  it('reduced-motion 下会话结束立即收束飞行与专注区', () => {
    setReducedMotion(true);
    const view = mountPanel({ session: session(), displaySession: session() });

    view.rerender(<TodayGoalPanel {...panelProps({ session: null, displaySession: null })} />);

    expect(flightLayer('out')).toBeNull();
    act(() => {
      vi.advanceTimersByTime(4100);
    });
    expect(document.getElementById('dg-focus')).toBeNull();
  });
});

describe('首页宿主接线', () => {
  it('首页挂载唯一面板并传入日历、CRUD、专注与设置回调，无第二份卡 DOM', async () => {
    seedDailyGoals([entry('g1')]);
    render(<HomeDailyGoalSection />);

    expect(screen.getAllByTestId('home-daily-goal')).toHaveLength(1);
    // 卡内 home-daily-goal 前缀 testid 只有根、计数、日历入口三个。
    expect(document.querySelectorAll('[data-testid^="home-daily-goal"]')).toHaveLength(3);

    // 日历回调只改本 WebView 的 navStore，不调用 Tauri。
    fireEvent.click(screen.getByTestId('home-daily-goal-review'));
    expect(useNavStore.getState().view).toBe('dailyGoalCalendar');

    // 添加回调写回 daily goal 存储。
    fireEvent.change(screen.getByTestId('daily-goal-add-input'), { target: { value: '闭环目标' } });
    fireEvent.keyDown(screen.getByTestId('daily-goal-add-input'), { key: 'Enter' });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(readDailyGoals().entries.map((item) => item.text)).toContain('闭环目标');

    // 专注回调起番茄会话。
    fireEvent.click(screen.getByTestId('daily-goal-focus-g1'));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(readStored().session?.goalId).toBe('g1');

    // 设置回调更新设置。
    fireEvent.click(screen.getByTestId('pomodoro-settings-open'));
    fireEvent.change(screen.getByTestId('pomodoro-setting-focus'), { target: { value: '30' } });
    await act(async () => {
      await Promise.resolve();
    });
    expect(readStored().settings.focusMinutes).toBe(30);

    // 全页仍只有一份卡 DOM。
    expect(screen.getAllByTestId('home-daily-goal')).toHaveLength(1);
  });
});
