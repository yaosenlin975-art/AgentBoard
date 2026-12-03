/**
 * UNDO-TOAST：可撤销操作提示条（右下角，固定 10s 窗口）。
 *
 * 口径：
 * - 只负责展示与撤销/超时两个出口；撤销动作由调用方提供（服务端回滚语义调用方定）；
 * - 超时或点撤销后自隐藏并回调 onDone（调用方清状态）；
 * - 不排队、不堆叠：同一时刻至多一条（调用方持单个状态即可）。
 */
import { useCallback, useEffect, useRef, useState } from 'react';

/** 撤销窗口时长（蓝图 P3-16：10s） */
export const UNDO_TOAST_MS = 10_000;

export function UndoToast({
  message,
  onUndo,
  onDone,
  durationMs = UNDO_TOAST_MS,
}: {
  message: string;
  /** 点「撤销」时执行（不含收起自身） */
  onUndo: () => void;
  /** 撤销或超时后的收尾（调用方清理状态） */
  onDone?: () => void;
  durationMs?: number;
}) {
  const [visible, setVisible] = useState(true);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;
  const finish = useCallback(() => {
    setVisible(false);
    onDoneRef.current?.();
  }, []);
  useEffect(() => {
    if (!visible) return undefined;
    const timer = window.setTimeout(finish, durationMs);
    return () => window.clearTimeout(timer);
  }, [visible, durationMs, finish]);
  if (!visible) return null;
  return (
    <div
      data-testid="undo-toast"
      role="status"
      className="fixed bottom-4 right-4 z-50 flex items-center gap-2 rounded-md border border-hairline bg-surface-raised px-3 py-2 text-sm text-ink shadow-lg"
    >
      <span data-testid="undo-toast-message">{message}</span>
      <button
        type="button"
        data-testid="undo-toast-undo"
        onClick={() => {
          onUndo();
          finish();
        }}
        className="rounded border border-hairline bg-surface-card px-2 py-0.5 text-xs font-medium text-accent transition-colors duration-150 hover:bg-accent-soft motion-reduce:transition-none"
      >
        撤销
      </button>
    </div>
  );
}
