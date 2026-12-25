/**
 * 卡 67a7af12：番茄钟休息提示音（WebAudio 合成，无二进制资源）。
 *
 * - 音色由 lib/pomodoro.ts 的 POMODORO_SOUNDS 定义（波形 + 频率 + 包络参数），
 *   本模块只负责播放与跨窗去重，便于单测替换。
 * - 自动播放限制：AudioContext 必须在用户手势里创建或 resume。
 *   本模块在首次 pointerdown / keydown 时把上下文建好并 resume（一次性监听），
 *   之后即使没有手势也能播放。播放失败不静默：返回状态由调用方转成应用内提示。
 * - 跨窗去重：主窗与任务浮窗可能消费同一条 notice（id = phaseKey），
 *   声音必须只响一次。这里用「跨窗 claim」实现：
 *   优先走 navigator.locks（Chromium / WebView2 支持，跨窗互斥）；
 *   无 Web Locks 时退到 localStorage 的 claim 记录（best-effort，后写者胜）。
 */
import { pomodoroSoundSpec, type PomodoroSettings } from '../../lib/pomodoro';

/**
 * 播放结果：调用方据此决定要不要给用户可见的降级提示。
 * - played：已合成并触发
 * - disabled：开关关闭或音量为 0（用户主动静音，不是故障）
 * - unsupported：浏览器没有 WebAudio（无处可提示，用户可去设置里试听看到提示）
 * - blocked：浏览器有 WebAudio 但自动播放被策略挡住（无用户手势解锁）
 * - error：合成过程抛错
 */
export type PomodoroSoundResult = 'played' | 'disabled' | 'unsupported' | 'blocked' | 'error';

const CLAIM_KEY = 'agentboard.home.pomodoro.sound.claims.v1';
/** claim 记录上限：只保留最近的若干条，避免无限增长 */
const MAX_CLAIMS = 50;
/** 无 Web Locks 时的落败判定延迟：给对手窗口写盘的时间 */
const CLAIM_SETTLE_MS = 80;

interface AudioContextLike {
  state: string;
  currentTime: number;
  readonly destination: unknown;
  resume(): Promise<void>;
  close(): Promise<void>;
  createOscillator(): OscillatorNodeLike;
  createGain(): GainNodeLike;
}

interface OscillatorNodeLike {
  type: string;
  frequency: {
    setValueAtTime(value: number, time: number): void;
    exponentialRampToValueAtTime(value: number, time: number): void;
  };
  connect(node: GainNodeLike): void;
  start(time: number): void;
  stop(time: number): void;
}

interface GainNodeLike {
  gain: {
    setValueAtTime(value: number, time: number): void;
    exponentialRampToValueAtTime(value: number, time: number): void;
  };
  connect(node: unknown): void;
}

type AudioContextCtor = new () => AudioContextLike;

interface LockManagerLike {
  request(name: string, callback: () => boolean | Promise<boolean>): Promise<boolean>;
}

interface ClaimRecord {
  id: string;
  owner: string;
  ts: number;
}

let context: AudioContextLike | null = null;
let unlockBound = false;

function audioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const scope = window as unknown as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
  return scope.AudioContext ?? scope.webkitAudioContext ?? null;
}

/** 取得（必要时创建）AudioContext；不主动 resume。 */
export function pomodoroAudioContext(): AudioContextLike | null {
  if (context !== null) return context;
  const ctor = audioContextCtor();
  if (ctor === null) return null;
  try {
    context = new ctor();
  } catch {
    context = null;
  }
  return context;
}

/**
 * 用户手势解锁：立即尝试一次（调用点必须在手势同步栈里），
 * 并挂上 pointerdown / keydown 捕获监听兜住后续手势。
 */
export function bindPomodoroAudioUnlock(): void {
  const unlock = (): void => {
    const ctx = pomodoroAudioContext();
    if (ctx === null) return;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
  };
  unlock();
  if (unlockBound || typeof window === 'undefined') return;
  unlockBound = true;
  window.addEventListener('pointerdown', unlock, { capture: true });
  window.addEventListener('keydown', unlock, { capture: true });
}

/** 是否已解锁（上下文存在且非 suspended）。降级提示与测试用。 */
export function pomodoroAudioUnlocked(): boolean {
  return context !== null && context.state !== 'suspended';
}

function readClaims(): ClaimRecord[] {
  try {
    const raw = window.localStorage.getItem(CLAIM_KEY);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is ClaimRecord => {
      if (typeof item !== 'object' || item === null) return false;
      const value = item as Record<string, unknown>;
      return typeof value.id === 'string' && typeof value.owner === 'string' && typeof value.ts === 'number';
    });
  } catch {
    return [];
  }
}

function writeClaims(records: ClaimRecord[]): void {
  try {
    window.localStorage.setItem(CLAIM_KEY, JSON.stringify(records.slice(-MAX_CLAIMS)));
  } catch {
    // 存储不可用（隐私模式）：退化为只在本窗口去重
  }
}

/** 单条 claim 记录：按 notice id 分键，value 是写入者 owner。 */
function claimRecordKey(id: string): string {
  return `${CLAIM_KEY}:${id}`;
}

function readClaimRecord(id: string): ClaimRecord | null {
  try {
    const raw = window.localStorage.getItem(claimRecordKey(id));
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const value = parsed as Record<string, unknown>;
    if (typeof value.owner !== 'string' || typeof value.ts !== 'number') return null;
    return { id, owner: value.owner, ts: value.ts };
  } catch {
    return null;
  }
}

function writeClaimRecord(id: string, record: ClaimRecord): void {
  try {
    window.localStorage.setItem(claimRecordKey(id), JSON.stringify({ owner: record.owner, ts: record.ts }));
  } catch {
    // 存储不可用：调用方按读不到处理
  }
}

function randomOwnerId(): string {
  const globalCrypto = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (globalCrypto?.randomUUID !== undefined) return globalCrypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/**
 * 跨窗 claim：返回 true 表示本窗口抢到了唯一播放权。
 * 有 Web Locks 时锁内判定（严格互斥）；否则用 localStorage 后写者胜（best-effort）。
 */
export async function claimPomodoroSound(id: string): Promise<boolean> {
  // 页面已卸载（测试环境销毁、窗口关闭）时不再 claim：避免在 teardown 后触碰 window。
  if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') return false;
  const locks = (navigator as unknown as { locks?: LockManagerLike }).locks;
  if (locks !== undefined && typeof locks.request === 'function') {
    try {
      const won = await locks.request(`agentboard.pomodoro.sound:${id}`, () => claimUnderLock(id));
      if (typeof won === 'boolean') return won;
    } catch {
      // 锁机制异常：退到无锁路径
    }
  }
  return claimWithoutLock(id);
}

/** 锁内 claim：同一 id 已有记录即别人抢过。 */
function claimUnderLock(id: string): boolean {
  if (readClaimRecord(id) !== null) return false;
  writeClaimRecord(id, { id, owner: randomOwnerId(), ts: Date.now() });
  return true;
}

/**
 * 无锁 claim：localStorage 按 notice id 存 owner 记录。
 * - 已有记录 → 别人（或本窗早先）认领过，直接落败；
 * - 并发抢同一条：双方都读到空再各写各的，后写者覆盖记录，
 *   沉降后回读，只有 owner 仍是自己的那一方胜出 → 恰好一个赢家；
 * - 顺序场景（浮窗先播、主窗后消费同 id）：后到的一方在第一步就看到别人的记录 → 落败。
 * 存储完全不可用时退化为「本窗口播一次」，跨窗去重无从谈起（§7.4 同口径）。
 */
async function claimWithoutLock(id: string): Promise<boolean> {
  if (!localStorageUsable()) return claimInSet(id);
  if (readClaimRecord(id) !== null) return false;
  const owner = randomOwnerId();
  writeClaimRecord(id, { id, owner, ts: Date.now() });
  await new Promise((resolve) => setTimeout(resolve, CLAIM_SETTLE_MS));
  const mine = readClaimRecord(id);
  if (mine !== null) return mine.owner === owner;
  // 记录读不到（写入被拒）：按存储不可用处理
  return claimInSet(id);
}

let storageChecked = false;
let storageOk = false;

function localStorageUsable(): boolean {
  if (storageChecked) return storageOk;
  storageChecked = true;
  try {
    const probe = `${CLAIM_KEY}:probe`;
    window.localStorage.setItem(probe, '1');
    window.localStorage.removeItem(probe);
    storageOk = true;
  } catch {
    storageOk = false;
  }
  return storageOk;
}

/** 存储不可用时的兜底：只在窗口内去重。 */
function claimInSet(id: string): boolean {
  const claims = readClaims();
  if (claims.some((record) => record.id === id)) return false;
  writeClaims([...claims, { id, owner: randomOwnerId(), ts: Date.now() }]);
  return true;
}

/** 仅供测试重置：清掉全部 claim 记录。 */
export function resetPomodoroSoundClaims(): void {
  try {
    window.localStorage.removeItem(CLAIM_KEY);
    for (let index = window.localStorage.length - 1; index >= 0; index -= 1) {
      const key = window.localStorage.key(index);
      if (key !== null && key.startsWith(`${CLAIM_KEY}:`)) window.localStorage.removeItem(key);
    }
  } catch {
    // 忽略
  }
}

/** 播放一次音色。返回状态，不抛错。 */
export function playPomodoroSoundOnce(settings: PomodoroSettings): PomodoroSoundResult {
  if (!settings.soundEnabled) return 'disabled';
  if (settings.soundVolume <= 0) return 'disabled';
  const ctx = pomodoroAudioContext();
  if (ctx === null) return 'unsupported';
  if (ctx.state === 'suspended') {
    // 无手势场景降级：尝试 resume（多数浏览器在非手势下会失败）
    void ctx.resume().catch(() => undefined);
    if (ctx.state === 'suspended') return 'blocked';
  }
  const spec = pomodoroSoundSpec(settings.soundId);
  const volume = Math.min(1, Math.max(0, settings.soundVolume / 100)) * spec.gain;
  try {
    const start = ctx.currentTime;
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = spec.wave;
    oscillator.frequency.setValueAtTime(spec.freq, start);
    if (spec.freq2 !== undefined) {
      oscillator.frequency.exponentialRampToValueAtTime(spec.freq2, start + spec.dur);
    }
    // 包络：快起慢落，避免咔哒声
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, volume), start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + spec.dur);
    oscillator.connect(gain);
    gain.connect(ctx.destination);
    oscillator.start(start);
    oscillator.stop(start + spec.dur + 0.05);
    return 'played';
  } catch {
    return 'error';
  }
}
