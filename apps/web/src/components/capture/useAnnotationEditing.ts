/**
 * 标注选中/移动/缩放的共享状态机（卡 d14ac627）：两个标注编辑器共用同一套命中与拖拽口径。
 *
 * 拖拽全程以「起点 + 原始标注」为准重算（不是累加增量），所以指针抖动不会累积误差；
 * 坐标一律是调用方坐标系（图片/画布物理像素），换算在组件里做。
 */
import { useCallback, useRef, useState } from 'react';
import { hitTest, moveAnnotation, resizeAnnotation, type Annotation, type Handle, type Point } from './annotations';

interface Drag {
  index: number;
  origin: Annotation;
  start: Point;
  handle: Handle | null;
}

export interface AnnotationEditing {
  annotations: Annotation[];
  selected: number | null;
  selectedAnnotation: Annotation | null;
  add: (annotation: Annotation) => void;
  undo: () => void;
  clear: () => void;
  /** 命中则选中并开始整体移动；返回是否命中。 */
  beginDrag: (point: Point) => boolean;
  /** 拖某个手柄开始改大小（箭头改端点，文字无手柄）。 */
  beginResize: (handle: Handle) => void;
  dragTo: (point: Point) => void;
  endDrag: () => void;
  remove: () => void;
  setSelectedColor: (color: string) => void;
}

export function useAnnotationEditing(tolerance: number): AnnotationEditing {
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const dragRef = useRef<Drag | null>(null);

  const add = useCallback((annotation: Annotation) => {
    setAnnotations((current) => [...current, annotation]);
    setSelected(annotations.length);
  }, [annotations.length]);

  /** 撤销（卡 21532a1c）：有选中先撤销选中的那条，否则撤销最后一条。 */
  const undo = useCallback(() => {
    if (selected === null) {
      setAnnotations((current) => current.slice(0, -1));
      return;
    }
    setAnnotations((current) => current.filter((_, index) => index !== selected));
    setSelected(null);
  }, [selected]);

  const clear = useCallback(() => {
    setSelected(null);
    setAnnotations([]);
  }, []);

  const beginDrag = useCallback(
    (point: Point) => {
      const index = hitTest(annotations, point, tolerance);
      if (index < 0) {
        setSelected(null);
        return false;
      }
      const origin = annotations[index];
      if (origin === undefined) return false;
      setSelected(index);
      dragRef.current = { index, origin, start: point, handle: null };
      return true;
    },
    [annotations, tolerance],
  );

  const beginResize = useCallback(
    (handle: Handle) => {
      if (selected === null) return;
      const origin = annotations[selected];
      if (origin === undefined) return;
      dragRef.current = { index: selected, origin, start: { x: 0, y: 0 }, handle };
    },
    [annotations, selected],
  );

  const dragTo = useCallback((point: Point) => {
    const drag = dragRef.current;
    if (drag === null) return;
    const next =
      drag.handle === null
        ? moveAnnotation(drag.origin, point.x - drag.start.x, point.y - drag.start.y)
        : resizeAnnotation(drag.origin, drag.handle, point);
    setAnnotations((current) => current.map((ann, index) => (index === drag.index ? next : ann)));
  }, []);

  const endDrag = useCallback(() => {
    dragRef.current = null;
  }, []);

  const remove = useCallback(() => {
    setAnnotations((current) => current.filter((_, index) => index !== selected));
    setSelected(null);
  }, [selected]);

  const setSelectedColor = useCallback(
    (color: string) => {
      setAnnotations((current) => current.map((ann, index) => (index === selected ? { ...ann, color } : ann)));
    },
    [selected],
  );

  return {
    annotations,
    selected,
    selectedAnnotation: selected === null ? null : annotations[selected] ?? null,
    add,
    undo,
    clear,
    beginDrag,
    beginResize,
    dragTo,
    endDrag,
    remove,
    setSelectedColor,
  };
}
