/**
 * 卡 7cb50879：专注区往返飞行 hook。
 *
 * - fromPanel 只读取矩形与 dataset，不写会话。
 * - start(mode, sourceEl) 由调用方给方向与当前可见 source：
 *   'in' 为面板 .pc-live → 首页 #dg-focus，'out' 为反向。
 * - reduced motion / 缺 source / 缺 destination 时不做飞行，直接返回 false。
 * - 动画期间 source 与 destination 加 pending 类；到达后清理并调用 onDone。
 */
import { useCallback, useEffect, useRef } from 'react';
import {
  parseFlightDataset,
  type PomodoroFlightDataset,
  type PomodoroRect,
} from '../../lib/pomodoro';

export interface PomodoroFlightSnapshot {
  goal: string;
  time: string;
  face: string;
  progress: string;
}

export interface PomodoroFlightSourceReadout {
  rect: PomodoroRect;
  dataset: PomodoroFlightDataset;
  snapshot: PomodoroFlightSnapshot;
}

export interface UseFocusFlightResult {
  /** 返回 true 表示飞行层已启动；false 表示调用方应立即让 source 可见。 */
  start: (mode: 'in' | 'out', sourceEl: HTMLElement | null | undefined, onDone?: () => void) => boolean;
  /** 立即清掉飞行层与 pending 类。 */
  cancel: () => void;
}

const FLY_DURATION_MS = 320;

function toRect(rect: DOMRect): PomodoroRect {
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}

function isUsableRect(rect: DOMRect | null | undefined): rect is DOMRect {
  return rect !== null && rect !== undefined && Number.isFinite(rect.width) && Number.isFinite(rect.height) && rect.width > 0 && rect.height > 0;
}

function readProgress(el: HTMLElement): string {
  const arc = el.querySelector<HTMLElement>('.pc-ring-arc');
  const value = arc?.style.getPropertyValue('--p').trim();
  return value === undefined || value === '' ? '0' : value;
}

function snapshotFromEl(el: HTMLElement): PomodoroFlightSnapshot {
  const goal = el.querySelector<HTMLElement>('.pc-goal')?.textContent?.trim() ?? '';
  const time = el.querySelector<HTMLElement>('.pc-ring-time')?.textContent?.trim() ?? '';
  const face = el.querySelector<HTMLElement>('.pc-ring-continue')?.outerHTML ?? '';
  return { goal, time, face, progress: readProgress(el) };
}

/** 读取面板侧 source：优先 sourceEl，其次 section 内 .pc-live。 */
export function fromPanel(sectionEl: HTMLElement | null | undefined, sourceEl?: HTMLElement | null): PomodoroFlightSourceReadout | null {
  const source = sourceEl ?? sectionEl?.querySelector<HTMLElement>('.pc-live') ?? null;
  if (source === null) return null;
  const dataset = parseFlightDataset(source);
  if (dataset === null) return null;
  if (!isUsableRect(source.getBoundingClientRect())) return null;
  return { rect: toRect(source.getBoundingClientRect()), dataset, snapshot: snapshotFromEl(source) };
}

function cubicBezier(x1: number, y1: number, x2: number, y2: number): (x: number) => number {
  const ax = 1 - (3 * x2 - 3 * x1);
  const bx = 3 * x2 - 6 * x1;
  const cx = 3 * x1;
  const ay = 1 - (3 * y2 - 3 * y1);
  const by = 3 * y2 - 6 * y1;
  const cy = 3 * y1;
  const sampleX = (t: number): number => ((ax * t + bx) * t + cx) * t;
  const sampleY = (t: number): number => ((ay * t + by) * t + cy) * t;
  const sampleDerivativeX = (t: number): number => (3 * ax * t + 2 * bx) * t + cx;
  return (x: number): number => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i += 1) {
      const error = sampleX(t) - x;
      if (Math.abs(error) < 1e-6) return sampleY(t);
      const derivative = sampleDerivativeX(t);
      if (Math.abs(derivative) < 1e-6) break;
      t -= error / derivative;
    }
    let low = 0;
    let high = 1;
    t = x;
    while (high - low > 1e-6) {
      if (sampleX(t) < x) low = t;
      else high = t;
      t = (low + high) / 2;
    }
    return sampleY(t);
  };
}

const FLY_EASING = cubicBezier(0.22, 1, 0.36, 1);

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function useFocusFlight(): UseFocusFlightResult {
  const flightRef = useRef<(() => void) | null>(null);

  const cancel = useCallback(() => {
    const finish = flightRef.current;
    flightRef.current = null;
    finish?.();
  }, []);

  useEffect(() => cancel, [cancel]);

  const start = useCallback(
    (mode: 'in' | 'out', sourceEl: HTMLElement | null | undefined, onDone?: () => void): boolean => {
      if (typeof document === 'undefined' || sourceEl === null || sourceEl === undefined) return false;
      const dataset = parseFlightDataset(sourceEl);
      if (dataset === null) return false;
      const sourceRect = sourceEl.getBoundingClientRect();
      if (!isUsableRect(sourceRect)) return false;

      const candidates = Array.from(document.querySelectorAll<HTMLElement>('.pc-live'));
      const destination = candidates.find((el) => {
        if (el === sourceEl) return false;
        if (mode === 'in') return el.id === 'dg-focus' || el.getAttribute('data-source') === 'home';
        return el.getAttribute('data-source') === 'panel';
      });
      if (destination === undefined) return false;
      const destinationRect = destination.getBoundingClientRect();
      if (!isUsableRect(destinationRect)) return false;
      if (prefersReducedMotion()) return false;

      const layer = document.createElement('div');
      layer.className = 'focus-fly';
      layer.setAttribute('aria-hidden', 'true');
      const main = document.createElement('div');
      main.className = 'focus-fly-main';
      const goal = document.createElement('div');
      goal.className = 'focus-fly-goal';
      goal.textContent = sourceEl.querySelector<HTMLElement>('.pc-goal')?.textContent?.trim() ?? '';
      const meta = document.createElement('div');
      meta.className = 'focus-fly-meta';
      const phaseText = dataset.phase === 'focus' ? `第 ${dataset.round} 轮` : dataset.phase === 'longBreak' ? '长休' : '短休';
      meta.textContent = dataset.phase === 'focus' ? `${phaseText}专注` : phaseText;
      main.append(goal, meta);
      const ring = document.createElement('div');
      ring.className = 'focus-fly-ring';
      const face = document.createElement('div');
      face.className = 'focus-fly-face';
      const time = sourceEl.querySelector<HTMLElement>('.pc-ring-time')?.textContent?.trim() ?? '';
      if (time !== '') {
        const timeEl = document.createElement('span');
        timeEl.className = 'focus-fly-time';
        timeEl.textContent = time;
        face.append(timeEl);
      }
      const continueFace = sourceEl.querySelector<HTMLElement>('.pc-ring-continue')?.outerHTML ?? '';
      if (continueFace !== '') face.insertAdjacentHTML('beforeend', continueFace);
      ring.append(face);
      layer.append(main, ring);

      const source = toRect(sourceRect);
      const dest = toRect(destinationRect);
      const sourceTitleSize = source.width >= 360 ? 22 : 13;
      const destTitleSize = dest.width >= 360 ? 22 : 13;
      layer.style.setProperty('--w0', `${source.width}px`);
      layer.style.setProperty('--h0', `${source.height}px`);
      layer.style.setProperty('--x0', `${source.x}px`);
      layer.style.setProperty('--y0', `${source.y}px`);
      layer.style.setProperty('--w1', `${dest.width}px`);
      layer.style.setProperty('--h1', `${dest.height}px`);
      layer.style.setProperty('--x1', `${dest.x}px`);
      layer.style.setProperty('--y1', `${dest.y}px`);
      layer.style.setProperty('--g0', '12px');
      layer.style.setProperty('--g1', '12px');
      layer.style.setProperty('--rs0', `${Math.min(source.width, source.height) / 2}px`);
      layer.style.setProperty('--rs1', `${Math.min(dest.width, dest.height) / 2}px`);
      layer.style.setProperty('--tfs0', `${sourceTitleSize}px`);
      layer.style.setProperty('--tfs1', `${destTitleSize}px`);
      layer.style.setProperty('--mfs', '11.5px');
      layer.style.setProperty('--mop', '1');
      layer.style.setProperty('--to', '1');
      ring.style.setProperty('--p', readProgress(sourceEl));
      layer.style.setProperty('--k', '0');
      document.body.append(layer);

      sourceEl.classList.add('pomodoro-fly-pending');
      destination.classList.add('pomodoro-fly-pending');

      let raf = 0;
      const finish = (): void => {
        if (raf !== 0) window.cancelAnimationFrame(raf);
        raf = 0;
        layer.remove();
        sourceEl.classList.remove('pomodoro-fly-pending');
        destination.classList.remove('pomodoro-fly-pending');
        flightRef.current = null;
        onDone?.();
      };
      flightRef.current = finish;

      const startedAt = performance.now();
      const tick = (now: number): void => {
        const t = Math.max(0, Math.min(1, (now - startedAt) / FLY_DURATION_MS));
        layer.style.setProperty('--k', FLY_EASING(t).toFixed(4));
        if (t < 1) {
          raf = window.requestAnimationFrame(tick);
          return;
        }
        finish();
      };
      raf = window.requestAnimationFrame(tick);
      return true;
    },
    [],
  );

  return { start, cancel };
}
