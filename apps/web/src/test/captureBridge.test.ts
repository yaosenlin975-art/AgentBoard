/**
 * capture 浮窗与壳的契约（卡 9ae978b8）：capture_selection / capture_close / capture://ocr-ready。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  captureImageSrc,
  invokeCaptureClose,
  readCaptureSelection,
  subscribeCaptureOcr,
} from '../lib/captureBridge';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
type OcrHandler = (event: { payload: { text: string } }) => void;

function installTauri(selection: { pngDataUrl: string } | null = null): { invoke: ReturnType<typeof vi.fn>; listen: ReturnType<typeof vi.fn> } {
  const invoke = vi.fn(async (command: string) => (command === 'capture_selection' ? selection : undefined));
  const listen = vi.fn();
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = { invoke, listen };
  return { invoke, listen };
}

afterEach(() => {
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

describe('captureBridge', () => {
  it('读取鼠标选区截图，调用 capture_selection 并校验 PNG data URL', async () => {
    const { invoke } = installTauri({ pngDataUrl: PNG });
    await expect(readCaptureSelection()).resolves.toEqual({ pngDataUrl: PNG });
    expect(invoke).toHaveBeenCalledWith('capture_selection');
  });

  it('非 PNG data URL 视为没有选区', async () => {
    installTauri({ pngDataUrl: 'https://example.test/shot.png' });
    await expect(readCaptureSelection()).resolves.toBeNull();
  });

  it('关闭浮窗调用 capture_close', () => {
    const { invoke } = installTauri();
    invokeCaptureClose();
    expect(invoke).toHaveBeenCalledWith('capture_close');
  });

  it('同时接收壳事件与浏览器 CustomEvent，退订时注销两者', async () => {
    let tauriHandler: OcrHandler | undefined;
    const unlisten = vi.fn();
    const { listen } = installTauri();
    listen.mockImplementation((_event: string, handler: OcrHandler) => {
      tauriHandler = handler;
      return unlisten;
    });
    const handler = vi.fn();
    const off = subscribeCaptureOcr(handler);
    await Promise.resolve();

    tauriHandler?.({ payload: { text: '壳侧 OCR' } });
    window.dispatchEvent(new CustomEvent('capture://ocr-ready', { detail: { text: '浏览器调试' } }));
    expect(handler).toHaveBeenNthCalledWith(1, { text: '壳侧 OCR' });
    expect(handler).toHaveBeenNthCalledWith(2, { text: '浏览器调试' });

    off();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it('data URL 原样用于缩略图', () => {
    expect(captureImageSrc(PNG)).toBe(PNG);
  });
});
