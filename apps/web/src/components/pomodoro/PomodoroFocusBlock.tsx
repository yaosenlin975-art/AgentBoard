/**
 * 卡 7cb50879：共享番茄钟专注区。
 * 首页与任务浮窗复用同一套四相位、圆环进度与 1 秒按住停止；不渲染设置齿轮。
 * DOM / testid 口径见 Docs/prototypes/pomodoro-2026-12-16/app.js focusBlockHTML（376-399）。
 */
import { useRef, type CSSProperties, type MouseEvent as ReactMouseEvent, type RefObject } from 'react';
import {
  clockText,
  ringLabel,
  ringProgress,
  type PomodoroRingSource,
  type PomodoroSession,
} from '../../lib/pomodoro';
import { useHoldGesture } from './useHoldGesture';
import './pomodoroFocus.css';

export interface PomodoroFocusBlockProps {
  session: PomodoroSession;
  /** hook 已按 now 派生的剩余时间；休息相位用于计算已过时间。 */
  remainingMs: number;
  /** 首页 home / 浮窗 panel，决定 id / data-* / testid，保证同屏 id 唯一。 */
  scope?: PomodoroRingSource;
  /** 圆环单击：暂停 / 继续 / 开始下一轮。 */
  onToggle: () => void;
  /** 圆环长按 1 秒：停止（是否二次确认由调用方决定）。 */
  onStop: () => void;
  className?: string;
}

function PlayIcon({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
      <path d="M8 5.5v13l11-6.5-11-6.5Z" />
    </svg>
  );
}

function PauseIcon({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
      <rect x="6" y="5" width="4" height="14" rx="1" />
      <rect x="14" y="5" width="4" height="14" rx="1" />
    </svg>
  );
}

function StopIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
      <rect x="6" y="6" width="12" height="12" rx="1.5" />
    </svg>
  );
}

export function PomodoroFocusBlock({
  session,
  remainingMs,
  scope = 'home',
  onToggle,
  onStop,
  className,
}: PomodoroFocusBlockProps) {
  const displaySession: PomodoroSession = { ...session, remainingMs };
  const isPanel = scope === 'panel';
  const blockId = isPanel ? 'pomodoro-focus-block-panel' : 'pomodoro-focus-block';
  const ringId = isPanel ? 'pomo-ring-panel' : 'pomo-ring';
  const toggleId = isPanel ? 'pomodoro-toggle-panel' : 'pomodoro-toggle';
  const stopId = isPanel ? 'pomodoro-stop-panel' : 'pomodoro-stop';
  const continueId = isPanel ? 'pomodoro-continue-panel' : 'pomodoro-continue';
  const label = ringLabel(session);
  const runningFocus = session.phase === 'focus' && session.status === 'running';

  const suppressClickRef = useRef(false);
  const { handlers, nodeRef } = useHoldGesture({
    holdMs: 1,
    onDone: onStop,
    onShortPress: onToggle,
    onEvent: (event) => {
      if (event.type === 'begin' && event.source === 'pointer') suppressClickRef.current = false;
      // 键盘短按在 keyup 已动作；环境补发的 detail=0 合成 click 只吞一次。
      if (event.type === 'end' && !event.completed && event.source === 'key') suppressClickRef.current = true;
    },
  });

  const handleClick = (event: ReactMouseEvent<HTMLButtonElement>): void => {
    // 真实指针 click（detail>0）已由 pointerup 的短按规则处理；这里只接管辅助技术的 detail=0。
    if (event.detail !== 0) return;
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    onToggle();
  };

  return (
    <div
      className={`pc-live${className === undefined ? '' : ` ${className}`}`}
      id={isPanel ? 'dg-focus-panel' : 'dg-focus'}
      data-testid={blockId}
      data-phase={session.phase}
      data-status={session.status}
      data-round={session.round}
      data-goal-id={session.goalId}
      data-goal-text={session.goalText}
      data-source={scope}
      data-hold-seconds="1"
    >
      <div className="pc-live-main">
        <div className="pc-goal" title={session.goalText}>
          {session.goalText}
        </div>
        <div className="pc-meta" data-testid="pomodoro-round">
          {session.phase === 'focus' ? `第 ${session.round} 轮专注` : session.phase === 'longBreak' ? '长休' : '短休'}
          {session.status === 'awaiting' && <span className="pc-paused-tag">休息结束</span>}
        </div>
      </div>
      <button
        type="button"
        className="pc-ring"
        id={ringId}
        data-testid={toggleId}
        data-phase={session.phase}
        data-status={session.status}
        data-source={scope}
        data-hold-seconds="1"
        aria-label={label}
        title={label}
        onClick={handleClick}
        ref={nodeRef as RefObject<HTMLButtonElement>}
        {...handlers}
      >
        <span className="pc-ring-arc" id={`${ringId}-arc`} aria-hidden="true" style={{ '--p': ringProgress(displaySession).toFixed(4) } as CSSProperties} />
        <span className="pc-ring-hold" data-testid={stopId} aria-hidden="true" />
        <span className="pc-ring-face">
          {runningFocus ? (
            <>
              <span className="pc-ring-time" data-testid="pomodoro-countdown">
                {clockText(displaySession)}
              </span>
              <span className="pc-ring-icon pc-ring-action" aria-hidden="true">
                <PauseIcon />
              </span>
            </>
          ) : (
            <span className="pc-ring-continue" data-testid={continueId}>
              <PlayIcon />
            </span>
          )}
          <span className="pc-ring-icon pc-ring-stop" aria-hidden="true">
            <StopIcon />
          </span>
        </span>
      </button>
    </div>
  );
}
