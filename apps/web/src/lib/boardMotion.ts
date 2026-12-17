/**
 * 看板卡片入位 / 跨列移动动效（FLIP）。
 *
 * 触发口径只在看板数据层：比较同一工作区内 `issue.id -> status` 的上一帧基线。
 * - 新 id → 入场：新卡在实际排序位置从左侧滑入并淡入，同列被挤下去的卡片按旧 rect 平滑下移；
 * - status 变化 → 跨列移动：目标卡从旧 rect 飞到新 rect 并淡入，源列 / 目标列受影响卡片按旧 rect 平滑让位。
 *
 * 不播：首次加载、切换工作区、placeholder（keepPreviousData）、拖拽中、prefers-reduced-motion: reduce。
 * 筛选 / 搜索 / 排序 / 分组 / 密度 / 选择态只改派生视图，不改 `issues`，基线不动，因此不播。
 * 只读 transform / opacity 合成属性；测量只针对本次受影响列的已挂载卡片，不做全量布局读写。
 */
import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { Issue } from '@agentboard/shared';

export const BOARD_MOTION_ATTRIBUTE = 'data-board-motion';

const DEFAULT_DURATION_MS = 160;
const DEFAULT_EASING = 'cubic-bezier(0.2, 0, 0, 1)';
const DEFAULT_ENTER_X_PX = -24;
const EPSILON_PX = 0.5;
const COLUMN_PREFIX = 'column-';
const CARD_PREFIX = 'issue-card-';

export type BoardMotionKind = 'enter' | 'move' | 'shift';

export interface BoardMotionEvent {
  id: string;
  kind: 'enter' | 'move';
  /** move 的源状态；enter 为 null */
  from: string | null;
  /** 目标状态（列名） */
  to: string;
}

interface RectSnapshot {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface MotionFrame {
  events: BoardMotionEvent[];
  oldRects: Map<string, RectSnapshot>;
  baseline: { workspaceId: string; map: Map<string, string> | null };
}

interface Baseline {
  workspaceId: string | null;
  map: Map<string, string> | null;
}

export interface UseBoardMotionOptions {
  workspaceId: string | null;
  issues: Issue[] | undefined;
  /** react-query keepPreviousData：占位数据只建基线不播 */
  placeholder: boolean;
  containerRef: RefObject<HTMLElement | null>;
  dragActive: boolean;
}

function readToken(name: string, fallback: string): string {
  if (typeof document === 'undefined') return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value === '' ? fallback : value;
}

function durationMs(): number {
  const value = Number.parseFloat(readToken('--ab-dur-board-motion', String(DEFAULT_DURATION_MS)));
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_DURATION_MS;
}

function easing(): string {
  return readToken('--ab-ease-board-motion', DEFAULT_EASING);
}

function enterXPx(): number {
  const value = Number.parseFloat(readToken('--ab-board-motion-enter-x', String(DEFAULT_ENTER_X_PX)));
  return Number.isFinite(value) ? value : DEFAULT_ENTER_X_PX;
}

export function buildStatusMap(issues: Issue[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const issue of issues) map.set(issue.id, issue.status);
  return map;
}

/**
 * 纯 diff：next 中新增的 id 为 enter，状态变化的 id 为 move。
 * prev 为 null（首次加载 / 工作区切换后）时一律无事件，只建基线。
 */
export function diffBoardStatus(
  prev: Map<string, string> | null,
  next: Map<string, string>,
): BoardMotionEvent[] {
  if (prev === null) return [];
  const events: BoardMotionEvent[] = [];
  for (const [id, status] of next) {
    const before = prev.get(id);
    if (before === undefined) events.push({ id, kind: 'enter', from: null, to: status });
    else if (before !== status) events.push({ id, kind: 'move', from: before, to: status });
  }
  return events;
}

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export function canAnimate(): boolean {
  return typeof Element !== 'undefined' && typeof Element.prototype.animate === 'function';
}

function cardsInColumns(container: HTMLElement | null, statuses: Set<string>): HTMLElement[] {
  if (container === null) return [];
  const cards: HTMLElement[] = [];
  const columns = container.querySelectorAll<HTMLElement>('[data-testid^="column-"]');
  for (const column of columns) {
    const status = (column.dataset.testid ?? '').slice(COLUMN_PREFIX.length);
    if (!statuses.has(status)) continue;
    const nested = column.querySelectorAll<HTMLElement>('[data-testid^="issue-card-"]');
    for (const card of nested) cards.push(card);
  }
  return cards;
}

function snapshotCards(cards: HTMLElement[]): Map<string, RectSnapshot> {
  const rects = new Map<string, RectSnapshot>();
  for (const card of cards) {
    const testid = card.dataset.testid ?? '';
    if (!testid.startsWith(CARD_PREFIX) || rects.has(testid.slice(CARD_PREFIX.length))) continue;
    const id = testid.slice(CARD_PREFIX.length);
    const rect = card.getBoundingClientRect();
    rects.set(id, { left: rect.left, top: rect.top, width: rect.width, height: rect.height });
  }
  return rects;
}

function affectedStatuses(events: readonly BoardMotionEvent[]): Set<string> {
  const statuses = new Set<string>();
  for (const event of events) {
    statuses.add(event.to);
    if (event.from !== null) statuses.add(event.from);
  }
  return statuses;
}

interface RunningMotion {
  cancel: () => void;
}

const running = new Map<HTMLElement, RunningMotion>();

function clearMotion(element: HTMLElement): void {
  const current = running.get(element);
  running.delete(element);
  if (current !== undefined) current.cancel();
  element.removeAttribute(BOARD_MOTION_ATTRIBUTE);
  element.style.removeProperty('transform');
  element.style.removeProperty('opacity');
}

function startMotion(element: HTMLElement, kind: BoardMotionKind, keyframes: Keyframe[]): void {
  clearMotion(element);
  element.setAttribute(BOARD_MOTION_ATTRIBUTE, kind);

  // jsdom / 无 Web Animations API：只留标记供测试与可访问性钩子观察，定时清理。
  // 不动内联 transform / opacity，避免影响既有可见性断言。
  if (!canAnimate()) {
    const timer = setTimeout(() => clearMotion(element), durationMs());
    running.set(element, { cancel: () => clearTimeout(timer) });
    return;
  }

  const animation = element.animate(keyframes, { duration: durationMs(), easing: easing() });
  let settled = false;
  const settle = (): void => {
    if (settled) return;
    settled = true;
    clearMotion(element);
  };
  running.set(element, {
    cancel: () => {
      if (settled) return;
      settled = true;
      try {
        animation.cancel();
      } catch {
        // 个别 polyfill 的 cancel 可能抛错；清理已在下方完成
      }
    },
  });
  animation.onfinish = settle;
  animation.oncancel = settle;
}

function runBoardMotion(frame: MotionFrame, container: HTMLElement | null): void {
  if (container === null || frame.events.length === 0) return;
  const statuses = affectedStatuses(frame.events);
  const cards = cardsInColumns(container, statuses);
  const elements = new Map<string, HTMLElement>();
  const nextRects = new Map<string, RectSnapshot>();
  for (const card of cards) {
    const testid = card.dataset.testid ?? '';
    if (!testid.startsWith(CARD_PREFIX)) continue;
    const id = testid.slice(CARD_PREFIX.length);
    if (elements.has(id)) continue;
    elements.set(id, card);
    const rect = card.getBoundingClientRect();
    nextRects.set(id, { left: rect.left, top: rect.top, width: rect.width, height: rect.height });
  }

  const eventsById = new Map(frame.events.map((event) => [event.id, event]));

  // 非事件卡：旧 rect → 新 rect 的位移（被挤下去 / 向上让位），只做 transform，不淡入。
  for (const [id, oldRect] of frame.oldRects) {
    if (eventsById.has(id)) continue;
    const next = nextRects.get(id);
    const element = elements.get(id);
    if (next === undefined || element === undefined) continue;
    const dx = oldRect.left - next.left;
    const dy = oldRect.top - next.top;
    if (Math.abs(dx) < EPSILON_PX && Math.abs(dy) < EPSILON_PX) continue;
    startMotion(element, 'shift', [
      { transform: `translate(${dx}px, ${dy}px)`, opacity: 1 },
      { transform: 'translate(0px, 0px)', opacity: 1 },
    ]);
  }

  // 事件卡：新卡左侧滑入；跨列卡从旧 rect 飞到新 rect。两者都 opacity 0 → 1。
  for (const event of frame.events) {
    const element = elements.get(event.id);
    const next = nextRects.get(event.id);
    if (element === undefined || next === undefined) continue;
    const old = frame.oldRects.get(event.id);
    if (event.kind === 'enter' || old === undefined) {
      const dx = old !== undefined ? old.left - next.left : enterXPx();
      const dy = old !== undefined ? old.top - next.top : 0;
      startMotion(element, event.kind === 'enter' ? 'enter' : 'move', [
        { transform: `translate(${dx}px, ${dy}px)`, opacity: 0 },
        { transform: 'translate(0px, 0px)', opacity: 1 },
      ]);
      continue;
    }
    startMotion(element, 'move', [
      { transform: `translate(${old.left - next.left}px, ${old.top - next.top}px)`, opacity: 0 },
      { transform: 'translate(0px, 0px)', opacity: 1 },
    ]);
  }
}

/**
 * 看板动效基线 hook：在 Board 渲染期比较 `issue.id -> status`，提交后对受影响卡片做 FLIP。
 * 基线只在布局效果里推进，渲染期只读，避免 StrictMode 双渲染 / 并发渲染重复消费。
 */
export function useBoardMotion({
  workspaceId,
  issues,
  placeholder,
  containerRef,
  dragActive,
}: UseBoardMotionOptions): void {
  const baselineRef = useRef<Baseline>({ workspaceId, map: null });
  const frameRef = useRef<MotionFrame | null>(null);
  const dragActiveRef = useRef(dragActive);
  dragActiveRef.current = dragActive;

  const nextMap = issues !== undefined && !placeholder ? buildStatusMap(issues) : null;
  const base = baselineRef.current;
  let events: BoardMotionEvent[] = [];
  let nextBaseline: MotionFrame['baseline'] | null = null;

  if (workspaceId !== null) {
    if (base.workspaceId !== workspaceId) {
      // 切换工作区：清基线，不播（随后到达的占位数据也不建 map）。
      nextBaseline = { workspaceId, map: null };
    } else if (!placeholder && nextMap !== null) {
      if (base.map === null) {
        // 首次加载 / 工作区首帧：只建基线。
        nextBaseline = { workspaceId, map: nextMap };
      } else {
        events = diffBoardStatus(base.map, nextMap);
        nextBaseline = { workspaceId, map: nextMap };
      }
    }
  }

  if (nextBaseline !== null) {
    const statuses = affectedStatuses(events);
    const oldRects = statuses.size > 0 ? snapshotCards(cardsInColumns(containerRef.current, statuses)) : new Map();
    frameRef.current = { events, oldRects, baseline: nextBaseline };
  }

  useLayoutEffect(() => {
    const frame = frameRef.current;
    frameRef.current = null;
    if (frame === null) return;
    baselineRef.current = frame.baseline;
    if (frame.events.length === 0) return;
    if (dragActiveRef.current) return;
    if (prefersReducedMotion()) return;
    runBoardMotion(frame, containerRef.current);
  }, [workspaceId, issues, placeholder, containerRef]);
}
