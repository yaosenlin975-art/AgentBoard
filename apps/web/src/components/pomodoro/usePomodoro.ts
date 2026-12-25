/**
 * 番茄钟共享状态 hook：把 lib/pomodoro 的纯函数接到 React。
 * 依据 Docs/design-pomodoro.md §5.1 / §5.2 / §6.4 / §7 / §10.7 / §11.4。
 * - 模块级外部 store + useSyncExternalStore：同窗多组件共享同一份状态与同一个 250ms tick，避免各自计时分叉。
 * - 写路径 commit(mutate)：Web Locks 内「完整读、纯函数变换、写回」（§6.4）；无 Web Locks 时窗口内链式串行兜底。
 * - 读路径 storage / window.focus / visibilitychange 三路重读（§7.1）；localStorage 不可用只在内存运行（§7.4）。
 * - tick 只负责重算与到期检查；渲染剩余时间由 phaseEndsAt - now 或 paused remainingMs 得出（§5.2）。
 * - 重启恢复：挂载第一次 tick 对已过期 running 会话只推进一步（§7.3 / I6），awaiting 原样等待。
 */
import { useEffect, useSyncExternalStore } from 'react';
import {
  clockText,
  EMPTY_STORE,
  POMODORO_STORAGE_KEY,
  advancePhase,
  browserStorage,
  pause as pauseStore,
  phaseKey,
  pillTimerAction,
  pillTimerFaceMode,
  pillTimerIconMode,
  pillTimerLabel,
  readPomodoro,
  resume as resumeStore,
  startFocus as startFocusStore,
  startNextFocus as startNextFocusStore,
  stop as stopStore,
  updateSettings as updateSettingsStore,
  writePomodoro,
  type PomodoroGoalRef,
  type PomodoroNotice,
  type PomodoroPhase,
  type PomodoroPhaseState,
  type PomodoroPillFaceMode,
  type PomodoroRingSource,
  type PomodoroSession,
  type PomodoroSettings,
  type PomodoroStatus,
  type PomodoroStore,
  type PomodoroTimerAction,
  type PomodoroTimerIconMode,
} from '../../lib/pomodoro';
import { isNotificationGranted, notificationChannel, requestNotificationPermission } from '../decisions/notify';
import { bindPomodoroAudioUnlock } from './pomodoroSound';

const TICK_MS = 250;

/** 暴露给通知消费方（卡6 notifyPhase）的最新相位通知：id 即 phaseKey（会话 id:相位:开始时刻），跨窗只出一次。 */
export interface PomodoroNoticeView {
  id: string;
  notice: PomodoroNotice;
}

export interface UsePomodoroResult {
  /** 原始 store，调用方要 focusCounts 之外的原始字段时用 */
  store: PomodoroStore;
  session: PomodoroSession | null;
  /** 无会话时为 null */
  phase: PomodoroPhase | null;
  /** 无会话时为 null；running / paused / awaiting 见 §6.2 */
  status: PomodoroStatus | null;
  /** 无会话时为 null */
  round: number | null;
  /** running 由 phaseEndsAt - now 得出（250ms tick 刷新）；paused 用冻结的 remainingMs；无会话为 0 */
  remainingMs: number;
  /** formatCountdown(remainingMs)，卡5 胶囊直接可用；休息相位为已过时间（mm:ss） */
  countdown: string;
  /** 展示用会话：remainingMs 已按 now 注入（休息已过时间与进度派生用）；无会话为 null */
  displaySession: PomodoroSession | null;
  /** 圆环 / 胶囊当前可执行动作 */
  timerAction: PomodoroTimerAction;
  /** 胶囊正面模式 */
  timerFaceMode: PomodoroPillFaceMode;
  /** 胶囊动作图标 */
  timerIconMode: PomodoroTimerIconMode;
  /** 胶囊可访问名称 */
  timerLabel: string;
  /** 当前可见 source（浮窗 / 首页）；浮窗挂在胶囊上时 panel 优先 */
  flightSource: PomodoroRingSource;
  /** 圆环 / 飞行快照用的相位状态；无会话为 null */
  phaseState: PomodoroPhaseState | null;
  settings: PomodoroSettings;
  focusCounts: PomodoroStore['focusCounts'];
  /** 最新一次推进产生的通知（带唯一 id）；无新推进时保持上一次的值 */
  notice: PomodoroNoticeView | null;
  /** 派生布尔，卡4/卡5 分支用 */
  isActive: boolean;
  isRunning: boolean;
  isPaused: boolean;
  /** T1：开新会话。目标已完成或已绑定会话时为 no-op（§4.2）；用户手势入口，需要时在此申请通知权限（§11.4） */
  startFocus: (goal: PomodoroGoalRef | null | undefined) => void;
  /** T2：暂停（休息相位同样可暂停） */
  pause: () => void;
  /** T3：继续 */
  resume: () => void;
  /** T4：停止，不涨番茄数 */
  stop: () => void;
  /** T7：awaiting 后开始下一轮专注 */
  startNextFocus: () => void;
  /** T8：改设置；不改进行中相位的 durationMs（I9） */
  updateSettings: (patch: Partial<PomodoroSettings>) => void;
}

interface PomodoroMutation {
  store: PomodoroStore;
  /** 推进类 mutate 附带通知；no-op 时必须缺省，避免写盘与重复通知（§6.4） */
  notice?: PomodoroNotice;
  /** notice 的唯一标识（phaseKey），模块内据此去重 */
  noticeId?: string;
}

type MutationFn = (fresh: PomodoroStore, now: number) => PomodoroMutation;

interface LockManagerLike {
  request(name: string, grantedCallback: () => void): Promise<unknown>;
}

interface TauriInternalsLike {
  invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
}

/* ---------------- 模块级共享状态 ---------------- */

const listeners = new Set<() => void>();
let current: PomodoroStore = EMPTY_STORE;
let tickNow = Date.now();
let engineStarted = false;
let intervalId: ReturnType<typeof setInterval> | null = null;
/** 写盘失败或 storage 不可用后转内存态：不再读盘，避免盘上旧状态回滚内存里的推进（§6.4 第 4 步、§7.4） */
let memoryOnly = false;
let lastNoticeId: string | null = null;
let latestNotice: PomodoroNoticeView | null = null;
/** §11.4：权限只问一次，拒绝后永不再问 */
let permissionAsked = false;
/** §10.7：只在上报值变化时调原生，避免多组件重复 invoke */
let reportedActive: boolean | null = null;
let commitChain: Promise<void> = Promise.resolve();

function notifyAll(): void {
  for (const listener of listeners) listener();
}

function navigatorLocks(): LockManagerLike | null {
  const manager = (navigator as unknown as { locks?: LockManagerLike }).locks;
  return manager && typeof manager.request === 'function' ? manager : null;
}

function tauriInternals(): TauriInternalsLike | null {
  const internals = (window as unknown as { __TAURI_INTERNALS__?: TauriInternalsLike }).__TAURI_INTERNALS__;
  return internals && typeof internals.invoke === 'function' ? internals : null;
}

/* ---------------- 读路径 ---------------- */

function reread(): void {
  if (memoryOnly) return;
  const storage = browserStorage();
  if (storage === null) return;
  const fresh = readPomodoro(storage, Date.now());
  // parse 每次生成新对象，序列化相等才维持引用，避免无关重渲染（readPomodoro 吞掉一切读错误，§7.5）
  if (JSON.stringify(fresh) !== JSON.stringify(current)) {
    current = fresh;
    notifyAll();
  }
}

function onStorageEvent(event: StorageEvent): void {
  if (event.key === null || event.key === POMODORO_STORAGE_KEY) reread();
}

function onWindowFocus(): void {
  reread();
}

function onVisibilityChange(): void {
  if (document.visibilityState === 'visible') reread();
}

/* ---------------- 写路径（§6.4 串行完整读改写） ---------------- */

function applyMutation(mutate: MutationFn): void {
  const now = Date.now();
  const storage = memoryOnly ? null : browserStorage();
  const fresh = storage === null ? current : readPomodoro(storage, now);
  const next = mutate(fresh, now);
  // 引用相等即 no-op：不写盘、不通知，两窗并发时后进者在这里退出（§6.4 第 3 步）
  if (next.store === fresh) return;
  current = next.store;
  if (next.notice !== undefined && next.noticeId !== undefined && next.noticeId !== lastNoticeId) {
    lastNoticeId = next.noticeId;
    latestNotice = { id: next.noticeId, notice: next.notice };
  }
  if (storage !== null) {
    const ok = writePomodoro(storage, next.store, now);
    if (!ok) memoryOnly = true;
  }
  notifyAll();
}

function commit(mutate: MutationFn): Promise<void> {
  const locks = navigatorLocks();
  if (locks !== null) {
    // applyMutation 不抛错（存储读写都吞错）；锁机制异常时兜底重试，mutate 纯函数幂等，重放无害
    return (async () => {
      try {
        await locks.request(POMODORO_STORAGE_KEY, () => applyMutation(mutate));
      } catch {
        applyMutation(mutate);
      }
    })();
  }
  // 无 Web Locks：窗口内用链式 Promise 串行。限制（§7.1）：不保证跨窗互斥，
  // 跨窗一致性靠 advancePhase 幂等 + 每次锁内重读盘兜底。
  const run = commitChain.then(() => {
    applyMutation(mutate);
  });
  commitChain = run.catch(() => {});
  return run;
}

/* ---------------- 到期检查（tick 唯一的写入口） ---------------- */

function checkExpired(): void {
  const session = current.session;
  if (session === null || session.status !== 'running' || session.phaseEndsAt === null) return;
  if (session.phaseEndsAt > Date.now()) return;
  void commit((fresh, now) => {
    const advanced = advancePhase(fresh, now);
    return {
      store: advanced.store,
      notice: advanced.notice ?? undefined,
      // 唯一标识取推进前会话的相位键；no-op 时 notice 为 null，不产生 id
      noticeId: advanced.notice !== null && fresh.session !== null ? phaseKey(fresh.session) : undefined,
    };
  });
}

function onTick(): void {
  tickNow = Date.now();
  checkExpired();
  notifyAll();
}

/* ---------------- 引擎生命周期（第一个订阅者启动，最后一个退订停止） ---------------- */

function ensureEngine(): void {
  if (engineStarted) return;
  engineStarted = true;
  reread();
  tickNow = Date.now();
  // 挂载第一次 tick：重启/reload 后已过期 running 会话只推进一步（§7.3 / I6）
  checkExpired();
  intervalId = setInterval(onTick, TICK_MS);
  window.addEventListener('storage', onStorageEvent);
  window.addEventListener('focus', onWindowFocus);
  document.addEventListener('visibilitychange', onVisibilityChange);
}

function teardownEngine(): void {
  if (!engineStarted) return;
  engineStarted = false;
  if (intervalId !== null) {
    clearInterval(intervalId);
    intervalId = null;
  }
  window.removeEventListener('storage', onStorageEvent);
  window.removeEventListener('focus', onWindowFocus);
  document.removeEventListener('visibilitychange', onVisibilityChange);
}

function subscribe(listener: () => void): () => void {
  ensureEngine();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) teardownEngine();
  };
}

function getStoreSnapshot(): PomodoroStore {
  return current;
}

function getTickSnapshot(): number {
  return tickNow;
}

/* ---------------- 原生活动标记（§10.7，RULE-3 web 侧调用点） ---------------- */

function reportPomodoroActive(active: boolean): void {
  if (reportedActive === active) return;
  reportedActive = active;
  const internals = tauriInternals();
  if (internals === null) return; // 浏览器无壳：静默降级
  try {
    // 主窗与浮窗共用同一个 __TAURI_INTERNALS__.invoke 桥；命令由卡3 提供，缺失/失败不抛错
    void Promise.resolve(internals.invoke('set_pomodoro_active', { active })).catch(() => {});
  } catch {
    // 同步异常同样吞掉
  }
}

/**
 * 当前可见的飞行 source：浮窗展开（面板 .pc-live 已挂载）时 panel 优先，否则首页。
 * 供 useFocusFlight 选择目的地与调用方判断当前场景；SSR / 无 DOM 时回退 home。
 */
function currentFlightSource(): PomodoroRingSource {
  if (typeof document === 'undefined') return 'home';
  return document.querySelector('.pc-live[data-source="panel"]') === null ? 'home' : 'panel';
}

/* ---------------- 动作 ---------------- */

async function ensureNotificationPermission(): Promise<void> {
  if (permissionAsked) return;
  const channel = notificationChannel();
  if (channel === 'inapp') return; // 两档通知都不可用时没有可申请的权限（§11.2）
  // 标记先于 await：请求本身抛错也不再问（§11.4 拒绝后不重复询问）
  permissionAsked = true;
  if (await isNotificationGranted()) return;
  await requestNotificationPermission();
}

async function actionStartFocus(goal: PomodoroGoalRef | null | undefined): Promise<void> {
  // 卡 67a7af12：休息提示音要在用户手势里解锁 AudioContext（§11.4 同处申请权限的口径）。
  bindPomodoroAudioUnlock();
  // 预检只用于避免无意义的权限弹窗；能否真的开会话由 commit 内的纯函数判定
  if (current.session === null && goal !== null && goal !== undefined && goal.done !== true) {
    await ensureNotificationPermission();
  }
  await commit((fresh, now) => ({ store: startFocusStore(fresh, goal, now) }));
}

function actionPause(): Promise<void> {
  return commit((fresh, now) => ({ store: pauseStore(fresh, now) }));
}

function actionResume(): Promise<void> {
  return commit((fresh, now) => ({ store: resumeStore(fresh, now) }));
}

function actionStop(): Promise<void> {
  return commit((fresh) => ({ store: stopStore(fresh) }));
}

function actionStartNextFocus(): Promise<void> {
  return commit((fresh, now) => ({ store: startNextFocusStore(fresh, now) }));
}

function actionUpdateSettings(patch: Partial<PomodoroSettings>): Promise<void> {
  return commit((fresh) => ({ store: updateSettingsStore(fresh, patch) }));
}

const startFocus = (goal: PomodoroGoalRef | null | undefined): void => {
  void actionStartFocus(goal);
};
const pause = (): void => {
  void actionPause();
};
const resume = (): void => {
  void actionResume();
};
const stop = (): void => {
  void actionStop();
};
const startNextFocus = (): void => {
  void actionStartNextFocus();
};
const updateSettings = (patch: Partial<PomodoroSettings>): void => {
  void actionUpdateSettings(patch);
};

/* ---------------- hook ---------------- */

export function usePomodoro(): UsePomodoroResult {
  const store = useSyncExternalStore(subscribe, getStoreSnapshot);
  const now = useSyncExternalStore(subscribe, getTickSnapshot);
  const session = store.session;
  const isActive = session !== null;
  useEffect(() => {
    reportPomodoroActive(isActive);
  }, [isActive]);
  const status = session?.status ?? null;
  const remainingMs =
    session === null
      ? 0
      : session.status === 'paused' || session.phaseEndsAt === null
        ? session.remainingMs
        : Math.max(0, session.phaseEndsAt - now);
  const displaySession: PomodoroSession | null = session === null ? null : { ...session, remainingMs };
  const phaseState: PomodoroPhaseState | null =
    session === null ? null : { phase: session.phase, status: session.status, round: session.round };
  return {
    store,
    session,
    phase: session?.phase ?? null,
    status,
    round: session?.round ?? null,
    remainingMs,
    // 休息相位显示已过时间，focus 显示剩余；详见 lib/pomodoro.clockText
    countdown: clockText(displaySession),
    displaySession,
    timerAction: pillTimerAction(session),
    timerFaceMode: pillTimerFaceMode(session),
    timerIconMode: pillTimerIconMode(session),
    timerLabel: pillTimerLabel(session),
    flightSource: currentFlightSource(),
    phaseState,
    settings: store.settings,
    focusCounts: store.focusCounts,
    notice: latestNotice,
    isActive,
    isRunning: status === 'running',
    isPaused: status === 'paused',
    startFocus,
    pause,
    resume,
    stop,
    startNextFocus,
    updateSettings,
  };
}
