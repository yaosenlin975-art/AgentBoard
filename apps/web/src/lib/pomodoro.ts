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

export interface PomodoroSettings {
  focusMinutes: number;
  shortBreakMinutes: number;
  longBreakMinutes: number;
  roundsPerLongBreak: number;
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
  };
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

function withFocusCount(counts: PomodoroStore['focusCounts'], goalId: string, date: string): PomodoroStore['focusCounts'] {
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

/** T7：awaiting 后手动开始下一轮专注；长休之后轮次归 1，短休之后 +1。 */
export function startNextFocus(store: PomodoroStore, now: number): PomodoroStore {
  const session = store.session;
  if (session === null || session.status !== 'awaiting') return store;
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
    const counts = pruneFocusCounts(withFocusCount(store.focusCounts, session.goalId, localDateStr(new Date(now))), now);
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
  if (typeof round !== 'number' || !Number.isInteger(round) || round < 1 || round > settings.roundsPerLongBreak) return null;
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs <= 0) return null;
  if (typeof phaseStartedAt !== 'number' || !Number.isFinite(phaseStartedAt)) return null;
  if (typeof startedAt !== 'number' || !Number.isFinite(startedAt)) return null;
  if (typeof remainingMs !== 'number' || !Number.isFinite(remainingMs) || remainingMs < 0 || remainingMs > durationMs) return null;
  const rawEndsAt = raw.phaseEndsAt;
  const phaseEndsAt = typeof rawEndsAt === 'number' && Number.isFinite(rawEndsAt) ? rawEndsAt : null;
  if (status === 'running' && (phaseEndsAt === null || phaseEndsAt <= phaseStartedAt)) return null;
  if (status === 'paused' && rawEndsAt !== null) return null;
  if (status === 'awaiting' && (phase === 'focus' || rawEndsAt !== null || remainingMs !== 0)) return null;
  const notifiedFor = typeof raw.notifiedFor === 'string' ? raw.notifiedFor : null;
  return { id, goalId, goalText, round, phase, status, durationMs, phaseStartedAt, phaseEndsAt, remainingMs, startedAt, notifiedFor };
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
