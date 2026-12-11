/**
 * 标注几何与绘制（卡 30f2a3f1）。
 *
 * 坐标一律是画布物理像素（= 选区像素），CSS 像素只在组件里换算一次；
 * 预览与导出共用 drawAnnotation，同一份标注在两处位置必然一致。
 */
export type Tool = 'ellipse' | 'rect' | 'text' | 'arrow';

export interface Point {
  x: number;
  y: number;
}

interface Styled {
  color: string;
  lineWidth: number;
}

export interface BoxAnnotation extends Styled {
  type: 'ellipse' | 'rect';
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ArrowAnnotation extends Styled {
  type: 'arrow';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface TextAnnotation extends Styled {
  type: 'text';
  x: number;
  y: number;
  text: string;
  fontSize: number;
}

export type Annotation = BoxAnnotation | ArrowAnnotation | TextAnnotation;

/** 拖拽两点 → 左上角 + 宽高，支持任意方向拖。 */
export function rectFromDrag(a: Point, b: Point): { x: number; y: number; w: number; h: number } {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}

/** 箭头两翼端点：从终点沿来向各偏转 ±30°，翼长 size。 */
export function arrowHead(from: Point, to: Point, size: number): [Point, Point] {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const spread = Math.PI / 6;
  return [
    { x: to.x - size * Math.cos(angle - spread), y: to.y - size * Math.sin(angle - spread) },
    { x: to.x - size * Math.cos(angle + spread), y: to.y - size * Math.sin(angle + spread) },
  ];
}

/** 在 2D 上下文里画一条标注；预览与导出都走这里。 */
export function drawAnnotation(ctx: CanvasRenderingContext2D, ann: Annotation): void {
  ctx.save();
  ctx.strokeStyle = ann.color;
  ctx.fillStyle = ann.color;
  ctx.lineWidth = ann.lineWidth;
  if (ann.type === 'text') {
    ctx.font = `${ann.fontSize}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    ctx.textBaseline = 'top';
    ctx.fillText(ann.text, ann.x, ann.y);
  } else if (ann.type === 'arrow') {
    ctx.beginPath();
    ctx.moveTo(ann.x1, ann.y1);
    ctx.lineTo(ann.x2, ann.y2);
    ctx.stroke();
    const [left, right] = arrowHead({ x: ann.x1, y: ann.y1 }, { x: ann.x2, y: ann.y2 }, Math.max(10, ann.lineWidth * 4));
    ctx.beginPath();
    ctx.moveTo(left.x, left.y);
    ctx.lineTo(ann.x2, ann.y2);
    ctx.lineTo(right.x, right.y);
    ctx.closePath();
    ctx.fill();
  } else if (ann.type === 'ellipse') {
    if (ann.w > 0 && ann.h > 0) {
      ctx.beginPath();
      ctx.ellipse(ann.x + ann.w / 2, ann.y + ann.h / 2, ann.w / 2, ann.h / 2, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
  } else if (ann.w > 0 && ann.h > 0) {
    ctx.strokeRect(ann.x, ann.y, ann.w, ann.h);
  }
  ctx.restore();
}

export type BoxHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
export type ArrowHandle = 'start' | 'end';
export type Handle = BoxHandle | ArrowHandle;

export interface Bounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 没有 ctx 可量字宽时按平均字宽估算：命中区只需覆盖视觉范围，不追求像素级贴合。 */
const TEXT_WIDTH_RATIO = 0.6;
const BOX_HANDLES: BoxHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

/** 标注的外接框（图片/画布物理像素坐标系）。 */
export function annotationBounds(ann: Annotation): Bounds {
  if (ann.type === 'arrow') {
    return {
      x: Math.min(ann.x1, ann.x2),
      y: Math.min(ann.y1, ann.y2),
      w: Math.abs(ann.x2 - ann.x1),
      h: Math.abs(ann.y2 - ann.y1),
    };
  }
  if (ann.type === 'text') {
    return { x: ann.x, y: ann.y, w: ann.text.length * ann.fontSize * TEXT_WIDTH_RATIO, h: ann.fontSize };
  }
  return { x: ann.x, y: ann.y, w: ann.w, h: ann.h };
}

/** 可拖拽的缩放手柄位置；文字没有手柄（只支持整体移动）。 */
export function annotationHandles(ann: Annotation): { handle: Handle; point: Point }[] {
  if (ann.type === 'arrow') {
    return [
      { handle: 'start', point: { x: ann.x1, y: ann.y1 } },
      { handle: 'end', point: { x: ann.x2, y: ann.y2 } },
    ];
  }
  if (ann.type === 'text') return [];
  return BOX_HANDLES.map((handle) => ({
    handle,
    point: {
      x: ann.x + (handle.includes('w') ? 0 : handle.includes('e') ? ann.w : ann.w / 2),
      y: ann.y + (handle.includes('n') ? 0 : handle.includes('s') ? ann.h : ann.h / 2),
    },
  }));
}

function distanceToSegment(point: Point, from: Point, to: Point): number {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const lengthSq = dx * dx + dy * dy;
  if (lengthSq === 0) return Math.hypot(point.x - from.x, point.y - from.y);
  const t = Math.max(0, Math.min(1, ((point.x - from.x) * dx + (point.y - from.y) * dy) / lengthSq));
  return Math.hypot(point.x - (from.x + t * dx), point.y - (from.y + t * dy));
}

function insideBounds(bounds: Bounds, point: Point, tolerance: number): boolean {
  return (
    point.x >= bounds.x - tolerance &&
    point.x <= bounds.x + bounds.w + tolerance &&
    point.y >= bounds.y - tolerance &&
    point.y <= bounds.y + bounds.h + tolerance
  );
}

/** 从最上层（数组末尾）往前找命中的标注，返回索引；-1 = 未命中。 */
export function hitTest(annotations: Annotation[], point: Point, tolerance: number): number {
  for (let index = annotations.length - 1; index >= 0; index -= 1) {
    const ann = annotations[index];
    if (ann === undefined) continue;
    if (ann.type === 'arrow') {
      const gap = distanceToSegment(point, { x: ann.x1, y: ann.y1 }, { x: ann.x2, y: ann.y2 });
      if (gap <= tolerance + ann.lineWidth / 2) return index;
      continue;
    }
    if (ann.type === 'ellipse') {
      const rx = Math.max(ann.w / 2, 1) + tolerance;
      const ry = Math.max(ann.h / 2, 1) + tolerance;
      const nx = (point.x - (ann.x + ann.w / 2)) / rx;
      const ny = (point.y - (ann.y + ann.h / 2)) / ry;
      if (nx * nx + ny * ny <= 1) return index;
      continue;
    }
    if (insideBounds(annotationBounds(ann), point, tolerance)) return index;
  }
  return -1;
}

export function moveAnnotation(ann: Annotation, dx: number, dy: number): Annotation {
  if (ann.type === 'arrow') return { ...ann, x1: ann.x1 + dx, y1: ann.y1 + dy, x2: ann.x2 + dx, y2: ann.y2 + dy };
  return { ...ann, x: ann.x + dx, y: ann.y + dy };
}

/** 拖手柄改大小：框类改对应边，箭头改端点，文字原样返回。 */
export function resizeAnnotation(ann: Annotation, handle: Handle, point: Point, minSize = 8): Annotation {
  if (ann.type === 'arrow') {
    if (handle === 'start') return { ...ann, x1: point.x, y1: point.y };
    if (handle === 'end') return { ...ann, x2: point.x, y2: point.y };
    return ann;
  }
  if (ann.type === 'text') return ann;
  let left = ann.x;
  let top = ann.y;
  let right = ann.x + ann.w;
  let bottom = ann.y + ann.h;
  if (handle.includes('w')) left = Math.min(point.x, right - minSize);
  if (handle.includes('e')) right = Math.max(point.x, left + minSize);
  if (handle.includes('n')) top = Math.min(point.y, bottom - minSize);
  if (handle.includes('s')) bottom = Math.max(point.y, top + minSize);
  return { ...ann, x: left, y: top, w: right - left, h: bottom - top };
}
