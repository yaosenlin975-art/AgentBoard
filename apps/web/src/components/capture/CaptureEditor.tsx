/**
 * 截图标注编辑器（卡 8b725e09 小面板起步；卡 d14ac627 加选中/改色/图标工具；卡 21532a1c 改微信式全屏 1:1）：
 * 整屏快照铺满全屏编辑层 + 选区遮罩/红框/8 手柄/尺寸标签 + 标注（可选中/移动/缩放/删除/Ctrl+Z）→ 前端裁切确认。
 *
 * 尺寸口径：
 * - `image` 是 pngDataUrl 图片自身的物理像素尺寸（naturalWidth/Height），也是 canvas 位图尺寸、
 *   四块遮罩、红框、8 个手柄、标注坐标与 confirm() 裁切的唯一坐标系；
 * - `selection` 是同一坐标系下的初始选区；
 * - 窗口本就覆盖整个虚拟桌面（capture.rs 按物理像素建窗），显示尺寸 = 视口尺寸，
 *   scale = 视口/图片 = 1/dpr，画布与桌面像素 1:1 对齐；指针坐标按 canvas boundingRect 折算回图片像素。
 *
 * 壳侧 payload 的 width/height 是「选区尺寸」而不是整屏尺寸，这里不接收，
 * 避免把整屏快照塞进一块选区大小的画布（白屏根因）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CaptureImageSize, CaptureSelectionRect } from '../../lib/captureBridge';
import { drawAnnotation, rectFromDrag, type Annotation, type Point, type Tool } from './annotations';
import { ANNOTATION_COLORS, ANNOTATION_WIDTHS, ColorSwatches, ToolButtons, WidthSwatches } from './AnnotationToolbar';
import { AnnotationSelectionOverlay, isEditableTarget } from './AnnotationSelectionOverlay';
import { useAnnotationEditing } from './useAnnotationEditing';

interface Props {
  imageSrc: string;
  image: CaptureImageSize;
  selection: CaptureSelectionRect;
  onConfirm: (pngDataUrl: string, size: CaptureImageSize) => void;
  onCancel: () => void;
}

const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const;
type Handle = typeof HANDLES[number];
const MIN_SIZE = 10;
const TEXT_SIZE_CSS = 16;
/** 工具栏在图片显示尺寸内的最大宽度，用于把工具栏夹在可视范围内。 */
const TOOLBAR_MAX_WIDTH = 520;
const TOOLBAR_HEIGHT = 40;
const TOOLBAR_GAP = 12;
/** 命中容差（图片像素）：太紧则细箭头、单行文字点不中。 */
const HIT_TOLERANCE = 6;

/** 等比缩放到视口内（不设 1 上限：全屏编辑层要与桌面像素 1:1 对齐，DPI 缩放下 scale = 1/dpr）。 */
export function fitDisplay(image: CaptureImageSize, viewport: CaptureImageSize): CaptureImageSize {
  if (image.width <= 0 || image.height <= 0) return { width: 0, height: 0 };
  const scale = Math.min(viewport.width / image.width, viewport.height / image.height);
  const safe = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return { width: Math.round(image.width * safe), height: Math.round(image.height * safe) };
}

/** 编辑层可用 CSS 尺寸：窗口即虚拟桌面，直接取视口（卡 21532a1c 全屏 1:1）。 */
function windowViewportSize(): CaptureImageSize {
  const viewportWidth = window.innerWidth > 0 ? window.innerWidth : 1280;
  const viewportHeight = window.innerHeight > 0 ? window.innerHeight : 720;
  return { width: Math.max(160, viewportWidth), height: Math.max(120, viewportHeight) };
}

function resizeRect(rect: CaptureSelectionRect, handle: Handle, dx: number, dy: number): CaptureSelectionRect {
  let { x, y, width, height } = rect;
  if (handle.includes('w')) { x += dx; width -= dx; }
  if (handle.includes('e')) width += dx;
  if (handle.includes('n')) { y += dy; height -= dy; }
  if (handle.includes('s')) height += dy;
  if (width < MIN_SIZE) { if (handle.includes('w')) x -= MIN_SIZE - width; width = MIN_SIZE; }
  if (height < MIN_SIZE) { if (handle.includes('n')) y -= MIN_SIZE - height; height = MIN_SIZE; }
  return { x, y, width, height };
}

function clampRect(rect: CaptureSelectionRect, image: CaptureImageSize): CaptureSelectionRect {
  const width = Math.min(Math.max(MIN_SIZE, rect.width), image.width);
  const height = Math.min(Math.max(MIN_SIZE, rect.height), image.height);
  return {
    x: Math.min(Math.max(0, rect.x), Math.max(0, image.width - width)),
    y: Math.min(Math.max(0, rect.y), Math.max(0, image.height - height)),
    width,
    height,
  };
}

/** 把标注坐标整体平移到裁切后画布（confirm 裁切用）。 */
function shiftAnnotation(annotation: Annotation, dx: number, dy: number): Annotation {
  if (annotation.type === 'arrow') {
    return { ...annotation, x1: annotation.x1 - dx, y1: annotation.y1 - dy, x2: annotation.x2 - dx, y2: annotation.y2 - dy };
  }
  if (annotation.type === 'pen') {
    return { ...annotation, points: annotation.points.map((p) => ({ x: p.x - dx, y: p.y - dy })) };
  }
  return { ...annotation, x: annotation.x - dx, y: annotation.y - dy };
}

export function CaptureEditor({ imageSrc, image, selection, onConfirm, onCancel }: Props) {
  const [rect, setRect] = useState<CaptureSelectionRect>(() => clampRect(selection, image));
  const [tool, setTool] = useState<Tool | null>(null);
  const [color, setColor] = useState<string>(ANNOTATION_COLORS[0]);
  const [stroke, setStroke] = useState<number>(ANNOTATION_WIDTHS[1]);
  const editor = useAnnotationEditing(HIT_TOLERANCE);
  const [draft, setDraft] = useState<Annotation | null>(null);
  const [editing, setEditing] = useState<{ point: Point; value: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [viewport, setViewport] = useState<CaptureImageSize>(windowViewportSize);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const modeRef = useRef<'select' | 'move' | Handle | 'draw' | 'annotation'>('select');
  const startRef = useRef<Point | null>(null);
  const rectRef = useRef(rect);
  const { annotations } = editor;

  const display = useMemo(() => fitDisplay(image, viewport), [image, viewport]);
  const scaleX = image.width > 0 ? display.width / image.width : 1;
  const scaleY = image.height > 0 ? display.height / image.height : 1;

  useEffect(() => {
    const onResize = (): void => setViewport(windowViewportSize());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // 卡 21532a1c 第 1c 条：Ctrl+Z 撤销——有选中先撤销选中，否则撤最后一条；文字输入时不抢。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'z') return;
      if (isEditableTarget(event.target)) return;
      event.preventDefault();
      editor.undo();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editor]);

  useEffect(() => {
    const target = new Image();
    target.onload = () => {
      imageRef.current = target;
      setLoaded(true);
      setError(null);
    };
    target.onerror = () => {
      imageRef.current = null;
      setLoaded(false);
      setError('截图解码失败，请关闭后重新截图');
    };
    target.src = imageSrc;
    return () => {
      target.onload = null;
      target.onerror = null;
    };
  }, [imageSrc]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return;
    // 位图尺寸恒等于图片自身像素：遮罩、红框、标注都按同一坐标系绘制。
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d');
    if (ctx === null) return;
    ctx.clearRect(0, 0, image.width, image.height);
    if (imageRef.current !== null) ctx.drawImage(imageRef.current, 0, 0);
    ctx.fillStyle = 'rgba(15,23,42,.48)';
    for (const area of [
      { x: 0, y: 0, width: image.width, height: rect.y },
      { x: 0, y: rect.y, width: rect.x, height: rect.height },
      { x: rect.x + rect.width, y: rect.y, width: image.width - rect.x - rect.width, height: rect.height },
      { x: 0, y: rect.y + rect.height, width: image.width, height: image.height - rect.y - rect.height },
    ]) {
      if (area.width > 0 && area.height > 0) ctx.fillRect(area.x, area.y, area.width, area.height);
    }
    ctx.strokeStyle = '#dc2626';
    ctx.lineWidth = Math.max(2, Math.round(2 / (scaleX || 1)));
    ctx.strokeRect(rect.x, rect.y, rect.width, rect.height);
    for (const annotation of annotations) drawAnnotation(ctx, annotation);
    if (draft !== null) drawAnnotation(ctx, draft);
  }, [annotations, draft, image.height, image.width, rect, scaleX]);

  useEffect(() => {
    draw();
  }, [draw, loaded]);

  const localPoint = (event: React.PointerEvent<HTMLElement>): Point => {
    const box = canvasRef.current?.getBoundingClientRect();
    if (box === undefined || box.width <= 0 || box.height <= 0) return { x: 0, y: 0 };
    return {
      x: (event.clientX - box.left) * image.width / box.width,
      y: (event.clientY - box.top) * image.height / box.height,
    };
  };

  const onPointerDown = (event: React.PointerEvent<HTMLElement>) => {
    const point = localPoint(event);
    // 文字工具不设指针捕获：输入框要接住后续的点击与键盘，捕获会让指针事件黏在画布上。
    if (tool === 'text') {
      if (event.button !== 0) return;
      // 保留输入框焦点，阻止兼容 mousedown 将焦点移回画布并触发空提交。
      event.preventDefault();
      startRef.current = null;
      modeRef.current = 'select';
      setEditing({ point, value: '' });
      return;
    }
    event.currentTarget.setPointerCapture?.(event.pointerId);
    startRef.current = point;
    rectRef.current = rect;
    const handle = (event.target as HTMLElement).dataset.handle as Handle | undefined;
    if (tool !== null) modeRef.current = 'draw';
    // 选区手柄优先于标注命中：两者重叠时点手柄是要改选区大小，不是挪标注。
    else if (handle !== undefined) modeRef.current = handle;
    else if (editor.beginDrag(point)) modeRef.current = 'annotation';
    else if (point.x >= rect.x && point.x <= rect.x + rect.width && point.y >= rect.y && point.y <= rect.y + rect.height) modeRef.current = 'move';
    else modeRef.current = 'select';
  };

  const onPointerMove = (event: React.PointerEvent<HTMLElement>) => {
    const start = startRef.current;
    if (start === null) return;
    const point = localPoint(event);
    if (modeRef.current === 'draw') {
      if (tool === 'arrow') setDraft({ type: 'arrow', x1: start.x, y1: start.y, x2: point.x, y2: point.y, color, lineWidth: stroke });
      else if (tool === 'pen') setDraft((current) => {
        // 卡 21532a1c：画笔沿拖拽轨迹采点；首点在 pointerDown 落，后续逐点追加。
        if (current === null || current.type !== 'pen') return { type: 'pen', points: [start, point], color, lineWidth: stroke };
        return { ...current, points: [...current.points, point] };
      });
      else if (tool === 'ellipse' || tool === 'rect') setDraft({ type: tool, ...rectFromDrag(start, point), color, lineWidth: stroke });
      return;
    }
    if (modeRef.current === 'annotation') {
      editor.dragTo(point);
      return;
    }
    if (modeRef.current === 'select') {
      const dragged = rectFromDrag(start, point);
      setRect(clampRect({ ...dragged, width: dragged.w, height: dragged.h }, image));
      return;
    }
    if (modeRef.current === 'move') {
      setRect(clampRect({
        ...rectRef.current,
        x: rectRef.current.x + point.x - start.x,
        y: rectRef.current.y + point.y - start.y,
      }, image));
      return;
    }
    setRect(clampRect(resizeRect(rectRef.current, modeRef.current, point.x - start.x, point.y - start.y), image));
  };

  const onPointerUp = () => {
    const start = startRef.current;
    startRef.current = null;
    if (modeRef.current === 'annotation') {
      modeRef.current = 'select';
      editor.endDrag();
      return;
    }
    if (modeRef.current === 'draw') {
      modeRef.current = 'select';
      // 文字工具靠指针位置落点，不依赖拖拽出来的 draft（点击不移动也必须有输入框）。
      if (tool === 'text') {
        setDraft(null);
        return;
      }
      if (draft === null) return;
      editor.add(draft);
      // 卡 35636ebe：落成后留在当前涂鸦工具，方便连续标注；切工具仍由工具栏显式操作。
      setDraft(null);
      return;
    }
    if (modeRef.current !== 'select') { modeRef.current = 'select'; return; }
    setRect((current) => current.width < MIN_SIZE || current.height < MIN_SIZE ? clampRect(selection, image) : current);
  };

  const commitText = () => {
    if (editing === null) return;
    const text = editing.value.trim();
    if (text !== '') {
      editor.add({
        type: 'text',
        x: editing.point.x,
        y: editing.point.y,
        text,
        color,
        lineWidth: stroke,
        fontSize: Math.max(12, Math.round(TEXT_SIZE_CSS / (scaleX || 1))),
      });
      // 卡 35636ebe：文字落成也留在文字工具（与画笔/框选同口径），不再自动回选择工具。
    }
    setEditing(null);
  };

  /** 纯前端裁切：图片 → 选区尺寸画布，标注按 -rect.x/-rect.y 平移叠加。 */
  const confirm = () => {
    setError(null);
    const source = imageRef.current;
    if (source === null) {
      setError('截图尚未加载完成，请稍后重试');
      return;
    }
    const cropped = clampRect(rect, image);
    const width = Math.max(1, Math.round(cropped.width));
    const height = Math.max(1, Math.round(cropped.height));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (ctx === null) {
      setError('画布不可用，无法导出截图');
      return;
    }
    try {
      ctx.drawImage(source, cropped.x, cropped.y, width, height, 0, 0, width, height);
      for (const annotation of annotations) drawAnnotation(ctx, shiftAnnotation(annotation, cropped.x, cropped.y));
      onConfirm(canvas.toDataURL('image/png'), { width, height });
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const toolbarTop = Math.max(0, Math.min(display.height - TOOLBAR_HEIGHT, (rect.y + rect.height + TOOLBAR_GAP) * scaleY));
  const toolbarLeft = Math.max(0, Math.min(display.width - TOOLBAR_MAX_WIDTH, rect.x * scaleX));

  return (
    <div data-testid="capture-editor" className="fixed inset-0 overflow-hidden">
      <div className="relative h-full w-full">
          <canvas
            ref={canvasRef}
            data-testid="capture-editor-canvas"
            aria-label="截图标注画布"
            style={{ width: display.width, height: display.height }}
            className="block touch-none cursor-crosshair"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
          />
          {/* 卡 21532a1c：选区尺寸标签（图片物理像素），微信式悬在选区左上角外。 */}
          <div
            data-testid="capture-editor-size"
            aria-hidden="true"
            className="pointer-events-none absolute z-10 rounded bg-surface-card px-1.5 py-0.5 text-xs font-medium text-ink shadow"
            style={{ left: rect.x * scaleX, top: Math.max(0, rect.y * scaleY - 22) }}
          >
            {Math.round(rect.width)} x {Math.round(rect.height)}
          </div>
          {tool === null && HANDLES.map((handle) => {
            const left = rect.x + (handle.includes('w') ? 0 : handle.includes('e') ? rect.width : rect.width / 2);
            const top = rect.y + (handle.includes('n') ? 0 : handle.includes('s') ? rect.height : rect.height / 2);
            return (
              <span
                key={handle}
                data-handle={handle}
                aria-hidden="true"
                className="absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white bg-red-500"
                style={{ left: left * scaleX, top: top * scaleY }}
                onPointerDown={onPointerDown}
                // 卡 ea74a4c5：手柄只声明 pointerdown，捕获后 move/up 仍派回手柄；
                // 不接住并冒泡到画布的话，拖手柄只动一下就被 pointerup 提前收尾（缩放不跟手）。
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
              />
            );
          })}
          {editor.selectedAnnotation !== null && (
            <AnnotationSelectionOverlay
              annotation={editor.selectedAnnotation}
              scaleX={scaleX}
              scaleY={scaleY}
              toPoint={localPoint}
              onHandleDown={editor.beginResize}
              onDrag={editor.dragTo}
              onDragEnd={editor.endDrag}
              onColorChange={(next) => {
                setColor(next);
                editor.setSelectedColor(next);
              }}
              onDelete={editor.remove}
            />
          )}
          {editing !== null && (
            <input
              data-testid="capture-editor-text-input"
              autoFocus
              value={editing.value}
              placeholder="输入文字后回车"
              onBlur={commitText}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur();
                if (event.key === 'Escape') setEditing(null);
              }}
              onChange={(event) => setEditing({ ...editing, value: event.target.value })}
              className="absolute rounded border border-accent bg-white px-1.5 py-1 text-sm text-neutral-900"
              style={{ left: editing.point.x * scaleX, top: editing.point.y * scaleY }}
            />
          )}
          <div
            data-testid="capture-editor-toolbar"
            role="toolbar"
            aria-label="标注工具栏"
            className="absolute z-10 flex flex-wrap items-center gap-1 rounded-lg bg-surface-card p-1.5 shadow-xl"
            style={{ left: toolbarLeft, top: toolbarTop, maxWidth: TOOLBAR_MAX_WIDTH }}
          >
            <ToolButtons tool={tool} onSelect={setTool} />
            <span className="mx-0.5 h-5 w-px bg-hairline" aria-hidden="true" />
            <ColorSwatches value={color} onChange={setColor} testIdPrefix="capture-editor-color" />
            <WidthSwatches value={stroke} onChange={setStroke} testIdPrefix="capture-editor-width" />
            <span className="mx-0.5 h-5 w-px bg-hairline" aria-hidden="true" />
            <button
              type="button"
              data-testid="capture-editor-cancel"
              onClick={onCancel}
              aria-label="取消截图"
              title="取消截图"
              className="flex size-7 items-center justify-center rounded-full bg-red-500 text-white ab-transition hover:bg-red-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none"
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
            <button
              type="button"
              data-testid="capture-editor-confirm"
              onClick={confirm}
              disabled={!loaded}
              aria-label="完成截图"
              title="完成截图"
              className="flex size-7 items-center justify-center rounded-full bg-emerald-600 text-white ab-transition hover:bg-emerald-500 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none"
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4 12.5l5 5L20 7" />
              </svg>
            </button>
          </div>
          {error !== null && (
            <p data-testid="capture-editor-error" role="alert" className="absolute bottom-2 left-2 right-2 rounded bg-red-600/90 px-2 py-1 text-xs text-white">
              {error}
            </p>
          )}
      </div>
    </div>
  );
}
