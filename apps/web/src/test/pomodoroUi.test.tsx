/**
 * 卡4：首页番茄钟卡片与今日目标行 UI 测试。
 * 真实渲染 PomodoroPanel（经 usePomodoro）与 DailyGoalList，覆盖四态、手势、设置与齿轮几何。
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
import { PomodoroPanel } from '../components/pomodoro/PomodoroPanel';
import { usePomodoro } from '../components/pomodoro/usePomodoro';
import { DailyGoalList } from '../components/dailyGoal/DailyGoalList';
import { HomeDailyGoalSection } from '../components/home/HomeDailyGoalSection';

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

function PanelHarness({ goals, today }: { goals: DailyGoalEntry[]; today: string }) {
  const pomodoro = usePomodoro();
  return <PomodoroPanel pomodoro={pomodoro} goals={goals} today={today} />;
}

function renderPanel(goals: DailyGoalEntry[], today: string = TODAY) {
  return render(<PanelHarness goals={goals} today={today} />);
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function readStored(): PomodoroStore {
  return JSON.parse(window.localStorage.getItem(POMODORO_STORAGE_KEY) || '{}') as PomodoroStore;
}

const REAL_RAF = window.requestAnimationFrame;
const REAL_CANCEL_RAF = window.cancelAnimationFrame;

/** jsdom 的 rAF 不受 fake timers 控制：用 16ms setTimeout 模拟，让每帧 --hold 写入可被 advanceTimersByTime 驱动。 */
function installRafStub(): void {
  let seq = 0;
  const timers = new Map<number, number>();
  window.requestAnimationFrame = (callback: FrameRequestCallback): number => {
    seq += 1;
    const id = seq;
    const timer = window.setTimeout(() => {
      timers.delete(id);
      callback(Date.now());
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

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-15T10:00:00'));
  window.localStorage.clear();
  installRafStub();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.requestAnimationFrame = REAL_RAF;
  window.cancelAnimationFrame = REAL_CANCEL_RAF;
  vi.restoreAllMocks();
});

describe('番茄钟未开始卡片', () => {
  it('标题、下拉筛选、开始按钮禁用与今日总数', async () => {
    seedPomodoro({ focusCounts: { g1: { [TODAY]: 2 } } });
    renderPanel([entry('g1'), entry('g2'), entry('g3', { done: true })]);

    expect(screen.getByTestId('pomodoro-card-idle')).toBeTruthy();
    expect(screen.getByText('番茄钟')).toBeTruthy();

    const select = screen.getByTestId('pomodoro-goal-select') as HTMLSelectElement;
    const labels = Array.from(select.querySelectorAll('option')).map((option) => option.textContent);
    expect(labels).toEqual(['未选择目标', '目标 g1', '目标 g2']);

    const start = screen.getByTestId('pomodoro-start') as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    expect(screen.getByTestId('pomodoro-today-total').textContent).toContain('2');

    const gear = screen.getByTestId('pomodoro-settings-open');
    expect(gear.getAttribute('data-gear-offset')).toBe('11,13');
    expect(gear.style.width).toBe('26px');
    expect(gear.style.height).toBe('26px');
    expect(screen.getByTestId('pomodoro-card-idle').style.padding).toBe('10px 12px');

    fireEvent.change(select, { target: { value: 'g1' } });
    expect(start.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(start);
    });
    expect(screen.getByTestId('pomodoro-card-active')).toBeTruthy();
    expect(screen.getByText('目标 g1')).toBeTruthy();
  });
});

describe('番茄钟进行中卡片', () => {
  it('倒计时跳秒与圆环/齿轮几何', () => {
    seedPomodoro({ session: session() });
    renderPanel([entry('g1')]);

    const ring = screen.getByTestId('pomodoro-toggle');
    expect(screen.getByTestId('pomodoro-countdown').textContent).toBe('25:00');
    expect(ring.style.width).toBe('64px');
    expect(ring.style.height).toBe('64px');
    expect(ring.parentElement?.style.alignItems).toBe('flex-start');

    const gear = screen.getByTestId('pomodoro-settings-open');
    expect(gear.style.width).toBe('28px');
    expect(gear.style.height).toBe('28px');
    expect(gear.getAttribute('data-gear-offset')).toBe('11,13');
    expect(screen.getByTestId('pomodoro-card-active').style.padding).toBe('10px 12px');

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByTestId('pomodoro-countdown').textContent).toBe('24:59');
  });

  it('点按圆环 <250ms 切换暂停/继续', async () => {
    seedPomodoro({ session: session() });
    renderPanel([entry('g1')]);
    const ring = screen.getByTestId('pomodoro-toggle');

    await act(async () => {
      fireEvent.pointerDown(ring);
      fireEvent.pointerUp(ring);
    });
    expect(screen.getByTestId('pomodoro-round').textContent).toContain('已暂停');
    expect(screen.getByTestId('pomodoro-card-active').className).toContain('border-accent');

    await act(async () => {
      fireEvent.pointerDown(ring);
      fireEvent.pointerUp(ring);
    });
    expect(screen.getByTestId('pomodoro-round').textContent).not.toContain('已暂停');
    expect(screen.getByTestId('pomodoro-card-active').className).not.toContain('border-accent');
  });

  it('悬停/聚焦显隐 class 结构', () => {
    seedPomodoro({ session: session() });
    renderPanel([entry('g1')]);
    const ring = screen.getByTestId('pomodoro-toggle');
    expect(ring.className).toContain('group');
    expect(ring.className).toContain('focus-visible:outline-2');
    const countdown = screen.getByTestId('pomodoro-countdown');
    expect(countdown.className).toContain('group-hover:opacity-0');
    expect(countdown.className).toContain('group-focus-visible:opacity-0');
    expect(screen.getByTestId('pomodoro-stop')).toBeTruthy();
  });
});

describe('番茄钟长按手势', () => {
  it('180ms 出现 holding，3000ms 直接停止且不弹确认、计数不变', async () => {
    seedPomodoro({ session: session(), focusCounts: { g1: { [TODAY]: 2 } } });
    const confirmSpy = vi.spyOn(window, 'confirm');
    renderPanel([entry('g1')]);
    const ring = screen.getByTestId('pomodoro-toggle');

    fireEvent.pointerDown(ring);
    act(() => {
      vi.advanceTimersByTime(180);
    });
    expect(ring.getAttribute('data-holding')).toBe('true');

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    await flush();
    expect(screen.getByTestId('pomodoro-card-idle')).toBeTruthy();
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('pomodoro-today-total').textContent).toContain('2');
  });

  it('按住 500ms 松开不暂停不停止', () => {
    seedPomodoro({ session: session() });
    renderPanel([entry('g1')]);
    const ring = screen.getByTestId('pomodoro-toggle');

    fireEvent.pointerDown(ring);
    act(() => {
      vi.advanceTimersByTime(500);
    });
    fireEvent.pointerUp(ring);

    expect(screen.getByTestId('pomodoro-card-active')).toBeTruthy();
    expect(screen.getByTestId('pomodoro-round').textContent).not.toContain('已暂停');
    expect(ring.getAttribute('data-holding')).toBe('false');
  });

  it('Esc 取消长按', () => {
    seedPomodoro({ session: session() });
    renderPanel([entry('g1')]);
    const ring = screen.getByTestId('pomodoro-toggle');

    fireEvent.pointerDown(ring);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(ring.getAttribute('data-holding')).toBe('true');
    fireEvent.keyDown(ring, { key: 'Escape' });
    expect(ring.getAttribute('data-holding')).toBe('false');
    fireEvent.pointerUp(ring);
    expect(screen.getByTestId('pomodoro-round').textContent).not.toContain('已暂停');
  });

  it('键盘 Space 切换暂停/继续', async () => {
    seedPomodoro({ session: session() });
    renderPanel([entry('g1')]);
    const ring = screen.getByTestId('pomodoro-toggle');

    await act(async () => {
      fireEvent.keyDown(ring, { key: ' ' });
      fireEvent.keyUp(ring, { key: ' ' });
    });
    expect(screen.getByTestId('pomodoro-round').textContent).toContain('已暂停');

    await act(async () => {
      fireEvent.keyDown(ring, { key: ' ' });
      fireEvent.keyUp(ring, { key: ' ' });
    });
    expect(screen.getByTestId('pomodoro-round').textContent).not.toContain('已暂停');
  });

  it('合成 click（detail 0）只切换一次', async () => {
    seedPomodoro({ session: session() });
    renderPanel([entry('g1')]);
    const ring = screen.getByTestId('pomodoro-toggle');

    await act(async () => {
      fireEvent.click(ring, { detail: 0 });
    });
    expect(screen.getByTestId('pomodoro-round').textContent).toContain('已暂停');
    await act(async () => {
      fireEvent.click(ring, { detail: 0 });
    });
    expect(screen.getByTestId('pomodoro-round').textContent).not.toContain('已暂停');
  });

  it('静止隐藏停止层；180ms 显示累计环并写入初始 --hold，1500ms 持续增长', () => {
    seedPomodoro({ session: session() });
    renderPanel([entry('g1')]);
    const ring = screen.getByTestId('pomodoro-toggle');
    const arc = screen.getByTestId('pomodoro-progress');
    const stop = screen.getByTestId('pomodoro-stop');

    expect(stop.style.opacity).toBe('0');
    expect(arc.style.opacity).toBe('1');
    expect(arc.style.background).toContain('var(--p)');
    expect(stop.style.background).toContain('var(--hold');
    expect(ring.style.getPropertyValue('--hold')).toBe('');

    fireEvent.pointerDown(ring);
    act(() => {
      vi.advanceTimersByTime(180);
    });
    expect(ring.getAttribute('data-holding')).toBe('true');
    expect(stop.style.opacity).toBe('1');
    const initial = Number.parseFloat(ring.style.getPropertyValue('--hold'));
    expect(initial).toBeGreaterThan(0);
    expect(initial).toBeLessThan(1);
    expect(initial).toBeCloseTo(0.06, 2);

    act(() => {
      vi.advanceTimersByTime(1320);
    });
    const mid = Number.parseFloat(ring.style.getPropertyValue('--hold'));
    expect(mid).toBeGreaterThan(initial);
    expect(mid).toBeGreaterThan(0.4);
    expect(mid).toBeLessThan(1);
    expect(stop.style.background).toContain('var(--hold');
  });

  it('按住 500ms 松开只取消：--hold 清除、holding 回 false、会话不变', async () => {
    seedPomodoro({ session: session() });
    renderPanel([entry('g1')]);
    const ring = screen.getByTestId('pomodoro-toggle');
    const stop = screen.getByTestId('pomodoro-stop');

    fireEvent.pointerDown(ring);
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(ring.getAttribute('data-holding')).toBe('true');
    expect(Number.parseFloat(ring.style.getPropertyValue('--hold'))).toBeGreaterThan(0);

    await act(async () => {
      fireEvent.pointerUp(ring);
    });
    expect(ring.getAttribute('data-holding')).toBe('false');
    expect(stop.style.opacity).toBe('0');
    expect(ring.style.getPropertyValue('--hold')).toBe('');
    expect(screen.getByTestId('pomodoro-card-active')).toBeTruthy();
    expect(screen.getByTestId('pomodoro-round').textContent).not.toContain('已暂停');

    act(() => {
      vi.advanceTimersByTime(4000);
    });
    await flush();
    expect(screen.getByTestId('pomodoro-card-active')).toBeTruthy();
    expect(ring.style.getPropertyValue('--hold')).toBe('');
  });

  it('Esc 取消清除 --hold 并停止累计，不切换会话', async () => {
    seedPomodoro({ session: session() });
    renderPanel([entry('g1')]);
    const ring = screen.getByTestId('pomodoro-toggle');
    const stop = screen.getByTestId('pomodoro-stop');

    fireEvent.pointerDown(ring);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(Number.parseFloat(ring.style.getPropertyValue('--hold'))).toBeGreaterThan(0);

    await act(async () => {
      fireEvent.keyDown(ring, { key: 'Escape' });
      fireEvent.pointerUp(ring);
    });
    expect(ring.getAttribute('data-holding')).toBe('false');
    expect(stop.style.opacity).toBe('0');
    expect(ring.style.getPropertyValue('--hold')).toBe('');

    act(() => {
      vi.advanceTimersByTime(5000);
    });
    await flush();
    expect(ring.style.getPropertyValue('--hold')).toBe('');
    expect(screen.getByTestId('pomodoro-card-active')).toBeTruthy();
    expect(screen.getByTestId('pomodoro-round').textContent).not.toContain('已暂停');
  });

  it('满 3000ms 先清理 --hold 再停止一次', async () => {
    seedPomodoro({ session: session() });
    renderPanel([entry('g1')]);
    const ring = screen.getByTestId('pomodoro-toggle');
    const stop = screen.getByTestId('pomodoro-stop');

    fireEvent.pointerDown(ring);
    act(() => {
      vi.advanceTimersByTime(2999);
    });
    expect(screen.getByTestId('pomodoro-card-active')).toBeTruthy();
    expect(Number.parseFloat(ring.style.getPropertyValue('--hold'))).toBeGreaterThan(0.9);
    expect(stop.style.opacity).toBe('1');

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(ring.style.getPropertyValue('--hold')).toBe('');
    await flush();
    expect(screen.getByTestId('pomodoro-card-idle')).toBeTruthy();
    expect(readStored().session).toBeNull();

    fireEvent.pointerUp(ring);
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    await flush();
    expect(screen.getByTestId('pomodoro-card-idle')).toBeTruthy();
    expect(readStored().session).toBeNull();
  });

  it('真实指针短按后，辅助技术 detail=0 click 仍能切换一次', async () => {
    seedPomodoro({ session: session() });
    renderPanel([entry('g1')]);
    const ring = screen.getByTestId('pomodoro-toggle');

    await act(async () => {
      fireEvent.pointerDown(ring);
      fireEvent.pointerUp(ring);
    });
    expect(screen.getByTestId('pomodoro-round').textContent).toContain('已暂停');

    await act(async () => {
      fireEvent.click(ring, { detail: 1 });
    });
    expect(screen.getByTestId('pomodoro-round').textContent).toContain('已暂停');

    await act(async () => {
      fireEvent.click(ring, { detail: 0 });
    });
    expect(screen.getByTestId('pomodoro-round').textContent).not.toContain('已暂停');
  });

  it('键盘 keyup 后的合成 detail=0 click 只切换一次，Enter 同样生效', async () => {
    seedPomodoro({ session: session() });
    renderPanel([entry('g1')]);
    const ring = screen.getByTestId('pomodoro-toggle');

    await act(async () => {
      fireEvent.keyDown(ring, { key: ' ' });
      fireEvent.keyUp(ring, { key: ' ' });
    });
    expect(screen.getByTestId('pomodoro-round').textContent).toContain('已暂停');

    await act(async () => {
      fireEvent.click(ring, { detail: 0 });
    });
    expect(screen.getByTestId('pomodoro-round').textContent).toContain('已暂停');

    await act(async () => {
      fireEvent.click(ring, { detail: 0 });
    });
    expect(screen.getByTestId('pomodoro-round').textContent).not.toContain('已暂停');

    await act(async () => {
      fireEvent.keyDown(ring, { key: 'Enter' });
      fireEvent.keyUp(ring, { key: 'Enter' });
    });
    expect(screen.getByTestId('pomodoro-round').textContent).toContain('已暂停');
  });
});

describe('番茄钟 awaiting 与设置', () => {
  it('awaiting 休息结束文案与开始/停止按钮', async () => {
    seedPomodoro({
      session: session({ phase: 'shortBreak', status: 'awaiting', phaseEndsAt: null, remainingMs: 0 }),
    });
    renderPanel([entry('g1')]);

    expect(screen.getByTestId('pomodoro-card-awaiting')).toBeTruthy();
    expect(screen.getByText('休息结束')).toBeTruthy();
    expect(screen.getByTestId('pomodoro-next-focus')).toBeTruthy();
    expect(screen.getByTestId('pomodoro-stop-awaiting')).toBeTruthy();
    expect(screen.getByTestId('pomodoro-settings-open').style.width).toBe('28px');

    await act(async () => {
      fireEvent.click(screen.getByTestId('pomodoro-next-focus'));
    });
    expect(screen.getByTestId('pomodoro-card-active')).toBeTruthy();
  });

  it('设置四输入更新 settings 但不影响进行中会话', async () => {
    seedPomodoro({ session: session() });
    renderPanel([entry('g1')]);

    await act(async () => {
      fireEvent.click(screen.getByTestId('pomodoro-settings-open'));
    });
    expect(screen.getByTestId('pomodoro-setting-focus')).toBeTruthy();
    expect(screen.getByTestId('pomodoro-setting-short')).toBeTruthy();
    expect(screen.getByTestId('pomodoro-setting-long')).toBeTruthy();
    expect(screen.getByTestId('pomodoro-setting-rounds')).toBeTruthy();

    const focusInput = screen.getByTestId('pomodoro-setting-focus') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(focusInput, { target: { value: '30' } });
    });
    expect(readStored().settings.focusMinutes).toBe(30);
    // 进行中会话的 durationMs 快照不变，倒计时仍是 25 分钟。
    expect(readStored().session?.durationMs).toBe(25 * 60 * 1000);
    expect(screen.getByTestId('pomodoro-countdown').textContent).toBe('25:00');

    await act(async () => {
      fireEvent.click(screen.getByTestId('pomodoro-settings-reset'));
    });
    expect(readStored().settings.focusMinutes).toBe(DEFAULT_SETTINGS.focusMinutes);
  });
});

describe('今日目标行番茄列', () => {
  const counts = { g1: { [TODAY]: 3 }, g3: { [TODAY]: 1 } };

  function renderList(overrides: Record<string, unknown> = {}) {
    return render(
      <DailyGoalList
        entries={[entry('g1'), entry('g2', { done: true, doneDate: TODAY }), entry('g3')]}
        viewDate={TODAY}
        onAdd={() => {}}
        onToggle={() => {}}
        onEditText={() => {}}
        onRemove={() => {}}
        pomodoroCounts={counts}
        today={TODAY}
        onStartPomodoro={() => {}}
        {...overrides}
      />,
    );
  }

  it('每行计数与专注按钮禁用规则', () => {
    const onStart = vi.fn();
    renderList({ onStartPomodoro: onStart, hasActivePomodoro: false, activePomodoroGoalId: null });

    expect(screen.getByTestId('daily-goal-pomodoro-g1').textContent).toContain('3');
    expect(screen.getByTestId('daily-goal-pomodoro-g2').textContent).toContain('0');
    expect(screen.getByTestId('daily-goal-pomodoro-g3').textContent).toContain('1');

    const g1 = screen.getByTestId('daily-goal-focus-g1') as HTMLButtonElement;
    const g2 = screen.getByTestId('daily-goal-focus-g2') as HTMLButtonElement;
    const g3 = screen.getByTestId('daily-goal-focus-g3') as HTMLButtonElement;
    expect(g1.disabled).toBe(false);
    expect(g2.disabled).toBe(true);
    expect(g3.disabled).toBe(false);
    fireEvent.click(g1);
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it('活跃会话：当前目标显示进行中，其他目标禁用', () => {
    renderList({ hasActivePomodoro: true, activePomodoroGoalId: 'g1' });
    const g1 = screen.getByTestId('daily-goal-focus-g1') as HTMLButtonElement;
    const g3 = screen.getByTestId('daily-goal-focus-g3') as HTMLButtonElement;
    expect(g1.textContent).toBe('进行中');
    expect(g1.disabled).toBe(true);
    expect(g3.disabled).toBe(true);
  });

  it('首页图标操作：计数在番茄按钮之前，点击专注对应目标且按钮可访问', () => {
    const onStart = vi.fn();
    renderList({ onStartPomodoro: onStart, homeActionIcons: true, hasActivePomodoro: false });

    const row = screen.getByTestId('daily-goal-item-g1');
    const children = Array.from(row.children);
    const count = screen.getByTestId('daily-goal-pomodoro-g1');
    const focus = screen.getByTestId('daily-goal-focus-g1');
    const remove = screen.getByTestId('daily-goal-remove-g1');
    expect(children.indexOf(count)).toBeLessThan(children.indexOf(focus));
    expect(focus).toHaveAttribute('aria-label', '开始专注目标：目标 g1');
    expect(focus).toHaveAttribute('title', '开始专注：目标 g1');
    expect(focus.textContent).toBe('');
    expect(remove).toHaveAttribute('aria-label', '删除目标：目标 g1');
    expect(remove.textContent).toBe('');

    fireEvent.click(focus);
    expect(onStart).toHaveBeenCalledWith(expect.objectContaining({ id: 'g1' }));
  });

  it('图标操作选项不影响共享浮窗/回看默认文字按钮', () => {
    renderList({ onStartPomodoro: () => {} });
    expect(screen.getByTestId('daily-goal-focus-g1')).toHaveTextContent('专注');
    expect(screen.getByTestId('daily-goal-remove-g1')).toHaveTextContent('删除');
  });

  it('旧调用不传番茄 props 时不渲染番茄列与按钮', () => {
    render(
      <DailyGoalList
        entries={[entry('g1')]}
        viewDate={TODAY}
        onAdd={() => {}}
        onToggle={() => {}}
        onEditText={() => {}}
        onRemove={() => {}}
      />,
    );
    expect(screen.queryByTestId('daily-goal-pomodoro-g1')).toBeNull();
    expect(screen.queryByTestId('daily-goal-focus-g1')).toBeNull();
  });
});

describe('首页接入', () => {
  it('HomeDailyGoalSection 显示总数和设置，并删除首页番茄钟面板', async () => {
    seedDailyGoals([entry('g1'), entry('g2')]);
    seedPomodoro({ focusCounts: { g1: { [TODAY]: 2 } } });
    render(<HomeDailyGoalSection />);

    const heading = screen.getByTestId('home-daily-goal');
    const headerChildren = Array.from(heading.querySelector('div')!.children);
    const count = screen.getByTestId('home-daily-goal-count');
    const total = screen.getByTestId('home-daily-goal-pomodoro-total');
    const viewAll = screen.getByTestId('home-daily-goal-view-all');
    const settings = screen.getByTestId('pomodoro-settings-open');
    expect(headerChildren.indexOf(count)).toBeLessThan(headerChildren.indexOf(total));
    expect(headerChildren.indexOf(viewAll)).toBeLessThan(headerChildren.indexOf(settings));
    expect(total).toHaveTextContent('今日 2 个番茄');
    expect(screen.queryByTestId('pomodoro-panel')).toBeNull();
    expect(screen.queryByTestId('pomodoro-card-idle')).toBeNull();
    expect(screen.getByTestId('daily-goal-item-g1')).toBeTruthy();
    expect(screen.getByTestId('daily-goal-pomodoro-g1').textContent).toContain('2');
    expect(screen.getByTestId('daily-goal-focus-g1')).toHaveAttribute('title', '开始专注：目标 g1');
    expect(screen.getByTestId('home-daily-goal-view-all')).toBeTruthy();
    expect(screen.getByTestId('home-daily-goal-count').textContent).toBe('2');
  });

  it('首页番茄按钮启动所对应的目标', async () => {
    seedDailyGoals([entry('g1'), entry('g2')]);
    render(<HomeDailyGoalSection />);

    await act(async () => {
      fireEvent.click(screen.getByTestId('daily-goal-focus-g2'));
    });
    expect(readStored().session).toMatchObject({ goalId: 'g2', goalText: '目标 g2' });
  });

  it('设置按钮仍可打开设置面板', () => {
    render(<HomeDailyGoalSection />);
    fireEvent.click(screen.getByTestId('pomodoro-settings-open'));
    expect(screen.getByTestId('pomodoro-settings-popover')).toBeTruthy();
  });
});

describe('RW-3 圆环主键守卫', () => {
  it('右键/中键按下与松开不切换、不启动长按', () => {
    seedPomodoro({ session: session() });
    renderPanel([]);
    const ring = screen.getByTestId('pomodoro-toggle');

    fireEvent.pointerDown(ring, { button: 2, pointerId: 1 });
    act(() => { vi.advanceTimersByTime(200); });
    expect(ring.getAttribute('data-holding')).toBe('false');
    fireEvent.pointerUp(ring, { button: 2, pointerId: 1 });
    expect(readStored().session?.status).toBe('running');

    fireEvent.pointerDown(ring, { button: 1, pointerId: 2 });
    fireEvent.pointerUp(ring, { button: 1, pointerId: 2 });
    expect(readStored().session?.status).toBe('running');
  });

  it('主键仍切换暂停/继续', async () => {
    seedPomodoro({ session: session() });
    renderPanel([]);
    const ring = screen.getByTestId('pomodoro-toggle');

    fireEvent.pointerDown(ring, { button: 0, pointerId: 1 });
    fireEvent.pointerUp(ring, { button: 0, pointerId: 1 });
    await flush();
    expect(readStored().session?.status).toBe('paused');

    fireEvent.pointerDown(ring, { button: 0, pointerId: 1 });
    fireEvent.pointerUp(ring, { button: 0, pointerId: 1 });
    await flush();
    expect(readStored().session?.status).toBe('running');
  });
});
