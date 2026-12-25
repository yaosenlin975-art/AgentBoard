/**
 * 番茄钟纯函数与存储单测：对应 Docs/design-pomodoro.md §8 的 P1-P27 与 §6.6 不变量。
 * 全部注入 now，不依赖真实等待；storage 用假对象与 jsdom localStorage 两种。
 * 时间戳一律用本地时间构造（new Date(y, m, d, h, mi)），与 localDateStr 的本地日期口径一致，不依赖机器时区。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { localDateStr } from '../lib/dailyGoal';
import {
  DEFAULT_SETTINGS,
  EMPTY_STORE,
  POMODORO_STORAGE_KEY,
  advancePhase,
  formatCountdown,
  focusCountFor,
  badgeText,
  clockText,
  focusMetaHTML,
  focusSnapshotFromEl,
  holdDurationFor,
  isBreakPhase,
  nextRoundNumber,
  pillRightText,
  pillTimerAction,
  pillTimerFaceMode,
  pillTimerIconMode,
  pillTimerLabel,
  ringLabel,
  ringProgress,
  ringSource,
  isPhaseNotified,
  normalizeSettings,
  parsePomodoroStore,
  pause,
  phaseKey,
  pillWidthFor,
  pruneFocusCounts,
  readPomodoro,
  resume,
  startFocus,
  startNextFocus,
  stop,
  updateSettings,
  writePomodoro,
  type PomodoroGoalRef,
  type PomodoroSession,
  type PomodoroStore,
} from '../lib/pomodoro';

const MIN = 60_000;
const T0 = new Date(2026, 11, 16, 9, 0, 0).getTime();
const TODAY = '2026-12-16';

function goal(partial: Partial<PomodoroGoalRef> = {}): PomodoroGoalRef {
  return { id: 'g1', text: '写周报大纲', done: false, ...partial };
}

function baseSession(partial: Partial<PomodoroSession> = {}): PomodoroSession {
  return {
    id: 'sess-1',
    goalId: 'g1',
    goalText: '写周报大纲',
    round: 1,
    phase: 'focus',
    status: 'running',
    durationMs: 25 * MIN,
    phaseStartedAt: T0,
    phaseEndsAt: T0 + 25 * MIN,
    remainingMs: 25 * MIN,
    startedAt: T0,
    notifiedFor: null,
    ...partial,
  };
}

function storeWith(session: Partial<PomodoroSession>, extra: Partial<PomodoroStore> = {}): PomodoroStore {
  return { ...EMPTY_STORE, session: baseSession(session), ...extra };
}

function dateKeyDaysAgo(now: number, days: number): string {
  const date = new Date(now);
  date.setDate(date.getDate() - days);
  return localDateStr(date);
}

/** 隐藏尺子实测自然宽的建模：原型实测 3 字中文 165px、5 字 189px，反推底盘 128 + 每字 12/7。 */
function rulerNaturalWidth(text: string): number {
  let width = 128;
  for (const ch of text) width += ch.charCodeAt(0) > 0x2e80 ? 12 : 7;
  return width;
}

beforeEach(() => {
  localStorage.clear();
});

describe('P1-P4 开新会话与绑定边界', () => {
  it('P1: startFocus 建 focus/running/round=1，phaseEndsAt = now + 25min，不动 focusCounts', () => {
    const before: PomodoroStore = { ...EMPTY_STORE, focusCounts: { g1: { '2026-12-15': 2 } } };
    const store = startFocus(before, goal(), T0);
    const session = store.session!;
    expect(session.phase).toBe('focus');
    expect(session.status).toBe('running');
    expect(session.round).toBe(1);
    expect(session.durationMs).toBe(25 * MIN);
    expect(session.phaseEndsAt).toBe(T0 + 25 * MIN);
    expect(session.remainingMs).toBe(25 * MIN);
    expect(session.phaseStartedAt).toBe(T0);
    expect(session.startedAt).toBe(T0);
    expect(session.notifiedFor).toBeNull();
    expect(session.goalId).toBe('g1');
    expect(session.goalText).toBe('写周报大纲');
    expect(session.id).not.toBe('');
    // focusCounts 既不涨也不换对象（I2、I7）
    expect(store.focusCounts).toBe(before.focusCounts);
  });

  it('P2: 对 done === true 的目标 startFocus 返回原 store 引用', () => {
    const store = startFocus(EMPTY_STORE, goal({ done: true }), T0);
    expect(store).toBe(EMPTY_STORE);
    expect(store.session).toBeNull();
  });

  it('P3: 目标不在今天可见列表（goal 为 null / undefined）时 startFocus 返回原 store 引用', () => {
    expect(startFocus(EMPTY_STORE, null, T0)).toBe(EMPTY_STORE);
    expect(startFocus(EMPTY_STORE, undefined, T0)).toBe(EMPTY_STORE);
  });

  it('P4: 已有会话时 startFocus 返回原 store 引用，不覆盖进行中会话', () => {
    const store = startFocus(EMPTY_STORE, goal(), T0);
    expect(startFocus(store, goal({ id: 'g2', text: '另一个目标' }), T0 + MIN)).toBe(store);
    expect(startFocus(store, goal(), T0 + MIN).session!.id).toBe(store.session!.id);
  });
});

describe('P5-P6 暂停与继续', () => {
  it('P5: pause 后 status=paused，remainingMs = phaseEndsAt - now，phaseEndsAt = null', () => {
    const store = pause(startFocus(EMPTY_STORE, goal(), T0), T0 + 5 * MIN);
    const session = store.session!;
    expect(session.status).toBe('paused');
    expect(session.remainingMs).toBe(20 * MIN);
    expect(session.phaseEndsAt).toBeNull();
    expect(session.durationMs).toBe(25 * MIN);
  });

  it('P6: pause 后 resume，phaseEndsAt = now2 + remainingMs，剩余时间不含暂停时长', () => {
    const paused = pause(startFocus(EMPTY_STORE, goal(), T0), T0 + 5 * MIN);
    const now2 = T0 + 60 * MIN;
    const resumed = resume(paused, now2);
    expect(resumed.session!.status).toBe('running');
    expect(resumed.session!.remainingMs).toBe(20 * MIN);
    expect(resumed.session!.phaseEndsAt).toBe(now2 + 20 * MIN);
    expect(resumed.session!.phaseStartedAt).toBe(now2);
    // 剩余时间与暂停时长无关：暂停 55 分钟后仍是 20 分钟
    expect(resumed.session!.phaseEndsAt! - now2).toBe(20 * MIN);
  });
});

describe('P7-P10 到期推进', () => {
  it('P7: 专注到期记 1 个番茄并进短休，round 不变，phaseEndsAt = now + 5min', () => {
    const started = startFocus(EMPTY_STORE, goal(), T0);
    const due = T0 + 25 * MIN;
    const { store, notice } = advancePhase(started, due);
    const session = store.session!;
    expect(store.focusCounts[`g1`]?.[TODAY]).toBe(1);
    expect(focusCountFor(store.focusCounts, 'g1', TODAY)).toBe(1);
    expect(store.lastCompletedAt).toBe(due);
    expect(session.phase).toBe('shortBreak');
    expect(session.status).toBe('running');
    expect(session.round).toBe(1);
    expect(session.durationMs).toBe(5 * MIN);
    expect(session.phaseEndsAt).toBe(due + 5 * MIN);
    expect(session.notifiedFor).toBe(`${started.session!.id}:focus:${T0}`);
    expect(notice).toEqual({ kind: 'focusEnded', nextPhase: 'shortBreak', round: 1 });
  });

  it('P8: roundsPerLongBreak=4 且 round=4 的专注到期进长休', () => {
    const started = storeWith({ round: 4 });
    const due = T0 + 25 * MIN;
    const { store, notice } = advancePhase(started, due);
    expect(store.session!.phase).toBe('longBreak');
    expect(store.session!.round).toBe(4);
    expect(store.session!.phaseEndsAt).toBe(due + 15 * MIN);
    expect(store.session!.durationMs).toBe(15 * MIN);
    expect(notice).toEqual({ kind: 'focusEnded', nextPhase: 'longBreak', round: 4 });
    expect(focusCountFor(store.focusCounts, 'g1', TODAY)).toBe(1);
  });

  it('P9: 短休到期进 awaiting，phase 仍是 shortBreak，remainingMs=0，番茄数不变', () => {
    const counts = { g1: { [TODAY]: 1 } };
    const started = storeWith(
      { phase: 'shortBreak', durationMs: 5 * MIN, phaseEndsAt: T0 + 5 * MIN, remainingMs: 5 * MIN },
      { focusCounts: counts, lastCompletedAt: T0 },
    );
    const { store, notice } = advancePhase(started, T0 + 5 * MIN);
    const session = store.session!;
    expect(session.status).toBe('awaiting');
    expect(session.phase).toBe('shortBreak');
    expect(session.remainingMs).toBe(0);
    expect(session.phaseEndsAt).toBeNull();
    expect(store.focusCounts).toBe(counts);
    expect(store.lastCompletedAt).toBe(T0);
    expect(notice).toEqual({ kind: 'breakEnded', nextRound: 2 });
  });

  it('P10: 长休到期进 awaiting，phase 仍是 longBreak，下一轮归 1', () => {
    const started = storeWith({
      phase: 'longBreak',
      round: 4,
      durationMs: 15 * MIN,
      phaseEndsAt: T0 + 15 * MIN,
      remainingMs: 15 * MIN,
    });
    const { store, notice } = advancePhase(started, T0 + 15 * MIN);
    expect(store.session!.status).toBe('awaiting');
    expect(store.session!.phase).toBe('longBreak');
    expect(store.session!.remainingMs).toBe(0);
    expect(store.session!.phaseEndsAt).toBeNull();
    expect(notice).toEqual({ kind: 'breakEnded', nextRound: 1 });
  });
});

describe('P11-P12 休息结束后开始下一轮', () => {
  it('P11: awaiting（来源短休）startNextFocus 后 round 2 → 3', () => {
    const awaiting = storeWith({ phase: 'shortBreak', round: 2, status: 'awaiting', phaseEndsAt: null, remainingMs: 0 });
    const now = T0 + 30 * MIN;
    const store = startNextFocus(awaiting, now);
    const session = store.session!;
    expect(session.round).toBe(3);
    expect(session.phase).toBe('focus');
    expect(session.status).toBe('running');
    expect(session.phaseEndsAt).toBe(now + 25 * MIN);
    expect(session.durationMs).toBe(25 * MIN);
    expect(session.notifiedFor).toBeNull();
    expect(store.focusCounts).toBe(awaiting.focusCounts);
  });

  it('P12: awaiting（来源长休）startNextFocus 后 round 归 1', () => {
    const awaiting = storeWith({ phase: 'longBreak', round: 4, status: 'awaiting', phaseEndsAt: null, remainingMs: 0 });
    const store = startNextFocus(awaiting, T0 + 60 * MIN);
    expect(store.session!.round).toBe(1);
    expect(store.session!.phase).toBe('focus');
    expect(store.session!.status).toBe('running');
  });

  it('focus / idle 时 startNextFocus 是 no-op（返回原引用）', () => {
    const runningFocus = storeWith({});
    expect(startNextFocus(runningFocus, T0 + MIN)).toBe(runningFocus);
    const pausedFocus = storeWith({ status: 'paused', phaseEndsAt: null, remainingMs: 5 * MIN });
    expect(startNextFocus(pausedFocus, T0 + MIN)).toBe(pausedFocus);
    expect(startNextFocus(EMPTY_STORE, T0)).toBe(EMPTY_STORE);
  });

  it('短休 / 长休 running 与 paused 也进入下一轮，沿用目标快照', () => {
    const now = T0 + 30 * MIN;
    const shortRunning = storeWith({
      phase: 'shortBreak',
      round: 2,
      status: 'running',
      durationMs: 5 * MIN,
      phaseEndsAt: T0 + 5 * MIN,
      remainingMs: 5 * MIN,
    });
    const next = startNextFocus(shortRunning, now);
    expect(next).not.toBe(shortRunning);
    expect(next.session).toMatchObject({
      phase: 'focus',
      status: 'running',
      round: 3,
      goalId: 'g1',
      goalText: '写周报大纲',
      durationMs: 25 * MIN,
      phaseEndsAt: now + 25 * MIN,
      notifiedFor: null,
    });
    expect(next.focusCounts).toBe(shortRunning.focusCounts);

    const longPaused = storeWith({
      phase: 'longBreak',
      round: 4,
      status: 'paused',
      durationMs: 15 * MIN,
      phaseEndsAt: null,
      remainingMs: 2 * MIN,
    });
    const nextLong = startNextFocus(longPaused, now);
    expect(nextLong.session).toMatchObject({
      phase: 'focus',
      status: 'running',
      round: 1,
      durationMs: 25 * MIN,
      phaseEndsAt: now + 25 * MIN,
    });
  });

  it('休息中开始下一轮使用当前 settings.focusMinutes', () => {
    const store = storeWith(
      { phase: 'shortBreak', status: 'awaiting', phaseEndsAt: null, remainingMs: 0 },
      { settings: { ...DEFAULT_SETTINGS, focusMinutes: 10 } },
    );
    const next = startNextFocus(store, T0);
    expect(next.session!.durationMs).toBe(10 * MIN);
    expect(next.session!.phaseEndsAt).toBe(T0 + 10 * MIN);
  });
});

describe('P13-P15 幂等与守卫', () => {
  it('P13: advancePhase 同一 now 连调两次，第二次 notice=null 且 store 引用不变', () => {
    const started = startFocus(EMPTY_STORE, goal(), T0);
    const due = T0 + 25 * MIN;
    const first = advancePhase(started, due);
    const second = advancePhase(first.store, due);
    expect(first.notice).not.toBeNull();
    expect(second.notice).toBeNull();
    expect(second.store).toBe(first.store);
    expect(focusCountFor(second.store.focusCounts, 'g1', TODAY)).toBe(1);
  });

  it('P14: 未到期（now < phaseEndsAt）advancePhase 是 no-op', () => {
    const started = startFocus(EMPTY_STORE, goal(), T0);
    const result = advancePhase(started, T0 + 25 * MIN - 1);
    expect(result.store).toBe(started);
    expect(result.notice).toBeNull();
    expect(advancePhase(EMPTY_STORE, T0).store).toBe(EMPTY_STORE);
  });

  it('P15: paused 且 now > phaseEndsAt 的脏数据不推进（I3 守卫）', () => {
    const dirty = storeWith({ status: 'paused', phaseEndsAt: T0 + 25 * MIN });
    const result = advancePhase(dirty, T0 + 120 * MIN);
    expect(result.store).toBe(dirty);
    expect(result.notice).toBeNull();
  });

  it('awaiting 不参与 advancePhase，即使用户离开一整天', () => {
    const awaiting = storeWith({ phase: 'shortBreak', status: 'awaiting', phaseEndsAt: null, remainingMs: 0 });
    const result = advancePhase(awaiting, T0 + 24 * 60 * MIN);
    expect(result.store).toBe(awaiting);
    expect(result.notice).toBeNull();
  });

  it('I6: now 跨过多个到期点也只推进一格，推进后 phaseEndsAt 必在未来', () => {
    const started = startFocus(EMPTY_STORE, goal(), T0);
    const far = T0 + 300 * MIN;
    const first = advancePhase(started, far);
    expect(first.store.session!.phase).toBe('shortBreak');
    expect(first.store.session!.phaseEndsAt).toBe(far + 5 * MIN);
    const second = advancePhase(first.store, far);
    expect(second.notice).toBeNull();
    expect(second.store).toBe(first.store);
  });
});

describe('P16-P17 停止与跨窗幂等', () => {
  it('P16: stop 清空 session，focusCounts 与 lastCompletedAt 不变', () => {
    const completed = advancePhase(startFocus(EMPTY_STORE, goal(), T0), T0 + 25 * MIN).store;
    const stopped = stop(completed);
    expect(stopped.session).toBeNull();
    expect(stopped.focusCounts).toBe(completed.focusCounts);
    expect(stopped.lastCompletedAt).toBe(completed.lastCompletedAt);
    expect(focusCountFor(stopped.focusCounts, 'g1', TODAY)).toBe(1);
    expect(stop(EMPTY_STORE)).toBe(EMPTY_STORE);
  });

  it('P16: awaiting 状态也可停止，且不涨番茄', () => {
    const awaiting = storeWith(
      { phase: 'shortBreak', status: 'awaiting', phaseEndsAt: null, remainingMs: 0 },
      { focusCounts: { g1: { [TODAY]: 1 } } },
    );
    const stopped = stop(awaiting);
    expect(stopped.session).toBeNull();
    expect(focusCountFor(stopped.focusCounts, 'g1', TODAY)).toBe(1);
  });

  it('P17: 两窗串行 commit(advancePhase)，番茄只 +1，notice 只出一次', () => {
    const started = startFocus(EMPTY_STORE, goal(), T0);
    const due = T0 + 25 * MIN;
    // 窗口 X 拿到锁先推进
    const winX = advancePhase(started, due);
    // 窗口 Y 后拿锁，重读后拿到的是 X 写完的新状态
    const winY = advancePhase(winX.store, due);
    expect(winX.notice).toEqual({ kind: 'focusEnded', nextPhase: 'shortBreak', round: 1 });
    expect(winY.notice).toBeNull();
    expect(winY.store).toBe(winX.store);
    expect(focusCountFor(winY.store.focusCounts, 'g1', TODAY)).toBe(1);
  });
});

describe('P18 序列化往返与无漂移', () => {
  it('P18: JSON 往返后同一 now 算出同一 remaining', () => {
    const started = startFocus(EMPTY_STORE, goal(), T0);
    const now = T0 + 7 * MIN;
    const parsed = parsePomodoroStore(JSON.stringify(started), now);
    expect(parsed).toEqual(started);
    expect(parsed.session!.phaseEndsAt! - now).toBe(started.session!.phaseEndsAt! - now);
    expect(parsed.session!.phaseEndsAt! - now).toBe(18 * MIN);
  });

  it('P18: 连续推进 3 次相位总和无漂移', () => {
    let store = startFocus(EMPTY_STORE, goal(), T0);
    let cursor = T0;

    cursor += 25 * MIN; // 专注到期
    store = advancePhase(store, cursor).store;
    expect(store.session!.phase).toBe('shortBreak');
    expect(store.session!.phaseEndsAt).toBe(cursor + 5 * MIN);

    cursor += 5 * MIN; // 短休到期
    store = advancePhase(store, cursor).store;
    expect(store.session!.status).toBe('awaiting');

    store = startNextFocus(store, cursor);
    expect(store.session!.round).toBe(2);
    expect(store.session!.phaseEndsAt).toBe(T0 + 55 * MIN);

    cursor += 25 * MIN; // 第二轮专注到期
    store = advancePhase(store, cursor).store;
    expect(store.session!.phaseEndsAt).toBe(T0 + 60 * MIN);
    expect(store.session!.phaseEndsAt! - T0).toBe(60 * MIN);
    expect(focusCountFor(store.focusCounts, 'g1', TODAY)).toBe(2);
  });

  it('P18: 暂停/继续往返后绝对时间戳仍与墙钟一致', () => {
    const started = startFocus(EMPTY_STORE, goal(), T0);
    const paused = parsePomodoroStore(JSON.stringify(pause(started, T0 + 10 * MIN)), T0 + 10 * MIN);
    const resumed = parsePomodoroStore(JSON.stringify(resume(paused, T0 + 40 * MIN)), T0 + 40 * MIN);
    expect(resumed.session!.phaseEndsAt).toBe(T0 + 55 * MIN);
    expect(resumed.session!.remainingMs).toBe(15 * MIN);
  });
});

describe('P19-P21 解析容错与设置夹紧', () => {
  it('P19: 损坏 JSON / version=2 / null 一律回 EMPTY_STORE', () => {
    expect(parsePomodoroStore(null)).toBe(EMPTY_STORE);
    expect(parsePomodoroStore('not json')).toBe(EMPTY_STORE);
    expect(parsePomodoroStore('null')).toBe(EMPTY_STORE);
    expect(parsePomodoroStore('[]')).toBe(EMPTY_STORE);
    expect(parsePomodoroStore(JSON.stringify({ ...EMPTY_STORE, version: 2 }))).toBe(EMPTY_STORE);
    expect(parsePomodoroStore('')).toBe(EMPTY_STORE);
  });

  it('P20: session.phase 越界时 session=null，但 settings 与 focusCounts 保留', () => {
    const raw = JSON.stringify({
      version: 1,
      settings: { focusMinutes: 30, shortBreakMinutes: 6, longBreakMinutes: 20, roundsPerLongBreak: 5 },
      session: baseSession({ phase: 'bogus' as PomodoroSession['phase'] }),
      focusCounts: { g1: { [TODAY]: 2 } },
      lastCompletedAt: T0,
    });
    const parsed = parsePomodoroStore(raw, T0);
    expect(parsed.session).toBeNull();
    expect(parsed.settings).toEqual({
      focusMinutes: 30,
      shortBreakMinutes: 6,
      longBreakMinutes: 20,
      roundsPerLongBreak: 5,
      // 卡 67a7af12：老数据缺声音字段时回默认
      soundEnabled: true,
      soundId: 'chime',
      soundVolume: 60,
    });
    expect(parsed.focusCounts).toEqual({ g1: { [TODAY]: 2 } });
    expect(parsed.lastCompletedAt).toBe(T0);
  });

  it('P20: 会话字段级非法（status/round/时间戳/自洽性）都置 null，其余字段保留', () => {
    const base = {
      version: 1,
      settings: DEFAULT_SETTINGS,
      focusCounts: { g1: { [TODAY]: 3 } },
      lastCompletedAt: null,
    };
    const bad = [
      baseSession({ status: 'bogus' as PomodoroSession['status'] }),
      baseSession({ round: 0 }),
      baseSession({ round: 9 }),
      baseSession({ durationMs: Number.NaN }),
      baseSession({ phaseStartedAt: Number.POSITIVE_INFINITY }),
      baseSession({ phaseEndsAt: null }), // running 却没有到期时刻
      baseSession({ phaseEndsAt: T0 }), // phaseEndsAt 不大于 phaseStartedAt
      baseSession({ status: 'paused' }), // paused 却带 phaseEndsAt
      baseSession({ status: 'awaiting', phase: 'focus', phaseEndsAt: null, remainingMs: 0 }), // awaiting 不许是 focus
      baseSession({ status: 'awaiting', phase: 'shortBreak', phaseEndsAt: null, remainingMs: 5 }), // awaiting 剩余必须是 0
      baseSession({ remainingMs: 30 * MIN }), // 剩余超过 durationMs
      baseSession({ id: '' }),
      baseSession({ goalId: '' }),
    ];
    for (const session of bad) {
      const parsed = parsePomodoroStore(JSON.stringify({ ...base, session }), T0);
      expect(parsed.session, JSON.stringify(session)).toBeNull();
      expect(parsed.focusCounts).toEqual({ g1: { [TODAY]: 3 } });
    }
  });

  it('P20: 合法会话原样解析，notifiedFor 非字符串归一 null', () => {
    const session = baseSession();
    const parsed = parsePomodoroStore(JSON.stringify({ version: 1, settings: DEFAULT_SETTINGS, session, focusCounts: {}, lastCompletedAt: null }), T0);
    expect(parsed.session).toEqual(session);
    const dirty = parsePomodoroStore(
      JSON.stringify({ version: 1, settings: DEFAULT_SETTINGS, session: { ...session, notifiedFor: 42 }, focusCounts: {}, lastCompletedAt: null }),
      T0,
    );
    expect(dirty.session!.notifiedFor).toBeNull();
  });

  it('P21: settings 夹紧 0/-5/NaN/9999、roundsPerLongBreak 1/10', () => {
    expect(updateSettings(EMPTY_STORE, { focusMinutes: 0 }).settings.focusMinutes).toBe(25);
    expect(updateSettings(EMPTY_STORE, { focusMinutes: -5 }).settings.focusMinutes).toBe(25);
    expect(updateSettings(EMPTY_STORE, { focusMinutes: Number.NaN }).settings.focusMinutes).toBe(25);
    expect(updateSettings(EMPTY_STORE, { focusMinutes: 9999 }).settings.focusMinutes).toBe(120);
    expect(updateSettings(EMPTY_STORE, { roundsPerLongBreak: 1 }).settings.roundsPerLongBreak).toBe(2);
    expect(updateSettings(EMPTY_STORE, { roundsPerLongBreak: 10 }).settings.roundsPerLongBreak).toBe(8);
    // 非整数取整后夹紧；其余字段各自的上限
    expect(updateSettings(EMPTY_STORE, { focusMinutes: 24.6 }).settings.focusMinutes).toBe(25);
    expect(updateSettings(EMPTY_STORE, { shortBreakMinutes: 61 }).settings.shortBreakMinutes).toBe(60);
    expect(updateSettings(EMPTY_STORE, { longBreakMinutes: 999 }).settings.longBreakMinutes).toBe(120);
    expect(updateSettings(EMPTY_STORE, { shortBreakMinutes: 0 }).settings.shortBreakMinutes).toBe(5);
    // 解析路径同样夹紧
    expect(parsePomodoroStore(JSON.stringify({ version: 1, settings: { focusMinutes: 9999 } }), T0).settings.focusMinutes).toBe(120);
    expect(normalizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings({ focusMinutes: '30', shortBreakMinutes: null })).toEqual(DEFAULT_SETTINGS);
  });
});

describe('P22 设置改动不影响进行中的相位', () => {
  it('P22: updateSettings 不改 session.durationMs / phaseEndsAt', () => {
    const started = startFocus(EMPTY_STORE, goal(), T0);
    const updated = updateSettings(started, { focusMinutes: 50, shortBreakMinutes: 10, longBreakMinutes: 30, roundsPerLongBreak: 6 });
    expect(updated.settings.focusMinutes).toBe(50);
    expect(updated.session!.durationMs).toBe(25 * MIN);
    expect(updated.session!.phaseEndsAt).toBe(T0 + 25 * MIN);
    expect(updated.session!.remainingMs).toBe(25 * MIN);
    expect(updated.session!.id).toBe(started.session!.id);
    // 下一轮才用新设置
    const awaiting = storeWith({ phase: 'shortBreak', status: 'awaiting', phaseEndsAt: null, remainingMs: 0 });
    const next = startNextFocus(updateSettings(awaiting, { focusMinutes: 50 }), T0 + 30 * MIN);
    expect(next.session!.durationMs).toBe(50 * MIN);
    expect(next.session!.phaseEndsAt).toBe(T0 + 80 * MIN);
  });

  it('P22: 会话中调小 roundsPerLongBreak 后到期仍守住 round 上界（I5）', () => {
    const started = storeWith({ round: 4 });
    const shrunk = updateSettings(started, { roundsPerLongBreak: 2 });
    const { store } = advancePhase(shrunk, T0 + 25 * MIN);
    expect(store.session!.round).toBe(2);
    expect(store.session!.phase).toBe('longBreak');
  });
});

describe('P23-P24 计数裁剪与跨日', () => {
  it('P23: 61 天前的日期键读写后消失，60 天内的保留', () => {
    const now = T0;
    const old = dateKeyDaysAgo(now, 61);
    const edge = dateKeyDaysAgo(now, 60);
    const recent = dateKeyDaysAgo(now, 59);
    const store: PomodoroStore = {
      ...EMPTY_STORE,
      focusCounts: { g1: { [old]: 1, [edge]: 2, [recent]: 3, [TODAY]: 4 }, g2: { [old]: 5 } },
    };
    expect(writePomodoro(window.localStorage, store, now)).toBe(true);
    const read = readPomodoro(window.localStorage, now);
    expect(read.focusCounts).toEqual({ g1: { [edge]: 2, [recent]: 3, [TODAY]: 4 } });
    // 解析路径同样裁剪
    expect(parsePomodoroStore(JSON.stringify(store), now).focusCounts).toEqual({ g1: { [edge]: 2, [recent]: 3, [TODAY]: 4 } });
    expect(pruneFocusCounts(store.focusCounts, now).g2).toBeUndefined();
  });

  it('P23: 计数清洗只留合法日期键与正整数', () => {
    const dirty = { g1: { '2026-12-16': 2, bogus: 1, '2026-12-15': 0, '2026-12-14': 1.5, '2026-12-13': -3 }, '': { [TODAY]: 1 } };
    expect(pruneFocusCounts(dirty, T0)).toEqual({ g1: { [TODAY]: 2 } });
  });

  it('P24: 跨零点完成的专注分别记在各自日期，两键独立', () => {
    const late = new Date(2026, 11, 16, 23, 59, 0).getTime();
    const started = startFocus(EMPTY_STORE, goal(), late - 25 * MIN);
    const afterFirst = advancePhase(started, late).store;
    expect(afterFirst.focusCounts.g1).toEqual({ '2026-12-16': 1 });

    const breakEnd = late + 5 * MIN; // 次日 00:04
    const awaiting = advancePhase(afterFirst, breakEnd).store;
    expect(awaiting.session!.status).toBe('awaiting');

    const secondFocus = startNextFocus(awaiting, breakEnd);
    const afterSecond = advancePhase(secondFocus, breakEnd + 25 * MIN).store; // 次日 00:29
    expect(afterSecond.focusCounts.g1).toEqual({ '2026-12-16': 1, '2026-12-17': 1 });
    expect(focusCountFor(afterSecond.focusCounts, 'g1', '2026-12-16')).toBe(1);
    expect(focusCountFor(afterSecond.focusCounts, 'g1', '2026-12-17')).toBe(1);
    expect(focusCountFor(afterSecond.focusCounts, 'g1', '2026-12-18')).toBe(0);
    expect(focusCountFor(afterSecond.focusCounts, 'missing', '2026-12-17')).toBe(0);
  });
});

describe('P25 倒计时格式化', () => {
  it('P25: 0/61000/1500000/负数 与 ceil 取整', () => {
    expect(formatCountdown(0)).toBe('00:00');
    expect(formatCountdown(61_000)).toBe('01:01');
    expect(formatCountdown(1_500_000)).toBe('25:00');
    expect(formatCountdown(-1)).toBe('00:00');
    expect(formatCountdown(-60_000)).toBe('00:00');
    // 剩 0.4s 仍显示 00:01
    expect(formatCountdown(400)).toBe('00:01');
    expect(formatCountdown(1)).toBe('00:01');
    expect(formatCountdown(1000)).toBe('00:01');
    expect(formatCountdown(1001)).toBe('00:02');
    expect(formatCountdown(5 * MIN)).toBe('05:00');
    expect(formatCountdown(15 * MIN)).toBe('15:00');
    expect(formatCountdown(Number.NaN)).toBe('00:00');
    expect(formatCountdown(120 * MIN)).toBe('120:00');
  });
});

describe('P26 胶囊宽度', () => {
  it('P26: 自然宽低于下限夹到 132，超长中文夹到 240，典型中文落在区间内', () => {
    // 空文本：尺子自然宽 128，低于下限
    expect(pillWidthFor(rulerNaturalWidth(''))).toBe(132);
    expect(pillWidthFor(0)).toBe(132);
    expect(pillWidthFor(-10)).toBe(132);
    expect(pillWidthFor(Number.NaN)).toBe(132);
    expect(pillWidthFor(130)).toBe(132);
    // 原型实测：3 字 165px、常规 5 字 189px
    expect(pillWidthFor(rulerNaturalWidth('写周报'))).toBe(165);
    expect(pillWidthFor(rulerNaturalWidth('写周报大纲'))).toBe(189);
    // 超长中文夹到上限
    expect(pillWidthFor(rulerNaturalWidth('写周报大纲'.repeat(8)))).toBe(240);
    expect(pillWidthFor(1000)).toBe(240);
  });

  it('P26: 中英混排随字数单调不减', () => {
    const samples = ['写', '写周', '写周报', '写周报A', '写周报AB', '写周报ABc', '写周报ABc大', '写周报ABc大纲', '写周报ABc大纲 2', '写周报ABc大纲 v2 draft'];
    let previous = 0;
    for (const text of samples) {
      const width = pillWidthFor(rulerNaturalWidth(text));
      expect(width, text).toBeGreaterThanOrEqual(previous);
      expect(width).toBeGreaterThanOrEqual(132);
      expect(width).toBeLessThanOrEqual(240);
      previous = width;
    }
    expect(previous).toBeGreaterThan(132);
  });
});

describe('P27 storage 容错', () => {
  it('P27: readPomodoro 遇抛错或 null 回 EMPTY_STORE，writePomodoro 抛错回 false', () => {
    const throwingGet = { getItem: () => { throw new Error('denied'); } } as unknown as Storage;
    const throwingSet = { setItem: () => { throw new Error('quota'); } } as unknown as Storage;
    expect(readPomodoro(throwingGet, T0)).toBe(EMPTY_STORE);
    expect(readPomodoro(null, T0)).toBe(EMPTY_STORE);
    expect(writePomodoro(throwingSet, EMPTY_STORE, T0)).toBe(false);
    expect(writePomodoro(null, EMPTY_STORE, T0)).toBe(false);
    expect(readPomodoro(window.localStorage, T0)).toBe(EMPTY_STORE);
  });

  it('P27: 真实 localStorage 往返一致，且写的是约定 key', () => {
    const store = startFocus(EMPTY_STORE, goal(), T0);
    expect(writePomodoro(window.localStorage, store, T0)).toBe(true);
    expect(window.localStorage.getItem(POMODORO_STORAGE_KEY)).not.toBeNull();
    expect(readPomodoro(window.localStorage, T0)).toEqual(store);
    expect(readPomodoro()).toEqual(store);
  });
});

describe('通知相位键与不变量', () => {
  it('phaseKey 由会话 id + 相位 + 相位开始时刻组成，推进后 notifiedFor 指向旧相位（I12）', () => {
    const started = startFocus(EMPTY_STORE, goal(), T0);
    const session = started.session!;
    expect(phaseKey(session)).toBe(`${session.id}:focus:${T0}`);
    expect(isPhaseNotified(session)).toBe(false);

    const next = advancePhase(started, T0 + 25 * MIN).store.session!;
    expect(next.notifiedFor).toBe(`${session.id}:focus:${T0}`);
    expect(next.notifiedFor).not.toBe(phaseKey(next));
    expect(isPhaseNotified(next)).toBe(false);
    // 脏数据：notifiedFor 已等于当前相位键时视为已通知
    expect(isPhaseNotified({ ...next, notifiedFor: phaseKey(next) })).toBe(true);
  });

  it('I2/I3/I4/I5：各状态的时间戳与轮次自洽', () => {
    const running = startFocus(EMPTY_STORE, goal(), T0).session!;
    expect(running.phaseEndsAt).not.toBeNull();
    expect(running.phaseEndsAt!).toBeGreaterThan(running.phaseStartedAt);

    const paused = pause(startFocus(EMPTY_STORE, goal(), T0), T0 + 5 * MIN).session!;
    expect(paused.remainingMs).toBeGreaterThanOrEqual(0);
    expect(paused.remainingMs).toBeLessThanOrEqual(paused.durationMs);
    expect(paused.phaseEndsAt).toBeNull();

    const awaiting = advancePhase(
      storeWith({ phase: 'longBreak', round: 4, durationMs: 15 * MIN, phaseEndsAt: T0 + 15 * MIN, remainingMs: 15 * MIN }),
      T0 + 15 * MIN,
    ).store.session!;
    expect(['shortBreak', 'longBreak']).toContain(awaiting.phase);
    expect(awaiting.phaseEndsAt).toBeNull();
    expect(awaiting.remainingMs).toBe(0);
    expect(awaiting.round).toBeGreaterThanOrEqual(1);
    expect(awaiting.round).toBeLessThanOrEqual(DEFAULT_SETTINGS.roundsPerLongBreak);

    const longBreak = advancePhase(storeWith({ round: 4 }), T0 + 25 * MIN).store.session!;
    expect(longBreak.round).toBe(DEFAULT_SETTINGS.roundsPerLongBreak);
  });

  it('I7: pause 与 stop 都不涨番茄数', () => {
    const started = startFocus(EMPTY_STORE, goal(), T0);
    const paused = pause(started, T0 + 5 * MIN);
    expect(paused.focusCounts).toBe(started.focusCounts);
    expect(focusCountFor(paused.focusCounts, 'g1', TODAY)).toBe(0);
    const stopped = stop(paused);
    expect(focusCountFor(stopped.focusCounts, 'g1', TODAY)).toBe(0);
  });

  it('I10: goalText 是开始时的快照，目标改名不影响进行中的会话', () => {
    const target = goal();
    const started = startFocus(EMPTY_STORE, target, T0);
    target.text = '目标被改名了';
    expect(started.session!.goalText).toBe('写周报大纲');
    // 停掉后用同一 id 重新开始才拿到新文本
    const restarted = startFocus(stop(started), target, T0 + 5 * MIN);
    expect(restarted.session!.goalText).toBe('目标被改名了');
    expect(restarted.session!.goalId).toBe('g1');
  });
});
describe('卡 7cb50879：展示 / 下一轮 / 飞行辅助', () => {

  it('clockText：focus 显示剩余，休息显示已过（向上取整），awaiting 按相位走', () => {
    expect(clockText(baseSession({ remainingMs: 25 * MIN }))).toBe('25:00');
    expect(clockText(baseSession({ remainingMs: 1499_000 }))).toBe('24:59');
    expect(clockText(baseSession({ phase: 'shortBreak', durationMs: 5 * MIN, remainingMs: 5 * MIN - 500 }))).toBe('00:01');
    expect(clockText(baseSession({ phase: 'shortBreak', durationMs: 5 * MIN, remainingMs: 5 * MIN - 1500 }))).toBe('00:02');
    expect(clockText(baseSession({ phase: 'longBreak', durationMs: 15 * MIN, remainingMs: 15 * MIN - 61_000 }))).toBe('01:01');
    // awaiting 按原型 clockText 走相位：休息相位显示完整时长，不再固定归零。
    expect(
      clockText(baseSession({ status: 'awaiting', phase: 'shortBreak', durationMs: 5 * MIN, phaseEndsAt: null, remainingMs: 0 })),
    ).toBe('05:00');
    expect(clockText(baseSession({ status: 'awaiting', phaseEndsAt: null, remainingMs: 0 }))).toBe('00:00');
    expect(clockText(null)).toBe('00:00');
  });

  it('ringProgress：focus 用剩余比例，休息 running/paused 用已过比例，awaiting 满环', () => {
    expect(ringProgress(baseSession({ durationMs: 1000, remainingMs: 250 }))).toBeCloseTo(0.25, 5);
    expect(ringProgress(baseSession({ phase: 'shortBreak', durationMs: 1000, remainingMs: 250 }))).toBeCloseTo(0.75, 5);
    expect(
      ringProgress(baseSession({ phase: 'longBreak', status: 'paused', durationMs: 1000, remainingMs: 0, phaseEndsAt: null })),
    ).toBe(1);
    expect(
      ringProgress(baseSession({ phase: 'shortBreak', status: 'awaiting', durationMs: 1000, remainingMs: 0, phaseEndsAt: null })),
    ).toBe(1);
  });

  it('ringLabel / badgeText / pillRightText / pillTimerLabel 文案', () => {
    expect(ringLabel(baseSession({}))).toBe('暂停专注');
    expect(ringLabel(baseSession({ status: 'paused' }))).toBe('继续专注');
    expect(ringLabel(baseSession({ phase: 'shortBreak' }))).toBe('开始下一轮专注');
    expect(ringLabel(baseSession({ phase: 'longBreak' }))).toBe('开始下一轮专注');
    expect(ringLabel(baseSession({ status: 'awaiting' }))).toBe('开始下一轮专注');

    expect(badgeText(baseSession({}))).toBe('第1轮');
    expect(badgeText(baseSession({ status: 'paused' }))).toBe('暂停');
    expect(badgeText(baseSession({ phase: 'shortBreak' }))).toBe('短休');
    expect(badgeText(baseSession({ phase: 'longBreak' }))).toBe('长休');
    expect(badgeText(baseSession({ status: 'awaiting' }))).toBe('待开始');
    expect(badgeText(null)).toBe('待开始');

    expect(pillRightText(baseSession({}))).toBe('25:00');
    expect(pillRightText(baseSession({ status: 'awaiting' }))).toBe('休息结束');

    expect(pillTimerLabel(baseSession({}))).toContain('单击暂停');
    expect(pillTimerLabel(baseSession({ phase: 'shortBreak' }))).toContain('单击开始下一轮');
    expect(pillTimerLabel(baseSession({ status: 'awaiting' }))).toContain('单击开始下一轮');
  });

  it('pillTimer* 动作 / 图标 / 正面模式', () => {
    expect(pillTimerAction(baseSession({}))).toBe('toggle');
    expect(pillTimerAction(baseSession({ status: 'paused' }))).toBe('continue');
    expect(pillTimerAction(baseSession({ phase: 'shortBreak' }))).toBe('next');
    expect(
      pillTimerAction(baseSession({ phase: 'longBreak', status: 'awaiting', phaseEndsAt: null, remainingMs: 0 })),
    ).toBe('next');

    expect(pillTimerIconMode(baseSession({}))).toBe('pause');
    expect(pillTimerIconMode(baseSession({ status: 'paused' }))).toBe('play');
    expect(pillTimerIconMode(baseSession({ phase: 'shortBreak' }))).toBe('play');

    expect(pillTimerFaceMode(baseSession({ status: 'awaiting' }))).toBe('awaiting');
    expect(pillTimerFaceMode(baseSession({}))).toBe('countdown');
  });

  it('nextRoundNumber / isBreakPhase / holdDurationFor / ringSource', () => {
    expect(isBreakPhase(baseSession({ phase: 'shortBreak' }))).toBe(true);
    expect(isBreakPhase(baseSession({ phase: 'longBreak' }))).toBe(true);
    expect(isBreakPhase(baseSession({ phase: 'focus' }))).toBe(false);

    expect(nextRoundNumber(baseSession({ phase: 'shortBreak', round: 2 }))).toBe(3);
    expect(nextRoundNumber(baseSession({ phase: 'longBreak', round: 4 }))).toBe(1);

    expect(holdDurationFor(null)).toBe(1);
    const holdEl = document.createElement('div');
    holdEl.dataset.holdSeconds = '2';
    expect(holdDurationFor(holdEl)).toBe(2);
    holdEl.dataset.holdSeconds = '0';
    expect(holdDurationFor(holdEl)).toBe(1);

    expect(ringSource({ source: 'panel' })).toBe('panel');
    expect(ringSource({ source: 'home' })).toBe('home');
    expect(ringSource(undefined)).toBe('home');
  });

  it('focusMetaHTML：四状态文案与 paused 标签（原型 focusMetaHTML）', () => {
    expect(focusMetaHTML(baseSession({ phase: 'focus', round: 1 }), DEFAULT_SETTINGS)).toBe(
      '<span class="dg-rounds">第 1 轮 / 共 4 轮</span><span class="dg-rest">完成后短休 5 分钟</span>',
    );
    expect(focusMetaHTML(baseSession({ phase: 'focus', round: 4 }), DEFAULT_SETTINGS)).toContain('完成后结束');
    expect(focusMetaHTML(baseSession({ phase: 'shortBreak', round: 1 }), DEFAULT_SETTINGS)).toBe(
      '<span class="dg-rounds">第 1 轮完成 · 短休</span><span class="dg-rest">短休 5 分钟</span>',
    );
    expect(focusMetaHTML(baseSession({ phase: 'longBreak', round: 1 }), DEFAULT_SETTINGS)).toBe(
      '<span class="dg-rounds">第 1 轮完成 · 长休</span><span class="dg-rest">长休 15 分钟</span>',
    );
    expect(
      focusMetaHTML(baseSession({ phase: 'shortBreak', status: 'awaiting', round: 1, phaseEndsAt: null, remainingMs: 0 }), DEFAULT_SETTINGS),
    ).toBe('<span class="dg-rounds">休息结束 · 第 2 轮待开始</span><span class="dg-rest">随时继续</span>');
    expect(focusMetaHTML(baseSession({ phase: 'focus', status: 'paused' }), DEFAULT_SETTINGS)).toContain(
      '<span class="pc-paused-tag">已暂停</span>',
    );
  });

  it('focusSnapshotFromEl：读取目标/时间/继续 face/--p，非法回退空值', () => {
    const el = document.createElement('div');
    const goal = document.createElement('span');
    goal.className = 'pc-goal';
    goal.textContent = '写周报大纲';
    const time = document.createElement('span');
    time.className = 'pc-ring-time';
    time.textContent = '24:59';
    const face = document.createElement('span');
    face.className = 'pc-ring-continue';
    const arc = document.createElement('div');
    arc.className = 'pc-ring-arc';
    arc.style.setProperty('--p', '0.25');
    el.append(goal, time, face, arc);
    expect(focusSnapshotFromEl(el)).toEqual({
      goal: '写周报大纲',
      time: '24:59',
      faceHTML: face.outerHTML,
      progress: 0.25,
    });
    arc.style.setProperty('--p', 'abc');
    expect(focusSnapshotFromEl(el)!.progress).toBe(0);
    expect(focusSnapshotFromEl(null)).toEqual({ goal: '', time: '', faceHTML: '', progress: 0 });
  });
});
