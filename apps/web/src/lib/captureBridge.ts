/**
 * capture 浮窗与桌面壳的契约桥（设计稿 §5，capture-2 返工后的原生覆盖层契约）：
 * - 浮窗挂载后拉取本次选区：invoke('capture_selection') → { pngDataUrl }
 * - 关闭浮窗：invoke('capture_close')
 * - 壳 → Web：capture://ocr-ready，payload { text }
 * OCR 接线由 capture-5 负责；这里只收口命令与事件，不在 UI 里散落 Tauri 全局对象。
 * 原生覆盖层的选区与取消都在壳内完成，Web 不再有 capture_confirm / capture_cancel。
 */
export interface CaptureSelection {
  /** 选区 PNG，data:image/png;base64,...；壳侧从 CaptureState 位图裁切编码。 */
  pngDataUrl: string;
}

export interface CaptureOcrPayload {
  text: string;
  /** 仅浏览器/调试时用于直接给缩略图；壳侧正常只发 text。 */
  imagePath?: string;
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

/** 读取壳侧本次选区截图；浏览器或没有选区时返回 null。 */
export async function readCaptureSelection(): Promise<CaptureSelection | null> {
  const tauri = internals();
  if (tauri === undefined) return null;
  const result = await tauri.invoke<Partial<CaptureSelection> | null>('capture_selection');
  if (result === null || typeof result?.pngDataUrl !== 'string' || !PNG_DATA_URL.test(result.pngDataUrl)) {
    return null;
  }
  return { pngDataUrl: result.pngDataUrl };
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
