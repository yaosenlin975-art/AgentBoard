import type { PointerEvent as ReactPointerEvent } from 'react';

interface TauriInternals {
  invoke<T = unknown>(command: string, args?: Record<string, unknown>): Promise<T>;
}

/** 同一个物理 pointerdown 会从标题栏冒泡到窗口级容器，只允许发一次 start_dragging。 */
const dragStarted = new WeakSet<Event>();

export function startWindowDrag(event: ReactPointerEvent<HTMLElement>): void {
  if (event.button !== 0) return;
  const target = event.target as HTMLElement | null;
  if (target?.closest('button, a, input, select, textarea, [role="button"]')) return;
  const internals = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
  if (!internals) return;
  if (dragStarted.has(event.nativeEvent)) return;
  dragStarted.add(event.nativeEvent);
  void internals.invoke('plugin:window|start_dragging').catch((error: unknown) => {
    console.error('窗口拖动失败', error);
  });
}
