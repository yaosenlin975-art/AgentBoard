/**
 * 卡 d14ac627 第 3/4 条：截图标注编辑器的文字工具与「选中—移动—缩放—删除—改色」。
 *
 * jsdom 没有真实 2D 绘制，断言走记录型假 context：预览与导出共用 drawAnnotation，
 * 所以「画布上最后一次 strokeRect / fillText」就是用户看到的笔迹与导出内容的共同来源。
 * 画布 boundingRect 被 stub 成图片像素尺寸（1280×800），指针 clientX/Y 与图片坐标 1:1。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { CaptureEditor } from '../components/capture/CaptureEditor';
import { CaptureAnnotator } from '../components/capture/CaptureAnnotator';

class RecordingContext {
  strokeStyle = '';
  fillStyle = '';
  lineWidth = 0;
  font = '';
  textBaseline = '';
  calls: string[] = [];

  save() {}
  restore() {}
  beginPath() {}
  moveTo(x: number, y: number) {
    this.calls.push(`moveTo ${x},${y}`);
  }
  lineTo(x: number, y: number) {
    this.calls.push(`lineTo ${x},${y}`);
  }
  closePath() {}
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
  clearRect() {}
  drawImage() {}
  fillRect() {}
}

let context: RecordingContext;

/** 只取标注笔迹（选区红框是 strokeRect(0,0,1280,800)，排除掉）。 */
function annotationCalls(): string[] {
  return context.calls.filter((call) => !call.startsWith('strokeRect 0,0,1280,800 '));
}


/** 只取 mark 之后的标注笔迹：录制是跨帧累积的，判定「这一帧还剩什么」必须切片。 */
function annotationCallsSince(mark: number): string[] {
  return context.calls.slice(mark).filter((call) => !call.startsWith('strokeRect 0,0,1280,800 '));
}
function lastAnnotationCall(): string | undefined {
  return annotationCalls().at(-1);
}

function renderEditor() {
  return render(
    <CaptureEditor
      imageSrc="data:image/png;base64,AAAA"
      image={{ width: 1280, height: 800 }}
      selection={{ x: 0, y: 0, width: 1280, height: 800 }}
      onConfirm={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
}

function canvas(): HTMLElement {
  return screen.getByTestId('capture-editor-canvas');
}

function pointer(target: HTMLElement, type: 'pointerDown' | 'pointerMove' | 'pointerUp', x: number, y: number) {
  fireEvent[type](target, { clientX: x, clientY: y, pointerId: 1, buttons: type === 'pointerUp' ? 0 : 1 });
}

function dragOnCanvas(from: [number, number], to: [number, number]) {
  pointer(canvas(), 'pointerDown', from[0], from[1]);
  pointer(canvas(), 'pointerMove', to[0], to[1]);
  pointer(canvas(), 'pointerUp', to[0], to[1]);
}

beforeEach(() => {
  context = new RecordingContext();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () => context as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 1280,
    bottom: 800,
    width: 1280,
    height: 800,
    toJSON: () => ({}),
  } as DOMRect);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('回归属性：选区指针同步与落笔选中（ea74a4c5）', () => {
  // 27 个独立场景保留全部目标与 DPR；每例比较单步/19 步，避免一个 it 串行
  // 承担 108 次挂载与 783 次 move，在全量 worker 争用时耗尽 5s 预算。
  it.each([1, 1.5, 2].flatMap((dpr) => ([
    [null, '376,238,400,300'],
    ['nw', '376,238,324,262'], ['n', '300,238,400,262'], ['ne', '300,238,476,262'],
    ['e', '300,200,476,300'], ['se', '300,200,476,338'], ['s', '300,200,400,338'],
    ['sw', '376,200,324,338'], ['w', '376,200,324,300'],
  ] as const).map(([handle, expected]) => ({ dpr, handle, expected }))))(
    '同起终点不同 move 分割不改变选区（DPR=$dpr，handle=$handle）',
    ({ dpr, handle, expected }) => {
      vi.mocked(HTMLCanvasElement.prototype.getBoundingClientRect).mockReturnValue({ left: 0, top: 0, width: 1280 / dpr, height: 800 / dpr } as DOMRect);
      const results: string[] = [];
      for (const parts of [1, 19]) {
        context.calls.length = 0; // 只读取本次交互，避免每轮扫描所有历史帧。
        const view = render(<CaptureEditor imageSrc="x" image={{ width: 1280, height: 800 }} selection={{ x: 300, y: 200, width: 400, height: 300 }} onConfirm={vi.fn()} onCancel={vi.fn()} />);
        const target = handle === null ? canvas() : view.container.querySelector(`[data-handle="${handle}"]`) as HTMLElement;
        pointer(target, 'pointerDown', 500 / dpr, 350 / dpr);
        for (let i = 1; i <= parts; i++) pointer(target, 'pointerMove', (500 + 76 * i / parts) / dpr, (350 + 38 * i / parts) / dpr);
        pointer(target, 'pointerUp', 576 / dpr, 388 / dpr);
        const result = context.calls.slice().reverse().find((call) => call.startsWith('strokeRect'));
        expect(result).toBeDefined();
        const geometry = result!.split(' ')[1]!.split(',').map(Number);
        expect(geometry).toHaveLength(4);
        // DPR=1.5 的坐标换算会产生浮点尾差；仍要求两条路径都真的到达目标几何。
        expected.split(',').map(Number).forEach((value, index) => {
          expect(geometry[index]).toBeCloseTo(value, 6);
        });
        results.push(result!);
        view.unmount();
      }
      expect(new Set(results).size, results.join(';')).toBe(1);
    },
  );

  it('手柄拖拽事件派回手柄本身（指针捕获语义）也能缩放选区', () => {
    // 卡 ea74a4c5 反例固化：真实浏览器 setPointerCapture 后 move/up 目标是手柄而不是画布；
    // 手柄必须自己接住 move/up，否则第一次 up 就把缩放提前收尾。
    const view = render(<CaptureEditor imageSrc="x" image={{ width: 1280, height: 800 }} selection={{ x: 300, y: 200, width: 400, height: 300 }} onConfirm={vi.fn()} onCancel={vi.fn()} />);
    const handle = view.container.querySelector('[data-handle="se"]') as HTMLElement;
    pointer(handle, 'pointerDown', 700, 500);
    pointer(handle, 'pointerMove', 730, 520);
    pointer(handle, 'pointerMove', 760, 540);
    pointer(handle, 'pointerUp', 760, 540);
    expect(screen.getByTestId('capture-editor-size').textContent).toBe('460 x 340');
    view.unmount();
  });

  // 卡 35636ebe：涂鸦/框选/箭头/文字落成后留在当前工具，方便连续标注（不再自动回选择工具）。
  it.each(['pen', 'ellipse', 'rect', 'arrow', 'text'])('%s 落笔后留在当前工具', (tool) => {
    renderEditor();
    fireEvent.click(screen.getByTestId(`capture-tool-${tool}`));
    if (tool === 'text') {
      pointer(canvas(), 'pointerDown', 100, 100);
      fireEvent.change(screen.getByTestId('capture-editor-text-input'), { target: { value: 'text' } });
      fireEvent.keyDown(screen.getByTestId('capture-editor-text-input'), { key: 'Enter' });
    } else dragOnCanvas([100, 100], [200, 200]);
    expect(screen.getByTestId(`capture-tool-${tool}`)).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('capture-tool-select')).toHaveAttribute('aria-pressed', 'false');
  });

  it('画笔连续绘制两次不用重点工具；主动点选择工具仍能切回光标', () => {
    renderEditor();
    fireEvent.click(screen.getByTestId('capture-tool-pen'));
    dragOnCanvas([60, 60], [120, 120]);
    expect(screen.getByTestId('capture-tool-pen')).toHaveAttribute('aria-pressed', 'true');
    dragOnCanvas([140, 140], [200, 200]);
    expect(context.calls.filter((c) => c.startsWith('lineTo')).length).toBeGreaterThan(1);
    fireEvent.click(screen.getByTestId('capture-tool-select'));
    expect(screen.getByTestId('capture-tool-select')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('capture-tool-pen')).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('文字左键锚定与默认焦点（卡 9114a1ea）', () => {
  const variants = ['editor', 'annotator'] as const;
  afterEach(() => vi.unstubAllGlobals());
  const mount = (variant: typeof variants[number], dpr: number) => {
    vi.stubGlobal('innerWidth', 1280);
    vi.stubGlobal('innerHeight', 800);
    const width = 1280 * dpr;
    const height = 800 * dpr;
    render(variant === 'editor'
      ? <CaptureEditor imageSrc="x" image={{ width, height }} selection={{ x: 0, y: 0, width, height }} onConfirm={vi.fn()} onCancel={vi.fn()} />
      : <CaptureAnnotator imageSrc="x" width={width} height={height} devicePixelRatio={dpr} onExport={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByTestId('capture-tool-text'));
    return {
      target: screen.getByTestId(variant === 'editor' ? 'capture-editor-canvas' : 'capture-canvas'),
      inputId: variant === 'editor' ? 'capture-editor-text-input' : 'capture-text-input',
    };
  };

  it.each(variants.flatMap((variant) => [1, 1.5, 2].flatMap((dpr) =>
    ([[160, 120], [420, 240]] as const).map(([x, y]) => ({ variant, dpr, x, y })),
  )))('$variant DPR=$dpr 左键锚点($x,$y)保留输入焦点并提交同坐标', ({ variant, dpr, x, y }) => {
    const { target, inputId } = mount(variant, dpr);
    const down = createEvent.pointerDown(target, { clientX: x, clientY: y, button: 0, pointerId: 1, bubbles: true, cancelable: true });
    fireEvent(target, down);
    const input = screen.getByTestId(inputId) as HTMLInputElement;
    // jsdom 不执行兼容鼠标默认动作；显式建模真机已观察到的 mousedown 焦点回移。
    if (!down.defaultPrevented) {
      const mouse = createEvent.mouseDown(target, { button: 0, bubbles: true, cancelable: true });
      fireEvent(target, mouse);
      if (!mouse.defaultPrevented) act(() => input.blur());
    }
    fireEvent.pointerUp(target, { clientX: x, clientY: y, button: 0, pointerId: 1 });
    expect(down.cancelable).toBe(true);
    expect(down.defaultPrevented).toBe(true);
    expect(screen.getByTestId(inputId)).toBe(input);
    expect(input).toHaveFocus();
    expect(parseFloat(input.style.left)).toBeCloseTo(x, 6);
    expect(parseFloat(input.style.top)).toBeCloseTo(y, 6);
    fireEvent.change(input, { target: { value: '左侧锚点' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.queryByTestId(inputId)).toBeNull();
    expect(context.calls).toContain(`fillText 左侧锚点 ${x * dpr},${y * dpr} #ef4444`);
  });

  it.each(variants.flatMap((variant) => [1, 2].map((button) => ({ variant, button }))))(
    '$variant 鼠标button=$button不创建文字输入', ({ variant, button }) => {
      const { target, inputId } = mount(variant, 1);
      const down = createEvent.pointerDown(target, { clientX: 160, clientY: 120, button, pointerId: 1, bubbles: true, cancelable: true });
      fireEvent(target, down);
      expect(screen.queryByTestId(inputId)).toBeNull();
      expect(down.defaultPrevented).toBe(false);
    },
  );
});

describe('全屏 1:1 与撤销/确认（卡 21532a1c）', () => {
  it('编辑层不再有小面板壳，选区左上角外挂尺寸标签（图片像素）', () => {
    render(
      <CaptureEditor
        imageSrc="data:image/png;base64,AAAA"
        image={{ width: 1280, height: 800 }}
        selection={{ x: 400, y: 300, width: 461, height: 346 }}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('capture-editor-panel')).toBeNull();
    expect(screen.getByTestId('capture-editor-size').textContent).toBe('461 x 346');
    // √ / ✕ 是图标按钮，语义走 aria-label
    expect(screen.getByTestId('capture-editor-confirm')).toHaveAttribute('aria-label', '完成截图');
    expect(screen.getByTestId('capture-editor-cancel')).toHaveAttribute('aria-label', '取消截图');
  });

  it('Ctrl+Z：有选中先撤销选中的那条，无选中撤最后一条', () => {
    renderEditor();
    // 画两条涂鸦：先 rect 后 pen
    fireEvent.click(screen.getByTestId('capture-tool-rect'));
    dragOnCanvas([100, 100], [200, 200]);
    fireEvent.click(screen.getByTestId('capture-tool-pen'));
    dragOnCanvas([300, 300], [400, 400]);
    // 切选择工具，点中 pen（对角线上）→ 出现选中框
    fireEvent.click(screen.getByTestId('capture-tool-select'));
    pointer(canvas(), 'pointerDown', 350, 350);
    pointer(canvas(), 'pointerUp', 350, 350);
    expect(screen.getByTestId('capture-selection-box')).toBeInTheDocument();

    // Ctrl+Z 撤掉选中的 pen，重绘只剩 rect
    const markBeforeUndo = context.calls.length;
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    const afterFirst = annotationCallsSince(markBeforeUndo).join('|');
    expect(afterFirst).not.toContain('moveTo 300,300');
    expect(afterFirst).toContain('strokeRect 100');
    // 再 Ctrl+Z（无选中）撤 rect
    const markBeforeUndo2 = context.calls.length;
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(annotationCallsSince(markBeforeUndo2).join('|')).not.toContain('strokeRect 100');
  });
});

describe('文字工具（第 4 条）', () => {
  it('点一下画布就出现输入框，输入后回车落成文字标注', () => {
    renderEditor();
    fireEvent.click(screen.getByTestId('capture-tool-text'));
    pointer(canvas(), 'pointerDown', 200, 200);

    const input = screen.getByTestId('capture-editor-text-input');
    fireEvent.change(input, { target: { value: '标注文字' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(screen.queryByTestId('capture-editor-text-input')).toBeNull();
    expect(annotationCalls()).toContain('fillText 标注文字 200,200 #ef4444');
  });

  it('失焦也落成标注；空输入不落标注', () => {
    renderEditor();
    fireEvent.click(screen.getByTestId('capture-tool-text'));
    pointer(canvas(), 'pointerDown', 300, 320);
    fireEvent.change(screen.getByTestId('capture-editor-text-input'), { target: { value: '失焦提交' } });
    fireEvent.blur(screen.getByTestId('capture-editor-text-input'));
    expect(annotationCalls()).toContain('fillText 失焦提交 300,320 #ef4444');

    // 卡 35636ebe：落成后仍停在文字工具，无需再点一次（重复点击也保持文字工具）。
    pointer(canvas(), 'pointerDown', 400, 400);
    fireEvent.change(screen.getByTestId('capture-editor-text-input'), { target: { value: '   ' } });
    fireEvent.keyDown(screen.getByTestId('capture-editor-text-input'), { key: 'Enter' });
    expect(screen.queryByTestId('capture-editor-text-input')).toBeNull();
    expect(context.calls.filter((call) => call.startsWith('fillText'))).toHaveLength(1);
  });

  it('文字工具不设指针捕获，输入框能被后续点击与键盘接住', () => {
    renderEditor();
    fireEvent.click(screen.getByTestId('capture-tool-text'));
    pointer(canvas(), 'pointerDown', 100, 120);
    const input = screen.getByTestId('capture-editor-text-input');
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: '可输入' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(annotationCalls()).toContain('fillText 可输入 100,120 #ef4444');
  });
});

describe('选中与调整（第 3 条）', () => {
  function drawRect() {
    fireEvent.click(screen.getByTestId('capture-tool-rect'));
    dragOnCanvas([100, 100], [200, 200]);
    // 卡 35636ebe：落成后停在框选工具，要选中/拖动标注需显式点选择工具。
    fireEvent.click(screen.getByTestId('capture-tool-select'));
  }

  it('选择工具点中标注出现选中浮层，点空白取消选中', () => {
    renderEditor();
    drawRect();
    expect(screen.getByTestId('capture-selection-box')).toBeInTheDocument();

    pointer(canvas(), 'pointerDown', 600, 600);
    pointer(canvas(), 'pointerUp', 600, 600);
    expect(screen.queryByTestId('capture-selection-box')).toBeNull();

    pointer(canvas(), 'pointerDown', 150, 150);
    pointer(canvas(), 'pointerUp', 150, 150);
    expect(screen.getByTestId('capture-selection-box')).toBeInTheDocument();
  });

  it('拖动选中标注整体移动，位置进画布笔迹', () => {
    renderEditor();
    drawRect();
    pointer(canvas(), 'pointerDown', 150, 150);
    pointer(canvas(), 'pointerMove', 200, 200);
    pointer(canvas(), 'pointerUp', 200, 200);

    expect(lastAnnotationCall()).toBe('strokeRect 150,150,100,100 #ef4444 4');
  });

  it('拖手柄改大小（e 手柄改宽，左上角不动）', () => {
    renderEditor();
    drawRect();
    pointer(canvas(), 'pointerDown', 150, 150);
    pointer(canvas(), 'pointerUp', 150, 150);

    const handle = screen.getByTestId('capture-selection-handle-e');
    pointer(handle, 'pointerDown', 200, 150);
    pointer(handle, 'pointerMove', 260, 150);
    pointer(handle, 'pointerUp', 260, 150);

    expect(lastAnnotationCall()).toBe('strokeRect 100,100,160,100 #ef4444 4');
  });

  it('箭头只暴露两端点手柄，拖端点改长度', () => {
    renderEditor();
    fireEvent.click(screen.getByTestId('capture-tool-arrow'));
    dragOnCanvas([100, 100], [200, 200]);
    fireEvent.click(screen.getByTestId('capture-tool-select'));
    pointer(canvas(), 'pointerDown', 150, 150);
    pointer(canvas(), 'pointerUp', 150, 150);

    expect(screen.getByTestId('capture-selection-handle-start')).toBeInTheDocument();
    expect(screen.queryByTestId('capture-selection-handle-nw')).toBeNull();

    const end = screen.getByTestId('capture-selection-handle-end');
    pointer(end, 'pointerDown', 200, 200);
    pointer(end, 'pointerMove', 300, 100);
    pointer(end, 'pointerUp', 300, 100);

    expect(annotationCalls().some((call) => call.startsWith('stroke '))).toBe(true);
    expect(context.calls).toContain('moveTo 100,100');
    expect(context.calls).toContain('lineTo 300,100');
  });

  it('删除按钮与 Delete 键都能删掉选中标注', () => {
    renderEditor();
    drawRect();
    pointer(canvas(), 'pointerDown', 150, 150);
    pointer(canvas(), 'pointerUp', 150, 150);

    let mark = context.calls.length;
    fireEvent.click(screen.getByTestId('capture-selection-delete'));
    expect(screen.queryByTestId('capture-selection-box')).toBeNull();
    expect(annotationCallsSince(mark)).toHaveLength(0);

    drawRect();
    pointer(canvas(), 'pointerDown', 150, 150);
    pointer(canvas(), 'pointerUp', 150, 150);
    mark = context.calls.length;
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(screen.queryByTestId('capture-selection-box')).toBeNull();
    expect(annotationCallsSince(mark)).toHaveLength(0);
  });

  it('选中浮层的色板改选中标注颜色，并同步为新画标注的颜色', () => {
    renderEditor();
    drawRect();
    pointer(canvas(), 'pointerDown', 150, 150);
    pointer(canvas(), 'pointerUp', 150, 150);

    fireEvent.click(screen.getByTestId('capture-selection-color-#3b82f6'));
    expect(lastAnnotationCall()).toBe('strokeRect 100,100,100,100 #3b82f6 4');
    expect(screen.getByTestId('capture-editor-color-#3b82f6')).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByTestId('capture-tool-rect'));
    dragOnCanvas([400, 400], [500, 500]);
    expect(lastAnnotationCall()).toBe('strokeRect 400,400,100,100 #3b82f6 4');
  });

  it('工具栏色板与线宽作用于新画的标注', () => {
    renderEditor();
    fireEvent.click(screen.getByTestId('capture-editor-color-#22c55e'));
    fireEvent.click(screen.getByTestId('capture-editor-width-6'));
    fireEvent.click(screen.getByTestId('capture-tool-ellipse'));
    dragOnCanvas([300, 300], [400, 380]);

    expect(context.calls.filter((call) => call.startsWith('ellipse ')).at(-1)).toBe('ellipse 350,340,50,40 #22c55e 6');
  });
});
