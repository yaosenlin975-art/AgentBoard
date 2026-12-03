/**
 * P3-16 可撤销 toast（UndoToast.tsx）：10s（可传）窗口内撤销回调触发并消失；超时自动消失、撤销不触发。
 */
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { UndoToast } from '../components/ui/UndoToast';

describe('UndoToast', () => {
  it('窗口内点撤销：onUndo 触发、toast 消失', () => {
    const onUndo = vi.fn();
    const onDone = vi.fn();
    render(<UndoToast message="已归档「demo」" onUndo={onUndo} onDone={onDone} durationMs={10_000} />);
    expect(screen.getByTestId('undo-toast')).toBeInTheDocument();
    expect(screen.getByTestId('undo-toast-message')).toHaveTextContent('已归档「demo」');
    fireEvent.click(screen.getByTestId('undo-toast-undo'));
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('undo-toast')).not.toBeInTheDocument();
  });

  it('超时：自动消失，onDone 触发，onUndo 不触发', () => {
    vi.useFakeTimers();
    try {
      const onUndo = vi.fn();
      const onDone = vi.fn();
      render(<UndoToast message="x" onUndo={onUndo} onDone={onDone} durationMs={10_000} />);
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      expect(screen.queryByTestId('undo-toast')).not.toBeInTheDocument();
      expect(onDone).toHaveBeenCalledTimes(1);
      expect(onUndo).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('窗口内不消失（durationMs 未到）', () => {
    vi.useFakeTimers();
    try {
      render(<UndoToast message="x" onUndo={vi.fn()} durationMs={10_000} />);
      act(() => {
        vi.advanceTimersByTime(9_999);
      });
      expect(screen.getByTestId('undo-toast')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});
