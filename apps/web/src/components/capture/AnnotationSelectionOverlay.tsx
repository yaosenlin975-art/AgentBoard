/**
 * 选中标注的浮层（卡 d14ac627）：虚线外框 + 缩放手柄 + 改色/删除。
 *
 * 浮层是 DOM 而不是画布笔迹：导出走离屏 canvas 只画 drawAnnotation，选中框与手柄
 * 天然进不了导出图，预览与导出仍共用同一份标注数据。坐标由图片像素 × scale 折算成 CSS 像素。
 */
import { useEffect, type PointerEvent as ReactPointerEvent } from 'react';
import { annotationBounds, annotationHandles, type Annotation, type Handle, type Point } from './annotations';
import { ColorSwatches } from './AnnotationToolbar';

const HANDLE_CURSOR: Record<Handle, string> = {
  nw: 'nwse-resize',
  se: 'nwse-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
  n: 'ns-resize',
  s: 'ns-resize',
  e: 'ew-resize',
  w: 'ew-resize',
  start: 'crosshair',
  end: 'crosshair',
};

/** 输入框/可编辑目标内不抢全局快捷键（Delete/Ctrl+Z 共用口径）。 */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable;
}

export interface AnnotationSelectionOverlayProps {
  annotation: Annotation;
  scaleX: number;
  scaleY: number;
  toPoint: (event: ReactPointerEvent<HTMLElement>) => Point;
  onHandleDown: (handle: Handle) => void;
  onDrag: (point: Point) => void;
  onDragEnd: () => void;
  onColorChange: (color: string) => void;
  onDelete: () => void;
}

export function AnnotationSelectionOverlay({
  annotation,
  scaleX,
  scaleY,
  toPoint,
  onHandleDown,
  onDrag,
  onDragEnd,
  onColorChange,
  onDelete,
}: AnnotationSelectionOverlayProps) {
  const bounds = annotationBounds(annotation);
  const handles = annotationHandles(annotation);
  const left = bounds.x * scaleX;
  const top = bounds.y * scaleY;

  // 删除键：浮层只在有选中时挂载，输入框打字时不抢 Delete/Backspace。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Delete' && event.key !== 'Backspace') return;
      if (isEditableTarget(event.target)) return;
      event.preventDefault();
      onDelete();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onDelete]);

  return (
    <>
      <div
        data-testid="capture-selection-box"
        aria-hidden="true"
        className="pointer-events-none absolute border border-dashed border-accent"
        style={{ left, top, width: Math.max(1, bounds.w * scaleX), height: Math.max(1, bounds.h * scaleY) }}
      />
      {handles.map(({ handle, point }) => (
        <span
          key={handle}
          data-testid={`capture-selection-handle-${handle}`}
          data-handle={handle}
          role="presentation"
          onPointerDown={(event) => {
            event.stopPropagation();
            event.currentTarget.setPointerCapture?.(event.pointerId);
            onHandleDown(handle);
          }}
          onPointerMove={(event) => {
            if (event.buttons === 0) return;
            onDrag(toPoint(event));
          }}
          onPointerUp={() => onDragEnd()}
          onPointerCancel={() => onDragEnd()}
          className="absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white bg-accent shadow"
          style={{ left: point.x * scaleX, top: point.y * scaleY, cursor: HANDLE_CURSOR[handle] }}
        />
      ))}
      <div
        data-testid="capture-selection-tools"
        role="group"
        aria-label="选中的标注"
        className="absolute z-20 flex items-center gap-1 rounded-lg border border-hairline bg-surface-card p-1 shadow-lg"
        // 贴顶时把色板翻到框内，避免被画布上缘裁掉
        style={{ left, top: top >= 30 ? top - 28 : top + 4 }}
      >
        <ColorSwatches value={annotation.color} onChange={onColorChange} testIdPrefix="capture-selection-color" />
        <span className="mx-0.5 h-4 w-px bg-hairline" aria-hidden="true" />
        <button
          type="button"
          data-testid="capture-selection-delete"
          aria-label="删除标注"
          title="删除标注（Delete）"
          onClick={onDelete}
          className="flex size-5 items-center justify-center rounded text-red-600 hover:bg-red-600/10 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent dark:text-red-400"
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round">
            <path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12M10 11v5M14 11v5" />
          </svg>
        </button>
      </div>
    </>
  );
}
