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
