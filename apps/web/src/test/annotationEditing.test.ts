/**
 * 卡 d14ac627 第 3 条：标注命中/移动/缩放的纯几何口径。
 * 这些函数是画布拖拽的唯一坐标来源，组件层只负责把指针换算进同一坐标系。
 */
import { describe, expect, it } from 'vitest';
import {
  annotationBounds,
  annotationHandles,
  hitTest,
  moveAnnotation,
  resizeAnnotation,
  type Annotation,
} from '../components/capture/annotations';

const rect: Annotation = { type: 'rect', x: 20, y: 20, w: 80, h: 60, color: '#ef4444', lineWidth: 4 };
const ellipse: Annotation = { type: 'ellipse', x: 200, y: 200, w: 100, h: 50, color: '#ef4444', lineWidth: 4 };
const arrow: Annotation = { type: 'arrow', x1: 0, y1: 0, x2: 100, y2: 100, color: '#ef4444', lineWidth: 4 };
const text: Annotation = { type: 'text', x: 300, y: 300, text: 'abcd', fontSize: 20, color: '#ef4444', lineWidth: 2 };

describe('hitTest', () => {
  it('点在框内命中，容差内也算，远处不命中', () => {
    expect(hitTest([rect], { x: 50, y: 50 }, 6)).toBe(0);
    expect(hitTest([rect], { x: 18, y: 50 }, 6)).toBe(0);
    expect(hitTest([rect], { x: 5, y: 50 }, 6)).toBe(-1);
  });

  it('重叠时返回最上层（数组末尾）', () => {
    const bottom: Annotation = { ...rect, color: '#3b82f6' };
    expect(hitTest([rect, bottom], { x: 50, y: 50 }, 6)).toBe(1);
  });

  it('椭圆按归一化椭圆判定：中心命中，外接框角落不命中', () => {
    expect(hitTest([ellipse], { x: 250, y: 225 }, 0)).toBe(0);
    expect(hitTest([ellipse], { x: 205, y: 205 }, 0)).toBe(-1);
  });

  it('箭头按线段距离 + 线宽一半判定', () => {
    expect(hitTest([arrow], { x: 50, y: 50 }, 0)).toBe(0);
    expect(hitTest([arrow], { x: 50, y: 54 }, 2)).toBe(0);
    expect(hitTest([arrow], { x: 50, y: 80 }, 2)).toBe(-1);
  });

  it('文字按 0.6×字号估宽命中', () => {
    expect(hitTest([text], { x: 310, y: 310 }, 0)).toBe(0);
    expect(hitTest([text], { x: 360, y: 310 }, 0)).toBe(-1);
  });

  it('空列表不命中', () => {
    expect(hitTest([], { x: 0, y: 0 }, 6)).toBe(-1);
  });
});

describe('annotationBounds / annotationHandles', () => {
  it('箭头外接框按两端点归一化', () => {
    expect(annotationBounds(arrow)).toEqual({ x: 0, y: 0, w: 100, h: 100 });
    expect(annotationBounds({ ...arrow, x1: 100, y1: 100, x2: 0, y2: 0 })).toEqual({ x: 0, y: 0, w: 100, h: 100 });
  });

  it('框类 8 个手柄、箭头 2 个端点、文字没有手柄', () => {
    expect(annotationHandles(rect).map((item) => item.handle)).toEqual(['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']);
    expect(annotationHandles(arrow).map((item) => item.handle)).toEqual(['start', 'end']);
    expect(annotationHandles(text)).toEqual([]);
  });
});

describe('moveAnnotation', () => {
  it('整体平移，尺寸与样式不变', () => {
    expect(moveAnnotation(rect, 10, -5)).toEqual({ ...rect, x: 30, y: 15 });
    expect(moveAnnotation(arrow, 10, -5)).toEqual({ ...arrow, x1: 10, y1: -5, x2: 110, y2: 95 });
    expect(moveAnnotation(text, 10, -5)).toEqual({ ...text, x: 310, y: 295 });
  });
});

describe('resizeAnnotation', () => {
  it('东/南手柄只改宽高，左上角不动', () => {
    expect(resizeAnnotation(rect, 'e', { x: 140, y: 0 })).toMatchObject({ x: 20, y: 20, w: 120, h: 60 });
    expect(resizeAnnotation(rect, 's', { x: 0, y: 120 })).toMatchObject({ x: 20, y: 20, w: 80, h: 100 });
  });

  it('西/北手柄改左上角', () => {
    expect(resizeAnnotation(rect, 'w', { x: 0, y: 0 })).toMatchObject({ x: 0, y: 20, w: 100, h: 60 });
    expect(resizeAnnotation(rect, 'n', { x: 0, y: 0 })).toMatchObject({ x: 20, y: 0, w: 80, h: 80 });
  });

  it('最小尺寸兜底，不会翻转成负数', () => {
    const tiny = resizeAnnotation(rect, 'e', { x: 0, y: 0 }, 8);
    expect(tiny).toMatchObject({ w: 8 });
    expect(resizeAnnotation(rect, 'nw', { x: 500, y: 500 }, 8)).toMatchObject({ w: 8, h: 8 });
  });

  it('箭头改端点，文字原样返回', () => {
    expect(resizeAnnotation(arrow, 'end', { x: 200, y: 0 })).toEqual({ ...arrow, x2: 200, y2: 0 });
    expect(resizeAnnotation(arrow, 'start', { x: -50, y: 0 })).toEqual({ ...arrow, x1: -50, y1: 0 });
    expect(resizeAnnotation(text, 'se', { x: 999, y: 999 })).toBe(text);
  });
});
