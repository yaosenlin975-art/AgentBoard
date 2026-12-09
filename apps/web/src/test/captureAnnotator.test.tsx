/**
 * 标注画布用例（卡 30f2a3f1）：几何纯函数、撤销/清除、导出尺寸、颜色线宽。
 *
 * jsdom 没有真实 2D 绘制：绘制断言用记录型假 context，导出尺寸用 toDataURL 的
 * canvas 位图尺寸回读（这正是「导出像素 = 选区物理像素」的判定点）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { CaptureAnnotator } from '../components/capture/CaptureAnnotator';
import { arrowHead, drawAnnotation, rectFromDrag } from '../components/capture/annotations';

class RecordingContext {
  strokeStyle = '';
  fillStyle = '';
  lineWidth = 0;
  font = '';
  textBaseline = '';
  calls: string[] = [];

  save() {
    this.calls.push('save');
  }
  restore() {
    this.calls.push('restore');
  }
  beginPath() {
    this.calls.push('beginPath');
  }
  moveTo(x: number, y: number) {
    this.calls.push(`moveTo ${x},${y}`);
  }
  lineTo(x: number, y: number) {
    this.calls.push(`lineTo ${x},${y}`);
  }
  closePath() {
    this.calls.push('closePath');
  }
  stroke() {
    this.calls.push(`stroke ${this.strokeStyle} ${this.lineWidth}`);
  }
  fill() {
    this.calls.push(`fill ${this.fillStyle}`);
  }
  ellipse(cx: number, cy: number, rx: number, ry: number) {
    this.calls.push(`ellipse ${cx},${cy},${rx},${ry} ${this.strokeStyle} ${this.lineWidth}`);
  }
  strokeRect(x: number, y: number, w: number, h: number) {
    this.calls.push(`strokeRect ${x},${y},${w},${h} ${this.strokeStyle} ${this.lineWidth}`);
  }
  fillText(text: string, x: number, y: number) {
    this.calls.push(`fillText ${text} ${x},${y} ${this.fillStyle}`);
  }
  clearRect() {
    this.calls.push('clearRect');
  }
  drawImage() {
    this.calls.push('drawImage');
  }
}

const recorded: RecordingContext[] = [];

/** 让 jsdom 的 canvas 有可控 2D 上下文，并让 toDataURL 回读位图尺寸。 */
function stubCanvas() {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
    const ctx = new RecordingContext();
    recorded.push(ctx);
    return ctx as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation((function (this: HTMLCanvasElement) {
    return `data:image/png;base64,${this.width}x${this.height}`;
  }) as unknown as () => string);
}

/** 取最近一次 getContext（预览在渲染时就建过上下文，导出会再建一个）。 */
function lastContext(): RecordingContext {
  const ctx = recorded.at(-1);
  if (ctx === undefined) throw new Error('没有记录到 2D 上下文');
  return ctx;
}

function drag(tool: 'rect' | 'ellipse' | 'arrow', from: [number, number], to: [number, number]) {
  fireEvent.click(screen.getByTestId(`capture-tool-${tool}`));
  const canvas = screen.getByTestId('capture-canvas');
  fireEvent.pointerDown(canvas, { clientX: from[0], clientY: from[1], pointerId: 1 });
  fireEvent.pointerMove(canvas, { clientX: to[0], clientY: to[1], pointerId: 1 });
  fireEvent.pointerUp(canvas, { clientX: to[0], clientY: to[1], pointerId: 1 });
}

function count(): number {
  return Number(screen.getByTestId('capture-annotator').getAttribute('data-annotation-count'));
}

afterEach(() => {
  vi.restoreAllMocks();
  recorded.length = 0;
});

describe('标注几何纯函数', () => {
  it('rectFromDrag 把任意方向的拖拽归一成左上角 + 宽高', () => {
    expect(rectFromDrag({ x: 50, y: 40 }, { x: 10, y: 10 })).toEqual({ x: 10, y: 10, w: 40, h: 30 });
    expect(rectFromDrag({ x: 10, y: 10 }, { x: 50, y: 40 })).toEqual({ x: 10, y: 10, w: 40, h: 30 });
  });

  it('arrowHead 两翼对称落在终点后方', () => {
    const [left, right] = arrowHead({ x: 0, y: 0 }, { x: 100, y: 0 }, 10);
    expect(left.x).toBeCloseTo(100 - 10 * Math.cos(Math.PI / 6));
    expect(right.x).toBeCloseTo(left.x);
    expect(left.y).toBeCloseTo(5);
    expect(right.y).toBeCloseTo(-5);
  });

  it('drawAnnotation 按类型发出对应绘制调用，并带上颜色与线宽', () => {
    const ctx = new RecordingContext();
    const style = { color: '#3b82f6', lineWidth: 8 };
    drawAnnotation(ctx as unknown as CanvasRenderingContext2D, { type: 'rect', x: 10, y: 10, w: 40, h: 30, ...style });
    drawAnnotation(ctx as unknown as CanvasRenderingContext2D, { type: 'ellipse', x: 10, y: 10, w: 40, h: 30, ...style });
    drawAnnotation(ctx as unknown as CanvasRenderingContext2D, { type: 'arrow', x1: 0, y1: 0, x2: 50, y2: 50, ...style });
    drawAnnotation(ctx as unknown as CanvasRenderingContext2D, { type: 'text', x: 5, y: 6, text: '注意', fontSize: 32, ...style });
    expect(ctx.calls).toContain('strokeRect 10,10,40,30 #3b82f6 8');
    expect(ctx.calls).toContain('ellipse 30,25,20,15 #3b82f6 8');
    expect(ctx.calls).toContain('fill #3b82f6');
    expect(ctx.calls).toContain('fillText 注意 5,6 #3b82f6');
    expect(ctx.font).toContain('32px');
  });
});

describe('CaptureAnnotator 画布', () => {
  it('四种工具都能画：矩形 / 圆环 / 箭头 / 文字', () => {
    stubCanvas();
    render(<CaptureAnnotator imageSrc="data:image/png;base64,x" width={800} height={600} onExport={vi.fn()} onCancel={vi.fn()} />);
    drag('rect', [10, 10], [50, 40]);
    expect(count()).toBe(1);
    drag('ellipse', [60, 10], [100, 40]);
    expect(count()).toBe(2);
    drag('arrow', [10, 60], [90, 90]);
    expect(count()).toBe(3);

    fireEvent.click(screen.getByTestId('capture-tool-text'));
    fireEvent.pointerDown(screen.getByTestId('capture-canvas'), { clientX: 20, clientY: 20, pointerId: 1 });
    const input = screen.getByTestId('capture-text-input');
    fireEvent.change(input, { target: { value: '看这里' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(count()).toBe(4);

    // 画过的东西真的进了绘制调用：矩形描边、椭圆、箭头填充、文字
    const calls = recorded.flatMap((ctx) => ctx.calls);
    expect(calls.some((call) => call.startsWith('strokeRect 10,10,40,30'))).toBe(true);
    expect(calls.some((call) => call.startsWith('ellipse 80,25,20,15'))).toBe(true);
    expect(calls.some((call) => call.startsWith('fillText 看这里'))).toBe(true);
  });

  it('撤销逐步回退，回到空栈后按钮禁用', () => {
    stubCanvas();
    render(<CaptureAnnotator imageSrc="data:image/png;base64,x" width={800} height={600} onExport={vi.fn()} onCancel={vi.fn()} />);
    drag('rect', [10, 10], [50, 40]);
    drag('rect', [60, 60], [90, 90]);
    expect(count()).toBe(2);
    fireEvent.click(screen.getByTestId('capture-undo'));
    expect(count()).toBe(1);
    fireEvent.click(screen.getByTestId('capture-undo'));
    expect(count()).toBe(0);
    expect(screen.getByTestId('capture-undo')).toBeDisabled();
    expect(screen.getByTestId('capture-clear')).toBeDisabled();
  });

  it('清除一键清空', () => {
    stubCanvas();
    render(<CaptureAnnotator imageSrc="data:image/png;base64,x" width={800} height={600} onExport={vi.fn()} onCancel={vi.fn()} />);
    drag('rect', [10, 10], [50, 40]);
    drag('ellipse', [60, 60], [90, 90]);
    expect(count()).toBe(2);
    fireEvent.click(screen.getByTestId('capture-clear'));
    expect(count()).toBe(0);
  });

  it('误触（拖拽小于阈值）不进撤销栈', () => {
    stubCanvas();
    render(<CaptureAnnotator imageSrc="data:image/png;base64,x" width={800} height={600} onExport={vi.fn()} onCancel={vi.fn()} />);
    drag('rect', [10, 10], [10.5, 10.5]);
    expect(count()).toBe(0);
  });

  it('导出 PNG 的像素尺寸等于选区物理像素，预览按 dpr 折算，标注位置与预览一致', () => {
    const onExport = vi.fn();
    stubCanvas();
    render(
      <CaptureAnnotator imageSrc="data:image/png;base64,x" width={800} height={600} devicePixelRatio={2} onExport={onExport} onCancel={vi.fn()} />,
    );
    const canvas = screen.getByTestId('capture-canvas');
    expect(canvas).toHaveAttribute('width', '800');
    expect(canvas).toHaveAttribute('height', '600');
    expect((canvas as HTMLCanvasElement).style.width).toBe('400px');
    expect((canvas as HTMLCanvasElement).style.height).toBe('300px');
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 400, height: 300 } as DOMRect);

    drag('rect', [10, 10], [50, 40]);
    drag('ellipse', [100, 50], [140, 80]);
    fireEvent.click(screen.getByTestId('capture-tool-text'));
    fireEvent.pointerDown(canvas, { clientX: 20, clientY: 25, pointerId: 1 });
    fireEvent.change(screen.getByTestId('capture-text-input'), { target: { value: '注释' } });
    fireEvent.blur(screen.getByTestId('capture-text-input'));
    fireEvent.click(screen.getByTestId('capture-export'));

    // 导出用的是新 canvas：位图尺寸回读必须等于选区物理像素，而不是 CSS 像素 400×300
    expect(onExport).toHaveBeenCalledTimes(1);
    const png = String(onExport.mock.calls[0]?.[0] ?? '');
    expect(png).toBe('data:image/png;base64,800x600');

    // 同一份标注在预览与导出各画一次，坐标完全相同
    const expected = 'strokeRect 20,20,80,60 #ef4444 8';
    expect(lastContext().calls).toContain('ellipse 240,130,40,30 #ef4444 8');
    expect(lastContext().calls).toContain('fillText 注释 40,50 #ef4444');
    const previewRects = recorded.slice(0, -1).flatMap((ctx) => ctx.calls).filter((call) => call.startsWith('strokeRect'));
    const exportRects = lastContext().calls.filter((call) => call.startsWith('strokeRect'));
    expect(previewRects.at(-1)).toBe(expected);
    expect(exportRects).toEqual([expected]);
  });

  it('颜色与线宽可调，默认值可用（红 / 4px）', () => {
    stubCanvas();
    render(<CaptureAnnotator imageSrc="data:image/png;base64,x" width={800} height={600} devicePixelRatio={2} onExport={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByTestId('capture-color-#ef4444')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('capture-width-4')).toHaveAttribute('aria-pressed', 'true');

    drag('rect', [10, 10], [50, 40]);
    const before = recorded.flatMap((ctx) => ctx.calls).filter((call) => call.startsWith('strokeRect')).at(-1);
    expect(before).toBe('strokeRect 10,10,40,30 #ef4444 8');

    fireEvent.click(screen.getByTestId('capture-color-#3b82f6'));
    fireEvent.click(screen.getByTestId('capture-width-6'));
    drag('rect', [20, 20], [70, 60]);
    const after = recorded.flatMap((ctx) => ctx.calls).filter((call) => call.startsWith('strokeRect')).at(-1);
    expect(after).toBe('strokeRect 20,20,50,40 #3b82f6 12');
  });

  it('跳过走 onCancel，不导出', () => {
    const onCancel = vi.fn();
    const onExport = vi.fn();
    stubCanvas();
    render(<CaptureAnnotator imageSrc="data:image/png;base64,x" width={800} height={600} onExport={onExport} onCancel={onCancel} />);
    expect(screen.getByTestId('capture-cancel')).toHaveTextContent('跳过');
    fireEvent.click(screen.getByTestId('capture-cancel'));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onExport).not.toHaveBeenCalled();
  });
});
