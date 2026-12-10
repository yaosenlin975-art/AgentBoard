/**
 * capture 浮窗与桌面壳的契约桥（设计稿 §5，capture-2 返工后的原生覆盖层契约）：
 * - 浮窗挂载后拉取本次选区：invoke('capture_selection') → { pngDataUrl, width?, height? }
 * - 关闭浮窗：invoke('capture_close')
 * - 只读探活：invoke('ocr_available') → { available, maxImageDimension }
 * - 壳 → Web：capture://ocr-ready，payload { text } | { text: '', notice } | { error }
 * 这里只收口命令与事件，不在 UI 里散落 Tauri 全局对象。
 * 原生覆盖层的选区与取消都在壳内完成，Web 不再有 capture_confirm / capture_cancel。
 */
export interface CaptureSelection {
  /** 选区 PNG，data:image/png;base64,...；壳侧从 CaptureState 位图裁切编码。 */
  pngDataUrl: string;
  /** 选区物理像素宽，与 height 成对出现；旧壳/浏览器可能不带，Web 侧用 Image 解码兜底。 */
  width?: number;
  /** 选区物理像素高；任一非正或非有限数则整对忽略。 */
  height?: number;
}

export interface CaptureSelectionRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CaptureOcrPayload {
  /** 有字时为识别文本；0 行时为空串并带 notice；失败时不带此字段。 */
  text?: string;
  /** 壳侧给出的人话中文失败原因；与 text 互斥。 */
  error?: string;
  /** 0 行识别提示（如「未识别到文字，可手动输入」），不是错误。 */
  notice?: string;
  /** 仅浏览器/调试时用于直接给缩略图；壳侧正常不发。 */
  imagePath?: string;
}

export interface OcrAvailability {
  available: boolean;
  maxImageDimension: number;
}

interface TauriInternals {
  invoke<T = unknown>(command: string, args?: Record<string, unknown>): Promise<T>;
  listen?: (event: string, handler: (event: { payload: CaptureOcrPayload }) => void) => Promise<() => void> | (() => void);
  convertFileSrc?: (path: string) => string;
}

function internals(): TauriInternals | undefined {
  return (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
}

const PNG_DATA_URL = /^data:image\/png;base64,/i;

/** 读取壳侧本次选区截图（可带物理像素尺寸）；浏览器或没有选区时返回 null。 */
export async function readCaptureSelection(): Promise<CaptureSelection | null> {
  const tauri = internals();
  if (tauri === undefined) return null;
  const result = await tauri.invoke<Partial<CaptureSelection> & { selection?: CaptureSelectionRect } | null>('capture_selection');
  if (result === null || typeof result?.pngDataUrl !== 'string' || !PNG_DATA_URL.test(result.pngDataUrl)) {
    return null;
  }
  // 卡 ce3feee2 D：尺寸是成对契约，两个都是正有限数才透传，供标注画布免解码直接用。
  const size = typeof result.width === 'number' && Number.isFinite(result.width) && result.width > 0
    && typeof result.height === 'number' && Number.isFinite(result.height) && result.height > 0
    ? { width: result.width, height: result.height }
    : null;
  return size === null ? { pngDataUrl: result.pngDataUrl } : { pngDataUrl: result.pngDataUrl, ...size };
}

/** 微信式编辑：读取整屏快照、初始选区和虚拟桌面物理尺寸。 */
export async function readCaptureEditor(): Promise<{ pngDataUrl: string; screen: { width: number; height: number }; selection: CaptureSelectionRect } | null> {
  const tauri = internals();
  if (tauri === undefined) return null;
  const result = await tauri.invoke<{ pngDataUrl?: string; width?: number; height?: number; selection?: CaptureSelectionRect } | null>('capture_selection');
  if (result === null || typeof result.pngDataUrl !== 'string' || !PNG_DATA_URL.test(result.pngDataUrl)) return null;
  if (typeof result.width !== 'number' || typeof result.height !== 'number') return null;
  const selection = result.selection ?? { x: 0, y: 0, width: result.width, height: result.height };
  return { pngDataUrl: result.pngDataUrl, screen: { width: result.width, height: result.height }, selection };
}

/** 微信式确认：按最终选区从原始整屏快照裁图。 */
export async function readCaptureRegion(): Promise<string | null> {
  const tauri = internals();
  if (tauri === undefined) return null;
  const result = await tauri.invoke<{ pngDataUrl?: string } | null>('capture_region');
  const url = result?.pngDataUrl;
  return typeof url === 'string' && PNG_DATA_URL.test(url) ? url : null;
}

/** 微信式确认前调整选区。 */
export async function setCaptureRegion(selection: { x: number; y: number; width: number; height: number }): Promise<void> {
  const tauri = internals();
  if (tauri === undefined) return;
  await tauri.invoke('capture_set_region', {
    x: Math.round(selection.x),
    y: Math.round(selection.y),
    width: Math.round(selection.width),
    height: Math.round(selection.height),
  });
}

export async function readOcrAvailability(): Promise<OcrAvailability | null> {
  const tauri = internals();
  if (tauri === undefined) return null;
  try {
    const result = await tauri.invoke<Partial<OcrAvailability> | null>('ocr_available');
    if (result === null || typeof result.available !== 'boolean' || typeof result.maxImageDimension !== 'number') {
      return null;
    }
    return { available: result.available, maxImageDimension: result.maxImageDimension };
  } catch {
    return null;
  }
}

/** 读取壳侧当前截图全局热键（默认 alt+t）；浏览器或命令失败时返回 null。 */
export async function readCaptureShortcut(): Promise<string | null> {
  const tauri = internals();
  if (tauri === undefined) return null;
  try {
    const result = await tauri.invoke<unknown>('capture_get_shortcut');
    return typeof result === 'string' && result.trim() !== '' ? result : null;
  } catch {
    return null;
  }
}

/** 改绑壳侧截图全局热键；失败时抛出的消息直接展示给用户。 */
export async function setCaptureShortcut(shortcut: string): Promise<void> {
  const tauri = internals();
  if (tauri === undefined) return;
  await tauri.invoke('capture_set_shortcut', { shortcut });
}

/** 主动触发一次截图，与全局热键走同一条壳侧实现；浏览器里无壳可触发。 */
export async function triggerCapture(): Promise<void> {
  const tauri = internals();
  if (tauri === undefined) return;
  await tauri.invoke('capture_start');
}

/** 浮窗挂载后取走建窗竞态期间壳侧缓存的 OCR 结果；没有待重放结果或无壳时返回 null。 */
export async function replayCachedOcr(): Promise<CaptureOcrPayload | null> {
  const tauri = internals();
  if (tauri === undefined) return null;
  try {
    const result = await tauri.invoke<CaptureOcrPayload | null>('capture_ocr_replay');
    if (result === null || typeof result !== 'object') return null;
    const payload = result as CaptureOcrPayload;
    if (typeof payload.error === 'string' && payload.error !== '') return payload;
    if (typeof payload.text === 'string') return payload;
    return null;
  } catch {
    return null;
  }
}

/** 关闭 capture 浮窗；浏览器里无壳可关，直接忽略。 */
export function invokeCaptureClose(): void {
  const tauri = internals();
  if (tauri === undefined) return;
  void tauri.invoke('capture_close').catch((error: unknown) => {
    console.error('capture_close 失败', error);
  });
}

/** 返回取消订阅函数；浏览器里用同名 CustomEvent 承载同一 payload，便于真实浏览器验证。 */
export function subscribeCaptureOcr(handler: (payload: CaptureOcrPayload) => void): () => void {
  const onDomEvent = (event: Event): void => {
    const detail = (event as CustomEvent<CaptureOcrPayload>).detail;
    if (detail !== undefined && detail !== null) handler(detail);
  };
  window.addEventListener('capture://ocr-ready', onDomEvent);

  const tauri = internals();
  let unlisten: (() => void) | undefined;
  let disposed = false;
  const maybeUnlisten = tauri?.listen?.('capture://ocr-ready', (event) => {
    if (!disposed) handler(event.payload);
  });
  if (maybeUnlisten !== undefined) {
    void Promise.resolve(maybeUnlisten).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
  }

  return () => {
    disposed = true;
    window.removeEventListener('capture://ocr-ready', onDomEvent);
    unlisten?.();
  };
}

/** 本地文件路径经 Tauri 转成可渲染 URL；浏览器里 data/blob/http 原样使用。 */
export function captureImageSrc(imagePath: string | null): string | null {
  if (imagePath === null || imagePath === '') return null;
  if (/^(data:|blob:|https?:)/i.test(imagePath)) return imagePath;
  return internals()?.convertFileSrc?.(imagePath) ?? imagePath;
}
