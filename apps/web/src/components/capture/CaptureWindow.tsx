/**
 * capture 浮窗（卡 9ae978b8）：工作区必选 + OCR 文本可编辑 + 截图缩略图 + 生成任务。
 * 复用 POST /api/issues/draft 与 NewIssueDialog 的多卡编辑器；选区截图由 capture_selection 拉取，
 * OCR 文本由 capture://ocr-ready 注入，本卡不接 OCR 实现，初始为空串。适配器失败时文本与截图原样保留。
 */
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Workspace } from '@agentboard/shared';
import { api } from '../../api/client';
import { createIssue } from '../../api/endpoints';
import {
  captureImageSrc,
  invokeCaptureClose,
  readOcrAvailability,
  readCaptureSelection,
  replayCachedOcr,
  subscribeCaptureOcr,
  type CaptureOcrPayload,
} from '../../lib/captureBridge';
import { DraftCardsEditor, useDraftCards } from '../../lib/draftCards';
import { imageMarkdown, insertImageMarkdown, type ImageMimeType } from '../../lib/imageDraft';
import {
  ADAPTER_LABEL,
  DRAFT_ADAPTERS,
  DraftAbortError,
  composeRequirementWithImages,
  mapDraftError,
  requestDraft,
  type DraftAdapter,
} from '../../lib/smartDraft';
import { BUTTON_PRIMARY, BUTTON_SECONDARY } from '../ui/buttonStyles';

const inputCls =
  'w-full rounded border border-hairline bg-surface-card px-2 py-1.5 text-sm text-ink outline-none transition-colors duration-150 focus:border-accent motion-reduce:transition-none';
const DATA_IMAGE = /^data:(image\/png|image\/jpeg|image\/webp);base64,(.+)$/i;

interface UploadedScreenshot {
  attachmentIds: string[];
  markdown: string | null;
}

function mimeExtension(mime: string): string {
  return mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
}

export function CaptureWindow() {
  const workspacesQuery = useQuery({
    queryKey: ['workspaces'],
    queryFn: () => api.get<Workspace[]>('/api/workspaces'),
  });
  const workspaces = workspacesQuery.data ?? [];

  const [workspaceId, setWorkspaceId] = useState('');
  const [requirement, setRequirement] = useState('');
  const [imagePath, setImagePath] = useState<string | null>(null);
  const [adapter, setAdapter] = useState<DraftAdapter>('opencode');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [ocrRunning, setOcrRunning] = useState(false);
  const [ocrAvailable, setOcrAvailable] = useState<boolean | null>(null);
  const ocrReceived = useRef(false);
  const [attachmentIds, setAttachmentIds] = useState<string[]>([]);
  const [screenshotMarkdown, setScreenshotMarkdown] = useState<string | null>(null);
  // e05c2e90：手动创建的任务标题，默认取识别文本首行。
  const [manualTitle, setManualTitle] = useState('');

  const draftCards = useDraftCards({
    workspaceId,
    priority: '中',
    attachmentIds,
    onNotice: setNotice,
    onAllCreated: () => {
      setNotice('已创建所选任务');
      setRequirement('');
      setImagePath(null);
      setAttachmentIds([]);
      setScreenshotMarkdown(null);
    },
  });

  useEffect(() => {
    let cancelled = false;
    readOcrAvailability()
      .then((availability) => {
        if (!cancelled && availability !== null) setOcrAvailable(availability.available);
      })
      .catch(() => {
        if (!cancelled) setOcrAvailable(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    readCaptureSelection()
      .then((selection) => {
        if (cancelled || selection === null) return;
        setImagePath(selection.pngDataUrl);
        setNotice('已载入本次截图，等待 OCR 识别结果');
        if (!ocrReceived.current) setOcrRunning(true);
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        setOcrRunning(false);
        setError(`读取截图失败：${cause instanceof Error ? cause.message : String(cause)}`);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // e05c2e90：先订阅事件再拉缓存，保证建窗竞态期间壳侧缓存的 OCR 结果不丢。
  useEffect(() => {
    const off = subscribeCaptureOcr(handleOcrPayload);
    replayCachedOcr()
      .then((payload) => {
        if (payload !== null) handleOcrPayload(payload);
      })
      .catch(() => undefined);
    return off;
  }, []);

  const handleOcrPayload = (payload: CaptureOcrPayload): void => {
    ocrReceived.current = true;
    setOcrRunning(false);
    if (typeof payload.error === 'string' && payload.error !== '') {
      setError(payload.error);
      setNotice(null);
      return;
    }
    if (typeof payload.text !== 'string') return;
    if (typeof payload.imagePath === 'string' && payload.imagePath !== '') setImagePath(payload.imagePath);
    setError(null);
    if (payload.text !== '') {
      setRequirement(payload.text);
      setManualTitle(payload.text.split('\n', 1)[0]?.trim().slice(0, 60) ?? '');
      setAttachmentIds([]);
      setScreenshotMarkdown(null);
      setNotice(payload.notice ?? '已载入截图识别文本，可编辑后生成任务');
      return;
    }
    setNotice(payload.notice ?? '未识别到文字，可手动输入');
  };


  const thumbnailSrc = captureImageSrc(imagePath);
  const canGenerate = workspaceId !== '' && requirement.trim() !== '' && !generating && !uploading && !ocrRunning;
  const canCreateDirect = workspaceId !== '' && manualTitle.trim() !== '' && !generating && !uploading && !ocrRunning;

  // e05c2e90：跳过草稿智能生成，直接按手动标题建单卡。
  const createDirect = async (): Promise<void> => {
    if (!canCreateDirect) return;
    const title = manualTitle.trim();
    setGenerating(true);
    setError(null);
    setNotice(null);
    try {
      const { attachmentIds: ids, markdown } = await uploadScreenshot(workspaceId);
      await createIssue(
        {
          workspace_id: workspaceId,
          title,
          description: markdown === null ? requirement.trim() : `${requirement.trim()}\n\n${markdown}`,
          priority: '中',
          labels: [],
          attachment_ids: ids,
        },
        { idempotencyKey: crypto.randomUUID() },
      );
      setNotice(`已创建任务：${title}`);
      setRequirement('');
      setManualTitle('');
      setImagePath(null);
      setAttachmentIds([]);
      setScreenshotMarkdown(null);
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setGenerating(false);
    }
  };

  const uploadScreenshot = async (targetWorkspaceId: string): Promise<UploadedScreenshot> => {
    if (imagePath === null) return { attachmentIds: [], markdown: null };
    const match = DATA_IMAGE.exec(imagePath);
    if (match === null) return { attachmentIds: [], markdown: null };
    const mime = match[1]!.toLowerCase() as ImageMimeType;
    let binary: string;
    try {
      binary = atob(match[2]!.replace(/\s+/g, ''));
    } catch {
      throw new Error('截图数据损坏，无法解码；文本已保留，重新截图后再试');
    }
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    const name = `capture.${mimeExtension(mime)}`;
    const file = new File([bytes], name, { type: mime });
    const result = await api.uploadAttachment(targetWorkspaceId, file, mime);
    const url = `/api/workspaces/${targetWorkspaceId}/attachments/${result.id}`;
    return { attachmentIds: [result.id], markdown: imageMarkdown(name, url) };
  };

  const generate = async (): Promise<void> => {
    if (!canGenerate) return;
    const text = requirement.trim();
    setGenerating(true);
    setError(null);
    setNotice(null);

    let ids = attachmentIds;
    let markdown = screenshotMarkdown;
    if (imagePath !== null && ids.length === 0) {
      setUploading(true);
      try {
        const uploaded = await uploadScreenshot(workspaceId);
        ids = uploaded.attachmentIds;
        markdown = uploaded.markdown;
        setAttachmentIds(ids);
        setScreenshotMarkdown(markdown);
      } catch (e) {
        setError(`截图上传失败：${e instanceof Error ? e.message : '未知错误'}；文本已保留，可重试。`);
        setGenerating(false);
        return;
      } finally {
        setUploading(false);
      }
    }

    try {
      const draftRequirement = composeRequirementWithImages(
        text,
        imagePath === null
          ? []
          : [{
              name: 'capture.png',
              mimeType: 'image/png',
              ...(ids[0] === undefined ? {} : { attachmentId: ids[0] }),
              uploaded: ids.length > 0,
            }],
      );
      const result = await requestDraft({ workspace_id: workspaceId, requirement: draftRequirement, adapter });
      if (result.cards.length >= 2) {
        draftCards.start(markdown === null
          ? result.cards
          : result.cards.map((card) => ({
              ...card,
              description: insertImageMarkdown(card.description, card.description.length, markdown).text,
            })));
        setNotice(`已按需求生成 ${result.cards.length} 张草稿卡，可逐张取消后创建`);
        return;
      }
      const card = result.cards[0]!;
      const description = markdown === null
        ? card.description
        : insertImageMarkdown(card.description, card.description.length, markdown).text;
      await createIssue(
        {
          workspace_id: workspaceId,
          title: card.title.trim() === '' ? '未命名任务' : card.title.trim(),
          description,
          priority: '中',
          labels: card.labels,
          attachment_ids: ids,
        },
        { idempotencyKey: crypto.randomUUID() },
      );
      setNotice(`已创建任务：${card.title.trim() === '' ? '未命名任务' : card.title.trim()}`);
      setRequirement('');
      setImagePath(null);
      setAttachmentIds([]);
      setScreenshotMarkdown(null);
      draftCards.clear();
    } catch (e) {
      if (e instanceof DraftAbortError) return;
      const detail = mapDraftError(e, adapter).replace('已回退到手动创建，需求原文已保留。', '需求与截图已保留，修改后可重试。');
      setError(detail);
    } finally {
      setGenerating(false);
    }
  };

  return (
    <main data-testid="capture-window" aria-label="截图捕获浮窗" className="h-full w-full overflow-auto bg-surface-page p-4 text-ink">
      <div className="mx-auto flex min-h-full w-full max-w-[520px] flex-col gap-3 rounded-lg border border-hairline bg-surface-card p-5 shadow-xl">
        {/* e05c2e90：decorations(false) 后的自绘标题栏，整条可拖动。 */}
        <div
          data-tauri-drag-region="deep"
          className="-m-5 mb-3 flex h-8 shrink-0 items-center justify-between border-b border-hairline bg-surface-raised px-3 select-none"
        >
          <span data-tauri-drag-region="deep" className="text-xs font-semibold text-ink-3">AgentBoard 截图生成任务</span>
          <button type="button" data-testid="capture-close" onClick={invokeCaptureClose} className={BUTTON_SECONDARY}>
            关闭
          </button>
        </div>
        <header className="flex items-start justify-between gap-3">
          <div>
            <h1 className="text-base font-semibold">从截图生成任务</h1>
            <p className="mt-1 text-xs text-ink-3">识别文本可编辑，确认后生成任务草稿</p>
          </div>
        </header>

        <label className="block text-sm">
          <span className="mb-1 block text-neutral-600 dark:text-neutral-300">工作区（必选）</span>
          <select
            data-testid="capture-workspace"
            value={workspaceId}
            onChange={(event) => setWorkspaceId(event.target.value)}
            className={inputCls}
          >
            <option value="">请选择工作区</option>
            {workspaces.map((workspace) => (
              <option key={workspace.id} value={workspace.id}>{workspace.name}</option>
            ))}
          </select>
        </label>

        <label className="flex min-h-0 flex-1 flex-col text-sm">
          <span className="mb-1 block text-neutral-600 dark:text-neutral-300">识别文本（可编辑）</span>
          <textarea
            data-testid="capture-requirement"
            rows={5}
            value={requirement}
            onChange={(event) => setRequirement(event.target.value)}
            placeholder="截图识别结果会填在这里，可直接修改"
            className={`${inputCls} min-h-[7.5rem] flex-1 resize-none`}
          />
        </label>

        {/* e05c2e90：手动建卡入口，标题默认取识别文本首行。 */}
        <div className="flex items-end gap-2">
          <label className="min-w-0 flex-1 text-sm">
            <span className="mb-1 block text-neutral-600 dark:text-neutral-300">任务标题（直接创建）</span>
            <input
              data-testid="capture-manual-title"
              value={manualTitle}
              onChange={(event) => setManualTitle(event.target.value)}
              placeholder="默认取识别文本首行，可修改"
              className={inputCls}
            />
          </label>
          <button
            type="button"
            data-testid="capture-create-direct"
            onClick={() => void createDirect()}
            disabled={!canCreateDirect}
            title={ocrRunning ? 'OCR 识别中' : workspaceId === '' ? '请先选择工作区' : manualTitle.trim() === '' ? '请先填写任务标题' : undefined}
            className={BUTTON_PRIMARY}
          >
            {generating ? '创建中…' : '直接创建'}
          </button>
        </div>

        <div data-testid="capture-ocr-entry" aria-disabled={ocrAvailable === false} className="text-xs">
          {ocrAvailable === false ? (
            <>
              <span aria-disabled="true" className="rounded border border-hairline bg-surface-raised px-2 py-1 text-ink-3">
                OCR 不可用（缺少语言包）
              </span>
              <p data-testid="capture-ocr-unavailable" className="mt-1 text-neutral-600 dark:text-neutral-300">
                请安装 OCR 语言包后重启应用，或直接在上方手动输入识别文本。
              </p>
            </>
          ) : (
            <span data-testid="capture-ocr-status" role="status" aria-live="polite" className={ocrRunning ? 'text-accent' : 'text-ink-3'}>
              {ocrRunning ? 'OCR 识别中…（整屏约 10–30 秒，可先编辑文本）' : ocrAvailable === null ? 'OCR 状态未知，可手动输入' : 'OCR 已就绪'}
            </span>
          )}
        </div>

        {thumbnailSrc !== null && (
          <div className="space-y-1">
            <p className="text-sm text-neutral-600 dark:text-neutral-300">截图缩略图</p>
            <img
              data-testid="capture-thumbnail"
              src={thumbnailSrc}
              alt="截图缩略图"
              className="max-h-40 w-full rounded border border-hairline bg-surface-raised object-contain"
            />
          </div>
        )}

        <label className="block text-sm">
          <span className="mb-1 block text-neutral-600 dark:text-neutral-300">执行方式</span>
          <select
            data-testid="capture-adapter"
            value={adapter}
            onChange={(event) => setAdapter(event.target.value as DraftAdapter)}
            className={inputCls}
          >
            {DRAFT_ADAPTERS.map((value) => (
              <option key={value} value={value}>{ADAPTER_LABEL[value]}</option>
            ))}
          </select>
        </label>

        <DraftCardsEditor controller={draftCards} />

        {notice !== null && <p data-testid="capture-status" role="status" className="text-xs text-accent">{notice}</p>}
        {error !== null && (
          <div data-testid="capture-error" role="alert" className="rounded border border-red-500/40 bg-red-500/5 p-3 text-sm text-red-600 dark:text-red-400">
            <p>{error}</p>
            <p className="mt-1 text-xs">识别文本与截图已保留。关闭浮窗后按 Alt+T 重新截图识别，或直接在上方手动输入。</p>
            <button type="button" data-testid="capture-retry" onClick={invokeCaptureClose} className={`${BUTTON_SECONDARY} mt-2`}>
              关闭并重新截图
            </button>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 border-t border-hairline pt-3">
          <button
            type="button"
            data-testid="capture-generate"
            onClick={() => void generate()}
            disabled={!canGenerate}
            title={ocrRunning ? 'OCR 识别中，可先编辑文本' : workspaceId === '' ? '请先选择工作区' : requirement.trim() === '' ? '请先填写识别文本' : undefined}
            className={BUTTON_PRIMARY}
          >
            {generating ? '生成中…' : '生成任务'}
          </button>
        </div>
      </div>
    </main>
  );
}
