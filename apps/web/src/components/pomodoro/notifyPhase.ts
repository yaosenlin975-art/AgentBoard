/**
 * 卡6：番茄钟相位通知（Docs/design-pomodoro.md §11）。
 *
 * - 通道判定复用 components/decisions/notify.ts 的 notificationChannel / isNotificationGranted，不复制实现；
 *   tauri 通道的 notify invoke 形状与 notify.ts:90-92 一致（该文件未导出 invoke 桥，故此处直连壳注入的 IPC）。
 * - §11.1 归属：谁先推进成功谁发。usePomodoro 已保证 notice 跨窗只出一次（id=phaseKey）；
 *   本模块的 consumePomodoroNotice 再按 id 去重一层，同一窗口内重复渲染/重挂也不会重发。
 * - §11.2 双通道：focusEnded 保留系统通知，同时始终发一次应用内提示。主窗用注入的 useToast 出口；
 *   浮窗（卡5 任务浮窗）没有自己的 ToastProvider，用 toast.tsx 既有 postToastToOtherWindows 投递回主窗。
 *   Windows 可能已接收 Toast 但横幅被勿扰 / 全屏 / 前台状态抑制，应用无法可靠感知，所以应用内提示不能省。
 * - §11.3 文案时长从 settings 取，不写死；U1：休息结束不发系统通知，只发应用内提示。
 * - 卡 67a7af12：进入休息态（focusEnded，shortBreak / longBreak 都算）发声音提醒；
 *   声音由 pomodoroSound.ts 的 WebAudio 合成，跨窗只响一次（claim 按 notice id 去重）。
 *   声音不可用（无 AudioContext / 自动播放策略未解锁）时降级为应用内提示，不静默失败。
 * - §11.4 权限申请由 usePomodoro（hook）在「开始专注」手势里负责，本模块不二次求权。
 *
 * 给卡5 的复用出口：consumePomodoroNotice(view, { settings, sessionId, surface: 'otherWindow' })，
 * 幂等 + 自动选通道，任务浮窗窗口无需引入 useToast 上下文。
 */
import { isNotificationGranted, notificationChannel } from '../decisions/notify';
import { postToastToOtherWindows } from '../../lib/toast';
import type { PomodoroSettings } from '../../lib/pomodoro';
import type { PomodoroNoticeView } from './usePomodoro';
import { claimPomodoroSound, playPomodoroSoundOnce } from './pomodoroSound';

/** 通知呈现面：主窗直弹 toast；浮窗把提示投递回主窗 */
export type PomodoroNoticeSurface = 'mainWindow' | 'otherWindow';

export interface PomodoroDispatchContext {
  /** 文案里的时长数字来源（§11.3 不写死） */
  settings: PomodoroSettings;
  /** 会话 id：web 通道 tag 用（'pomodoro-' + sessionId） */
  sessionId: string;
  /** 呈现面：主窗 toast / 跨窗投递 */
  surface: PomodoroNoticeSurface;
  /** surface==='mainWindow' 时的应用内出口（useToast().success）；otherWindow 忽略 */
  toast?: (message: string) => void;
}

interface TauriInternalsLike {
  invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
}

function tauriInternals(): TauriInternalsLike | null {
  const internals = (window as unknown as { __TAURI_INTERNALS__?: TauriInternalsLike }).__TAURI_INTERNALS__;
  return internals && typeof internals.invoke === 'function' ? internals : null;
}

/** §11.3 文案：系统通知标题/正文与应用内 fallback；时长一律从 settings 取。 */
function noticeTexts(
  view: PomodoroNoticeView,
  settings: PomodoroSettings,
): { title: string; body: string; inapp: string } {
  const notice = view.notice;
  if (notice.kind === 'breakEnded') {
    // U1：休息结束不发系统通知，只发应用内提示
    return { title: '', body: '', inapp: `休息结束，随时开始第 ${notice.nextRound} 轮` };
  }
  const long = notice.nextPhase === 'longBreak';
  const minutes = long ? settings.longBreakMinutes : settings.shortBreakMinutes;
  const label = long ? '长休' : '短休';
  return {
    title: `第 ${notice.round} 轮专注完成`,
    body: `休息一下：${label} ${minutes} 分钟`,
    inapp: `第 ${notice.round} 轮专注完成，开始${label} ${minutes} 分钟`,
  };
}

/**
 * 系统通知尝试（§11.2）：成功返回 true；未授权 / 无可用通道 / 抛错返回 false。
 * 返回值不决定 inapp 是否发送——focusEnded 一律发应用内提示（卡 cccf281b）。
 */
async function trySystemNotification(title: string, body: string, sessionId: string): Promise<boolean> {
  try {
    const channel = notificationChannel();
    if (channel === 'tauri') {
      const internals = tauriInternals();
      if (internals === null || !(await isNotificationGranted())) return false;
      await internals.invoke('plugin:notification|notify', { options: { title, body } });
      return true;
    }
    if (channel === 'web' && typeof window !== 'undefined' && window.Notification.permission === 'granted') {
      const shown = new window.Notification(title, { body, tag: `pomodoro-${sessionId}` });
      // §11.2：点击只把窗口带回前台，不做深链跳转（§11.5）
      shown.onclick = () => window.focus();
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** 应用内降级出口：主窗 toast / 跨窗投递（toast.tsx 既有通道，浮窗写入后主窗 ToastProvider 接收）。 */
function notifyInApp(message: string, ctx: PomodoroDispatchContext): void {
  if (ctx.surface === 'otherWindow') {
    postToastToOtherWindows(message);
    return;
  }
  // 主窗：ToastProvider 注入的出口；未注入时静默（Provider 外直挂的场景）
  ctx.toast?.(message);
}

/**
 * 分发一次相位通知（§11.2）。不抛错。
 * - focusEnded：尝试系统通知，无论成功 / 未授权 / 抛错都恰好发一次应用内提示。
 *   Windows 可能接收了 Toast 却因勿扰、全屏或前台状态不显示横幅，应用无法感知，故不能靠系统通知兜底。
 * - breakEnded：U1 只发应用内提示，不发系统通知。
 * 幂等由 consumePomodoroNotice 负责；本函数每次调用都会发（需要自行去重的调用方直接用）。
 */
export async function dispatchPomodoroNotice(view: PomodoroNoticeView, ctx: PomodoroDispatchContext): Promise<void> {
  const texts = noticeTexts(view, ctx.settings);
  if (view.notice.kind === 'breakEnded') {
    notifyInApp(texts.inapp, ctx);
    return;
  }
  await trySystemNotification(texts.title, texts.body, ctx.sessionId);
  notifyInApp(texts.inapp, ctx);
  // 声音在应用内提示之后独立发起：不阻塞提示投递（claim 需要跨窗互斥，会等待一个沉降窗口）。
  void playRestSound(view, ctx);
}

/**
 * 卡 67a7af12：进入休息态发声音。
 * - 只有 focusEnded（进入 shortBreak / longBreak）触发；breakEnded 不发声。
 * - 跨窗去重：按 notice id（= phaseKey）claim，赢家播放，落败窗口安静。
 * - 播放不可用（无 AudioContext / 自动播放未解锁 / 抛错）时不静默：
 *   追加一句应用内提示说明声音没响，用户看得见失败。
 */
async function playRestSound(view: PomodoroNoticeView, ctx: PomodoroDispatchContext): Promise<void> {
  const settings = ctx.settings;
  if (!settings.soundEnabled) return;
  if (settings.soundVolume <= 0) return;
  const won = await claimPomodoroSound(view.id);
  if (!won) return;
  const result = playPomodoroSoundOnce(settings);
  if (result === 'played') return;
  if (result === 'blocked') {
    notifyInApp('休息提醒音被浏览器拦截，请在番茄钟设置里试听一次以解锁音频', ctx);
  } else if (result === 'unsupported') {
    notifyInApp('当前环境不支持提示音（浏览器没有 WebAudio）', ctx);
  } else if (result === 'error') {
    notifyInApp('休息提醒音播放失败', ctx);
  }
}

/** 已分发过的 notice id（= phaseKey）；模块级集合，保证同一 id 在本窗口只发一次（§11.1）。 */
const dispatchedNoticeIds = new Set<string>();

/**
 * 幂等消费：同一 id 只分发一次，返回本次是否真的发出。
 * 主窗 App（PomodoroPhaseNotifier）与卡5 任务浮窗共用此出口。
 */
export function consumePomodoroNotice(view: PomodoroNoticeView | null, ctx: PomodoroDispatchContext): boolean {
  if (view === null || dispatchedNoticeIds.has(view.id)) return false;
  dispatchedNoticeIds.add(view.id);
  void dispatchPomodoroNotice(view, ctx);
  return true;
}
