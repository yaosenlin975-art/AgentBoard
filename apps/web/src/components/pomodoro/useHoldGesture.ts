/**
 * 卡 7cb50879：1 秒按住手势 hook。
 *
 * 设计边界：
 * - 指针与键盘 Space/Enter 共用同一套 begin / finish 规则，调用方只负责 preventDefault 与可访问名称。
 * - 同一时刻只允许一个活动手势；新手势先取消旧手势。
 * - 达到阈值只触发一次 onDone，且不再 schedule；松手未达阈值只取消并 suppress 一次 click。
 * - Escape / 窗口失焦只取消，不触发完成。
 * - 不向子树合成 pointerdown：只处理绑定元素自身的事件。
 */
import { useCallback, useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';

export type HoldGestureSource = 'pointer' | 'key';
export type HoldGestureEventType = 'begin' | 'complete' | 'end' | 'cancel';

export interface HoldGestureEvent {
  type: HoldGestureEventType;
  source: HoldGestureSource;
  /** 从按下到事件发生经过的毫秒数。 */
  elapsedMs: number;
  /** 本次手势阈值（秒转毫秒后的值）。 */
  holdMs: number;
  /** complete / 松手时已达到阈值才是 true。 */
  completed: boolean;
}

export interface UseHoldGestureOptions {
  /** 按住阈值，秒；默认 1。 */
  holdMs?: number;
  /** 短按阈值，秒；默认 0.25。松手早于此时执行 onShortPress，介于两者之间不动作。 */
  shortPressMs?: number;
  /** 至少会在 begin 时收到一次。 */
  onEvent?: (event: HoldGestureEvent) => void;
  /** 达到阈值时触发一次。 */
  onDone?: () => void;
  /** 松手时未到长按阈值且早于短按阈值：指针与键盘共用。 */
  onShortPress?: () => void;
}

export interface HoldGestureState {
  active: boolean;
  source: HoldGestureSource | null;
  token: symbol | null;
  done: boolean;
  suppressClick: boolean;
}

export interface UseHoldGestureResult {
  /** 放到被监听元素上的 React 处理器。 */
  handlers: {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
    onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
  };
  /** 供测试或调用方读取当前手势状态。 */
  stateRef: RefObject<HoldGestureState>;
  /** 主动发事件给 onEvent（通常由 hook 内部使用）。 */
  onEvent: (event: HoldGestureEvent) => void;
  /** 取消当前手势，不触发 onDone。 */
  cancel: () => void;
  /** 指向被监听元素；hook 用它写 --hold 与 data-holding。 */
  nodeRef: RefObject<HTMLElement | null>;
}

interface InternalHoldState extends HoldGestureState {
  start: number;
}

/** 累计反馈从 120ms 起显示，与原型 HOLD_VISIBLE_AFTER 一致。 */
const HOLD_VISIBLE_AFTER_MS = 120;

const IDLE_STATE: InternalHoldState = {
  active: false,
  source: null,
  token: null,
  done: false,
  suppressClick: false,
  start: 0,
};

export function useHoldGesture(options: UseHoldGestureOptions = {}): UseHoldGestureResult {
  const { holdMs = 1, shortPressMs = 0.25, onEvent, onDone, onShortPress } = options;
  const nodeRef = useRef<HTMLElement | null>(null);
  /** 卸载时 React 已把 nodeRef 置空；保留最后一次节点供清理写字过的 --hold / data-holding。 */
  const lastNodeRef = useRef<HTMLElement | null>(null);
  const stateRef = useRef<InternalHoldState>({ ...IDLE_STATE });
  const rafRef = useRef<number | null>(null);
  const lastTickRef = useRef(0);
  const holdMsRef = useRef(holdMs * 1000);
  const shortPressMsRef = useRef(shortPressMs * 1000);
  const onEventRef = useRef(onEvent);
  const onDoneRef = useRef(onDone);
  const onShortPressRef = useRef(onShortPress);

  useEffect(() => {
    holdMsRef.current = holdMs * 1000;
  }, [holdMs]);

  useEffect(() => {
    shortPressMsRef.current = shortPressMs * 1000;
  }, [shortPressMs]);

  useEffect(() => {
    onEventRef.current = onEvent;
    onDoneRef.current = onDone;
    onShortPressRef.current = onShortPress;
  }, [onEvent, onDone, onShortPress]);

  const clearLoop = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const emit = useCallback((event: HoldGestureEvent) => {
    onEventRef.current?.(event);
  }, []);

  const cleanupNode = useCallback(() => {
    const node = nodeRef.current ?? lastNodeRef.current;
    if (node === null) return;
    node.style.removeProperty('--hold');
    node.removeAttribute('data-holding');
    lastNodeRef.current = null;
  }, []);

  const endActive = useCallback(
    (reason: 'end' | 'cancel') => {
      const state = stateRef.current;
      if (!state.active) return;
      const elapsed = Math.max(0, performance.now() - state.start);
      const source = state.source ?? 'pointer';
      const completed = reason === 'end' && state.done;
      if (completed) state.suppressClick = true;
      else if (reason === 'end' && elapsed < shortPressMsRef.current) onShortPressRef.current?.();
      clearLoop();
      state.active = false;
      state.source = null;
      state.token = null;
      state.done = false;
      cleanupNode();
      emit({ type: reason, source, elapsedMs: elapsed, holdMs: holdMsRef.current, completed });
    },
    [clearLoop, cleanupNode, emit],
  );

  const cancel = useCallback(() => {
    endActive('cancel');
  }, [endActive]);

  const schedule = useCallback(
    (token: symbol, source: HoldGestureSource, thresholdMs: number) => {
      const tick = (): void => {
        const state = stateRef.current;
        if (!state.active || state.token !== token) return;
        const now = performance.now();
        const elapsed = Math.max(0, now - state.start);
        const node = nodeRef.current;
        if (elapsed >= HOLD_VISIBLE_AFTER_MS && node !== null) {
          node.setAttribute('data-holding', 'true');
          if (now - lastTickRef.current >= 60) {
            node.style.setProperty('--hold', Math.min(1, elapsed / thresholdMs).toFixed(4));
            lastTickRef.current = now;
          }
        }
        if (elapsed >= thresholdMs) {
          state.done = true;
          if (node !== null) {
            node.style.setProperty('--hold', '1');
            node.setAttribute('data-holding', 'true');
          }
          emit({
            type: 'complete',
            source,
            elapsedMs: elapsed,
            holdMs: thresholdMs,
            completed: true,
          });
          onDoneRef.current?.();
          return;
        }
        rafRef.current = window.requestAnimationFrame(tick);
      };
      rafRef.current = window.requestAnimationFrame(tick);
    },
    [emit],
  );

  const begin = useCallback(
    (source: HoldGestureSource) => {
      const previous = stateRef.current;
      if (previous.active) {
        clearLoop();
        cleanupNode();
        previous.active = false;
        previous.source = null;
        previous.token = null;
        previous.done = false;
      }
      const thresholdMs = holdMsRef.current;
      const token = Symbol('pomodoro-hold');
      stateRef.current = {
        active: true,
        source,
        token,
        done: false,
        suppressClick: false,
        start: performance.now(),
      };
      lastTickRef.current = 0;
      lastNodeRef.current = nodeRef.current;
      emit({ type: 'begin', source, elapsedMs: 0, holdMs: thresholdMs, completed: false });
      schedule(token, source, thresholdMs);
    },
    [clearLoop, cleanupNode, emit, schedule],
  );

  useEffect(() => {
    const onPointerUp = (): void => {
      if (stateRef.current.active && stateRef.current.source === 'pointer') endActive('end');
    };
    const onPointerCancel = (): void => {
      if (stateRef.current.active && stateRef.current.source === 'pointer') endActive('cancel');
    };
    const onLostPointerCapture = (event: globalThis.PointerEvent): void => {
      if (event.target !== nodeRef.current) return;
      if (stateRef.current.active && stateRef.current.source === 'pointer') endActive('cancel');
    };
    const onKeyUp = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== ' ' && event.key !== 'Enter') return;
      if (stateRef.current.active && stateRef.current.source === 'key') endActive('end');
    };
    const onEscape = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') endActive('cancel');
    };
    const onClick = (event: globalThis.MouseEvent): void => {
      if (!stateRef.current.suppressClick) return;
      stateRef.current.suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
    };
    const onContextMenu = (event: globalThis.MouseEvent): void => {
      if (stateRef.current.active && stateRef.current.source === 'pointer') event.preventDefault();
    };
    const onWindowBlur = (): void => endActive('cancel');
    const onFocusOut = (): void => {
      if (stateRef.current.active && stateRef.current.source === 'key') endActive('cancel');
    };

    document.addEventListener('pointerup', onPointerUp);
    document.addEventListener('pointercancel', onPointerCancel);
    document.addEventListener('lostpointercapture', onLostPointerCapture);
    document.addEventListener('keyup', onKeyUp);
    document.addEventListener('keydown', onEscape);
    document.addEventListener('click', onClick, true);
    document.addEventListener('contextmenu', onContextMenu);
    window.addEventListener('blur', onWindowBlur);
    document.addEventListener('focusout', onFocusOut);
    return () => {
      document.removeEventListener('pointerup', onPointerUp);
      document.removeEventListener('pointercancel', onPointerCancel);
      document.removeEventListener('lostpointercapture', onLostPointerCapture);
      document.removeEventListener('keyup', onKeyUp);
      document.removeEventListener('keydown', onEscape);
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('blur', onWindowBlur);
      document.removeEventListener('focusout', onFocusOut);
      endActive('cancel');
      clearLoop();
      cleanupNode();
    };
  }, [clearLoop, cleanupNode, endActive]);

  return {
    handlers: {
      onPointerDown: (event) => {
        if (event.button !== 0) return;
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // jsdom / 旧环境未实现 pointer capture；文档级 pointerup 仍能收尾。
        }
        begin('pointer');
      },
      onKeyDown: (event) => {
        if (event.key !== ' ' && event.key !== 'Enter') return;
        event.preventDefault();
        if (event.repeat) return;
        begin('key');
      },
    },
    stateRef,
    onEvent: emit,
    cancel,
    nodeRef,
  };
}
