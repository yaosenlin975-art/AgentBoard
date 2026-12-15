/** 卡 070c09b0：截图编排保留；建单字段/上传/智能草稿只用共享 NewIssueDialog。 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  captureImageSrc, invokeCaptureClose, readCaptureEditor, readOcrAvailability,
  replayCachedOcr, showCaptureForm, subscribeCaptureOcr,
  type CaptureEditorData, type CaptureImageSize, type CaptureOcrPayload,
} from '../../lib/captureBridge';
import { ToastProvider } from '../../lib/toast';
import { isEditableTarget } from '../shell/useSidebarShortcut';
import { NewIssueDialog } from '../topbar/NewIssueDialog';
import { CaptureAnnotator } from './CaptureAnnotator';
import { CaptureEditor } from './CaptureEditor';
import { useAppStore } from '../../state/appStore';

function screenshotFile(dataUrl: string | null): File | null {
  if (!dataUrl) return null;
  const match = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/i.exec(dataUrl);
  if (!match) return null;
  try {
    const bytes = Uint8Array.from(atob(match[2]!), (char) => char.charCodeAt(0));
    return new File([bytes], 'capture.png', { type: match[1] });
  } catch { return null; }
}

export function CaptureWindow() {
  const [requirement, setRequirement] = useState('');
  const persistedWorkspaceId = useAppStore((s) => s.workspaceId);
  const [imagePath, setImagePath] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [ocrAvailable, setOcrAvailable] = useState<boolean | null>(null);
  const [ocrError, setOcrError] = useState<string | null>(null);
  const seenOcr = useRef(new Set<string>());
  const [annotating, setAnnotating] = useState(false);
  const [annotatorSize, setAnnotatorSize] = useState<CaptureImageSize | null>(null);
  const [editor, setEditor] = useState<CaptureEditorData | null>(null);
  const [terminated, setTerminated] = useState(false);
  const initialImage = useMemo(() => screenshotFile(imagePath), [imagePath]);

  useEffect(() => {
    let cancelled = false;
    readOcrAvailability().then((result) => {
      if (!cancelled && result) setOcrAvailable(result.available);
    }).catch(() => { if (!cancelled) setOcrAvailable(null); });
    return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    let cancelled = false;
    void readCaptureEditor().then((data) => {
      if (cancelled || !data) return;
      setEditor(data);
      setNotice('请圈选并编辑截图，再确认创建任务');
    });
    return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    let disposed = false;
    let unsubscribe: (() => void) | null = null;
    const receive = (payload: CaptureOcrPayload) => {
      const key = JSON.stringify(payload);
      if (disposed || seenOcr.current.has(key)) return;
      seenOcr.current.add(key);
      if (payload.imagePath) setImagePath(payload.imagePath);
      if (payload.notice) setNotice(payload.notice);
      if (payload.error) { setOcrError(payload.error); return; }
      setOcrError(null);
      const recognized = payload.text ?? '';
      if (recognized.trim()) setRequirement((text) => text ? `${text}\n${recognized}` : recognized);
    };
    unsubscribe = subscribeCaptureOcr(receive);
    void replayCachedOcr().then((cached) => { if (cached) receive(cached); });
    return () => { disposed = true; unsubscribe?.(); };
  }, []);
  const cancelEditor = () => {
    setEditor(null);
    setTerminated(true);
    invokeCaptureClose();
  };
  useEffect(() => {
    if (!editor) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isEditableTarget(event.target)) return;
      event.preventDefault();
      setEditor(null);
      setTerminated(true);
      invokeCaptureClose();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [editor]);

  if (terminated) return <main data-testid="capture-window" aria-label="截图捕获浮窗" className="h-full w-full bg-surface-page" />;
  if (editor) return <CaptureEditor imageSrc={editor.pngDataUrl} image={editor.image} selection={editor.selection}
    onConfirm={(png, size) => { setImagePath(png); setAnnotatorSize(size); setEditor(null); setNotice('已载入圈选后的截图'); showCaptureForm(); }}
    onCancel={cancelEditor} />;

  return <ToastProvider><main data-testid="capture-window" aria-label="截图捕获浮窗" className="h-full w-full overflow-auto bg-surface-page text-ink">
    <NewIssueDialog open standalone closeOnEscape={false} workspaceId={persistedWorkspaceId ?? ''} onClose={invokeCaptureClose} initialDescription={requirement} initialImage={initialImage} crossWindowToast
      extraFields={<div className="space-y-2">
        {annotating && imagePath && annotatorSize && <CaptureAnnotator imageSrc={imagePath} width={annotatorSize.width} height={annotatorSize.height}
    onExport={(png) => { setImagePath(png); setAnnotating(false); setNotice('已应用标注'); }} onCancel={() => setAnnotating(false)} />}

        {ocrAvailable === false && <p data-testid="capture-ocr-unavailable" role="status" className="text-xs text-ink-3">当前系统不支持 OCR，可手动输入文本创建任务。</p>}
        {ocrError && <p data-testid="capture-ocr-error" role="alert" className="text-xs text-red-600">OCR 识别失败：{ocrError}；截图与手动输入已保留。</p>}
        {imagePath && <div data-testid="capture-screenshot" className="space-y-2">
          <img src={captureImageSrc(imagePath) ?? undefined} alt="截图缩略图" className="max-h-40 rounded border border-hairline" />
          <button type="button" data-testid="capture-annotate" disabled={!annotatorSize} onClick={() => setAnnotating(true)} className="text-sm text-accent">标注截图</button>
        </div>}
        {notice && <p role="status" data-testid="capture-notice" className="text-xs text-ink-3">{notice}</p>}
      </div>} />
  </main></ToastProvider>;
}
