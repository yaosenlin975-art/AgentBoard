/**
 * 首页番茄钟卡片（卡4）。
 * 未开始态：目标下拉 + 开始专注 + 今日番茄总数。
 * 进行中 / 暂停态：圆环倒计时 + 轮次提示 + 齿轮；圆环长按 3 秒停止。
 * 设置 popover 作为卡片外兄弟节点挂在同一 relative 根下。
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { DEFAULT_SETTINGS, focusCountFor } from '../../lib/pomodoro';
import type { DailyGoalEntry } from '../../lib/dailyGoal';
import type { UsePomodoroResult } from './usePomodoro';
import { PomodoroSettingsPopover } from './PomodoroSettingsPopover';

/** 与原型一致的手势常量。 */
const CLICK_MAX_MS = 250;
const HOLD_VISIBLE_AFTER = 180;
const LONG_PRESS_MS = 3000;

/** 同一时刻只允许一个活动长按；新长按先取消上一个。 */
let activeCancelHold: (() => void) | null = null;

interface RingButtonProps {
  durationMs: number;
  remainingMs: number;
  countdown: string;
  isPaused: boolean;
  onToggle: () => void;
  onStop: () => void;
}

function RingButton({ durationMs, remainingMs, countdown, isPaused, onToggle, onStop }: RingButtonProps) {
  const [holding, setHolding] = useState(false);
  const tokenRef = useRef<symbol | null>(null);
  const startRef = useRef(0);
  const holdTimerRef = useRef<number | null>(null);
  const longTimerRef = useRef<number | null>(null);
  const stoppedRef = useRef(false);
  const suppressClickRef = useRef(false);

  const clearTimers = useCallback(() => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    if (longTimerRef.current !== null) {
      window.clearTimeout(longTimerRef.current);
      longTimerRef.current = null;
    }
  }, []);

  const releaseToken = useCallback(() => {
    tokenRef.current = null;
    if (activeCancelHold === cancelRef.current) activeCancelHold = null;
  }, []);

  const cancel = useCallback(() => {
    clearTimers();
    releaseToken();
    setHolding(false);
  }, [clearTimers, releaseToken]);

  const cancelRef = useRef(cancel);
  cancelRef.current = cancel;

  const finish = useCallback(() => {
    if (tokenRef.current === null) return;
    const elapsed = Date.now() - startRef.current;
    const wasStopped = stoppedRef.current;
    clearTimers();
    releaseToken();
    setHolding(false);
    if (wasStopped) return;
    if (elapsed < CLICK_MAX_MS) {
      // 真实 pointerup / keyboard keyup 已处理，屏蔽随后的合成 click 二次切换。
      suppressClickRef.current = true;
      onToggle();
    }
  }, [clearTimers, onToggle, releaseToken]);

  const begin = useCallback(() => {
    if (tokenRef.current !== null) return;
    activeCancelHold?.();
    const token = Symbol('pomodoro-hold');
    tokenRef.current = token;
    startRef.current = Date.now();
    stoppedRef.current = false;
    setHolding(false);
    activeCancelHold = () => cancelRef.current();
    holdTimerRef.current = window.setTimeout(() => {
      if (tokenRef.current === token) setHolding(true);
    }, HOLD_VISIBLE_AFTER);
    longTimerRef.current = window.setTimeout(() => {
      if (tokenRef.current !== token) return;
      stoppedRef.current = true;
      clearTimers();
      releaseToken();
      setHolding(false);
      suppressClickRef.current = true;
      onStop();
    }, LONG_PRESS_MS);
  }, [clearTimers, onStop, releaseToken]);

  useEffect(() => () => {
    clearTimers();
    releaseToken();
  }, [clearTimers, releaseToken]);

  const progress = durationMs > 0 ? Math.max(0, Math.min(1, remainingMs / durationMs)) : 0;
  const hold = holding ? 1 : 0;
  const timeCls = holding
    ? 'opacity-0'
    : 'opacity-100 group-hover:opacity-0 group-focus-visible:opacity-0';
  const actionCls = holding
    ? 'opacity-0'
    : 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100';

  return (
    <button
      type="button"
      data-testid="pomodoro-toggle"
      data-holding={holding ? 'true' : 'false'}
      aria-label={isPaused ? '继续专注（长按 3 秒停止）' : '暂停专注（长按 3 秒停止）'}
      className="group relative shrink-0 rounded-full focus-visible:outline-2 focus-visible:outline-accent"
      style={{ width: 64, height: 64, '--p': progress } as CSSProperties}
      onPointerDown={begin}
      onPointerUp={finish}
      onPointerCancel={cancel}
      onPointerLeave={cancel}
      onKeyDown={(event) => {
        if (event.key === ' ' || event.key === 'Enter') {
          if (event.repeat) return;
          event.preventDefault();
          begin();
          return;
        }
        if (event.key === 'Escape') cancel();
      }}
      onKeyUp={(event) => {
        if (event.key !== ' ' && event.key !== 'Enter') return;
        event.preventDefault();
        finish();
      }}
      onBlur={cancel}
      onClick={(event) => {
        // 合成点击（键盘/辅助技术）detail 为 0；真实 pointer 的 click 由 pointerup 处理。
        if (event.detail !== 0) return;
        if (suppressClickRef.current) {
          suppressClickRef.current = false;
          return;
        }
        onToggle();
      }}
    >
      <span
        aria-hidden
        className="absolute inset-0 rounded-full"
        style={{
          background:
            'conic-gradient(var(--ab-accent, #2563eb) calc(var(--p) * 360deg), var(--ab-surface-raised, #e5e7eb) 0)',
        }}
      />
      <span
        aria-hidden
        data-testid="pomodoro-stop"
        className="absolute inset-0 rounded-full"
        style={{
          background: `conic-gradient(var(--ab-del, #dc2626) ${hold * 360}deg, var(--ab-surface-raised, #e5e7eb) 0)`,
        }}
      />
      <span className="absolute inset-1 flex items-center justify-center rounded-full bg-surface-card">
        <span
          data-testid="pomodoro-countdown"
          className={`tabular-nums transition-opacity ${timeCls}`}
          style={{ fontSize: 15, fontWeight: 650 }}
        >
          {countdown}
        </span>
        <span aria-hidden className={`absolute inset-0 flex items-center justify-center transition-opacity ${actionCls}`}>
          {isPaused ? '▶' : '❚❚'}
        </span>
        <span
          aria-hidden
          className={`absolute inset-0 flex items-center justify-center transition-opacity ${holding ? 'opacity-100' : 'opacity-0'}`}
        >
          ✕
        </span>
      </span>
    </button>
  );
}

export interface PomodoroPanelProps {
  pomodoro: UsePomodoroResult;
  /** 今日可见目标（entriesForDate 结果）。 */
  goals: readonly DailyGoalEntry[];
  today: string;
}

export function PomodoroPanel({ pomodoro, goals, today }: PomodoroPanelProps) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [selectedGoalId, setSelectedGoalId] = useState('');

  const session = pomodoro.session;
  const status = pomodoro.status;
  const settings = pomodoro.settings;

  const selectableGoals = goals.filter((goal) => goal.done !== true);
  const todayTotal = goals.reduce(
    (sum, goal) => sum + focusCountFor(pomodoro.focusCounts, goal.id, today),
    0,
  );

  const startSelected = (): void => {
    const goal = selectableGoals.find((item) => item.id === selectedGoalId);
    if (!goal) return;
    pomodoro.startFocus({ id: goal.id, text: goal.text, done: goal.done });
  };

  const roundHint = (): string => {
    const rounds = settings.roundsPerLongBreak;
    if (session && session.phase !== 'focus') return '休息中';
    const nextIsLong = session != null && session.round % rounds === 0;
    const minutes = nextIsLong ? settings.longBreakMinutes : settings.shortBreakMinutes;
    return nextIsLong ? `完成后长休 ${minutes} 分钟` : `完成后短休 ${minutes} 分钟`;
  };

  return (
    <div className="relative" data-testid="pomodoro-panel">
      {session === null || status === null ? (
        <div
          data-testid="pomodoro-card-idle"
          className="rounded-xl border border-hairline bg-surface-card"
          style={{ padding: '10px 12px' }}
        >
          <div className="flex items-center" style={{ height: 26 }}>
            <span className="text-sm font-semibold text-ink-2">番茄钟</span>
            <button
              type="button"
              data-testid="pomodoro-settings-open"
              data-gear-offset="11,13"
              aria-label="番茄钟设置"
              onClick={() => setSettingsOpen((open) => !open)}
              className="ml-auto flex items-center justify-center rounded text-ink-3 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
              style={{ width: 26, height: 26 }}
            >
              ⚙
            </button>
          </div>
          <div className="mt-2 flex items-center gap-2">
            <select
              data-testid="pomodoro-goal-select"
              aria-label="选择专注目标"
              value={selectedGoalId}
              onChange={(event) => setSelectedGoalId(event.target.value)}
              className="min-w-0 flex-1 rounded border border-hairline bg-surface px-2 py-1 text-xs text-ink focus-visible:outline-2 focus-visible:outline-accent"
            >
              <option value="">未选择目标</option>
              {selectableGoals.map((goal) => (
                <option key={goal.id} value={goal.id}>
                  {goal.text}
                </option>
              ))}
            </select>
            <button
              type="button"
              data-testid="pomodoro-start"
              disabled={selectedGoalId === ''}
              onClick={startSelected}
              className="shrink-0 rounded border border-hairline px-2 py-1 text-xs text-ink-2 hover:bg-surface-raised disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-accent"
            >
              开始专注
            </button>
            <span data-testid="pomodoro-today-total" className="shrink-0 text-xs text-ink-2">
              🍅 今日 {todayTotal} 个番茄
            </span>
          </div>
        </div>
      ) : status === 'awaiting' ? (
        <div
          data-testid="pomodoro-card-awaiting"
          className="rounded-xl border border-hairline bg-surface-card"
          style={{ padding: '10px 12px' }}
        >
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold text-ink-2" title={session.goalText}>
                休息结束
              </div>
              <div data-testid="pomodoro-round" className="text-ink-2" style={{ fontSize: 11.5 }}>
                第 {session.round} 轮 / 共 {settings.roundsPerLongBreak} 轮
              </div>
            </div>
            <div className="flex shrink-0 items-start gap-1">
              <button
                type="button"
                data-testid="pomodoro-next-focus"
                onClick={() => pomodoro.startNextFocus()}
                className="rounded border border-hairline px-2 py-1 text-xs text-ink-2 hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-accent"
              >
                开始第 {session.round} 轮专注
              </button>
              <button
                type="button"
                data-testid="pomodoro-stop-awaiting"
                onClick={() => pomodoro.stop()}
                className="rounded border border-hairline px-2 py-1 text-xs text-ink-2 hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-accent"
              >
                停止
              </button>
              <button
                type="button"
                data-testid="pomodoro-settings-open"
                data-gear-offset="11,13"
                aria-label="番茄钟设置"
                onClick={() => setSettingsOpen((open) => !open)}
                className="flex items-center justify-center rounded text-ink-3 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
                style={{ width: 28, height: 28 }}
              >
                ⚙
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div
          data-testid="pomodoro-card-active"
          className={`rounded-xl border bg-surface-card ${pomodoro.isPaused ? 'border-accent' : 'border-hairline'}`}
          style={{ padding: '10px 12px' }}
        >
          <div className="flex gap-3" style={{ alignItems: 'flex-start' }}>
            <div className="min-w-0 flex-1">
              <div
                className="truncate text-ink"
                title={session.goalText}
                style={{ fontSize: 22, fontWeight: 650, lineHeight: 1.3, letterSpacing: '-0.1px' }}
              >
                {session.goalText}
              </div>
              <div data-testid="pomodoro-round" className="text-ink-2" style={{ fontSize: 11.5 }}>
                第 {session.round} 轮 / 共 {settings.roundsPerLongBreak} 轮 · {roundHint()}
                {pomodoro.isPaused ? ' · 已暂停' : ''}
              </div>
            </div>
            <div className="flex shrink-0 items-start" style={{ flex: '0 0 auto', alignItems: 'flex-start', gap: 4 }}>
              <RingButton
                durationMs={session.durationMs}
                remainingMs={pomodoro.remainingMs}
                countdown={pomodoro.countdown}
                isPaused={pomodoro.isPaused}
                onToggle={() => (pomodoro.isPaused ? pomodoro.resume() : pomodoro.pause())}
                onStop={() => pomodoro.stop()}
              />
              <button
                type="button"
                data-testid="pomodoro-settings-open"
                data-gear-offset="11,13"
                aria-label="番茄钟设置"
                onClick={() => setSettingsOpen((open) => !open)}
                className="flex items-center justify-center rounded text-ink-3 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
                style={{ width: 28, height: 28 }}
              >
                ⚙
              </button>
            </div>
          </div>
        </div>
      )}

      <PomodoroSettingsPopover
        open={settingsOpen}
        settings={settings}
        onClose={() => setSettingsOpen(false)}
        onUpdate={(patch) => pomodoro.updateSettings(patch)}
        onReset={() => pomodoro.updateSettings({ ...DEFAULT_SETTINGS })}
      />
    </div>
  );
}
