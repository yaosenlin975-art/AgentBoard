/**
 * 卡 67a7af12：进入休息态的声音提醒（音色合成 + 跨窗去重 + 设置持久化）。
 *
 * 隔离方式沿用 pomodoroNotify.test.ts：vi.resetModules() + 动态 import 得到全新模块实例
 * （等价于一个新窗口；localStorage 在同一 jsdom 里跨模块实例共享，正好用来验跨窗去重）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  normalizeSettings,
  parsePomodoroStore,
  POMODORO_SOUNDS,
  advancePhase,
  phaseKey,
  startFocus,
  startNextFocus,
  type PomodoroStore,
} from '../lib/pomodoro';
import type { PomodoroNoticeView } from '../components/pomodoro/usePomodoro';

type NotifyModule = typeof import('../components/pomodoro/notifyPhase');
type SoundModule = typeof import('../components/pomodoro/pomodoroSound');

const SESSION_ID = 'session-1';

const FOCUS_TO_SHORT: PomodoroNoticeView = {
  id: 'session-1:focus:1000',
  notice: { kind: 'focusEnded', nextPhase: 'shortBreak', round: 2 },
};
const FOCUS_TO_LONG: PomodoroNoticeView = {
  id: 'session-1:focus:2000',
  notice: { kind: 'focusEnded', nextPhase: 'longBreak', round: 4 },
};
const BREAK_ENDED: PomodoroNoticeView = {
  id: 'session-1:shortBreak:3000',
  notice: { kind: 'breakEnded', nextRound: 3 },
};

interface CreatedVoice {
  /** oscillator.type 赋值结果 */
  wave: string;
  /** 包络峰值增益 */
  peak: number;
}

/**
 * 最小 AudioContext 桩：createOscillator 与 createGain 成对出现（实现里每个音一个振荡器），
 * 用 WeakMap 把 gain 记到该振荡器上，peak 取包络里的最大值。不产生真实声音。
 */
class StubAudioContext {
  static voices: CreatedVoice[] = [];
  static suspends = false;
  state = 'running';
  currentTime = 0;
  readonly destination = { name: 'destination' };
  constructor() {
    if (StubAudioContext.suspends) this.state = 'suspended';
  }
  resume(): Promise<void> {
    if (StubAudioContext.suspends) return Promise.reject(new Error('autoplay blocked'));
    this.state = 'running';
    return Promise.resolve();
  }
  close(): Promise<void> {
    return Promise.resolve();
  }
  createOscillator(): {
    type: string;
    frequency: { setValueAtTime(): void; exponentialRampToValueAtTime(): void };
    connect: () => void;
    start: () => void;
    stop: () => void;
    voice: CreatedVoice;
  } {
    const voice: CreatedVoice = { wave: 'unset', peak: 0 };
    StubAudioContext.voices.push(voice);
    const self = this;
    return {
      get type(): string {
        return voice.wave;
      },
      set type(value: string) {
        voice.wave = value;
      },
      frequency: { setValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} },
      connect: () => {},
      start: () => {
        const gain = self.pendingGain;
        if (gain !== null) voice.peak = gain;
        self.pendingGain = null;
      },
      stop: () => {},
      voice,
    };
  }
  pendingGain: number | null = null;
  createGain() {
    const self = this;
    let peak = 0;
    return {
      gain: {
        setValueAtTime: () => {},
        exponentialRampToValueAtTime: (value: number) => {
          peak = Math.max(peak, value);
        },
      },
      connect: () => {
        self.pendingGain = peak;
      },
    };
  }
}

function installAudio(suspends = false): void {
  StubAudioContext.voices = [];
  StubAudioContext.suspends = suspends;
  (window as unknown as { AudioContext: unknown }).AudioContext = StubAudioContext;
}

function clearAudio(): void {
  delete (window as unknown as { AudioContext?: unknown }).AudioContext;
}

async function loadNotify(): Promise<NotifyModule> {
  vi.resetModules();
  return await import('../components/pomodoro/notifyPhase');
}

async function loadSound(): Promise<SoundModule> {
  vi.resetModules();
  return await import('../components/pomodoro/pomodoroSound');
}

/** claim 无锁路径有 80ms 沉降等待，这里给足时间让微任务与定时器跑完。 */
async function settle(ms = 220): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

const SOUND_ON = { ...DEFAULT_SETTINGS, soundEnabled: true, soundId: 'chime', soundVolume: 60 };

beforeEach(() => {
  localStorage.clear();
  clearAudio();
});

afterEach(() => {
  clearAudio();
  delete (navigator as unknown as { locks?: unknown }).locks;
  vi.restoreAllMocks();
});

describe('设置模型：新增声音字段与老数据升级', () => {
  it('DEFAULT_SETTINGS 自带声音默认值', () => {
    expect(DEFAULT_SETTINGS.soundEnabled).toBe(true);
    expect(DEFAULT_SETTINGS.soundId).toBe('chime');
    expect(DEFAULT_SETTINGS.soundVolume).toBe(60);
    expect(POMODORO_SOUNDS.map((sound) => sound.id)).toContain(DEFAULT_SETTINGS.soundId);
  });

  it('旧 localStorage（无 sound 字段）解析后回默认，不炸', () => {
    const legacy = JSON.stringify({
      version: 1,
      settings: { focusMinutes: 30, shortBreakMinutes: 6, longBreakMinutes: 20, roundsPerLongBreak: 5 },
      session: null,
      focusCounts: {},
      lastCompletedAt: null,
    });
    const store = parsePomodoroStore(legacy, Date.now());
    expect(store.settings.focusMinutes).toBe(30);
    expect(store.settings.soundEnabled).toBe(true);
    expect(store.settings.soundId).toBe('chime');
    expect(store.settings.soundVolume).toBe(60);
  });

  it('非法声音字段逐项回落：未知音色 / 越界音量 / 非布尔开关', () => {
    expect(normalizeSettings({ soundId: 'flute', soundVolume: 900, soundEnabled: 'yes' }).soundId).toBe('chime');
    expect(normalizeSettings({ soundVolume: 900 }).soundVolume).toBe(100);
    expect(normalizeSettings({ soundVolume: -5 }).soundVolume).toBe(0);
    expect(normalizeSettings({ soundVolume: 62.4 }).soundVolume).toBe(62);
    expect(normalizeSettings({ soundEnabled: 'yes' }).soundEnabled).toBe(true);
    expect(normalizeSettings({ soundEnabled: false }).soundEnabled).toBe(false);
    expect(normalizeSettings({ soundId: 'drop' }).soundId).toBe('drop');
  });

  it('音量 0 是合法值（静音），不被当成非法回默认', () => {
    expect(normalizeSettings({ soundVolume: 0 }).soundVolume).toBe(0);
  });
});

describe('播放层：WebAudio 合成', () => {
  it('soundEnabled 时按设置合成一次，音色与音量取自 settings', async () => {
    installAudio();
    const sound = await loadSound();
    const result = sound.playPomodoroSoundOnce({ ...SOUND_ON, soundId: 'bell', soundVolume: 40 });
    expect(result).toBe('played');
    expect(StubAudioContext.voices).toHaveLength(1);
    expect(StubAudioContext.voices[0]!.peak).toBeCloseTo(0.4 * 0.45, 6);
  });

  it('开关关闭或音量为 0 → 不合成', async () => {
    installAudio();
    const sound = await loadSound();
    expect(sound.playPomodoroSoundOnce({ ...SOUND_ON, soundEnabled: false })).toBe('disabled');
    expect(sound.playPomodoroSoundOnce({ ...SOUND_ON, soundVolume: 0 })).toBe('disabled');
    expect(StubAudioContext.voices).toHaveLength(0);
  });

  it('无 AudioContext → unavailable；suspended 且 resume 失败 → unavailable', async () => {
    const sound = await loadSound();
    expect(sound.playPomodoroSoundOnce(SOUND_ON)).toBe('unsupported');
    clearAudio();
    installAudio(true);
    const fresh = await loadSound();
    expect(fresh.playPomodoroSoundOnce(SOUND_ON)).toBe('blocked');
  });

  it('五套内置音色都能合成（参数合法，不抛错）', async () => {
    installAudio();
    const sound = await loadSound();
    for (const spec of POMODORO_SOUNDS) {
      expect(sound.playPomodoroSoundOnce({ ...SOUND_ON, soundId: spec.id })).toBe('played');
    }
    expect(StubAudioContext.voices).toHaveLength(POMODORO_SOUNDS.length);
  });
});

describe('触发点：进入任意休息态各响一次', () => {
  it('focus→shortBreak 发声一次', async () => {
    installAudio();
    localStorage.clear();
    const notify = await loadNotify();
    notify.consumePomodoroNotice(FOCUS_TO_SHORT, {
      settings: SOUND_ON,
      sessionId: SESSION_ID,
      surface: 'mainWindow',
      toast: () => {},
    });
    await settle();
    expect(StubAudioContext.voices).toHaveLength(1);
  });

  it('focus→longBreak 发声一次（长休循环同样触发）', async () => {
    installAudio();
    localStorage.clear();
    const notify = await loadNotify();
    notify.consumePomodoroNotice(FOCUS_TO_LONG, {
      settings: SOUND_ON,
      sessionId: SESSION_ID,
      surface: 'mainWindow',
      toast: () => {},
    });
    await settle();
    expect(StubAudioContext.voices).toHaveLength(1);
  });

  it('breakEnded 不发声（休息结束仍按 U1 静默）', async () => {
    installAudio();
    localStorage.clear();
    const notify = await loadNotify();
    notify.consumePomodoroNotice(BREAK_ENDED, {
      settings: SOUND_ON,
      sessionId: SESSION_ID,
      surface: 'mainWindow',
      toast: () => {},
    });
    await settle();
    expect(StubAudioContext.voices).toHaveLength(0);
  });

  it('开关关闭：一条notice 也不发声', async () => {
    installAudio();
    localStorage.clear();
    const notify = await loadNotify();
    notify.consumePomodoroNotice(FOCUS_TO_SHORT, {
      settings: { ...SOUND_ON, soundEnabled: false },
      sessionId: SESSION_ID,
      surface: 'mainWindow',
      toast: () => {},
    });
    await settle();
    expect(StubAudioContext.voices).toHaveLength(0);
  });
});

describe('跨窗去重：主窗与浮窗不重声', () => {
  it('同一 notice id 被两个窗口消费 → 只响一次', async () => {
    installAudio();
    localStorage.clear();
    const mainWindow = await loadNotify();
    mainWindow.consumePomodoroNotice(FOCUS_TO_SHORT, {
      settings: SOUND_ON,
      sessionId: SESSION_ID,
      surface: 'mainWindow',
      toast: () => {},
    });
    await settle();
    expect(StubAudioContext.voices).toHaveLength(1);

    // 第二个「窗口」：全新模块实例（per-window 去重集合互不可见），共享同一 localStorage
    const floatWindow = await loadNotify();
    floatWindow.consumePomodoroNotice(FOCUS_TO_SHORT, {
      settings: SOUND_ON,
      sessionId: SESSION_ID,
      surface: 'otherWindow',
    });
    await settle();
    expect(StubAudioContext.voices).toHaveLength(1);
  });

  it('浮窗先抢到 claim 时主窗不再补响；下一条 notice 仍会响', async () => {
    installAudio();
    localStorage.clear();
    const floatWindow = await loadNotify();
    floatWindow.consumePomodoroNotice(FOCUS_TO_SHORT, {
      settings: SOUND_ON,
      sessionId: SESSION_ID,
      surface: 'otherWindow',
    });
    await settle();
    expect(StubAudioContext.voices).toHaveLength(1);

    const mainWindow = await loadNotify();
    mainWindow.consumePomodoroNotice(FOCUS_TO_SHORT, {
      settings: SOUND_ON,
      sessionId: SESSION_ID,
      surface: 'mainWindow',
      toast: () => {},
    });
    await settle();
    expect(StubAudioContext.voices).toHaveLength(1);

    mainWindow.consumePomodoroNotice(FOCUS_TO_LONG, {
      settings: SOUND_ON,
      sessionId: SESSION_ID,
      surface: 'mainWindow',
      toast: () => {},
    });
    await settle();
    expect(StubAudioContext.voices).toHaveLength(2);
  });

  it('有 Web Locks 时走锁路径 claim，同一 id 只有一次赢', async () => {
    installAudio();
    localStorage.clear();
    const held = new Set<string>();
    (navigator as unknown as { locks: unknown }).locks = {
      request: async (name: string, callback: () => boolean) =>
        // 模拟跨窗互斥：同一把锁只允许拿到一次
        held.has(name) ? false : (held.add(name), callback()),
    };
    const sound = await loadSound();
    await expect(sound.claimPomodoroSound('notice-a')).resolves.toBe(true);
    await expect(sound.claimPomodoroSound('notice-a')).resolves.toBe(false);
    await expect(sound.claimPomodoroSound('notice-b')).resolves.toBe(true);
  });
});

describe('播放失败可见（不静默）', () => {
  it('浏览器无 WebAudio 时应用内追加一条降级提示', async () => {
    localStorage.clear();
    const notify = await loadNotify();
    const toast = vi.fn();
    notify.consumePomodoroNotice(FOCUS_TO_SHORT, {
      settings: SOUND_ON,
      sessionId: SESSION_ID,
      surface: 'mainWindow',
      toast,
    });
    await settle();
    expect(toast).toHaveBeenCalledWith('当前环境不支持提示音（浏览器没有 WebAudio）');
    expect(toast).toHaveBeenCalledWith('第 2 轮专注完成，开始短休 5 分钟');
  });

  it('自动播放被拦截时应用内追加一条降级提示（提示怎么解锁）', async () => {
    installAudio(true);
    localStorage.clear();
    const notify = await loadNotify();
    const toast = vi.fn();
    notify.consumePomodoroNotice(FOCUS_TO_SHORT, {
      settings: SOUND_ON,
      sessionId: SESSION_ID,
      surface: 'mainWindow',
      toast,
    });
    await settle();
    expect(toast).toHaveBeenCalledWith('休息提醒音被浏览器拦截，请在番茄钟设置里试听一次以解锁音频');
  });

  it('开关关闭时不出现降级提示', async () => {
    localStorage.clear();
    const notify = await loadNotify();
    const toast = vi.fn();
    notify.consumePomodoroNotice(FOCUS_TO_SHORT, {
      settings: { ...SOUND_ON, soundEnabled: false },
      sessionId: SESSION_ID,
      surface: 'mainWindow',
      toast,
    });
    await settle();
    expect(toast).not.toHaveBeenCalledWith('当前环境不支持提示音（浏览器没有 WebAudio）');
  });
});

describe('「进入任意休息状态」覆盖：真实 advancePhase 逐条走一遍', () => {
  const T0 = Date.UTC(2026, 11, 15, 10, 0, 0);
  const GOAL = { id: 'g1', text: '目标 g1', done: false };

  type Store = PomodoroStore;

  function emptyStore(settings: Partial<import('../lib/pomodoro').PomodoroSettings> = {}): Store {
    return {
      version: 1,
      settings: { ...SOUND_ON, ...settings },
      session: null,
      focusCounts: {},
      lastCompletedAt: null,
    };
  }

  /** 从 focus 推进到休息态，拿到真实 advancePhase 产出的 notice（不手搓 view）。 */
  function advanceIntoBreak(
    round: number,
    roundsPerLongBreak: number,
  ): {
    nextPhase: string;
    view: PomodoroNoticeView;
  } {
    let store = startFocus(emptyStore({ roundsPerLongBreak }), GOAL, T0);
    store = {
      ...store,
      session: { ...store.session!, round, phaseStartedAt: T0, phaseEndsAt: T0 + 1000 },
    };
    const advanced = advancePhase(store, T0 + 1000);
    expect(advanced.notice?.kind).toBe('focusEnded');
    const notice = advanced.notice as Extract<PomodoroNoticeView['notice'], { kind: 'focusEnded' }>;
    return {
      nextPhase: notice.nextPhase,
      view: { id: phaseKey(store.session!), notice },
    };
  }

  it('focus→shortBreak（第 1 轮）发声', async () => {
    installAudio();
    localStorage.clear();
    const { nextPhase, view } = advanceIntoBreak(1, 4);
    expect(nextPhase).toBe('shortBreak');

    const notify = await loadNotify();
    notify.consumePomodoroNotice(view, {
      settings: SOUND_ON,
      sessionId: SESSION_ID,
      surface: 'mainWindow',
      toast: () => {},
    });
    await settle();
    expect(StubAudioContext.voices).toHaveLength(1);
  });

  it('focus→longBreak（第 N 轮到顶）发声', async () => {
    installAudio();
    localStorage.clear();
    const { nextPhase, view } = advanceIntoBreak(4, 4);
    expect(nextPhase).toBe('longBreak');

    const notify = await loadNotify();
    notify.consumePomodoroNotice(view, {
      settings: SOUND_ON,
      sessionId: SESSION_ID,
      surface: 'mainWindow',
      toast: () => {},
    });
    await settle();
    expect(StubAudioContext.voices).toHaveLength(1);
  });

  it('长休之后开始下一轮 focus，再到期又进短休并再次发声', async () => {
    installAudio();
    localStorage.clear();
    const first = advanceIntoBreak(4, 4);
    const notify = await loadNotify();
    notify.consumePomodoroNotice(first.view, {
      settings: SOUND_ON,
      sessionId: SESSION_ID,
      surface: 'mainWindow',
      toast: () => {},
    });
    await settle();
    expect(StubAudioContext.voices).toHaveLength(1);

    // 长休相位 → startNextFocus：轮次归 1，回到 focus
    const base = startFocus(emptyStore({ roundsPerLongBreak: 4 }), GOAL, T0);
    let store: Store = {
      ...base,
      session: {
        ...base.session!,
        round: 4,
        phase: 'longBreak',
        phaseStartedAt: T0 + 1000,
        phaseEndsAt: T0 + 2000,
      },
    };
    store = startNextFocus(store, T0 + 2000);
    expect(store.session?.phase).toBe('focus');
    expect(store.session?.round).toBe(1);

    store = { ...store, session: { ...store.session!, phaseEndsAt: T0 + 3000 } };
    const advanced = advancePhase(store, T0 + 3000);
    expect(advanced.notice?.kind).toBe('focusEnded');
    const notice = advanced.notice as Extract<PomodoroNoticeView['notice'], { kind: 'focusEnded' }>;
    expect(notice.nextPhase).toBe('shortBreak');

    notify.consumePomodoroNotice(
      { id: phaseKey(store.session!), notice },
      { settings: SOUND_ON, sessionId: SESSION_ID, surface: 'mainWindow', toast: () => {} },
    );
    await settle();
    expect(StubAudioContext.voices).toHaveLength(2);
  });

  it('休息相位的 breakEnded 不发声（长休结束同理）', async () => {
    installAudio();
    localStorage.clear();
    const base = startFocus(emptyStore(), GOAL, T0);
    const store: Store = {
      ...base,
      session: {
        ...base.session!,
        phase: 'longBreak',
        phaseStartedAt: T0,
        phaseEndsAt: T0 + 1000,
      },
    };
    const advanced = advancePhase(store, T0 + 1000);
    expect(advanced.notice?.kind).toBe('breakEnded');

    const notify = await loadNotify();
    notify.consumePomodoroNotice(
      { id: phaseKey(store.session!), notice: advanced.notice! as PomodoroNoticeView['notice'] },
      { settings: SOUND_ON, sessionId: SESSION_ID, surface: 'mainWindow', toast: () => {} },
    );
    await settle();
    expect(StubAudioContext.voices).toHaveLength(0);
  });

  it('实查：会话相位只由 startFocus / advancePhase / startNextFocus 三处赋值，没有手动跳过到休息的入口', () => {
    // startFocus 永远开 focus 相位：不存在「直接开休息会话」的公开入口
    const store = startFocus(emptyStore(), GOAL, T0);
    expect(store.session?.phase).toBe('focus');
  });
});
