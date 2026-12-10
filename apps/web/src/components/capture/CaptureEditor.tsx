/**
 * 截图标注编辑器（卡 8b725e09）：整屏快照铺满画布 + 选区遮罩/红框/8 手柄 + 标注 → 前端裁切确认。
 *
 * 尺寸口径：
 * - `image` 是 pngDataUrl 图片自身的物理像素尺寸（naturalWidth/Height），也是 canvas 位图尺寸、
 *   四块遮罩、红框、8 个手柄、标注坐标与 confirm() 裁切的唯一坐标系；
 * - `selection` 是同一坐标系下的初始选区；
 * - CSS 显示尺寸按视口等比缩放（不放大），指针坐标再乘回图片像素。
 *
 * 壳侧 payload 的 width/height 是「选区尺寸」而不是整屏尺寸，这里不接收，
 * 避免把整屏快照塞进一块选区大小的画布（白屏根因）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CaptureImageSize, CaptureSelectionRect } from '../../lib/captureBridge';
import { BUTTON_PRIMARY, BUTTON_SECONDARY } from '../ui/buttonStyles';
import { drawAnnotation, rectFromDrag, type Annotation, type Point, type Tool } from './annotations';

interface Props {
  imageSrc: string;
  image: CaptureImageSize;
  selection: CaptureSelectionRect;
  onConfirm: (pngDataUrl: string, size: CaptureImageSize) => void;
  onCancel: () => void;
}

const TOOLS: { tool: Tool; label: string }[] = [
  { tool: 'ellipse', label: '圈选' },
  { tool: 'rect', label: '框选' },
  { tool: 'text', label: '文字' },
  { tool: 'arrow', label: '箭头' },
];
const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const;
type Handle = typeof HANDLES[number];
const MIN_SIZE = 10;
const COLOR = '#ef4444';
const WIDTH = 4;
const TEXT_SIZE_CSS = 16;
/** 工具栏在图片显示尺寸内的最大宽度，用于把工具栏夹在可视范围内。 */
const TOOLBAR_MAX_WIDTH = 320;
const TOOLBAR_HEIGHT = 48;
const TOOLBAR_GAP = 12;

/** 等比缩放到视口内（不放大），返回图片的 CSS 显示尺寸。 */
export function fitDisplay(image: CaptureImageSize, viewport: CaptureImageSize): CaptureImageSize {
  if (image.width <= 0 || image.height <= 0) return { width: 0, height: 0 };
  const scale = Math.min(viewport.width / image.width, viewport.height / image.height, 1);
  const safe = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return { width: Math.round(image.width * safe), height: Math.round(image.height * safe) };
}

function viewportSize(): CaptureImageSize {
  return {
    width: window.innerWidth > 0 ? window.innerWidth : 1280,
    height: window.innerHeight > 0 ? window.innerHeight : 720,
  };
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
  return { ...annotation, x: annotation.x - dx, y: annotation.y - dy };
}

export function CaptureEditor({ imageSrc, image, selection, onConfirm, onCancel }: Props) {
  const [rect, setRect] = useState<CaptureSelectionRect>(() => clampRect(selection, image));
  const [tool, setTool] = useState<Tool | null>(null);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [draft, setDraft] = useState<Annotation | null>(null);
  const [editing, setEditing] = useState<{ point: Point; value: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [viewport, setViewport] = useState<CaptureImageSize>(viewportSize);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const modeRef = useRef<'select' | 'move' | Handle | 'draw'>('select');
  const startRef = useRef<Point | null>(null);
  const rectRef = useRef(rect);
  rectRef.current = rect;

  const display = useMemo(() => fitDisplay(image, viewport), [image, viewport]);
  const scaleX = image.width > 0 ? display.width / image.width : 1;
  const scaleY = image.height > 0 ? display.height / image.height : 1;

  useEffect(() => {
    const onResize = (): void => setViewport(viewportSize());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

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
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const point = localPoint(event);
    startRef.current = point;
    const handle = (event.target as HTMLElement).dataset.handle as Handle | undefined;
    if (tool !== null) modeRef.current = 'draw';
    else if (handle !== undefined) modeRef.current = handle;
    else if (point.x >= rect.x && point.x <= rect.x + rect.width && point.y >= rect.y && point.y <= rect.y + rect.height) modeRef.current = 'move';
    else modeRef.current = 'select';
  };

  const onPointerMove = (event: React.PointerEvent<HTMLElement>) => {
    const start = startRef.current;
    if (start === null) return;
    const point = localPoint(event);
    if (modeRef.current === 'draw') {
      if (tool === 'arrow') setDraft({ type: 'arrow', x1: start.x, y1: start.y, x2: point.x, y2: point.y, color: COLOR, lineWidth: WIDTH });
      else if (tool === 'ellipse' || tool === 'rect') setDraft({ type: tool, ...rectFromDrag(start, point), color: COLOR, lineWidth: WIDTH });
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
    if (modeRef.current === 'draw') {
      modeRef.current = 'select';
      if (draft === null) return;
      if (tool === 'text') setEditing({ point: start ?? { x: rect.x, y: rect.y }, value: '' });
      else setAnnotations((current) => [...current, draft]);
      setDraft(null);
      return;
    }
    if (modeRef.current !== 'select') { modeRef.current = 'select'; return; }
    setRect((current) => current.width < MIN_SIZE || current.height < MIN_SIZE ? clampRect(selection, image) : current);
  };

  const commitText = () => {
    if (editing === null) return;
    if (editing.value.trim() !== '') {
      setAnnotations((current) => [...current, {
        type: 'text',
        x: editing.point.x,
        y: editing.point.y,
        text: editing.value,
        color: COLOR,
        lineWidth: WIDTH,
        fontSize: Math.max(12, Math.round(TEXT_SIZE_CSS / (scaleX || 1))),
      }]);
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
    <div data-testid="capture-editor" className="fixed inset-0 flex items-center justify-center overflow-hidden bg-black">
      <div className="relative" style={{ width: display.width, height: display.height }}>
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
            />
          );
        })}
        {editing !== null && (
          <input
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
          className="absolute z-10 flex items-center gap-1 rounded-lg bg-surface-card p-1.5 shadow-xl"
          style={{ left: toolbarLeft, top: toolbarTop }}
        >
          {TOOLS.map((item) => (
            <button
              key={item.tool}
              type="button"
              data-testid={`capture-tool-${item.tool}`}
              aria-pressed={tool === item.tool}
              onClick={() => setTool((current) => current === item.tool ? null : item.tool)}
              className={tool === item.tool ? `${BUTTON_PRIMARY} h-7 px-2` : `${BUTTON_SECONDARY} h-7 px-2`}
            >
              {item.label}
            </button>
          ))}
          <span className="mx-0.5 h-5 w-px bg-hairline" aria-hidden="true" />
          <button type="button" data-testid="capture-editor-confirm" className={`${BUTTON_PRIMARY} h-7 px-2`} onClick={confirm} disabled={!loaded}>
            确定
          </button>
          <button type="button" data-testid="capture-editor-cancel" className={`${BUTTON_SECONDARY} h-7 px-2`} onClick={onCancel}>
            取消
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
