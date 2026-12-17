/**
 * 卡6：应用内番茄钟浮标（Docs/design-pomodoro.md §9.5）+ 应用级相位通知消费（§11）。
 *
 * - 仅 session !== null 渲染；会话浮窗面板打开时避让（U5：navStore.floatingChatOpen，由 FloatingChat 同步）。
 * - 位置 bottom-[144px]：chat-fab 占 bottom-6（24..72px）、chat-task-fab 占 bottom-[84px]（84..132px），
 *   本浮标 144..192px，三者错开。
 * - 视觉与既有两个浮标同款：--ab-card 底 + --ab-hairline 边 + shadow-lg + hover --ab-raised；
 *   进度弧 conic-gradient（remaining / durationMs）内嵌 inset-4px，中心 32px 内圈承载 mm:ss；
 *   reduced-motion 或 awaiting 下不画弧，退化为纯色边框（§9.5）。
 * - 点击 setView('home')（U4）。
 * - PomodoroPhaseNotifier：常驻订阅 usePomodoro，引擎因此随 App 存活（切视图也会推进并发通知）；
 *   仅在 notice 出现时动作。
 */
import { useEffect, useSyncExternalStore } from 'react';
import { usePomodoro } from './usePomodoro';
import { useNavStore } from '../../state/navStore';
import { useToast } from '../../lib/toast';
import { consumePomodoroNotice } from './notifyPhase';

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

function subscribeReducedMotion(onChange: () => void): () => void {
  const query = window.matchMedia(REDUCED_MOTION_QUERY);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

/** reduced-motion 偏好（§9.5）：为真时进度弧退化为纯色边框 */
function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribeReducedMotion,
    () => window.matchMedia(REDUCED_MOTION_QUERY).matches,
  );
}

/**
 * 应用级相位通知消费：主窗出口（挂载在 ToastProvider 内，注入 useToast 的 success）。
 * 渲染恒为 null；notice 为 null 时不动作。
 */
export function PomodoroPhaseNotifier(): null {
  const { notice, session, settings } = usePomodoro();
  const { success } = useToast();
  const sessionId = session?.id ?? null;
  useEffect(() => {
    if (notice === null || sessionId === null) return;
    consumePomodoroNotice(notice, { settings, sessionId, surface: 'mainWindow', toast: success });
  }, [notice, sessionId, settings, success]);
  return null;
}

/**
 * 番茄钟倒计时浮标：无会话渲染 null；会话浮窗打开时不渲染（U5）。
 * 进度弧按剩余时长占比从 12 点方向顺时针画（conic-gradient），中心显示 mm:ss。
 */
export function PomodoroFab() {
  const { session, phaseState, status, countdown, remainingMs } = usePomodoro();
  const floatingChatOpen = useNavStore((s) => s.floatingChatOpen);
  const reducedMotion = usePrefersReducedMotion();

  if (session === null || floatingChatOpen) return null;

  const awaiting = status === 'awaiting';
  const isBreak = phaseState !== null && phaseState.phase !== 'focus';
  /** 进度：focus 用 remaining/duration；休息相位反向推进；awaiting 满环。 */
  const ratio = awaiting
    ? 1
    : session.durationMs <= 0
      ? 0
      : isBreak
        ? Math.min(1, Math.max(0, 1 - remainingMs / session.durationMs))
        : Math.min(1, Math.max(0, remainingMs / session.durationMs));
  const percent = Math.round(ratio * 1000) / 10;
  const arcColor = isBreak ? 'var(--ab-rest)' : 'var(--color-accent)';

  return (
    <button
      type="button"
      data-testid="pomodoro-fab"
      aria-label={awaiting ? '番茄钟待开始，点击回到首页' : `番茄钟 ${countdown}，点击回到首页`}
      title={awaiting ? '番茄钟待开始' : `番茄钟 ${countdown}`}
      // U4：点击回首页；getState 直取，不为一次性动作订阅 store
      onClick={() => useNavStore.getState().setView('home')}
      className="fixed bottom-[144px] right-6 z-40 flex size-12 items-center justify-center rounded-full border border-hairline bg-surface-card text-ink shadow-lg hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
    >
      {!reducedMotion && (
        <span
          aria-hidden="true"
          data-testid="pomodoro-fab-ring"
          className="absolute inset-1 rounded-full"
          style={{
            background: `conic-gradient(from -90deg, ${arcColor} ${percent}%, transparent ${percent}%)`,
          }}
        />
      )}
      <span
        className={`absolute inset-2 flex items-center justify-center rounded-full ${
          reducedMotion ? 'border border-accent' : 'bg-surface-card'
        }`}
      >
        <span
          data-testid="pomodoro-fab-countdown"
          className={awaiting ? 'text-[9px] tabular-nums' : 'text-[10px] tabular-nums'}
        >
          {awaiting ? '待开始' : countdown}
        </span>
      </span>
    </button>
  );
}
