/**
 * 截屏标注画布（卡 30f2a3f1；卡 d14ac627 加选中/改色/图标工具）：底图铺满 + 圈/框/文字/箭头 + 撤销/清除 + 导出 PNG。
 *
 * 尺寸口径：`width` / `height` 是选区物理像素，也是 canvas 的位图尺寸；预览的 CSS 尺寸
 * 按 `devicePixelRatio` 折算，指针坐标再乘回物理像素。导出走一块同尺寸离屏 canvas，
 * 与预览共用 drawAnnotation，所以导出的像素尺寸恒等于选区、标注位置与预览一致；
 * 选中框与手柄是 DOM 浮层，不参与 canvas 绘制，因此进不了导出图。
 *
 * 壳层只依赖 props 契约（imageSrc/width/height/onExport/onCancel），不依赖这里的实现。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { BUTTON_PRIMARY, BUTTON_SECONDARY } from '../ui/buttonStyles';
import { drawAnnotation, rectFromDrag, type Annotation, type Point, type Tool } from './annotations';
import { ANNOTATION_COLORS, ANNOTATION_WIDTHS, ColorSwatches, ToolButtons, WidthSwatches } from './AnnotationToolbar';
import { AnnotationSelectionOverlay } from './AnnotationSelectionOverlay';
import { useAnnotationEditing } from './useAnnotationEditing';

export interface CaptureAnnotatorProps {
  /** 底图：data URL 或 blob URL（冻结层裁出的选区截图） */
  imageSrc: string;
  /** 选区物理像素宽 */
  width: number;
  /** 选区物理像素高 */
  height: number;
  onExport: (pngDataUrl: string) => void;
  onCancel: () => void;
  devicePixelRatio?: number;
}

/** 小于这个物理像素的拖拽当误触，不进撤销栈 */
const MIN_DRAG = 2;
const TEXT_SIZE_CSS = 16;
/** 命中容差（CSS 像素）：太紧则细箭头、单行文字点不中 */
const HIT_TOLERANCE_CSS = 6;

interface Editing {
  point: Point;
  left: number;
  top: number;
  value: string;
}

function buildFigure(tool: Tool, from: Point, to: Point, color: string, lineWidth: number): Annotation {
  if (tool === 'arrow') return { type: 'arrow', x1: from.x, y1: from.y, x2: to.x, y2: to.y, color, lineWidth };
  return { type: tool === 'ellipse' ? 'ellipse' : 'rect', ...rectFromDrag(from, to), color, lineWidth };
}

function isMeaningful(ann: Annotation): boolean {
  if (ann.type === 'arrow') return Math.hypot(ann.x2 - ann.x1, ann.y2 - ann.y1) >= MIN_DRAG;
  if (ann.type === 'text') return true;
  if (ann.type === 'pen') return ann.points.length >= 2;
  return ann.w >= MIN_DRAG || ann.h >= MIN_DRAG;
}

export function CaptureAnnotator({ imageSrc, width, height, onExport, onCancel, devicePixelRatio }: CaptureAnnotatorProps) {
  const dpr = (devicePixelRatio ?? (typeof window === 'undefined' ? 1 : window.devicePixelRatio)) || 1;
  const [tool, setTool] = useState<Tool | null>('rect');
  const [color, setColor] = useState<string>(ANNOTATION_COLORS[0]);
  const [stroke, setStroke] = useState<number>(ANNOTATION_WIDTHS[1]);
  const editor = useAnnotationEditing(HIT_TOLERANCE_CSS * dpr);
  const [draft, setDraft] = useState<Annotation | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const startRef = useRef<Point | null>(null);
  const lineWidth = stroke * dpr;
  const { annotations } = editor;

  useEffect(() => {
    const img = new Image();
    img.onload = () => setImage(img);
    img.src = imageSrc;
    return () => {
      img.onload = null;
    };
  }, [imageSrc]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return;
    const ctx = canvas.getContext('2d');
    if (ctx === null) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (image !== null && image.complete && image.naturalWidth > 0) ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const ann of annotations) drawAnnotation(ctx, ann);
    if (draft !== null) drawAnnotation(ctx, draft);
  }, [annotations, draft, image]);

  useEffect(() => {
    draw();
  }, [draw]);

  const pointFromClient = (clientX: number, clientY: number): Point => {
    const canvas = canvasRef.current;
    if (canvas === null) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const scaleX = rect.width > 0 ? canvas.width / rect.width : 1;
    const scaleY = rect.height > 0 ? canvas.height / rect.height : 1;
    return { x: (clientX - rect.left) * scaleX, y: (clientY - rect.top) * scaleY };
  };

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const point = pointFromClient(event.clientX, event.clientY);
    if (tool === 'text') {
      if (event.button !== 0) return;
      // 保留输入框焦点，阻止兼容 mousedown 将焦点移回画布并触发空提交。
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      setEditing({ point, left: event.clientX - rect.left, top: event.clientY - rect.top, value: '' });
      return;
    }
    event.currentTarget.setPointerCapture?.(event.pointerId);
    if (tool === null) {
      editor.beginDrag(point);
      return;
    }
    startRef.current = point;
    setDraft(buildFigure(tool, point, point, color, lineWidth));
  };

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const point = pointFromClient(event.clientX, event.clientY);
    if (tool === null) {
      editor.dragTo(point);
      return;
    }
    const start = startRef.current;
    if (start === null) return;
    setDraft(buildFigure(tool, start, point, color, lineWidth));
  };

  const onPointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (tool === null) {
      editor.endDrag();
      return;
    }
    const start = startRef.current;
    startRef.current = null;
    setDraft(null);
    if (start === null) return;
    const ann = buildFigure(tool, start, pointFromClient(event.clientX, event.clientY), color, lineWidth);
    if (isMeaningful(ann)) editor.add(ann);
  };

  const commitText = () => {
    if (editing === null) return;
    const text = editing.value.trim();
    if (text !== '') {
      const { point } = editing;
      editor.add({ type: 'text', x: point.x, y: point.y, text, color, lineWidth, fontSize: TEXT_SIZE_CSS * dpr });
    }
    setEditing(null);
  };

  const exportPng = () => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (ctx === null) return;
    if (image !== null && image.complete && image.naturalWidth > 0) ctx.drawImage(image, 0, 0, width, height);
    for (const ann of annotations) drawAnnotation(ctx, ann);
    onExport(canvas.toDataURL('image/png'));
  };

  const cssWidth = width / dpr;
  const cssHeight = height / dpr;

  return (
    <div data-testid="capture-annotator" data-annotation-count={annotations.length} className="inline-flex flex-col gap-2">
      <div data-testid="capture-toolbar" className="flex flex-wrap items-center gap-1.5">
        <ToolButtons tool={tool} onSelect={setTool} />
        <span className="mx-0.5 h-5 w-px bg-hairline" aria-hidden="true" />
        <ColorSwatches value={color} onChange={setColor} />
        <WidthSwatches value={stroke} onChange={setStroke} />
      </div>

      <div className="relative" style={{ width: cssWidth }}>
        <canvas
          ref={canvasRef}
          data-testid="capture-canvas"
          width={width}
          height={height}
          style={{ width: cssWidth, height: cssHeight }}
          className="block touch-none rounded border border-hairline bg-surface-card"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => {
            startRef.current = null;
            setDraft(null);
            editor.endDrag();
          }}
        />
        {editor.selectedAnnotation !== null && (
          <AnnotationSelectionOverlay
            annotation={editor.selectedAnnotation}
            scaleX={1 / dpr}
            scaleY={1 / dpr}
            toPoint={(event) => pointFromClient(event.clientX, event.clientY)}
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
            data-testid="capture-text-input"
            autoFocus
            value={editing.value}
            placeholder="输入标注文字后回车"
            onChange={(event) => setEditing({ ...editing, value: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur();
              if (event.key === 'Escape') setEditing(null);
            }}
            onBlur={commitText}
            className="absolute h-7 w-56 rounded border border-accent bg-surface-card px-1.5 text-xs text-ink outline-none"
            style={{ left: editing.left, top: editing.top }}
          />
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          data-testid="capture-undo"
          disabled={annotations.length === 0}
          onClick={editor.undo}
          className={BUTTON_SECONDARY}
        >
          撤销
        </button>
        <button
          type="button"
          data-testid="capture-clear"
          disabled={annotations.length === 0}
          onClick={editor.clear}
          className={BUTTON_SECONDARY}
        >
          清除
        </button>
        <button type="button" data-testid="capture-export" onClick={exportPng} className={BUTTON_PRIMARY}>
          导出 PNG
        </button>
        <button type="button" data-testid="capture-cancel" onClick={onCancel} className={BUTTON_SECONDARY}>
          跳过
        </button>
      </div>
    </div>
  );
}
