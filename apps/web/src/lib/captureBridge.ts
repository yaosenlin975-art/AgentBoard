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

/** 图片自身的物理像素尺寸（= canvas 位图尺寸 / 标注坐标系）。 */
export interface CaptureImageSize {
  width: number;
  height: number;
}

export interface CaptureEditorData {
  /** 整屏快照 PNG（壳侧 `FULL_SELECTION`），图片自身像素即整屏物理像素。 */
  pngDataUrl: string;
  /**
   * 以 pngDataUrl 图片的 naturalWidth/Height 为准；壳侧 payload 的 width/height 是
   * 「选区尺寸」不是整屏尺寸（卡 8b725e09 白屏根因），只在图片解码失败时兜底。
   */
  image: CaptureImageSize;
  /** 图片坐标系下的初始选区，已收敛进图片范围。 */
  selection: CaptureSelectionRect;
}

/** 解码超时上限：拿不到图片尺寸时退回壳侧 payload，不让浮窗无限等。 */
const IMAGE_SIZE_TIMEOUT_MS = 1500;

function isPositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isValidRect(value: CaptureSelectionRect | undefined): value is CaptureSelectionRect {
  return value !== undefined
    && [value.x, value.y, value.width, value.height].every((n) => typeof n === 'number' && Number.isFinite(n))
    && value.width > 0
    && value.height > 0;
}

/** 把壳侧选区收敛进图片范围；缺省或非法时退回整张图。 */
function fitSelection(rect: CaptureSelectionRect | null, image: CaptureImageSize): CaptureSelectionRect {
  if (rect === null) return { x: 0, y: 0, width: image.width, height: image.height };
  const x = Math.min(Math.max(0, Math.round(rect.x)), Math.max(0, image.width - 1));
  const y = Math.min(Math.max(0, Math.round(rect.y)), Math.max(0, image.height - 1));
  return {
    x,
    y,
    width: Math.min(Math.max(1, Math.round(rect.width)), image.width - x),
    height: Math.min(Math.max(1, Math.round(rect.height)), image.height - y),
  };
}

/** 用图片自身解码尺寸；解码失败或尺寸为空时 reject。 */
function decodeImageSize(src: string): Promise<CaptureImageSize> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      if (isPositive(image.naturalWidth) && isPositive(image.naturalHeight)) {
        resolve({ width: image.naturalWidth, height: image.naturalHeight });
        return;
      }
      reject(new Error('截图尺寸为空'));
    };
    image.onerror = () => reject(new Error('截图解码失败'));
    image.src = src;
  });
}

/** 解码图片尺寸；失败或超时返回 null，由调用方决定兜底。 */
function resolveImageSize(src: string): Promise<CaptureImageSize | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), IMAGE_SIZE_TIMEOUT_MS);
    decodeImageSize(src).then(
      (size) => {
        clearTimeout(timer);
        resolve(size);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

/**
 * 微信式编辑：读取整屏快照 + 初始选区，尺寸一律按图片自身像素给出。
 * payload 只带 pngDataUrl（旧壳）时也照样能进编辑器，不再因为缺 width/height 判空。
 */
export async function readCaptureEditor(): Promise<CaptureEditorData | null> {
  const tauri = internals();
  if (tauri === undefined) return null;
  const result = await tauri.invoke<
    { pngDataUrl?: string; width?: number; height?: number; selection?: CaptureSelectionRect } | null
  >('capture_selection');
  if (result === null || typeof result.pngDataUrl !== 'string' || !PNG_DATA_URL.test(result.pngDataUrl)) return null;
  const payloadSize = isPositive(result.width) && isPositive(result.height)
    ? { width: result.width, height: result.height }
    : null;
  const image = (await resolveImageSize(result.pngDataUrl)) ?? payloadSize;
  if (image === null) return null;
  const payloadRect: CaptureSelectionRect | null = payloadSize === null
    ? null
    : { x: 0, y: 0, width: payloadSize.width, height: payloadSize.height };
  return {
    pngDataUrl: result.pngDataUrl,
    image,
    selection: fitSelection(isValidRect(result.selection) ? result.selection : payloadRect, image),
  };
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

/** 卡 21532a1c：标注/圈选结束进表单阶段——壳侧把全屏编辑窗缩成屏幕正中的小浮窗；浏览器里无壳可调，忽略。 */
export function showCaptureForm(): void {
  const tauri = internals();
  if (tauri === undefined) return;
  void tauri.invoke('capture_show_form').catch(() => undefined);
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
