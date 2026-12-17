/**
 * 卡 7cb50879 / 412ba458：共享专注区 PomodoroFocusBlock 与往返飞行 useFocusFlight。
 * 口径来自 Docs/prototypes/pomodoro-2026-12-16/app.js（focusBlockHTML / ring 引擎 / startFly）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { PomodoroFocusBlock, type PomodoroFocusBlockProps } from '../components/pomodoro/PomodoroFocusBlock';
import { useFocusFlight, type PomodoroFlightInput } from '../components/pomodoro/useFocusFlight';
import { DEFAULT_SETTINGS, type PomodoroSession, type PomodoroSettings } from '../lib/pomodoro';

const REAL_RAF = window.requestAnimationFrame;
const REAL_CANCEL_RAF = window.cancelAnimationFrame;

/** jsdom 的 rAF 不受 fake timers 控制：用 16ms setTimeout 模拟，由 advanceTimersByTime 驱动帧。 */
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

function session(overrides: Partial<PomodoroSession> = {}): PomodoroSession {
  return {
    id: 's1',
    goalId: 'g1',
    goalText: '写周报大纲',
    round: 1,
    phase: 'focus',
    status: 'running',
    durationMs: 25 * 60_000,
    phaseStartedAt: 0,
    phaseEndsAt: 25 * 60_000,
    remainingMs: 25 * 60_000,
    startedAt: 0,
    notifiedFor: null,
    ...overrides,
  };
}

function renderBlock(overrides: Partial<PomodoroFocusBlockProps> = {}) {
  const props: PomodoroFocusBlockProps = {
    session: session(),
    remainingMs: 25 * 60_000,
    settings: DEFAULT_SETTINGS,
    onToggle: vi.fn(),
    onStop: vi.fn(),
    ...overrides,
  };
  const result = render(<PomodoroFocusBlock {...props} />);
  return { ...result, onToggle: props.onToggle, onStop: props.onStop };
}

function rect(x: number, y: number, width: number, height: number): DOMRect {
  return { x, y, width, height } as DOMRect;
}

function flightFixture(): { row: HTMLElement; dgText: HTMLElement; focus: HTMLElement } {
  const row = document.createElement('li');
  row.className = 'dg-item';
  row.dataset.goalId = 'g1';
  const dgText = document.createElement('span');
  dgText.className = 'dg-text';
  dgText.textContent = '写周报大纲';
  dgText.getBoundingClientRect = () => rect(100, 40, 180, 24);
  row.append(dgText);

  const focus = document.createElement('div');
  focus.className = 'pc-live';
  focus.id = 'dg-focus';
  focus.getBoundingClientRect = () => rect(8, 96, 320, 80);

  document.body.append(row, focus);
  return { row, dgText, focus };
}

function flightSnapshot() {
  return { goal: '写周报大纲', time: '25:00', faceHTML: '<span class="pc-ring-continue"></span>', progress: 0.5 };
}

function flightMetaHTML(): string {
  return '<span class="dg-rounds">第 1 轮 / 共 4 轮</span><span class="dg-rest">完成后短休 5 分钟</span>';
}

function mockMatchMedia(reduce: boolean) {
  return vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
    matches: reduce && query === '(prefers-reduced-motion: reduce)',
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  }));
}

function startFlight(result: { current: { start: (input: PomodoroFlightInput) => boolean } }, input: PomodoroFlightInput): boolean {
  let started = false;
  act(() => {
    started = result.current.start(input);
  });
  return started;
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'Date', 'performance'],
  });
  vi.setSystemTime(new Date('2026-12-16T10:00:00Z'));
  installRafStub();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.requestAnimationFrame = REAL_RAF;
  window.cancelAnimationFrame = REAL_CANCEL_RAF;
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('PomodoroFocusBlock 四相位与结构', () => {
  it('focus / 短休 / 长休 / awaiting 渲染同一块，data-phase/status 正确', () => {
    const cases = [
      session({ phase: 'focus', status: 'running' }),
      session({ phase: 'focus', status: 'paused', phaseEndsAt: null, remainingMs: 10 * 60_000 }),
      session({ phase: 'shortBreak', status: 'running', durationMs: 5 * 60_000, remainingMs: 5 * 60_000, phaseEndsAt: 5 * 60_000 }),
      session({ phase: 'longBreak', status: 'running', durationMs: 15 * 60_000, remainingMs: 15 * 60_000, phaseEndsAt: 15 * 60_000 }),
      session({ phase: 'shortBreak', status: 'awaiting', phaseEndsAt: null, remainingMs: 0 }),
    ];
    for (const item of cases) {
      cleanup();
      renderBlock({ session: item, remainingMs: item.remainingMs });
      expect(screen.getByTestId('pomodoro-focus-block')).toBeTruthy();
      const ring = screen.getByTestId('pomodoro-toggle');
      expect(ring.getAttribute('data-phase')).toBe(item.phase);
      expect(ring.getAttribute('data-status')).toBe(item.status);
      expect(screen.getByText('写周报大纲')).toBeTruthy();
    }
  });

  it('scope=home / panel 生成唯一 id 与 testid', () => {
    const s = session();
    render(
      <>
        <PomodoroFocusBlock session={s} remainingMs={s.remainingMs} settings={DEFAULT_SETTINGS} onToggle={vi.fn()} onStop={vi.fn()} />
        <PomodoroFocusBlock session={s} remainingMs={s.remainingMs} settings={DEFAULT_SETTINGS} onToggle={vi.fn()} onStop={vi.fn()} scope="panel" />
      </>,
    );
    expect(document.querySelector('#dg-focus')).toBeTruthy();
    expect(document.querySelector('#dg-focus-panel')).toBeTruthy();
    expect(document.querySelectorAll('#pomo-ring').length).toBe(1);
    expect(document.querySelectorAll('#pomo-ring-panel').length).toBe(1);
    expect(document.querySelector('#pomo-ring-arc')).toBeTruthy();
    expect(document.querySelector('#pomo-ring-panel-arc')).toBeTruthy();
    expect(screen.getByTestId('pomodoro-toggle')).toBeTruthy();
    expect(screen.getByTestId('pomodoro-toggle-panel')).toBeTruthy();
    expect(screen.getByTestId('pomodoro-stop')).toBeTruthy();
    expect(screen.getByTestId('pomodoro-stop-panel')).toBeTruthy();
    expect(screen.getByTestId('pomodoro-focus-block')).toBeTruthy();
    expect(screen.getByTestId('pomodoro-focus-block-panel')).toBeTruthy();
  });

  it('running focus 显示倒计时，其余相位显示 PLAY 继续', () => {
    const running = renderBlock();
    expect(screen.getByTestId('pomodoro-countdown').textContent).toBe('25:00');
    expect(screen.queryByTestId('pomodoro-continue')).toBeNull();
    running.unmount();

    renderBlock({ session: session({ phase: 'focus', status: 'paused', phaseEndsAt: null, remainingMs: 10 * 60_000 }) });
    const continueFace = screen.getByTestId('pomodoro-continue');
    expect(continueFace).toBeTruthy();
    expect(continueFace.querySelector('svg')?.getAttribute('width')).toBe('22');
    expect(screen.queryByTestId('pomodoro-countdown')).toBeNull();

    cleanup();
    renderBlock({ session: session({ phase: 'shortBreak', status: 'awaiting', phaseEndsAt: null, remainingMs: 0 }), remainingMs: 0 });
    expect(screen.getByTestId('pomodoro-continue')).toBeTruthy();
  });
});

describe('PomodoroFocusBlock meta 文案（原型 focusMetaHTML）', () => {
  it('awaiting 先判状态：休息结束 · 第 2 轮待开始 + 随时继续，无已暂停标签', () => {
    renderBlock({ session: session({ phase: 'shortBreak', status: 'awaiting', phaseEndsAt: null, remainingMs: 0 }), remainingMs: 0 });
    const meta = screen.getByTestId('pomodoro-round');
    expect(meta.querySelector('.dg-rounds')?.textContent).toBe('休息结束 · 第 2 轮待开始');
    expect(meta.querySelector('.dg-rest')?.textContent).toBe('随时继续');
    expect(meta.querySelector('.pc-paused-tag')).toBeNull();
  });

  it('focus：第 R 轮 / 共 N 轮 + 完成后短休 N 分钟', () => {
    renderBlock({ session: session({ phase: 'focus', status: 'running', round: 2 }) });
    const meta = screen.getByTestId('pomodoro-round');
    expect(meta.querySelector('.dg-rounds')?.textContent).toBe('第 2 轮 / 共 4 轮');
    expect(meta.querySelector('.dg-rest')?.textContent).toBe('完成后短休 5 分钟');
  });

  it('focus 最后一轮：完成后结束', () => {
    renderBlock({ session: session({ phase: 'focus', status: 'running', round: 4 }) });
    const meta = screen.getByTestId('pomodoro-round');
    expect(meta.querySelector('.dg-rounds')?.textContent).toBe('第 4 轮 / 共 4 轮');
    expect(meta.querySelector('.dg-rest')?.textContent).toBe('完成后结束');
  });

  it('短休 / 长休：第 R 轮完成 · 短休/长休 + 对应分钟数', () => {
    renderBlock({ session: session({ phase: 'shortBreak', status: 'running', round: 2, durationMs: 5 * 60_000, remainingMs: 5 * 60_000, phaseEndsAt: 5 * 60_000 }), remainingMs: 5 * 60_000 });
    let meta = screen.getByTestId('pomodoro-round');
    expect(meta.querySelector('.dg-rounds')?.textContent).toBe('第 2 轮完成 · 短休');
    expect(meta.querySelector('.dg-rest')?.textContent).toBe('短休 5 分钟');
    cleanup();

    renderBlock({ session: session({ phase: 'longBreak', status: 'running', round: 2, durationMs: 15 * 60_000, remainingMs: 15 * 60_000, phaseEndsAt: 15 * 60_000 }), remainingMs: 15 * 60_000 });
    meta = screen.getByTestId('pomodoro-round');
    expect(meta.querySelector('.dg-rounds')?.textContent).toBe('第 2 轮完成 · 长休');
    expect(meta.querySelector('.dg-rest')?.textContent).toBe('长休 15 分钟');
  });

  it('paused 追加「已暂停」标签，且不影响轮次文案', () => {
    renderBlock({ session: session({ phase: 'focus', status: 'paused', phaseEndsAt: null, remainingMs: 10 * 60_000 }), remainingMs: 10 * 60_000 });
    const meta = screen.getByTestId('pomodoro-round');
    expect(meta.querySelector('.dg-rounds')?.textContent).toBe('第 1 轮 / 共 4 轮');
    expect(meta.querySelector('.pc-paused-tag')?.textContent).toBe('已暂停');
  });

  it('settings 变化反映到 meta（短休 3 分钟 / 共 6 轮）', () => {
    const settings: PomodoroSettings = { ...DEFAULT_SETTINGS, shortBreakMinutes: 3, roundsPerLongBreak: 6 };
    renderBlock({ session: session({ phase: 'focus', status: 'running', round: 6 }), settings });
    const meta = screen.getByTestId('pomodoro-round');
    expect(meta.querySelector('.dg-rounds')?.textContent).toBe('第 6 轮 / 共 6 轮');
    expect(meta.querySelector('.dg-rest')?.textContent).toBe('完成后结束');
  });
});

describe('PomodoroFocusBlock 手势', () => {
  it('指针短按 (<250ms) 触发一次 onToggle，不触发 onStop', () => {
    const { onToggle, onStop } = renderBlock();
    const ring = screen.getByTestId('pomodoro-toggle');
    act(() => {
      fireEvent.pointerDown(ring, { button: 0, pointerId: 1 });
      fireEvent.pointerUp(ring, { button: 0, pointerId: 1 });
    });
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(onStop).not.toHaveBeenCalled();
  });

  it('长按满 1 秒触发 onStop，不触发 onToggle', () => {
    const { onToggle, onStop } = renderBlock();
    const ring = screen.getByTestId('pomodoro-toggle');
    act(() => {
      fireEvent.pointerDown(ring, { button: 0, pointerId: 1 });
    });
    act(() => {
      vi.advanceTimersByTime(1010);
    });
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onToggle).not.toHaveBeenCalled();
    act(() => {
      fireEvent.pointerUp(ring, { button: 0, pointerId: 1 });
    });
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it('120ms 起显示 --hold，之前不显示', () => {
    renderBlock();
    const ring = screen.getByTestId('pomodoro-toggle');
    act(() => {
      fireEvent.pointerDown(ring, { button: 0, pointerId: 1 });
    });
    act(() => {
      vi.advanceTimersByTime(119);
    });
    expect(ring.style.getPropertyValue('--hold')).toBe('');
    expect(ring.hasAttribute('data-holding')).toBe(false);
    act(() => {
      vi.advanceTimersByTime(20);
    });
    expect(ring.style.getPropertyValue('--hold')).not.toBe('');
    expect(ring.getAttribute('data-holding')).toBe('true');
  });

  it('按住 500ms 松手不动作并清理反馈', () => {
    const { onToggle, onStop } = renderBlock();
    const ring = screen.getByTestId('pomodoro-toggle');
    act(() => {
      fireEvent.pointerDown(ring, { button: 0, pointerId: 1 });
    });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    act(() => {
      fireEvent.pointerUp(ring, { button: 0, pointerId: 1 });
    });
    expect(onToggle).not.toHaveBeenCalled();
    expect(onStop).not.toHaveBeenCalled();
    expect(ring.style.getPropertyValue('--hold')).toBe('');
    expect(ring.hasAttribute('data-holding')).toBe(false);
  });

  it('Escape 取消：不动作并清理反馈', () => {
    const { onToggle, onStop } = renderBlock();
    const ring = screen.getByTestId('pomodoro-toggle');
    act(() => {
      fireEvent.pointerDown(ring, { button: 0, pointerId: 1 });
    });
    act(() => {
      vi.advanceTimersByTime(200);
    });
    act(() => {
      fireEvent.keyDown(document, { key: 'Escape' });
    });
    expect(onToggle).not.toHaveBeenCalled();
    expect(onStop).not.toHaveBeenCalled();
    expect(ring.style.getPropertyValue('--hold')).toBe('');
    expect(ring.hasAttribute('data-holding')).toBe(false);
  });

  it('pointercancel 取消：不动作并清理反馈', () => {
    const { onToggle, onStop } = renderBlock();
    const ring = screen.getByTestId('pomodoro-toggle');
    act(() => {
      fireEvent.pointerDown(ring, { button: 0, pointerId: 1 });
    });
    act(() => {
      vi.advanceTimersByTime(200);
    });
    act(() => {
      fireEvent.pointerCancel(ring);
    });
    expect(onToggle).not.toHaveBeenCalled();
    expect(onStop).not.toHaveBeenCalled();
    expect(ring.hasAttribute('data-holding')).toBe(false);
  });

  it('非主键 button=2 不进入按住', () => {
    const { onToggle } = renderBlock();
    const ring = screen.getByTestId('pomodoro-toggle');
    act(() => {
      fireEvent.pointerDown(ring, { button: 2, pointerId: 2 });
    });
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(ring.hasAttribute('data-holding')).toBe(false);
    act(() => {
      fireEvent.pointerUp(ring, { button: 2, pointerId: 2 });
    });
    expect(onToggle).not.toHaveBeenCalled();
  });

  it('Space 短按切换一次，随后 detail=0 合成 click 只吞一次', () => {
    const { onToggle } = renderBlock();
    const ring = screen.getByTestId('pomodoro-toggle');
    act(() => {
      fireEvent.keyDown(ring, { key: ' ' });
      fireEvent.keyUp(ring, { key: ' ' });
    });
    expect(onToggle).toHaveBeenCalledTimes(1);
    act(() => {
      fireEvent.click(ring, { detail: 0 });
    });
    expect(onToggle).toHaveBeenCalledTimes(1);
    act(() => {
      fireEvent.click(ring, { detail: 0 });
    });
    expect(onToggle).toHaveBeenCalledTimes(2);
  });

  it('Enter 短按同样切换一次', () => {
    const { onToggle } = renderBlock();
    const ring = screen.getByTestId('pomodoro-toggle');
    act(() => {
      fireEvent.keyDown(ring, { key: 'Enter' });
      fireEvent.keyUp(ring, { key: 'Enter' });
    });
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('真实指针短按后 detail=1 click 被忽略，detail=0 辅助 click 仍能切换一次', () => {
    const { onToggle } = renderBlock();
    const ring = screen.getByTestId('pomodoro-toggle');
    act(() => {
      fireEvent.pointerDown(ring, { button: 0, pointerId: 1 });
      fireEvent.pointerUp(ring, { button: 0, pointerId: 1 });
    });
    expect(onToggle).toHaveBeenCalledTimes(1);
    act(() => {
      fireEvent.click(ring, { detail: 1 });
    });
    expect(onToggle).toHaveBeenCalledTimes(1);
    act(() => {
      fireEvent.click(ring, { detail: 0 });
    });
    expect(onToggle).toHaveBeenCalledTimes(2);
  });

  it('卸载取消按住并清理反馈', () => {
    const { onToggle, onStop, unmount } = renderBlock();
    const ring = screen.getByTestId('pomodoro-toggle');
    act(() => {
      fireEvent.pointerDown(ring, { button: 0, pointerId: 1 });
    });
    act(() => {
      vi.advanceTimersByTime(200);
    });
    unmount();
    expect(onToggle).not.toHaveBeenCalled();
    expect(onStop).not.toHaveBeenCalled();
    expect(ring.style.getPropertyValue('--hold')).toBe('');
    expect(ring.hasAttribute('data-holding')).toBe(false);
  });
});

describe('PomodoroFocusBlock 进度与无障碍', () => {
  it('focus --p = 1 - 剩余/总时长，awaiting 满环', () => {
    renderBlock({ session: session({ remainingMs: 12.5 * 60_000 }), remainingMs: 12.5 * 60_000 });
    expect(document.querySelector<HTMLElement>('#pomo-ring-arc')?.style.getPropertyValue('--p')).toBe('0.5000');
    cleanup();
    renderBlock({ session: session({ phase: 'shortBreak', status: 'awaiting', phaseEndsAt: null, remainingMs: 0 }), remainingMs: 0 });
    expect(document.querySelector<HTMLElement>('#pomo-ring-arc')?.style.getPropertyValue('--p')).toBe('1.0000');
  });

  it('aria-label 与 phase/status 一致', () => {
    const { unmount } = renderBlock({ session: session({ phase: 'focus', status: 'running' }) });
    expect(screen.getByTestId('pomodoro-toggle').getAttribute('aria-label')).toBe('暂停专注');
    unmount();
    renderBlock({ session: session({ phase: 'shortBreak', status: 'awaiting', phaseEndsAt: null, remainingMs: 0 }), remainingMs: 0 });
    expect(screen.getByTestId('pomodoro-toggle').getAttribute('aria-label')).toBe('开始下一轮专注');
  });
});

describe('useFocusFlight（原型 startFly / renderRows 口径）', () => {
  it('reduced-motion 时不创建飞行层，立即 onDone 并返回 false', () => {
    mockMatchMedia(true);
    const { dgText, focus } = flightFixture();
    const onDone = vi.fn();
    const { result } = renderHook(() => useFocusFlight());
    const started = startFlight(result, { mode: 'in', sourceEl: dgText, destinationEl: focus, snapshot: flightSnapshot(), metaHTML: flightMetaHTML(), onDone });
    expect(started).toBe(false);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.focus-fly')).toBeNull();
    expect(focus.classList.contains('is-fly-pending')).toBe(false);
  });

  it('destination 缺 rect（宽或高为 0）时不飞行，立即 onDone', () => {
    mockMatchMedia(false);
    const { dgText, focus } = flightFixture();
    focus.getBoundingClientRect = () => rect(8, 96, 0, 80);
    const onDone = vi.fn();
    const { result } = renderHook(() => useFocusFlight());
    const started = startFlight(result, { mode: 'in', sourceEl: dgText, destinationEl: focus, snapshot: flightSnapshot(), metaHTML: flightMetaHTML(), onDone });
    expect(started).toBe(false);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.focus-fly')).toBeNull();
    expect(focus.classList.contains('is-fly-pending')).toBe(false);
  });

  it('in：目标行 .dg-text → #dg-focus，写目标/时间/meta，终点加 is-fly-pending，320ms 清理', () => {
    mockMatchMedia(false);
    const { dgText, focus } = flightFixture();
    const onDone = vi.fn();
    const { result } = renderHook(() => useFocusFlight());
    const started = startFlight(result, { mode: 'in', sourceEl: dgText, destinationEl: focus, snapshot: flightSnapshot(), metaHTML: flightMetaHTML(), onDone });
    expect(started).toBe(true);
    const layer = document.querySelector<HTMLElement>('.focus-fly');
    expect(layer).toBeTruthy();
    expect(layer?.getAttribute('data-focus-fly')).toBe('in');
    expect(layer?.getAttribute('aria-hidden')).toBe('true');
    expect(layer?.querySelector('.focus-fly-goal')?.textContent).toBe('写周报大纲');
    expect(layer?.querySelector('.focus-fly-time')?.textContent).toBe('25:00');
    expect(layer?.querySelector('.focus-fly-meta')?.innerHTML).toBe(flightMetaHTML());
    expect(layer?.classList.contains('is-rest')).toBe(false);
    expect(layer?.style.getPropertyValue('--p')).toBe('0.5000');
    expect(layer?.style.getPropertyValue('--tfs0')).toBe('12px');
    expect(layer?.style.getPropertyValue('--tfs1')).toBe('22px');
    expect(layer?.style.getPropertyValue('--rs0')).toBe('0px');
    expect(layer?.style.getPropertyValue('--rs1')).toBe('64px');
    expect(focus.classList.contains('is-fly-pending')).toBe(true);

    act(() => {
      vi.advanceTimersByTime(320);
    });
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.focus-fly')).toBeNull();
    expect(focus.classList.contains('is-fly-pending')).toBe(false);
  });

  it('out：旧 #dg-focus → 目标行，rest=true 加 is-rest，终点加 is-fly-target', () => {
    mockMatchMedia(false);
    const { row, focus } = flightFixture();
    const onDone = vi.fn();
    const { result } = renderHook(() => useFocusFlight());
    const started = startFlight(result, { mode: 'out', sourceEl: focus, destinationEl: row, snapshot: flightSnapshot(), metaHTML: flightMetaHTML(), rest: true, onDone });
    expect(started).toBe(true);
    const layer = document.querySelector<HTMLElement>('.focus-fly');
    expect(layer?.getAttribute('data-focus-fly')).toBe('out');
    expect(layer?.classList.contains('is-rest')).toBe(true);
    expect(layer?.style.getPropertyValue('--tfs0')).toBe('22px');
    expect(layer?.style.getPropertyValue('--tfs1')).toBe('12px');
    expect(layer?.style.getPropertyValue('--rs0')).toBe('64px');
    expect(layer?.style.getPropertyValue('--rs1')).toBe('0px');
    expect(row.classList.contains('is-fly-target')).toBe(true);

    act(() => {
      vi.advanceTimersByTime(320);
    });
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.focus-fly')).toBeNull();
    expect(row.classList.contains('is-fly-target')).toBe(false);
  });

  it('非有限 progress：in 取 0、out 取 1', () => {
    mockMatchMedia(false);
    const { row, dgText, focus } = flightFixture();
    const { result } = renderHook(() => useFocusFlight());
    startFlight(result, { mode: 'in', sourceEl: dgText, destinationEl: focus, snapshot: { ...flightSnapshot(), progress: Number.NaN }, metaHTML: flightMetaHTML() });
    expect(document.querySelector<HTMLElement>('.focus-fly')?.style.getPropertyValue('--p')).toBe('0.0000');
    act(() => {
      vi.advanceTimersByTime(320);
    });
    startFlight(result, { mode: 'out', sourceEl: focus, destinationEl: row, snapshot: { ...flightSnapshot(), progress: Number.NaN }, metaHTML: flightMetaHTML() });
    expect(document.querySelector<HTMLElement>('.focus-fly')?.style.getPropertyValue('--p')).toBe('1.0000');
  });

  it('cancel 立即清层与 pending 类，不回调 onDone', () => {
    mockMatchMedia(false);
    const { dgText, focus } = flightFixture();
    const onDone = vi.fn();
    const { result } = renderHook(() => useFocusFlight());
    startFlight(result, { mode: 'in', sourceEl: dgText, destinationEl: focus, snapshot: flightSnapshot(), metaHTML: flightMetaHTML(), onDone });
    expect(document.querySelector('.focus-fly')).toBeTruthy();
    act(() => {
      result.current.cancel();
    });
    expect(document.querySelector('.focus-fly')).toBeNull();
    expect(focus.classList.contains('is-fly-pending')).toBe(false);
    expect(onDone).not.toHaveBeenCalled();
  });
});
