/**
 * 卡 412ba458：专注区往返飞行 hook，对齐原型 app.js startFly（496-568）/ renderRows（575-648）。
 * 飞行只发生在首页：in 为目标行 .dg-text → #dg-focus，out 为旧 #dg-focus → 目标行 .dg-text。
 * 调用方给 sourceEl / destinationEl、快照与 metaHTML；缺 rect 或 reduced-motion 时立即 onDone 并返回 false。
 * 飞行期间 destination 加 is-fly-pending（in）/ is-fly-target（out），收尾或 cancel 时移除。
 */
import { useCallback, useEffect, useRef } from 'react';
import { focusSnapshotFromEl, type PomodoroFlightSnapshot } from '../../lib/pomodoro';

export type { PomodoroFlightSnapshot } from '../../lib/pomodoro';

export interface PomodoroFlightInput {
  mode: 'in' | 'out';
  sourceEl: HTMLElement;
  destinationEl: HTMLElement;
  snapshot: PomodoroFlightSnapshot;
  metaHTML: string;
  rest?: boolean;
  onDone?: () => void;
}

export interface UseFocusFlightResult {
  /** 返回 true 表示飞行层已启动；false 表示调用方应立即让 destination 可见。 */
  start: (input: PomodoroFlightInput) => boolean;
  /** 立即清掉飞行层与 pending 类，不回调 onDone。 */
  cancel: () => void;
}

const FLY_DURATION_MS = 320;

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function useFocusFlight(): UseFocusFlightResult {
  const flightRef = useRef<(() => void) | null>(null);

  const cancel = useCallback(() => {
    const cleanup = flightRef.current;
    flightRef.current = null;
    cleanup?.();
  }, []);

  useEffect(() => cancel, [cancel]);

  const start = useCallback((input: PomodoroFlightInput): boolean => {
    const pendingCleanup = flightRef.current;
    flightRef.current = null;
    pendingCleanup?.();

    const { mode, sourceEl, destinationEl, snapshot, metaHTML, rest = false, onDone } = input;
    const srcRect = sourceEl.getBoundingClientRect();
    // 退场目标行取 .dg-text 的 rect（原型 goalTextRect），类仍加在 destinationEl（li.dg-item）上。
    const dstRectEl =
      mode === 'out' ? (destinationEl.querySelector<HTMLElement>('.dg-text') ?? destinationEl) : destinationEl;
    const dstRect = dstRectEl.getBoundingClientRect();
    if (!srcRect || !dstRect || !dstRect.width || !dstRect.height) {
      onDone?.();
      return false;
    }
    if (prefersReducedMotion()) {
      onDone?.();
      return false;
    }

    const inn = mode === 'in';
    const layer = document.createElement('div');
    layer.className = 'focus-fly';
    layer.setAttribute('data-focus-fly', mode);
    layer.setAttribute('aria-hidden', 'true');
    if (rest) layer.classList.add('is-rest');
    layer.innerHTML =
      '<div class="focus-fly-main">' +
        '<div class="focus-fly-goal"></div>' +
        '<div class="focus-fly-meta pc-meta"></div>' +
      '</div>' +
      '<div class="focus-fly-ring"><span class="focus-fly-time"></span><span class="focus-fly-face"></span></div>';
    layer.querySelector<HTMLElement>('.focus-fly-goal')!.textContent = snapshot.goal ?? '';
    layer.querySelector<HTMLElement>('.focus-fly-meta')!.innerHTML = metaHTML ?? '';
    layer.querySelector<HTMLElement>('.focus-fly-time')!.textContent = snapshot.time ?? '';
    layer.querySelector<HTMLElement>('.focus-fly-face')!.innerHTML = snapshot.faceHTML ?? '';

    const rawProgress = Number(snapshot.progress);
    const progress = Number.isFinite(rawProgress) ? rawProgress : inn ? 0 : 1;
    layer.style.setProperty('--p', Math.max(0, Math.min(1, progress)).toFixed(4));
    layer.style.setProperty('--w0', `${srcRect.width}px`);
    layer.style.setProperty('--h0', `${srcRect.height}px`);
    layer.style.setProperty('--x0', `${srcRect.left}px`);
    layer.style.setProperty('--y0', `${srcRect.top}px`);
    layer.style.setProperty('--w1', `${dstRect.width}px`);
    layer.style.setProperty('--h1', `${dstRect.height}px`);
    layer.style.setProperty('--x1', `${dstRect.left}px`);
    layer.style.setProperty('--y1', `${dstRect.top}px`);
    layer.style.setProperty('--tfs0', inn ? '12px' : '22px');
    layer.style.setProperty('--tfs1', inn ? '22px' : '12px');
    layer.style.setProperty('--g0', inn ? '0px' : '12px');
    layer.style.setProperty('--g1', inn ? '12px' : '0px');
    layer.style.setProperty('--rs0', inn ? '0px' : '64px');
    layer.style.setProperty('--rs1', inn ? '64px' : '0px');
    layer.style.setProperty('--timefs', '11px');
    layer.style.setProperty('--to0', inn ? '0' : '1');
    layer.style.setProperty('--to1', inn ? '1' : '0');
    layer.style.setProperty('--mfs0', inn ? '0px' : '11.5px');
    layer.style.setProperty('--mfs1', inn ? '11.5px' : '0px');
    layer.style.setProperty('--mop0', inn ? '0' : '1');
    layer.style.setProperty('--mop1', inn ? '1' : '0');
    layer.style.setProperty('--k', '0');

    const pendingClass = inn ? 'is-fly-pending' : 'is-fly-target';
    destinationEl.classList.add(pendingClass);
    document.body.appendChild(layer);

    let finished = false;
    let raf1 = 0;
    let raf2 = 0;
    let timer = 0;
    const cleanup = (): void => {
      if (finished) return;
      finished = true;
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
      window.clearTimeout(timer);
      layer.remove();
      destinationEl.classList.remove(pendingClass);
      if (flightRef.current === cleanup) flightRef.current = null;
    };
    const finish = (): void => {
      if (finished) return;
      cleanup();
      onDone?.();
    };
    flightRef.current = cleanup;

    raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        if (finished) return;
        layer.style.setProperty('--k', '1');
      });
    });
    timer = window.setTimeout(finish, FLY_DURATION_MS);
    return true;
  }, []);

  return { start, cancel };
}

export { focusSnapshotFromEl };
