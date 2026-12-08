/**
 * capture 浮窗与壳的契约（卡 9ae978b8）：capture_selection / capture_close / capture://ocr-ready。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  captureImageSrc,
  invokeCaptureClose,
  readCaptureSelection,
  readCaptureShortcut,
  readOcrAvailability,
  setCaptureShortcut,
  subscribeCaptureOcr,
  triggerCapture,
} from '../lib/captureBridge';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
type OcrHandler = (event: { payload: { text: string } }) => void;

function installTauri(selection: { pngDataUrl: string; width?: number; height?: number } | null = null): { invoke: ReturnType<typeof vi.fn>; listen: ReturnType<typeof vi.fn> } {
  const invoke = vi.fn(async (command: string) => {
    if (command === 'capture_selection') return selection;
    if (command === 'ocr_available') return { available: true, maxImageDimension: 4096 };
    return undefined;
  });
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

  it('卡 ce3feee2 D：capture_selection 带正有限尺寸时成对透传给浮窗', async () => {
    const { invoke } = installTauri({ pngDataUrl: PNG, width: 640, height: 360 });
    await expect(readCaptureSelection()).resolves.toEqual({ pngDataUrl: PNG, width: 640, height: 360 });
    expect(invoke).toHaveBeenCalledWith('capture_selection');
  });

  it('卡 ce3feee2 D：尺寸不完整或非法（缺一/0/NaN/Infinity）时整对忽略', async () => {
    installTauri({ pngDataUrl: PNG, width: 640 });
    await expect(readCaptureSelection()).resolves.toEqual({ pngDataUrl: PNG });
    installTauri({ pngDataUrl: PNG, width: 0, height: 360 });
    await expect(readCaptureSelection()).resolves.toEqual({ pngDataUrl: PNG });
    installTauri({ pngDataUrl: PNG, width: Number.NaN, height: 360 });
    await expect(readCaptureSelection()).resolves.toEqual({ pngDataUrl: PNG });
    installTauri({ pngDataUrl: PNG, width: Number.POSITIVE_INFINITY, height: 360 });
    await expect(readCaptureSelection()).resolves.toEqual({ pngDataUrl: PNG });
  });

  it('读取 OCR 可用性，调用 ocr_available 并保留尺寸上限', async () => {
    const { invoke } = installTauri();
    await expect(readOcrAvailability()).resolves.toEqual({ available: true, maxImageDimension: 4096 });
    expect(invoke).toHaveBeenCalledWith('ocr_available');
  });

  it('ocr_available 命令失败时视为状态未知', async () => {
    const { invoke } = installTauri();
    invoke.mockImplementation(async () => { throw new Error('not allowed'); });
    await expect(readOcrAvailability()).resolves.toBeNull();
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

  it('读取壳侧截图热键，调用 capture_get_shortcut', async () => {
    const { invoke } = installTauri();
    invoke.mockImplementation(async (command: string) => command === 'capture_get_shortcut' ? 'alt+t' : undefined);
    await expect(readCaptureShortcut()).resolves.toBe('alt+t');
    expect(invoke).toHaveBeenCalledWith('capture_get_shortcut');
  });

  it('热键命令返回非法值或失败时回落 null', async () => {
    const { invoke } = installTauri();
    invoke.mockImplementation(async () => 42);
    await expect(readCaptureShortcut()).resolves.toBeNull();
    invoke.mockImplementation(async () => { throw new Error('not allowed'); });
    await expect(readCaptureShortcut()).resolves.toBeNull();
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    await expect(readCaptureShortcut()).resolves.toBeNull();
  });

  it('改绑热键调用 capture_set_shortcut 并把失败消息抛给调用方', async () => {
    const { invoke } = installTauri();
    await expect(setCaptureShortcut('ctrl+shift+k')).resolves.toBeUndefined();
    expect(invoke).toHaveBeenCalledWith('capture_set_shortcut', { shortcut: 'ctrl+shift+k' });
    invoke.mockImplementation(async () => { throw new Error('快捷键注册失败（可能与其他程序冲突）'); });
    await expect(setCaptureShortcut('ctrl+k')).rejects.toThrow('快捷键注册失败');
  });

  it('立即截图与全局热键共用 capture_start 命令', async () => {
    const { invoke } = installTauri();
    await expect(triggerCapture()).resolves.toBeUndefined();
    expect(invoke).toHaveBeenCalledWith('capture_start');
  });
});
