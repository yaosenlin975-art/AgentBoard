/** 评论时间线深链与落地 overscan 阶梯（蓝图附录 B：防深链定位跳动）。 */
import { useEffect, useState } from 'react';

/** 深链落地分阶段扩视口：先 0（小窗口先定位），再逐级放大。 */
export const LANDING_OVERSCAN_STEPS = [0, 200, 400];
/** 每级停留毫秒。 */
export const LANDING_STEP_MS = 200;
/** 末级后的保持期（期间不再改变渲染参数，防定位回跳）。 */
export const CHROME_HOLD_MS = 500;
/** 阶梯走完后的稳态 overscan。 */
export const STEADY_OVERSCAN = LANDING_OVERSCAN_STEPS[LANDING_OVERSCAN_STEPS.length - 1]!;

/** `#comment-<id>` 形态的 hash → 评论 id；非该形态返回 null。 */
export function deepLinkCommentId(hash: string): string | null {
  const match = /^#comment-(.+)$/.exec(hash);
  return match === null ? null : decodeURIComponent(match[1] ?? '');
}

/** 时间线中目标评论的行下标；找不到返回 -1。 */
export function timelineIndexOf<T extends { kind: string }>(
  items: readonly T[],
  commentId: string,
  idOf: (item: T) => string | null,
): number {
  return items.findIndex((item) => idOf(item) === commentId);
}

/**
 * 深链落地 overscan 阶梯：active 时 0 →（200ms）→ 200 →（400ms）→ 400 →
 * hold 500ms 后归稳态。非 active 直接稳态。
 */
export function useLandingOverscan(active: boolean): number {
  const [overscan, setOverscan] = useState(active ? LANDING_OVERSCAN_STEPS[0]! : STEADY_OVERSCAN);
  useEffect(() => {
    if (!active) return;
    setOverscan(LANDING_OVERSCAN_STEPS[0]!);
    const timers: number[] = [];
    for (let step = 1; step < LANDING_OVERSCAN_STEPS.length; step++) {
      timers.push(window.setTimeout(() => setOverscan(LANDING_OVERSCAN_STEPS[step]!), step * LANDING_STEP_MS));
    }
    timers.push(window.setTimeout(
      () => setOverscan(STEADY_OVERSCAN),
      (LANDING_OVERSCAN_STEPS.length - 1) * LANDING_STEP_MS + CHROME_HOLD_MS,
    ));
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [active]);
  return overscan;
}
