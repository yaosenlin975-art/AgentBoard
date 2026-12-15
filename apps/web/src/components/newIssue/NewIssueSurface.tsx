/** 单一表单的两种承载：浏览器 Modal / 独立原生窗内无蒙层 surface。 */
import { useEffect, useRef, type ReactNode } from 'react';
import { Modal } from '../ui/Modal';
import { startWindowDrag } from '../../lib/windowDrag';

export function NewIssueSurface({ open, standalone, onClose, children, closeOnEscape = true }: {
  open: boolean; standalone: boolean; onClose: () => void; children: ReactNode; closeOnEscape?: boolean;
}) {
  const root = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open || !standalone) return;
    root.current?.querySelector<HTMLElement>('input, textarea, select, button')?.focus();
    const escape = (event: KeyboardEvent) => {
      if (closeOnEscape && event.key === 'Escape' && !event.defaultPrevented) close.current();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [open, standalone, closeOnEscape]);
  if (!standalone) return <Modal open={open} title="新建任务" onClose={onClose} size="xl" scrollable layer={60}>{children}</Modal>;
  if (!open) return null;
  return (
    <section ref={root} aria-label="新建任务" className="mx-auto flex min-h-full w-full max-w-3xl flex-col bg-surface-page p-5 text-ink">
      <header onPointerDown={startWindowDrag} data-tauri-drag-region="deep" className="mb-5 flex items-center justify-between select-none">
        <h1 data-tauri-drag-region="deep" className="text-lg font-semibold">新建任务</h1>
        <button type="button" aria-label="关闭" data-testid="new-issue-window-close" onClick={onClose} className="rounded px-2 py-1 text-sm text-ink-3 hover:text-ink">关闭</button>
      </header>
      {children}
    </section>
  );
}
