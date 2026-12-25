/**
 * 番茄钟（POMODORO）：数据模型、状态机纯函数与存储解析，无副作用。
 * 依据 Docs/design-pomodoro.md（已批准 2026-12-16）§5.1 / §5.2 / §5.4 / §6 / §7 / §8。
 * - 存储 key agentboard.home.pomodoro.v1；写操作的串行化（Web Locks 完整读改写）留给 hook。
 * - 计时用绝对时间戳 phaseEndsAt，now 一律注入；纯函数不读系统时钟（默认参数除外）。
 * - 损坏容错刻意与 dailyGoal 不同（§7.5）：整库坏才回 EMPTY_STORE；version 正确时字段级修复，
 *   会话坏了不连带清空用户已经挣来的番茄计数。
 */
import { localDateStr } from './dailyGoal';

export type PomodoroPhase = 'focus' | 'shortBreak' | 'longBreak';
export type PomodoroStatus = 'running' | 'paused' | 'awaiting';

/* ---------------- 声音（卡 67a7af12） ---------------- */

/** 内置音色 id：合成音，无二进制资源，跨端一致。 */
export const POMODORO_SOUND_IDS = ['chime', 'bell', 'blip', 'drop', 'wave'] as const;
export type PomodoroSoundId = (typeof POMODORO_SOUND_IDS)[number];
export const DEFAULT_SOUND_ID: PomodoroSoundId = 'chime';

/** 音色参数：wave 决定波形，freq 起始频率，freq2 终止频率（下滑音用），dur 秒，gain 峰值增益。 */
export interface PomodoroSoundSpec {
  id: PomodoroSoundId;
  label: string;
  wave: 'sine' | 'triangle' | 'square';
  freq: number;
  freq2?: number;
  dur: number;
  gain: number;
}

export const POMODORO_SOUNDS: readonly PomodoroSoundSpec[] = Object.freeze([
  { id: 'chime', label: '叮咚', wave: 'sine', freq: 880, freq2: 1320, dur: 0.7, gain: 0.5 },
  { id: 'bell', label: '钟声', wave: 'triangle', freq: 660, dur: 1.2, gain: 0.45 },
  { id: 'blip', label: '短哔', wave: 'square', freq: 740, dur: 0.18, gain: 0.22 },
  { id: 'drop', label: '水滴', wave: 'sine', freq: 1200, freq2: 420, dur: 0.45, gain: 0.4 },
  { id: 'wave', label: '柔波', wave: 'sine', freq: 520, freq2: 780, dur: 0.9, gain: 0.35 },
]);

export function isPomodoroSoundId(value: unknown): value is PomodoroSoundId {
  return typeof value === 'string' && (POMODORO_SOUND_IDS as readonly string[]).includes(value);
}

export function pomodoroSoundSpec(id: unknown): PomodoroSoundSpec {
  return POMODORO_SOUNDS.find((sound) => sound.id === id) ?? POMODORO_SOUNDS[0]!;
}

export interface PomodoroSettings {
  focusMinutes: number;
  shortBreakMinutes: number;
  longBreakMinutes: number;
  roundsPerLongBreak: number;
  /** 卡 67a7af12：进入休息态是否发声音提醒 */
  soundEnabled: boolean;
  /** 音色 id（见 POMODORO_SOUND_IDS） */
  soundId: string;
  /** 音量 0-100 */
  soundVolume: number;
}

export interface PomodoroSession {
  id: string;
  goalId: string;
  /** 开始时的文本快照：目标被改名或删除后胶囊仍能显示（I10） */
  goalText: string;
  round: number;
  phase: PomodoroPhase;
  status: PomodoroStatus;
  /** 当前相位时长快照：settings 改动不影响进行中的相位（I9） */
  durationMs: number;
  phaseStartedAt: number;
  /** awaiting 时为 null */
  phaseEndsAt: number | null;
  /** paused 时为冻结剩余；running 时仅作 UI 参考；awaiting 时为 0 */
  remainingMs: number;
  startedAt: number;
  /** 已发过通知的相位键，见 phaseKey */
  notifiedFor: string | null;
}

export interface PomodoroStore {
  version: 1;
  settings: PomodoroSettings;
  session: PomodoroSession | null;
  /** focusCounts[goalId][YYYY-MM-DD] = 该条目当天完成的番茄数 */
  focusCounts: Record<string, Record<string, number>>;
  lastCompletedAt: number | null;
}

/** startFocus 的目标入参：done 由调用方从今日可见列表里取，绑定边界在纯函数里守（§4.2）。 */
export interface PomodoroGoalRef {
  id: string;
  text: string;
  done: boolean | null;
}

export type PomodoroNotice =
  | { kind: 'focusEnded'; nextPhase: 'shortBreak' | 'longBreak'; round: number }
  | { kind: 'breakEnded'; nextRound: number };

export interface PomodoroAdvance {
  store: PomodoroStore;
  /** null 表示本次调用没有推进任何东西（此时 store 与入参引用相等） */
  notice: PomodoroNotice | null;
}

export const POMODORO_STORAGE_KEY = 'agentboard.home.pomodoro.v1';
export const POMODORO_VERSION = 1;

export const DEFAULT_SETTINGS: PomodoroSettings = Object.freeze<PomodoroSettings>({
  focusMinutes: 25,
  shortBreakMinutes: 5,
  longBreakMinutes: 15,
  roundsPerLongBreak: 4,
  soundEnabled: true,
  soundId: DEFAULT_SOUND_ID,
  soundVolume: 60,
});

// 共享单例：冻结防止调用方误改这份「空库」，它会被 readPomodoro 与解析失败分支多次返回。
export const EMPTY_STORE: PomodoroStore = Object.freeze<PomodoroStore>({
  version: 1,
  settings: DEFAULT_SETTINGS,
  session: null,
  focusCounts: {},
  lastCompletedAt: null,
});

/** 计数保留天数：更早的日期键在读写时裁掉（§6.5、P23） */
export const FOCUS_COUNT_RETENTION_DAYS = 60;

export const PILL_MIN_WIDTH = 132;
export const PILL_MAX_WIDTH = 240;

const MINUTE_MS = 60_000;
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

/* ---------------- 设置夹紧 ---------------- */

// 非正数与非有限数视为非法回默认；正数取整后夹紧到区间（P21：0/-5/NaN→25，9999→120，1→2，10→8）。
function clampSetting(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return fallback;
  const rounded = Math.round(value);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

/** 逐字段夹紧（§7.5）：非法字段单独回默认，不影响其余字段。 */
export function normalizeSettings(raw: unknown): PomodoroSettings {
  const source = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  return {
    focusMinutes: clampSetting(source.focusMinutes, DEFAULT_SETTINGS.focusMinutes, 1, 120),
    shortBreakMinutes: clampSetting(source.shortBreakMinutes, DEFAULT_SETTINGS.shortBreakMinutes, 1, 60),
    longBreakMinutes: clampSetting(source.longBreakMinutes, DEFAULT_SETTINGS.longBreakMinutes, 1, 120),
    roundsPerLongBreak: clampSetting(source.roundsPerLongBreak, DEFAULT_SETTINGS.roundsPerLongBreak, 2, 8),
    soundEnabled: typeof source.soundEnabled === 'boolean' ? source.soundEnabled : DEFAULT_SETTINGS.soundEnabled,
    soundId: isPomodoroSoundId(source.soundId) ? source.soundId : DEFAULT_SETTINGS.soundId,
    soundVolume: clampVolume(source.soundVolume),
  };
}

/** 音量 0-100：0 是合法值（静音），与其它字段的「非正数回默认」口径不同，单独处理。 */
function clampVolume(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_SETTINGS.soundVolume;
  return Math.min(100, Math.max(0, Math.round(value)));
}

/** T8：只换 settings；session 原样保留，所以 durationMs / phaseEndsAt 不被改动（I9）。 */
export function updateSettings(store: PomodoroStore, patch: Partial<PomodoroSettings>): PomodoroStore {
  return { ...store, settings: normalizeSettings({ ...store.settings, ...patch }) };
}

/* ---------------- 番茄计数 ---------------- */

/** 某目标某天完成的番茄数；无记录为 0。 */
export function focusCountFor(counts: PomodoroStore['focusCounts'], goalId: string, date: string): number {
  const value = counts[goalId]?.[date];
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * 60 天裁剪 + 计数清洗（§6.5、§7.5）：只保留非空 goalId、形如 YYYY-MM-DD 的日期键与正整数计数。
 * 读（parse）与写（writePomodoro）都跑，保证存储里的历史键不会无限堆积（I8 允许的唯一降低途径）。
 */
export function pruneFocusCounts(counts: PomodoroStore['focusCounts'], now: number): PomodoroStore['focusCounts'] {
  const cutoffDate = new Date(now);
  cutoffDate.setDate(cutoffDate.getDate() - FOCUS_COUNT_RETENTION_DAYS);
  const cutoff = localDateStr(cutoffDate);
  const result: PomodoroStore['focusCounts'] = {};
  for (const [goalId, byDate] of Object.entries(counts)) {
    if (goalId === '' || typeof byDate !== 'object' || byDate === null) continue;
    const kept: Record<string, number> = {};
    for (const [date, count] of Object.entries(byDate)) {
      if (!DATE_KEY_RE.test(date) || date < cutoff) continue;
      if (typeof count !== 'number' || !Number.isInteger(count) || count <= 0) continue;
      kept[date] = count;
    }
    if (Object.keys(kept).length > 0) result[goalId] = kept;
  }
  return result;
}

function withFocusCount(
  counts: PomodoroStore['focusCounts'],
  goalId: string,
  date: string,
): PomodoroStore['focusCounts'] {
  const byDate = counts[goalId] ?? {};
  return { ...counts, [goalId]: { ...byDate, [date]: focusCountFor(counts, goalId, date) + 1 } };
}

/* ---------------- 通知相位键 ---------------- */

/** 通知去重键：会话 id + 相位 + 相位开始时刻，任一变化即新相位（§6.4）。 */
export function phaseKey(session: PomodoroSession): string {
  return `${session.id}:${session.phase}:${session.phaseStartedAt}`;
}

/** 当前相位是否已发过通知（I12）；notifiedFor 指向已结束的旧相位时返回 false。 */
export function isPhaseNotified(session: PomodoroSession): boolean {
  return session.notifiedFor !== null && session.notifiedFor === phaseKey(session);
}

/* ---------------- 状态转移 ---------------- */

/** T1：开新会话。会话中、目标已完成或目标不在今天可见列表（goal=null）时返回原 store。 */
export function startFocus(store: PomodoroStore, goal: PomodoroGoalRef | null | undefined, now: number): PomodoroStore {
  if (store.session !== null) return store;
  if (!goal || goal.done === true) return store;
  const durationMs = store.settings.focusMinutes * MINUTE_MS;
  const session: PomodoroSession = {
    id: crypto.randomUUID(),
    goalId: goal.id,
    goalText: goal.text,
    round: 1,
    phase: 'focus',
    status: 'running',
    durationMs,
    phaseStartedAt: now,
    phaseEndsAt: now + durationMs,
    remainingMs: durationMs,
    startedAt: now,
    notifiedFor: null,
  };
  return { ...store, session };
}

/** T2：暂停。只在 running 时生效；remainingMs 夹到 [0, durationMs] 守 I3。 */
export function pause(store: PomodoroStore, now: number): PomodoroStore {
  const session = store.session;
  if (session === null || session.status !== 'running' || session.phaseEndsAt === null) return store;
  const remainingMs = Math.min(session.durationMs, Math.max(0, session.phaseEndsAt - now));
  return { ...store, session: { ...session, status: 'paused', phaseEndsAt: null, remainingMs } };
}

/** T3：继续。从冻结的 remainingMs 重新起算，暂停时长不计入剩余。 */
export function resume(store: PomodoroStore, now: number): PomodoroStore {
  const session = store.session;
  if (session === null || session.status !== 'paused') return store;
  return {
    ...store,
    session: { ...session, status: 'running', phaseStartedAt: now, phaseEndsAt: now + session.remainingMs },
  };
}

/** T4：停止。不写 focusCounts：停止会话不涨番茄数（I7）。 */
export function stop(store: PomodoroStore): PomodoroStore {
  if (store.session === null) return store;
  return { ...store, session: null };
}

/** T7：休息相位（running/paused/awaiting）手动开始下一轮专注；长休之后轮次归 1，短休之后 +1。 */
export function startNextFocus(store: PomodoroStore, now: number): PomodoroStore {
  const session = store.session;
  if (session === null || session.phase === 'focus') return store;
  if (session.status !== 'running' && session.status !== 'paused' && session.status !== 'awaiting') return store;
  const round = session.phase === 'longBreak' ? 1 : Math.min(session.round + 1, store.settings.roundsPerLongBreak);
  const durationMs = store.settings.focusMinutes * MINUTE_MS;
  return {
    ...store,
    session: {
      ...session,
      phase: 'focus',
      status: 'running',
      round,
      durationMs,
      phaseStartedAt: now,
      phaseEndsAt: now + durationMs,
      remainingMs: durationMs,
      notifiedFor: null,
    },
  };
}

/**
 * T5 / T6：到期推进，单次最多推进一格（I6）。
 * 没有推进时返回原 store 引用 + notice=null，调用方据此判定 no-op 不写盘（§6.4）。
 */
export function advancePhase(store: PomodoroStore, now: number): PomodoroAdvance {
  const session = store.session;
  // paused 且 now 已过 phaseEndsAt 属脏数据，同样不推进（I3 守卫）。
  if (session === null || session.status !== 'running' || session.phaseEndsAt === null || now < session.phaseEndsAt) {
    return { store, notice: null };
  }
  const endedKey = phaseKey(session);
  const settings = store.settings;
  if (session.phase === 'focus') {
    // 会话中把每 N 轮调小时 round 可能越界，夹到上限以守住 I5。
    const round = Math.min(session.round, settings.roundsPerLongBreak);
    const nextPhase: 'shortBreak' | 'longBreak' = round >= settings.roundsPerLongBreak ? 'longBreak' : 'shortBreak';
    const breakMs = (nextPhase === 'longBreak' ? settings.longBreakMinutes : settings.shortBreakMinutes) * MINUTE_MS;
    const counts = pruneFocusCounts(
      withFocusCount(store.focusCounts, session.goalId, localDateStr(new Date(now))),
      now,
    );
    return {
      store: {
        ...store,
        session: {
          ...session,
          phase: nextPhase,
          status: 'running',
          round,
          durationMs: breakMs,
          phaseStartedAt: now,
          phaseEndsAt: now + breakMs,
          remainingMs: breakMs,
          notifiedFor: endedKey,
        },
        focusCounts: counts,
        lastCompletedAt: now,
      },
      notice: { kind: 'focusEnded', nextPhase, round },
    };
  }
  const nextRound = session.phase === 'longBreak' ? 1 : Math.min(session.round + 1, settings.roundsPerLongBreak);
  return {
    store: {
      ...store,
      session: {
        ...session,
        status: 'awaiting',
        phaseStartedAt: now,
        phaseEndsAt: null,
        remainingMs: 0,
        notifiedFor: endedKey,
      },
    },
    notice: { kind: 'breakEnded', nextRound },
  };
}

/* ---------------- 存储解析 ---------------- */

function asCountsRecord(value: unknown): PomodoroStore['focusCounts'] {
  const result: PomodoroStore['focusCounts'] = {};
  if (typeof value !== 'object' || value === null) return result;
  for (const [goalId, byDate] of Object.entries(value as Record<string, unknown>)) {
    if (typeof byDate !== 'object' || byDate === null) continue;
    const kept: Record<string, number> = {};
    for (const [date, count] of Object.entries(byDate as Record<string, unknown>)) {
      if (typeof count === 'number') kept[date] = count;
    }
    if (Object.keys(kept).length > 0) result[goalId] = kept;
  }
  return result;
}

// 任一必填字段非法即整体丢弃会话：宁可不显示倒计时，也不显示错误的倒计时（§7.5）。
// 除字段类型外还要自洽（I2/I3/I4），否则倒计时会算出一个不存在的时间。
function sanitizeSession(value: unknown, settings: PomodoroSettings): PomodoroSession | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  const { id, goalId, goalText, phase, status, round, durationMs, phaseStartedAt, startedAt, remainingMs } = raw;
  if (typeof id !== 'string' || id === '' || typeof goalId !== 'string' || goalId === '') return null;
  if (typeof goalText !== 'string') return null;
  if (phase !== 'focus' && phase !== 'shortBreak' && phase !== 'longBreak') return null;
  if (status !== 'running' && status !== 'paused' && status !== 'awaiting') return null;
  if (typeof round !== 'number' || !Number.isInteger(round) || round < 1 || round > settings.roundsPerLongBreak)
    return null;
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs <= 0) return null;
  if (typeof phaseStartedAt !== 'number' || !Number.isFinite(phaseStartedAt)) return null;
  if (typeof startedAt !== 'number' || !Number.isFinite(startedAt)) return null;
  if (typeof remainingMs !== 'number' || !Number.isFinite(remainingMs) || remainingMs < 0 || remainingMs > durationMs)
    return null;
  const rawEndsAt = raw.phaseEndsAt;
  const phaseEndsAt = typeof rawEndsAt === 'number' && Number.isFinite(rawEndsAt) ? rawEndsAt : null;
  if (status === 'running' && (phaseEndsAt === null || phaseEndsAt <= phaseStartedAt)) return null;
  if (status === 'paused' && rawEndsAt !== null) return null;
  if (status === 'awaiting' && (phase === 'focus' || rawEndsAt !== null || remainingMs !== 0)) return null;
  const notifiedFor = typeof raw.notifiedFor === 'string' ? raw.notifiedFor : null;
  return {
    id,
    goalId,
    goalText,
    round,
    phase,
    status,
    durationMs,
    phaseStartedAt,
    phaseEndsAt,
    remainingMs,
    startedAt,
    notifiedFor,
  };
}

/**
 * 两级容错解析（§7.5）：
 * 1. 整库级：null / JSON 坏 / version 不符 → EMPTY_STORE（与 parseDailyGoalStore 同口径）。
 * 2. 字段级：settings 逐字段夹紧；坏 session 置 null 但保留 settings 与 focusCounts；计数清洗 + 60 天裁剪。
 */
export function parsePomodoroStore(raw: string | null, now: number = Date.now()): PomodoroStore {
  if (raw === null) return EMPTY_STORE;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return EMPTY_STORE;
  }
  if (typeof parsed !== 'object' || parsed === null) return EMPTY_STORE;
  const value = parsed as Record<string, unknown>;
  if (value.version !== POMODORO_VERSION) return EMPTY_STORE;
  const settings = normalizeSettings(value.settings);
  const lastCompletedAt =
    typeof value.lastCompletedAt === 'number' && Number.isFinite(value.lastCompletedAt) ? value.lastCompletedAt : null;
  return {
    version: 1,
    settings,
    session: sanitizeSession(value.session, settings),
    focusCounts: pruneFocusCounts(asCountsRecord(value.focusCounts), now),
    lastCompletedAt,
  };
}

/** localStorage 不可用（隐私模式）时返回 null，调用方据此降级为内存态（§7.4）。 */
export function browserStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** 读取；storage=null 或抛错 → EMPTY_STORE，不抛异常。 */
export function readPomodoro(storage: Storage | null = browserStorage(), now: number = Date.now()): PomodoroStore {
  try {
    return parsePomodoroStore(storage?.getItem(POMODORO_STORAGE_KEY) ?? null, now);
  } catch {
    return EMPTY_STORE;
  }
}

/** 写入；storage=null 或抛错 → false，不抛出。写前裁剪计数，存储里不堆积过期日期键。 */
export function writePomodoro(storage: Storage | null, store: PomodoroStore, now: number = Date.now()): boolean {
  try {
    if (storage === null) return false;
    storage.setItem(
      POMODORO_STORAGE_KEY,
      JSON.stringify({
        version: POMODORO_VERSION,
        settings: normalizeSettings(store.settings),
        session: store.session,
        focusCounts: pruneFocusCounts(store.focusCounts, now),
        lastCompletedAt: store.lastCompletedAt,
      }),
    );
    return true;
  } catch {
    return false;
  }
}

/* ---------------- 展示派生 ---------------- */

/** 倒计时文案 mm:ss；向上取整（剩 0.4s 仍显示 00:01），负数与非有限数回 00:00。 */
export function formatCountdown(remainingMs: number): string {
  const safe = Number.isFinite(remainingMs) ? Math.max(0, remainingMs) : 0;
  const totalSeconds = Math.ceil(safe / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes >= 10 ? minutes : `0${minutes}`}:${seconds >= 10 ? seconds : `0${seconds}`}`;
}

/**
 * 胶囊宽度（§5.4）：自然宽由隐藏尺子实测后传入，这里只做取整 + 1px 余量与 [132, 240] 夹紧。
 * 宽度计算不在这里猜字符宽度：中英混排、字重与缩放都影响实际排版，估算必然与渲染不一致。
 */
export function pillWidthFor(naturalWidth: number): number {
  if (!Number.isFinite(naturalWidth) || naturalWidth <= 0) return PILL_MIN_WIDTH;
  const width = Math.ceil(naturalWidth) + 1;
  if (width < PILL_MIN_WIDTH) return PILL_MIN_WIDTH;
  if (width > PILL_MAX_WIDTH) return PILL_MAX_WIDTH;
  return width;
}

/* ---------------- 卡 7cb50879：展示 / 飞行辅助 ---------------- */

export type PomodoroRingSource = 'home' | 'panel';
export type PomodoroPillFaceMode = 'countdown' | 'awaiting';
export type PomodoroTimerAction = 'toggle' | 'next' | 'continue';
export type PomodoroTimerIconMode = 'pause' | 'play';
export interface PomodoroPhaseState {
  phase: PomodoroPhase;
  status: PomodoroStatus;
  round: number;
}

/** 休息相位判断（短休 / 长休）；纯函数，供展示与进度派生共用。 */
export function isBreakPhase(session: PomodoroSession): boolean {
  return session.phase === 'shortBreak' || session.phase === 'longBreak';
}

function formatElapsed(ms: number): string {
  const safe = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  // 与 formatCountdown 同口径向上取整：休息刚开始即显示 00:01（原型 fmt）。
  const totalSeconds = Math.ceil(safe / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes >= 10 ? minutes : `0${minutes}`}:${seconds >= 10 ? seconds : `0${seconds}`}`;
}

/** 专注区 meta（原型 app.js focusMetaHTML 334-361）：轮次 + 休息说明 + paused 标签。 */
export function focusMetaHTML(session: PomodoroSession, settings: PomodoroSettings): string {
  const total = settings.roundsPerLongBreak;
  const R = Math.max(1, Math.min(session.round, total));
  let rounds: string;
  if (session.status === 'awaiting') {
    rounds = `休息结束 · 第 ${nextRoundNumber(session)} 轮待开始`;
  } else if (session.phase === 'focus') {
    rounds = `第 ${R} 轮 / 共 ${total} 轮`;
  } else if (session.phase === 'longBreak') {
    rounds = `第 ${R} 轮完成 · 长休`;
  } else {
    rounds = `第 ${R} 轮完成 · 短休`;
  }
  let rest: string;
  if (session.status === 'awaiting') {
    rest = '随时继续';
  } else if (session.phase === 'focus') {
    rest = session.round >= total ? '完成后结束' : `完成后短休 ${settings.shortBreakMinutes} 分钟`;
  } else if (session.phase === 'longBreak') {
    rest = `长休 ${settings.longBreakMinutes} 分钟`;
  } else {
    rest = `短休 ${settings.shortBreakMinutes} 分钟`;
  }
  const paused = session.status === 'paused' ? '<span class="pc-paused-tag">已暂停</span>' : '';
  return `<span class="dg-rounds">${rounds}</span><span class="dg-rest">${rest}</span>${paused}`;
}

/** 飞行快照（原型 app.js focusSnapshot 481-495）：目标文本 / 时间 / continue 面 / 进度。 */
export interface PomodoroFlightSnapshot {
  goal: string;
  time: string;
  faceHTML: string;
  progress: number;
}

export function focusSnapshotFromEl(el: HTMLElement | null | undefined): PomodoroFlightSnapshot {
  const goal = el?.querySelector<HTMLElement>('.pc-goal')?.textContent?.trim() ?? '';
  const time = el?.querySelector<HTMLElement>('.pc-ring-time')?.textContent?.trim() ?? '';
  const faceHTML = el?.querySelector<HTMLElement>('.pc-ring-continue')?.outerHTML ?? '';
  const raw = el?.querySelector<HTMLElement>('.pc-ring-arc')?.style.getPropertyValue('--p').trim() ?? '';
  const progress = Number(raw);
  return { goal, time, faceHTML, progress: Number.isFinite(progress) ? progress : 0 };
}

/**
 * 圆环 / 胶囊统一时钟文案（原型 app.js clockText 88-104）：
 * - 休息相位显示已过时间（durationMs - remainingMs，向上取整）；
 * - 其他相位显示剩余时间（formatCountdown 向上取整）；
 * - awaiting 按相位走，休息相位显示完整时长；pillRightText 才固定「休息结束」。
 */
export function clockText(session: PomodoroSession | null | undefined): string {
  if (session === null || session === undefined) return formatCountdown(0);
  if (isBreakPhase(session)) {
    return formatElapsed(Math.max(0, session.durationMs - session.remainingMs));
  }
  return formatCountdown(session.remainingMs);
}

/** 胶囊右侧文案：awaiting 固定“休息结束”，其余走 clockText。 */
export function pillRightText(session: PomodoroSession | null | undefined): string {
  if (session === null || session === undefined) return formatCountdown(0);
  return session.status === 'awaiting' ? '休息结束' : clockText(session);
}

/** 胶囊状态徽标：待开始 / 暂停 / 第 N 轮 / 长休 / 短休。 */
export function badgeText(session: PomodoroSession | null | undefined): string {
  if (session === null || session === undefined) return '待开始';
  if (session.status === 'awaiting') return '待开始';
  if (session.status === 'paused') return '暂停';
  if (session.phase === 'focus') return `第${session.round}轮`;
  return session.phase === 'longBreak' ? '长休' : '短休';
}

/** 下一轮编号：长休后归 1，其余 +1。 */
export function nextRoundNumber(session: PomodoroSession): number {
  return session.phase === 'longBreak' ? 1 : session.round + 1;
}

/** 胶囊计时器可访问名称：文案必须与单击实际动作一致。 */
export function pillTimerLabel(session: PomodoroSession | null | undefined): string {
  if (session === null || session === undefined) return '单击开始专注，长按 1 秒停止';
  if (session.status === 'awaiting') return '休息结束，单击开始下一轮，长按 1 秒停止';
  if (session.status === 'paused') return '单击继续，长按 1 秒停止';
  if (session.phase === 'focus') return '单击暂停，长按 1 秒停止';
  return '单击开始下一轮专注，长按 1 秒停止';
}

/** 胶囊计时器单击动作。 */
export function pillTimerAction(session: PomodoroSession | null | undefined): PomodoroTimerAction {
  if (session === null || session === undefined) return 'continue';
  if (session.status === 'awaiting') return 'next';
  if (session.phase !== 'focus') return 'next';
  return session.status === 'paused' ? 'continue' : 'toggle';
}

/** 胶囊计时器正面模式：awaiting 显示“休息结束”，不挂 data-dyn。 */
export function pillTimerFaceMode(session: PomodoroSession | null | undefined): PomodoroPillFaceMode {
  if (session === null || session === undefined) return 'countdown';
  return session.status === 'awaiting' ? 'awaiting' : 'countdown';
}

/** 胶囊计时器动作图标：暂停中或休息相位用 PLAY，进行中专注用 PAUSE。 */
export function pillTimerIconMode(session: PomodoroSession | null | undefined): PomodoroTimerIconMode {
  if (session === null || session === undefined) return 'play';
  return session.status === 'paused' || session.phase !== 'focus' ? 'play' : 'pause';
}

/** 圆环可访问名称：暂停中的专注显示“继续专注”，其余按相位动作。 */
export function ringLabel(session: PomodoroSession): string {
  if (session.phase === 'focus' && session.status === 'paused') return '继续专注';
  if (session.status === 'awaiting') return '开始下一轮专注';
  if (session.phase === 'focus') return '暂停专注';
  return '开始下一轮专注';
}

/** 剩余比例：暂停时 remainingMs 不动，所以弧也冻结。 */
export function progressOf(session: PomodoroSession): number {
  const duration = session.durationMs;
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  const progress = Math.max(0, Math.min(1, session.remainingMs / duration));
  return isBreakPhase(session) ? 1 - progress : progress;
}

/** 圆环进度：focus awaiting 满环，其余走 progressOf。 */
export function ringProgress(session: PomodoroSession): number {
  if (session.phase === 'focus' && session.status === 'awaiting') return 1;
  return progressOf(session);
}

/** 从 dataset.source 读圆环来源，缺省 home。 */
export function ringSource(dataset: DOMStringMap | undefined): PomodoroRingSource {
  return dataset?.source === 'panel' ? 'panel' : 'home';
}

/** 读取元素上的 hold-seconds；有限正数才有效，否则 1s。 */
export function holdDurationFor(el: HTMLElement | null | undefined): number {
  const raw = Number(el?.dataset?.holdSeconds);
  return Number.isFinite(raw) && raw > 0 ? raw : 1;
}
