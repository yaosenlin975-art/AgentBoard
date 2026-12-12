/**
 * capture 浮窗（卡 9ae978b8）：工作区必选 + OCR 文本可编辑 + 截图缩略图 + 生成任务。
 * 复用 POST /api/issues/draft 与 NewIssueDialog 的多卡编辑器；选区截图由 capture_selection 拉取，
 * OCR 文本由 capture://ocr-ready 注入，本卡不接 OCR 实现，初始为空串。适配器失败时文本与截图原样保留。
 * 卡 ce3feee2：去外框描边、✕ 图标关闭、默认手动、截图先标注再进表单。
 * 卡 8b725e09：恢复完整表单；编辑器走 readCaptureEditor() 新契约（pngDataUrl/image/selection），
 * 选区 payload 自动进 CaptureEditor（不再用选区尺寸当整屏尺寸）；确认=标注导出替换截图，取消=保留原图。
 */
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Workspace } from '@agentboard/shared';
import { api } from '../../api/client';
import { createIssue } from '../../api/endpoints';
import {
  captureImageSrc,
  invokeCaptureClose,
  readCaptureEditor,
  readOcrAvailability,
  replayCachedOcr,
  showCaptureForm,
  subscribeCaptureOcr,
  type CaptureEditorData,
  type CaptureImageSize,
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
import { isEditableTarget } from '../shell/useSidebarShortcut';
import { CaptureAnnotator } from './CaptureAnnotator';
import { CaptureEditor } from './CaptureEditor';

const inputCls =
  'w-full rounded border border-hairline bg-surface-card px-2 py-1.5 text-sm text-ink outline-none transition-colors duration-150 focus:border-accent motion-reduce:transition-none';
const DATA_IMAGE = /^data:(image\/png|image\/jpeg|image\/webp);base64,(.+)$/i;
// 卡 ce3feee2 C：分段切换样式，选中态跟随 NewIssueDialog 的 tab（bg-accent-soft text-accent）。
const MODE_TAB_ACTIVE =
  'rounded px-3 py-1 text-sm font-medium text-accent bg-accent-soft ab-transition motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';
const MODE_TAB_IDLE =
  'rounded px-3 py-1 text-sm text-neutral-600 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800 ab-transition motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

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
  // 卡 ce3feee2 C：创建方式分段，默认手动；requirement/manualTitle 跨模式共享，切换不丢文本。
  const [createMode, setCreateMode] = useState<'manual' | 'smart'>('manual');
  // 卡 ce3feee2 D：标注阶段开关与选区物理尺寸（null = 尺寸未知，不可标注）。
  const [annotating, setAnnotating] = useState(false);
  const [annotatorSize, setAnnotatorSize] = useState<CaptureImageSize | null>(null);
  // 卡 8b725e09：capture_selection 的一次性 payload（整屏图 + 图片坐标系初始选区），非 null 时优先进编辑器。
  const [editor, setEditor] = useState<CaptureEditorData | null>(null);
  // 卡 6338c169：× / Esc 终止流程后置位——jsdom/浏览器里壳侧关窗有延迟，先卸载内容防误操作。
  const [terminated, setTerminated] = useState(false);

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

  // 卡 8b725e09：payload 直接进编辑器；图片尺寸由 bridge 按 naturalWidth/Height 解析，解码失败回退 payload 兜底值。
  useEffect(() => {
    let cancelled = false;
    readCaptureEditor()
      .then((data) => {
        if (cancelled || data === null) return;
        setEditor(data);
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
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

  // 所有换图入口统一清上传缓存，避免标注后仍引用旧附件。
  const replaceScreenshot = (image: string): void => {
    setImagePath(image);
    setAttachmentIds([]);
    setScreenshotMarkdown(null);
  };

  const handleOcrPayload = (payload: CaptureOcrPayload): void => {
    ocrReceived.current = true;
    setOcrRunning(false);
    if (typeof payload.error === 'string' && payload.error !== '') {
      setError(payload.error);
      setNotice(null);
      return;
    }
    if (typeof payload.text !== 'string') return;
    if (typeof payload.imagePath === 'string' && payload.imagePath !== '') replaceScreenshot(payload.imagePath);
    setError(null);
    if (payload.text !== '') {
      const text = payload.text;
      setRequirement((current) => current.trim() === '' ? text : current);
      setManualTitle((current) => current.trim() === '' ? text.split('\n', 1)[0]?.trim().slice(0, 60) ?? '' : current);
      setNotice(payload.notice ?? '已载入截图识别文本，可编辑后生成任务');
      return;
    }
    setNotice(payload.notice ?? '未识别到文字，可手动输入');
  };
  // 卡 ce3feee2 D：标注导出替换截图原图；取消则保留原图直接进表单。
  const handleAnnotateExport = (pngDataUrl: string): void => {
    replaceScreenshot(pngDataUrl);
    setAnnotating(false);
    setNotice('已应用标注后的截图');
  };

  const handleAnnotateCancel = (): void => {
    setAnnotating(false);
    setNotice('已保留原始截图，未应用标注');
  };
  const thumbnailSrc = captureImageSrc(imagePath);
  const canGenerate = workspaceId !== '' && requirement.trim() !== '' && !generating && !uploading && !ocrRunning;
  const canCreateDirect = workspaceId !== '' && manualTitle.trim() !== '' && !generating && !uploading;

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

  // 卡 8b725e09：编辑器确认 = 标注后的选区图替换截图原图，随后按原图流程可继续标注/创建。
  const handleEditorConfirm = (pngDataUrl: string, size: CaptureImageSize): void => {
    replaceScreenshot(pngDataUrl);
    setAnnotatorSize(size);
    setEditor(null);
    setNotice('已载入圈选后的截图');
    // 卡 21532a1c 第 4 条：表单阶段不再全屏——编辑窗缩成屏幕正中的小浮窗。
    showCaptureForm();
  };

  // 卡 6338c169：编辑器取消（× / 同阶段 Esc）= 终止整个截图流程——关窗、清壳侧选区状态，
  // 不带原图进表单、不上传、不建任务。capture_close 同时清 LAST_RECT/LAST_SELECTION。
  const handleEditorCancel = (): void => {
    setEditor(null);
    setTerminated(true);
    invokeCaptureClose();
  };

  // 卡 6338c169：编辑器阶段 Esc 与 × 同义（终止流程）。输入焦点（文字标注 input 等）
  // 不在这里消费——CaptureEditor 的文字输入自己处理 Esc 退出编辑，不终止流程。
  useEffect(() => {
    if (editor === null) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || isEditableTarget(event.target)) return;
      event.preventDefault();
      setEditor(null);
      setTerminated(true);
      invokeCaptureClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editor]);

  // 终止后壳侧销毁窗口前的空档：渲染空壳，表单/编辑器都不出现。
  if (terminated) {
    return <main data-testid="capture-window" aria-label="截图捕获浮窗" className="h-full w-full bg-surface-page" />;
  }

  return (
    <main data-testid="capture-window" aria-label="截图捕获浮窗" className="h-full w-full overflow-auto bg-surface-page p-4 text-ink">
      {/* 卡 ce3feee2 A：去掉卡片外框描边，保留圆角/背景/阴影。 */}
      <div data-testid="capture-card" className="mx-auto flex min-h-full w-full max-w-[520px] flex-col gap-3 rounded-lg bg-surface-card p-5 shadow-xl">
        {/* 卡 ce3feee2 B：decorations(false) 自绘标题栏整条可拖动；去标题栏描边，关闭改 ✕ 图标按钮。 */}
        <div
          data-tauri-drag-region="deep"
          className="-m-5 mb-3 flex h-8 shrink-0 items-center justify-between bg-surface-raised px-3 select-none"
        >
          <span data-tauri-drag-region="deep" className="text-xs font-semibold text-ink-3">AgentBoard 截图生成任务</span>
          <button
            type="button"
            data-testid="capture-close"
            onClick={invokeCaptureClose}
            aria-label="关闭"
            title="关闭"
            className="flex size-7 items-center justify-center rounded-full text-ink-3 ab-transition hover:bg-black/10 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent dark:hover:bg-white/10 motion-reduce:transition-none"
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
        {/* 卡 8b725e09：capture_selection payload 到达后优先进圈选编辑器，确认/取消后才回落到表单。 */}
        {editor !== null ? (
          <CaptureEditor
            imageSrc={editor.pngDataUrl}
            image={editor.image}
            selection={editor.selection}
            onConfirm={handleEditorConfirm}
            onCancel={handleEditorCancel}
          />
        ) : annotating && annotatorSize !== null && imagePath !== null ? (
          <div className="flex min-w-0 flex-1 flex-col gap-3">
            <div className="flex items-baseline justify-between gap-2">
              <h1 className="text-sm font-semibold">标注本次截图</h1>
              <p className="text-xs text-ink-3">支持圆环/矩形/文字/箭头；导出带入任务，跳过则直接用原图</p>
            </div>
            <div className="min-w-0 flex-1 overflow-auto">
              <CaptureAnnotator
                imageSrc={imagePath}
                width={annotatorSize.width}
                height={annotatorSize.height}
                onExport={handleAnnotateExport}
                onCancel={handleAnnotateCancel}
              />
            </div>
          </div>
        ) : (
          <>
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

        {/* 卡 ce3feee2 C：手动/智能分段切换，默认手动；requirement/manualTitle 是共享 state，切换不丢 OCR 已灌入文本。 */}
        <div role="tablist" aria-label="创建方式" className="flex items-center gap-1">
          <button
            type="button"
            role="tab"
            data-testid="capture-mode-manual"
            aria-selected={createMode === 'manual'}
            onClick={() => setCreateMode('manual')}
            className={createMode === 'manual' ? MODE_TAB_ACTIVE : MODE_TAB_IDLE}
          >
            手动创建
          </button>
          <button
            type="button"
            role="tab"
            data-testid="capture-mode-smart"
            aria-selected={createMode === 'smart'}
            onClick={() => setCreateMode('smart')}
            className={createMode === 'smart' ? MODE_TAB_ACTIVE : MODE_TAB_IDLE}
          >
            智能创建
          </button>
        </div>

        {createMode === 'manual' ? (
          <>
            {/* e05c2e90：手动标题，默认取识别文本首行。 */}
            <label className="block text-sm">
              <span className="mb-1 block text-neutral-600 dark:text-neutral-300">任务标题</span>
              <input
                data-testid="capture-manual-title"
                value={manualTitle}
                onChange={(event) => setManualTitle(event.target.value)}
                placeholder="默认取识别文本首行，可修改"
                className={inputCls}
              />
            </label>
            <label className="flex min-h-0 flex-1 flex-col text-sm">
              <span className="mb-1 block text-neutral-600 dark:text-neutral-300">任务描述（可留空）</span>
              <textarea
                data-testid="capture-requirement"
                rows={5}
                value={requirement}
                onChange={(event) => setRequirement(event.target.value)}
                placeholder="手动输入任务描述；截图识别结果也会填在这里"
                className={`${inputCls} min-h-[7.5rem] flex-1 resize-none`}
              />
            </label>
          </>
        ) : (
          <>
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
          </>
        )}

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
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm text-neutral-600 dark:text-neutral-300">截图缩略图</p>
              {annotatorSize !== null && (
                <button
                  type="button"
                  data-testid="capture-annotate"
                  onClick={() => setAnnotating(true)}
                  className="text-xs text-accent ab-transition hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none"
                >
                  编辑标注
                </button>
              )}
            </div>
            <img
              data-testid="capture-thumbnail"
              src={thumbnailSrc}
              alt="截图缩略图"
              className="max-h-40 w-full rounded border border-hairline bg-surface-raised object-contain"
            />
          </div>
        )}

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
          {createMode === 'manual' ? (
            <button
              type="button"
              data-testid="capture-create-direct"
              onClick={() => void createDirect()}
              disabled={!canCreateDirect}
              title={workspaceId === '' ? '请先选择工作区' : manualTitle.trim() === '' ? '请先填写任务标题' : undefined}
              className={BUTTON_PRIMARY}
            >
              {generating ? '创建中…' : '创建任务'}
            </button>
          ) : (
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
          )}
        </div>
          </>
        )}
      </div>
    </main>
  );
}
