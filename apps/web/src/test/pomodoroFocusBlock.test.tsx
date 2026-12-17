/**
 * 卡 7cb50879：共享专注区 PomodoroFocusBlock 与往返飞行 useFocusFlight。
 * 口径来自 Docs/prototypes/pomodoro-2026-12-16/app.js（focusBlockHTML / ring 引擎 / startFly）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { PomodoroFocusBlock, type PomodoroFocusBlockProps } from '../components/pomodoro/PomodoroFocusBlock';
import { useFocusFlight } from '../components/pomodoro/useFocusFlight';
import type { PomodoroSession } from '../lib/pomodoro';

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

function flightFixture(): { source: HTMLElement; destination: HTMLElement } {
  const source = document.createElement('div');
  source.className = 'pc-live';
  source.id = 'dg-focus-panel';
  source.dataset.source = 'panel';
  source.dataset.phase = 'focus';
  source.dataset.status = 'running';
  source.dataset.round = '1';
  source.dataset.goalId = 'g1';
  source.dataset.goalText = '写周报大纲';
  source.dataset.holdSeconds = '1';
  const goal = document.createElement('div');
  goal.className = 'pc-goal';
  goal.textContent = '写周报大纲';
  const time = document.createElement('span');
  time.className = 'pc-ring-time';
  time.textContent = '25:00';
  source.append(goal, time);
  source.getBoundingClientRect = () => rect(240, 40, 200, 64);

  const destination = document.createElement('div');
  destination.className = 'pc-live';
  destination.id = 'dg-focus';
  destination.dataset.source = 'home';
  destination.getBoundingClientRect = () => rect(8, 96, 320, 80);

  document.body.append(source, destination);
  return { source, destination };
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
        <PomodoroFocusBlock session={s} remainingMs={s.remainingMs} onToggle={vi.fn()} onStop={vi.fn()} />
        <PomodoroFocusBlock session={s} remainingMs={s.remainingMs} onToggle={vi.fn()} onStop={vi.fn()} scope="panel" />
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
    renderBlock({ session: session({ phase: 'shortBreak', status: 'awaiting', phaseEndsAt: null, remainingMs: 0 }) });
    expect(screen.getByTestId('pomodoro-continue')).toBeTruthy();
    expect(screen.getByText('休息结束')).toBeTruthy();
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

describe('useFocusFlight', () => {
  it('prefers-reduced-motion 时不创建飞行层，source 保持可见', () => {
    mockMatchMedia(true);
    const { source, destination } = flightFixture();
    const { result } = renderHook(() => useFocusFlight());
    let started = true;
    act(() => {
      started = result.current.start('in', source);
    });
    expect(started).toBe(false);
    expect(document.querySelector('.focus-fly')).toBeNull();
    expect(source.classList.contains('pomodoro-fly-pending')).toBe(false);
    expect(destination.classList.contains('pomodoro-fly-pending')).toBe(false);
  });

  it('非 reduced-motion 创建飞行层并在 320ms 后清理、恢复真实节点', () => {
    mockMatchMedia(false);
    const { source, destination } = flightFixture();
    const onDone = vi.fn();
    const { result } = renderHook(() => useFocusFlight());
    let started = false;
    act(() => {
      started = result.current.start('in', source, onDone);
    });
    expect(started).toBe(true);
    const layer = document.querySelector('.focus-fly');
    expect(layer).toBeTruthy();
    expect(layer?.getAttribute('aria-hidden')).toBe('true');
    expect(source.classList.contains('pomodoro-fly-pending')).toBe(true);
    expect(destination.classList.contains('pomodoro-fly-pending')).toBe(true);
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.focus-fly')).toBeNull();
    expect(source.classList.contains('pomodoro-fly-pending')).toBe(false);
    expect(destination.classList.contains('pomodoro-fly-pending')).toBe(false);
  });
});
