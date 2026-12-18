/**
 * 新建 issue 弹窗（§7.6 + NEW-ISSUE-IMAGE + SMART-CREATE-UI）：
 * 标题 / 描述 / 优先级 / 标签 / 附件草稿（图片 + txt/json/xlsx 等任意文件）→ POST /api/issues；底部可在「手动创建 / 智能创建」间切换，
 * 切换不丢已填内容。智能创建调 POST /api/issues/draft（不落库）生成**可编辑草稿**，用户确认后才落库；
 * 失败（502/422/504/503）回退手动表单并保留需求原文与已选字段，错误码转中文；
 * warnings 以清单展示不吞掉。取消生成会 abort 请求，不按失败回退。
 * 附件粘贴 / 拖拽共用同一 pending 上传流程；图片另写正文引用，提交只传 `attachment_ids`。
 */
import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Priority, Workspace } from '@agentboard/shared';
import { api, type AttachmentUploadResult } from '../../api/client';
import { useClis } from '../../api/clis';
import { createIssue, dispatchIssue } from '../../api/endpoints';
import { useWorkspaceLabels } from '../../api/workspaceLabels';
import { WORKSPACES_KEY } from '../../lib/workspaceReorder';
import { postToastToOtherWindows, useToast } from '../../lib/toast';
import { MAX_DRAFT_ATTACHMENTS, MAX_ATTACHMENT_BYTES, collectDraftAttachments, filesFromClipboard, filesFromDataTransfer, imageMarkdown, insertImageMarkdown, removeImageMarkdown, replaceImageMarkdown, isImageMime } from '../../lib/imageDraft';
import {
  ADAPTER_LABEL,
  DRAFT_ADAPTERS,
  DraftAbortError,
  composeRequirementWithImages,
  mapDraftError,
  requestDraft,
  type DraftAdapter,
  type IssueDraft,
} from '../../lib/smartDraft';
import { DraftCardsEditor, useDraftCards } from '../../lib/draftCards';
import { NewIssueSurface } from '../newIssue/NewIssueSurface';
import { BUTTON_SECONDARY } from '../ui/buttonStyles';
import { LabelChipsEditor } from '../detail/LabelChipsEditor';

const inputCls =
  'w-full rounded border border-hairline bg-surface-card px-2 py-1.5 text-sm text-ink outline-none transition-colors duration-150 focus:border-accent motion-reduce:transition-none';

/** 卡 94f7e786：独立建单浮窗（standalone）里表单铺满窗口高度——富余空间给描述框，操作页脚贴住窗口底部，
 *  不再在窗口下方留大片空白；浏览器 Modal 承载时布局不变。 */
const FORM_CLS = 'space-y-3';
const FORM_CLS_STANDALONE = 'flex flex-1 flex-col space-y-3';
const DESC_LABEL_CLS = 'block text-sm';
const DESC_LABEL_CLS_STANDALONE = 'flex min-h-0 flex-1 flex-col text-sm';
const DESC_INPUT_CLS_STANDALONE = `${inputCls} min-h-[88px] flex-1 resize-none`;

// 卡 f85793f0：toast 文案里的标题超 24 字符截断加省略号（与需求示例一致）。
function truncateTitle(title: string): string {
  const trimmed = title.trim();
  return trimmed.length > 24 ? `${trimmed.slice(0, 24)}…` : trimmed;
}
/** EMPTY-DESC：与服务端同口径的空描述判定（留空时带 allow_empty=true 提交）。 */
function isBlankDescription(text: string): boolean {
  const stripped = text
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/^\s*(目标|范围|验收|验收标准|边界)\s*[:：]?\s*$/gm, '')
    .replace(/^\s*[-*+]\s*$/gm, '')
    .trim();
  return stripped === '';
}

interface PendingImage {
  localId: number;
  file: File;
  mimeType: string;
  status: 'uploading' | 'ready' | 'error';
  attachmentId?: string;
  /** IMG-IN-BODY：上传成功后写进正文的那段 markdown（仅图片）；移除草稿附件时按它精确回删 */
  markdown?: string;
  /** PASTE-IMAGE-PREVIEW（cf3ffef3）：图片草稿的本地 object URL 缩略图，粘贴即见；移除 / 清草稿时释放 */
  previewUrl?: string;
  error?: string;
}

function fileSize(size: number): string {
  return size < 1024 * 1024 ? `${Math.max(1, Math.round(size / 1024))} KB` : `${(size / (1024 * 1024)).toFixed(1)} MiB`;
}

/** 附件 tag 的类型徽标：图片按具体格式，其他文件按扩展名大写，无扩展名归为「文件」 */
function attachmentBadge(mime: string, fileName: string): string {
  if (isImageMime(mime)) return mime === 'image/png' ? 'PNG' : mime === 'image/webp' ? 'WebP' : '图片';
  const extension = fileName.split('.').at(-1)?.toLowerCase();
  return extension !== undefined && extension !== '' ? extension.toUpperCase() : '文件';
}

/**
 * PASTE-IMAGE-PREVIEW（卡 cf3ffef3）：图片草稿的缩略图用本地 object URL——粘贴瞬间可见，不依赖上传完成；
 * 无 object URL 的环境（jsdom 测试等）降级为无缩略图，释放侧同条件。
 */
function createPreviewUrl(file: File): string | undefined {
  return typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : undefined;
}

function releasePreviewUrl(url: string | undefined): void {
  if (url === undefined) return;
  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url);
}

type CreateMode = 'manual' | 'smart';

export interface NewIssueDialogProps {
  open: boolean;
  workspaceId: string;
  workspaceReady?: boolean;
  parentIssueId?: string | null;
  parentIssueTitle?: string;
  onClose: () => void;
  standalone?: boolean;
  closeOnEscape?: boolean;
  initialMode?: CreateMode;
  initialDescription?: string;
  initialImage?: File | null;
  extraFields?: ReactNode;
  allowDispatch?: boolean;
  /**
   * 卡 140e1928：本表单挂在会被销毁的窗口（/new-issue 浮窗）时，成功提示改投主窗展示，
   * 否则 toast 会随窗口一起消失。浏览器 Modal 内保持窗口内自弹。
   */
  crossWindowToast?: boolean;
  /**
   * 卡 5c4ed94a：给可复用的浮窗加「创建并继续」——提交成功后清空表单但保留窗口与目标工作区，
   * 便于连续录入多张卡；缺省只保留常规单个提交按钮。
   */
  allowCreateAnother?: boolean;
}

export function NewIssueDialog({
  open, workspaceId, workspaceReady = true, parentIssueId = null, parentIssueTitle, onClose,
  standalone = false, closeOnEscape = true, initialMode = 'manual', initialDescription = '',
  initialImage = null, extraFields, allowDispatch = false, crossWindowToast = false, allowCreateAnother = false,
}: NewIssueDialogProps) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const workspaceLocked = parentIssueId !== null;
  const [targetWorkspaceId, setTargetWorkspaceId] = useState(workspaceId);
  const targetWorkspace = targetWorkspaceId;
  const activeWorkspace = useRef(targetWorkspace);
  activeWorkspace.current = targetWorkspace;
  // 卡 57ff6b09：标签建议与看板共用同一查询（PERF-6），跟随目标工作区，WS 失效自动刷新
  const labelSuggestions = useWorkspaceLabels(targetWorkspace === '' ? null : targetWorkspace);
  const { data: workspaces, isPending: workspaceLoading, isError: workspaceError, refetch: retryWorkspaces } = useQuery({
    queryKey: WORKSPACES_KEY,
    queryFn: () => api.get<Workspace[]>('/api/workspaces'),
    enabled: open && !workspaceLocked,
    ...(standalone ? { retry: false } : {}),
  });
  const [title, setTitle] = useState(initialDescription.split(/\r?\n/, 1)[0] ?? '');
  const [description, setDescription] = useState(initialDescription);
  const [priority, setPriority] = useState<Priority>('中');
  const [labels, setLabels] = useState<string[]>([]);
  const [images, setImages] = useState<PendingImage[]>([]);
  const [error, setError] = useState<string | null>(null);
  const nextLocalId = useRef(0);
  const imagesRef = useRef<PendingImage[]>([]);
  imagesRef.current = images;
  /** IMG-IN-BODY：图片 markdown 插到正文光标处（与描述编辑器同一插入口径） */
  const descriptionRef = useRef(initialDescription);
  const descriptionCaretRef = useRef(0);
  const descriptionElRef = useRef<HTMLTextAreaElement | null>(null);
  descriptionRef.current = description;
  // 同一份草稿的重试复用同一幂等键；成功后换新键，避免下一次新建被当成重放
  const draftKeyRef = useRef<string>(crypto.randomUUID());

  // ---- 智能创建（SMART-CREATE-UI）----
  const [mode, setMode] = useState<CreateMode>(initialMode);
  const [requirement, setRequirement] = useState(initialDescription);
  const [adapter, setAdapter] = useState<DraftAdapter>('codex');
  /** 可选优先级：空串 = 不传（服务端按不推断处理），选了就原样透传 */
  const [draftPriority, setDraftPriority] = useState<Priority | ''>('');
  const [draft, setDraft] = useState<IssueDraft | null>(null);
  const [generating, setGenerating] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [smartMessage, setSmartMessage] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  /** 用户已取消：迟到结果直接丢弃，不按失败回退 */
  const cancelRef = useRef(false);
  // ---- MULTI-DRAFT（6a59ef60）：多条需求 → 多张可编辑卡，逐张取消/创建（共享实现见 lib/draftCards） ----
  const dispatchRequested = useRef(false);
  /** 卡 5c4ed94a：「创建并继续」把本次提交标记为留窗，成功分支据此不关窗、只清表。 */
  const keepOpenRef = useRef(false);
  const titleElRef = useRef<HTMLInputElement | null>(null);
  const draftCards = useDraftCards({
    workspaceId: targetWorkspace,
    priority: draftPriority === '' ? priority : draftPriority,
    attachmentIds: images.filter((item) => item.status === 'ready' && item.attachmentId).map((item) => item.attachmentId!),
    onIssuesCreated: (ids) => {
      if (!dispatchRequested.current) return;
      dispatchRequested.current = false;
      void Promise.allSettled(ids.map((id) => dispatchIssue(id, { cli: adapter, prompt: requirement.trim(), workspace_id: targetWorkspace }))).then((results) => {
        const failed = results.filter((item) => item.status === 'rejected').length;
        setError(failed ? `${failed} 张任务派发失败；任务已创建，请在看板重试派发。` : null);
        setSmartMessage(`已创建并派发 ${results.length - failed} 张任务`);
      });
    },
    onAllCreated: () => {
      if (allowDispatch) return;
      setTitle('');
      setDescription('');
      setRequirement('');
      setDraft(null);
      setDraftPriority('');
      setSmartMessage(null);
      clearImages();
      draftKeyRef.current = crypto.randomUUID();
      setError(null);
      onClose();
    },
    onNotice: setSmartMessage,
  });

  const { data: clis } = useClis(open);

  const clearImages = (): void => {
    for (const item of imagesRef.current) releasePreviewUrl(item.previewUrl);
    imagesRef.current = [];
    setImages([]);
  };

  useEffect(() => () => clearImages(), []);

  // 关闭或换父任务：草稿整体重置（下次打开全新表单）
  // 06cfe2c9：外部 workspaceId 变化时目标工作区跟随；工作区切换的清理见下方「附件跟随」effect
  useEffect(() => {
    setTargetWorkspaceId(workspaceId);
  }, [workspaceId]);
  useEffect(() => {
    for (const item of imagesRef.current) {
      if (item.markdown) {
        descriptionRef.current = removeImageMarkdown(descriptionRef.current, item.markdown);
      }
    }
    setDescription(descriptionRef.current);
    clearImages();
    setError(null);
    draftKeyRef.current = crypto.randomUUID();
    abortRef.current?.abort();
    abortRef.current = null;
    setGenerating(false);
    setDraft(null);
    setSmartMessage(null);
    if (parentIssueId !== null) setMode('manual');
  }, [open, parentIssueId]);

  // 生成中的计时：让用户看到「进度」（服务端超时 120s）
  useEffect(() => {
    if (!generating) return;
    setElapsed(0);
    const timer = setInterval(() => setElapsed((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [generating]);

  const patchImage = (localId: number, patch: Partial<PendingImage>): void => {
    setImages((current) => {
      const next = current.map((item) => (item.localId === localId ? { ...item, ...patch } : item));
      imagesRef.current = next;
      return next;
    });
  };

  /**
   * IMG-IN-BODY（卡 1e94e0b3）：上传成功后把图片 markdown 插到描述光标处——图片就该在正文里与文字穿插，
   * 而不是只剩一条挂在评论区的空评论。提交时仍传 attachment_ids 以便服务端绑定附件（不绑定会 24h 过期）。
   */
  const insertImageIntoDescription = (item: PendingImage, attachmentId: string): void => {
    const url = `/api/workspaces/${targetWorkspace}/attachments/${attachmentId}`;
    const markdown = imageMarkdown(item.file.name, url);
    const next = insertImageMarkdown(descriptionRef.current, descriptionCaretRef.current, markdown);
    descriptionRef.current = next.text;
    descriptionCaretRef.current = next.caret;
    setDescription(next.text);
    patchImage(item.localId, { attachmentId, markdown });
  };

  const uploadImage = (item: PendingImage): void => {
    const originWorkspace = targetWorkspace;
    patchImage(item.localId, { status: 'uploading', error: undefined });
    void api
      .uploadAttachment(targetWorkspace, item.file, item.mimeType)
      .then((result: AttachmentUploadResult) => {
        if (!imagesRef.current.some((image) => image.localId === item.localId) || activeWorkspace.current !== originWorkspace) return;
        patchImage(item.localId, { status: 'ready', attachmentId: result.id, error: undefined });
        if (isImageMime(item.mimeType)) insertImageIntoDescription(item, result.id);
      })
      .catch((e: unknown) => {
        patchImage(item.localId, { status: 'error', error: e instanceof Error ? e.message : '上传失败' });
      });
  };

  const addFiles = (files: File[]): void => {
    if (!workspaceReady || !targetWorkspace) {
      setError('请等待工作区加载完成后再添加图片');
      return;
    }
    const { accepted, rejection } = collectDraftAttachments(files, imagesRef.current.length, MAX_DRAFT_ATTACHMENTS);
    if (accepted.length > 0) {
      const created = accepted.map(({ file, mimeType }) => ({
        localId: ++nextLocalId.current,
        file,
        mimeType,
        status: 'uploading' as const,
        previewUrl: isImageMime(mimeType) ? createPreviewUrl(file) : undefined,
      }));
      const next = [...imagesRef.current, ...created];
      imagesRef.current = next;
      setImages(next);
      for (const item of created) uploadImage(item);
    }
    setError(rejection);
  };

  /**
   * 卡 76a00094：切换目标工作区不丢附件。
   * staged 附件绑在旧工作区（提交时服务端按 attachment_ids 校验空间），不能跨空间沿用；
   * 因此换空间时把每个附件重新上传到新工作区（图片另改写正文引用），标签全程保持可见。
   */
  const rebindImage = (item: PendingImage, workspace: string): void => {
    const previous = item.markdown;
    patchImage(item.localId, { status: 'uploading', error: undefined });
    void api
      .uploadAttachment(workspace, item.file, item.mimeType)
      .then((result: AttachmentUploadResult) => {
        if (activeWorkspace.current !== workspace) return;
        // 非图片附件只重传绑定、不写正文；图片把正文引用改到新工作区地址
        if (!isImageMime(item.mimeType)) {
          patchImage(item.localId, { status: 'ready', attachmentId: result.id, markdown: undefined, error: undefined });
          return;
        }
        const markdown = imageMarkdown(item.file.name, `/api/workspaces/${workspace}/attachments/${result.id}`);
        descriptionRef.current = replaceImageMarkdown(descriptionRef.current, previous ?? '', markdown);
        setDescription(descriptionRef.current);
        patchImage(item.localId, { status: 'ready', attachmentId: result.id, markdown, error: undefined });
      })
      .catch((e: unknown) => {
        if (activeWorkspace.current !== workspace) return;
        patchImage(item.localId, { status: 'error', error: e instanceof Error ? e.message : '上传失败' });
      });
  };

  useEffect(() => {
    for (const item of imagesRef.current) rebindImage(item, targetWorkspace);
    draftKeyRef.current = crypto.randomUUID();
    setError(null);
    setDraft(null);
    setSmartMessage(null);
    abortRef.current?.abort();
    abortRef.current = null;
    setGenerating(false);
  }, [targetWorkspace]);

  // OCR late arrival appends instead of replacing the user's edits.
  const previousSeed = useRef(initialDescription);
  useEffect(() => {
    if (!initialDescription || previousSeed.current === initialDescription) return;
    previousSeed.current = initialDescription;
    setDescription((text) => text ? `${text}\n${initialDescription}` : initialDescription);
    setRequirement((text) => text ? `${text}\n${initialDescription}` : initialDescription);
    setTitle((text) => text || initialDescription.split(/\r?\n/, 1)[0] || '');
  }, [initialDescription]);
  const seededImage = useRef<{ file: File; workspace: string } | null>(null);
  useEffect(() => {
    if (!open || !initialImage || !targetWorkspace) return;
    if (seededImage.current?.file === initialImage && seededImage.current.workspace === targetWorkspace) return;
    const previous = seededImage.current;
    if (previous && previous.file !== initialImage) {
      for (const image of imagesRef.current.filter((image) => image.file === previous.file)) removeImage(image);
    }
    // 卡 76a00094：同一张种子图已随目标工作区切换保留在草稿里 → 只更新归属，不再加一份
    if (imagesRef.current.some((image) => image.file === initialImage)) {
      seededImage.current = { file: initialImage, workspace: targetWorkspace };
      return;
    }
    seededImage.current = { file: initialImage, workspace: targetWorkspace };
    addFiles([initialImage]);
  }, [open, initialImage, targetWorkspace]);

  const removeImage = (item: PendingImage): void => {
    releasePreviewUrl(item.previewUrl);
    const next = imagesRef.current.filter((candidate) => candidate.localId !== item.localId);
    imagesRef.current = next;
    setImages(next);
    // IMG-IN-BODY：连正文里的引用一起摘掉，不留指向未提交附件的破图
    if (item.markdown !== undefined && item.markdown !== '') {
      const trimmed = removeImageMarkdown(descriptionRef.current, item.markdown);
      descriptionRef.current = trimmed;
      descriptionCaretRef.current = Math.min(descriptionCaretRef.current, trimmed.length);
      setDescription(trimmed);
    }
  };

  const create = useMutation({
    mutationFn: (body: {
      workspace_id: string;
      title: string;
      description: string;
      priority: Priority;
      labels: string[];
      attachment_ids: string[];
      parent_issue_id?: string;
      allow_empty?: boolean;
    }) => createIssue(body, { idempotencyKey: draftKeyRef.current }),
    onSuccess: async (_issue, variables) => {
      await queryClient.invalidateQueries({ queryKey: ['issues', targetWorkspace] });
      // 卡 f85793f0：手动建单成功 toast；variables.title 是重置前的用户输入。
      // 卡 140e1928：浮窗分支改投主窗，避免提示跟着销毁的浮窗一起消失。
      // 卡 5c4ed94a：本次提交来自「创建并继续」→ 成功分支只清表、不关窗。
      const keepOpen = keepOpenRef.current;
      keepOpenRef.current = false;
      const created = `「${truncateTitle(variables.title)}」任务创建完成`;
      await queryClient.invalidateQueries({ queryKey: ['issues', workspaceId] });
      if (crossWindowToast) postToastToOtherWindows(created);
      else toast.success(created);
      setTitle('');
      setDescription('');
      setPriority('中');
      setLabels([]);
      setRequirement('');
      setDraft(null);
      setDraftPriority('');
      setSmartMessage(null);
      clearImages();
      draftKeyRef.current = crypto.randomUUID();
      setError(null);
      if (keepOpen) {
        titleElRef.current?.focus();
        return;
      }
      onClose();
    },
    onError: (e) => {
      // 卡 5c4ed94a：失败保留输入，也不把下一次常规提交误判成「创建并继续」。
      keepOpenRef.current = false;
      setError(e instanceof Error ? e.message : '创建失败');
    },
  });

  /** 当前所选执行方式在本机是否可用（按 /api/clis 实时判断；列表未回来时不判不可用） */
  const selectedCli = (clis ?? []).find((c) => c.id === adapter);
  const adapterUnavailable = selectedCli !== undefined && selectedCli.installed === false;
  const uploading = images.some((item) => item.status === 'uploading');
  const uploadFailed = images.some((item) => item.status === 'error');
  const attachmentIds = images.filter((item) => item.attachmentId !== undefined).map((item) => item.attachmentId!);
  const canSubmit = workspaceReady && !create.isPending && !uploading && !uploadFailed && title.trim() !== '';

  /** SUBMIT-HINT：禁用时的第一条理由（与 canSubmit 同源判定；读屏经 aria-describedby，鼠标经 title） */
  const submitDisabledReason =
    !create.isPending && uploading
      ? '附件上传中'
      : !create.isPending && uploadFailed
        ? '附件上传失败'
        : !create.isPending && title.trim() === ''
          ? '请先填写标题'
          : null;

  const submit = (e: FormEvent): void => {
    e.preventDefault();
    if (!targetWorkspace || !canSubmit) return;
    // EMPTY-DESC：描述允许留空；留空时带 allow_empty=true 跳过服务端空面校验
    const blankDescription = isBlankDescription(description);
    create.mutate({
      workspace_id: targetWorkspace,
      title: title.trim(),
      description,
      priority,
      labels,
      // 只传附件 id；描述里不写 base64
      attachment_ids: attachmentIds,
      ...(parentIssueId !== null ? { parent_issue_id: parentIssueId } : {}),
      ...(blankDescription ? { allow_empty: true } : {}),
    });
  };

  /** 生成草稿：成功进可编辑草稿表单；失败回退手动表单并保留需求原文 */
  const generate = async (): Promise<void> => {
    const text = requirement.trim();
    if (!workspaceReady || text === '' || !targetWorkspace || generating || imagesRef.current.some((item) => item.status !== 'ready')) return;
    setSmartMessage(null);
    setError(null);
    const controller = new AbortController();
    abortRef.current = controller;
    cancelRef.current = false;
    setGenerating(true);
    try {
      // KB-SMART-IMG：已粘贴的图片随需求一起交给草稿服务（服务端只收文本 → 前端拼「需求 + 图片说明块」）
      const draftRequirement = composeRequirementWithImages(
        text,
        imagesRef.current.map((item) => ({
          name: item.file.name,
          mimeType: item.mimeType,
          ...(item.attachmentId === undefined ? {} : { attachmentId: item.attachmentId }),
          uploaded: item.status === 'ready',
        })),
      );
      const result = await requestDraft(
        {
          workspace_id: targetWorkspace,
          requirement: draftRequirement,
          adapter,
          ...(draftPriority === '' ? {} : { priority: draftPriority }),
        },
        { signal: controller.signal },
      );
      if (cancelRef.current) return; // 用户已取消：丢弃迟到结果
      setDraft(result);
      // MULTI-DRAFT：≥2 张卡时不进单卡表单，改为多卡编辑器（1 条需求 1 张，可逐张取消）
      if (result.cards.length >= 2 || allowDispatch) {
        draftCards.start(result.cards);
        setSmartMessage(`已按需求分条生成 ${result.cards.length} 张草稿卡，可逐张编辑或取消后创建`);
        return;
      }
      draftCards.clear();
      // 草稿进共用字段，用户可直接编辑；优先级只按用户所选（不推断）
      setTitle(result.title);
      // IMG-IN-BODY：草稿是模型写的正文，已上传的图仍要落在正文里（否则又会变回「图挂在评论里」）
      const withImages = imagesRef.current.reduce(
        (text, item) => (item.markdown === undefined ? text : insertImageMarkdown(text, text.length, item.markdown).text),
        result.description,
      );
      descriptionRef.current = withImages;
      descriptionCaretRef.current = withImages.length;
      setDescription(withImages);
      setLabels(result.labels);
      if (draftPriority !== '') setPriority(draftPriority);
      setMode('manual');
      setSmartMessage(
        result.sessionReused && result.sessionTurn !== null
          ? `草稿已生成（同一草稿会话 · 第 ${result.sessionTurn} 轮；换工作区或执行方式会开新会话），可编辑后创建任务`
          : '草稿已生成，可编辑后创建任务',
      );
    } catch (e) {
      if (cancelRef.current || e instanceof DraftAbortError) return; // 取消不走失败回退
      setDraft(null);
      setSmartMessage(mapDraftError(e, adapter));
      // 回退手动表单：需求原文灌进描述（不覆盖用户已填的描述），保留已选优先级/标签
      setDescription((current) => (current.trim() === '' ? text : current));
      if (!allowDispatch) setMode('manual');
    } finally {
      abortRef.current = null;
      if (!cancelRef.current) setGenerating(false);
    }
  };

  /** 取消：立刻收起进度，迟到结果由 cancelRef 丢弃（不触发失败回退） */
  const cancelGenerate = (): void => {    cancelRef.current = true;
    abortRef.current?.abort();
    abortRef.current = null;
    setGenerating(false);
    setSmartMessage('已取消生成，需求原文保留在智能面板');
  };

  const onPaste = (event: ClipboardEvent<HTMLElement>): void => {
    const pasted = filesFromClipboard(event.clipboardData);
    if (pasted.length === 0) return;
    event.preventDefault();
    addFiles(pasted);
  };

  const onDrop = (event: DragEvent<HTMLElement>): void => {
    const dropped = filesFromDataTransfer(event.dataTransfer);
    if (dropped.length === 0) return;
    event.preventDefault();
    addFiles(dropped);
  };

  // 视图：草稿已生成且未切到智能面板 → 草稿编辑；否则按 mode 展示
  const showingDraft = draft !== null && mode === 'manual';

  const fieldBlock = (
    <>
      <label className="block text-sm">
        <span className="mb-1 block text-neutral-600 dark:text-neutral-300">标题</span>
        <input
          ref={titleElRef}
          data-testid="new-issue-title"
          aria-label="标题"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          required
          className={inputCls}
        />
      </label>
      <label className={standalone ? DESC_LABEL_CLS_STANDALONE : DESC_LABEL_CLS}>
        <span className="mb-1 block text-neutral-600 dark:text-neutral-300">描述（markdown，可选：正文 + 验收标准）</span>
        <textarea
          data-testid="new-issue-description"
          aria-label="描述"
          ref={descriptionElRef}
          value={description}
          onChange={(e) => { setDescription(e.target.value); descriptionCaretRef.current = e.target.selectionStart; if (error !== null) setError(null); }}
          onSelect={(e) => { descriptionCaretRef.current = e.currentTarget.selectionStart; }}
          rows={4}
          className={standalone ? DESC_INPUT_CLS_STANDALONE : inputCls}
        />
      </label>
      <label className="block text-sm">
        <span className="mb-1 block text-neutral-600 dark:text-neutral-300">优先级</span>
        <select
          data-testid="new-issue-priority"
          aria-label="优先级"
          value={priority}
          onChange={(e) => setPriority(e.target.value as Priority)}
          className={inputCls}
        >
          <option value="低">低</option>
          <option value="中">中</option>
          <option value="高">高</option>
        </select>
      </label>
      <div className="block text-sm">
        <span className="mb-1 block text-neutral-600 dark:text-neutral-300">标签</span>
        <LabelChipsEditor
          labels={labels}
          suggestions={labelSuggestions}
          onChange={setLabels}
        />
      </div>
      {/* 06cfe2c9：目标工作区——默认当前工作区，可改；子任务模式锁定父任务所在工作区 */}
      <label className="block text-sm">
        <span className="mb-1 block text-neutral-600 dark:text-neutral-300">目标工作区</span>
        <select
          data-testid="new-issue-workspace"
          aria-label="目标工作区"
          value={targetWorkspace}
          disabled={workspaceLocked || !workspaceReady}
          onChange={(e) => setTargetWorkspaceId(e.target.value)}
          className={inputCls}
        >
          {targetWorkspace === '' && <option value="">请选择工作区</option>}
          {(workspaces ?? [{ id: workspaceId, name: workspaceId }]).filter((workspace) => !('archived_at' in workspace) || workspace.archived_at == null).map((workspace) => (
            <option key={workspace.id} value={workspace.id}>{workspace.name}</option>
          ))}
        </select>
        {workspaceLocked && (
          <span className="mt-1 block text-xs text-neutral-500 dark:text-neutral-400">子任务与父任务须在同一工作区</span>
        )}
      </label>
    </>
  );

  const smartPanel = (
    <div data-testid="smart-create-panel" className="space-y-3">
      <label className="block text-sm">
        <span className="mb-1 block text-neutral-600 dark:text-neutral-300">需求（一段自然语言，多行）</span>
        <textarea
          data-testid="smart-requirement"
          aria-label="需求"
          value={requirement}
          onChange={(e) => setRequirement(e.target.value)}
          rows={4}
          placeholder="例如：把看板列的纵向滚动修好，滚轮能滑动卡片；同时保留横向滚动"
          className={inputCls}
        />
      </label>
      <label className="block text-sm">
        <span className="mb-1 block text-neutral-600 dark:text-neutral-300">执行方式</span>
        <select
          data-testid="smart-adapter"
          aria-label="执行方式"
          value={adapter}
          onChange={(e) => setAdapter(e.target.value as DraftAdapter)}
          className={inputCls}
        >
          {DRAFT_ADAPTERS.map((id) => {
            const info = (clis ?? []).find((c) => c.id === id);
            // 可用性按 /api/clis 实时判断：明确 installed=false 才禁用（列表还没回来时不误伤）
            const unavailable = info !== undefined && info.installed === false;
            return (
              <option key={id} value={id} disabled={unavailable}>
                {ADAPTER_LABEL[id]}{unavailable ? '（本机不可用）' : ''}
              </option>
            );
          })}
        </select>
        {(() => {
          const info = (clis ?? []).find((c) => c.id === adapter);
          if (info === undefined || info.installed !== false) return null;
          return (
            <span data-testid="smart-adapter-hint" className="mt-1 block text-xs text-amber-700 dark:text-amber-300">
              {ADAPTER_LABEL[adapter]} 在本机不可用：请先在设置里安装/登录该 CLI，或换一个执行方式。
            </span>
          );
        })()}
      </label>
      <label className="block text-sm">
        <span className="mb-1 block text-neutral-600 dark:text-neutral-300">优先级（可选，原样使用，不推断）</span>
        <select
          data-testid="smart-priority"
          aria-label="优先级（可选）"
          value={draftPriority}
          onChange={(e) => setDraftPriority(e.target.value === '' ? '' : (e.target.value as Priority))}
          className={inputCls}
        >
          <option value="">不指定（沿用草稿）</option>
          <option value="低">低</option>
          <option value="中">中</option>
          <option value="高">高</option>
        </select>
      </label>
      {generating && (
        <p data-testid="smart-progress" role="status" className="text-sm text-neutral-600 dark:text-neutral-300">
          正在生成草稿… {elapsed}s（最多 120s）
        </p>
      )}
    </div>
  );

  const warningsBlock = draft !== null && draft.warnings.length > 0 && (
    <div data-testid="draft-warnings" className="rounded border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
      <p className="font-medium">生成时的提醒（{draft.warnings.length} 条）</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-4">
        {draft.warnings.map((warning, index) => (
          <li key={`${index}-${warning}`} data-testid={`draft-warning-${index}`}>{warning}</li>
        ))}
      </ul>
    </div>
  );

  return (
    <NewIssueSurface open={open} standalone={standalone} closeOnEscape={closeOnEscape} onClose={onClose}>
      <form onSubmit={submit} className={standalone ? FORM_CLS_STANDALONE : FORM_CLS} data-testid="new-issue-form" onPaste={onPaste}>
        {/* 状态预填（NEW-ISSUE-PLUS）：服务端创建时固定落「待规划」，这里只展示，不可改 */}
        <div className="flex items-center gap-2 text-sm">
          <span className="text-neutral-600 dark:text-neutral-300">状态</span>
          <span
            data-testid="new-issue-status"
            className="rounded-full bg-surface-raised px-2 py-0.5 text-xs font-medium text-ink-2"
          >
            待规划
          </span>
          <span className="text-xs text-neutral-500 dark:text-neutral-400">新建任务固定进入待规划</span>
        </div>

        {parentIssueId !== null && (
          <div className="flex items-center gap-2 text-sm">
            <span className="text-neutral-600 dark:text-neutral-300">父任务</span>
            <span
              data-testid="new-issue-parent"
              className="rounded-full bg-surface-raised px-2 py-0.5 text-xs font-medium text-ink-2"
            >
              {parentIssueTitle ?? parentIssueId}
            </span>
            <span className="text-xs text-neutral-500 dark:text-neutral-400">创建后自动挂到该父任务下</span>
          </div>
        )}

        {workspaceLoading && <p role="status" data-testid="new-issue-window-loading" className="text-xs text-ink-3">正在加载工作区…</p>}
        {workspaceError && <p role="alert" data-testid="new-issue-window-error" className="text-sm text-red-600">工作区加载失败 <button type="button" onClick={() => void retryWorkspaces()}>重试</button></p>}
        {workspaces?.every((workspace) => workspace.archived_at != null) && <p data-testid="new-issue-window-empty" role="status">暂无可用工作区，请先在主窗口创建或还原工作区。</p>}
        {extraFields}
        <DraftCardsEditor controller={draftCards} />
        {allowDispatch && draftCards.cards !== null && (
          <button type="button" data-testid="smart-create-and-dispatch" disabled={draftCards.creating || draftCards.remainingCount === 0}
            className={BUTTON_SECONDARY} onClick={() => {
              if (!window.confirm(`将创建 ${draftCards.remainingCount} 张任务并立即派发给「${ADAPTER_LABEL[adapter]}」，确认继续？`)) return;
              dispatchRequested.current = true;
              void draftCards.createCards();
            }}>创建并派发</button>
        )}

        {mode === 'smart' ? smartPanel : (
          <>
            {draft !== null && (
              <p data-testid="draft-status" role="status" className="text-xs text-accent">
                以下为智能生成的草稿，可直接编辑；确认无误后点「创建任务」才真正落库。
              </p>
            )}
            {warningsBlock}
            {fieldBlock}
          </>
        )}

        {/* 附件草稿：粘贴 / 拖拽两入口共用同一上传流程（SMART-CREATE-IMG：去掉「添加图片」按钮，
            附件以 tag 条呈现，可逐条删除；卡 13ceb8e0 扩到 txt/json/xlsx 等任意类型文件） */}
        <div
          data-testid="new-issue-dropzone"
          aria-label="新建任务附件草稿"
          className="space-y-2 rounded-lg border border-hairline bg-surface-card p-2"
          onDragOver={(event) => event.preventDefault()}
          onDrop={onDrop}
        >
          <p className="text-xs text-ink-3">
            在需求框粘贴或拖入附件（图片 PNG / JPEG / WebP，txt / json / xlsx 等任意文件均可；单个 ≤ {fileSize(MAX_ATTACHMENT_BYTES)}，最多 {MAX_DRAFT_ATTACHMENTS} 个）
          </p>

          {images.length > 0 && (
            <ul aria-label="待创建任务的附件" data-testid="new-issue-image-tags" className="flex flex-wrap items-center gap-1.5">
              {images.map((item) => (
                <li
                  key={item.localId}
                  data-testid={`new-issue-image-${item.localId}`}
                  title={`${item.file.name} · ${fileSize(item.file.size)}`}
                  className={`inline-flex max-w-full items-center gap-1 rounded border px-1.5 py-0.5 text-xs ${
                    item.status === 'error' ? 'border-red-300 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300' : 'border-hairline bg-surface-raised text-ink-2'
                  }`}
                >
                  {item.previewUrl !== undefined && (
                    <img src={item.previewUrl} alt={`预览 ${item.file.name}`} className="h-8 w-8 shrink-0 rounded object-cover" />
                  )}
                  <span aria-hidden className="text-[10px] text-ink-3">{attachmentBadge(item.mimeType, item.file.name)}</span>
                  <span className="max-w-[12rem] truncate">{item.file.name}</span>
                  <span className="text-ink-3" data-testid={`new-issue-image-status-${item.localId}`}>
                    {item.status === 'uploading' ? '上传中…' : item.status === 'ready' ? '已上传' : '上传失败'}
                  </span>
                  {item.status === 'error' && (
                    <button
                      type="button"
                      aria-label={`重试上传 ${item.file.name}`}
                      onClick={() => uploadImage(item)}
                      className="underline"
                    >
                      重试
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid={`new-issue-image-remove-${item.localId}`}
                    aria-label={`移除附件 ${item.file.name}`}
                    disabled={item.status === 'uploading'}
                    onClick={() => removeImage(item)}
                    className="rounded px-1 leading-none text-ink-3 hover:bg-surface-card hover:text-ink disabled:opacity-40"
                  >
                    ×
                  </button>
                  {item.error && (
                    <span role="alert" className="text-[11px]">{item.error}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        {smartMessage !== null && (
          <p
            data-testid="smart-message"
            role={showingDraft ? 'status' : 'alert'}
            className={`text-sm ${showingDraft || smartMessage.startsWith('已取消') ? 'text-neutral-600 dark:text-neutral-300' : 'text-red-600 dark:text-red-400'}`}
          >
            {smartMessage}
          </p>
        )}
        {error !== null && (
          <p role="alert" data-testid="new-issue-error" className="text-sm text-red-600 dark:text-red-400">
            {error}
          </p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-neutral-200 pt-2 dark:border-neutral-800">
          {/* 底部切换：手动 / 智能，切换不丢已填内容（manual 字段与智能面板状态各自独立保存） */}
          <div className="flex items-center gap-1" role="tablist" aria-label="创建方式">
            <button
              type="button"
              role="tab"
              data-testid="mode-manual"
              aria-selected={mode === 'manual'}
              onClick={() => setMode('manual')}
              className={`rounded px-2 py-1 text-xs ${mode === 'manual' ? 'bg-accent-soft font-medium text-accent dark:bg-accent-soft dark:text-accent' : 'text-neutral-600 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800'}`}
            >
              手动创建
            </button>
            {parentIssueId === null && (
              <button
                type="button"
                role="tab"
                data-testid="mode-smart"
                aria-selected={mode === 'smart'}
                onClick={() => setMode('smart')}
                className={`rounded px-2 py-1 text-xs ${mode === 'smart' ? 'bg-accent-soft font-medium text-accent dark:bg-accent-soft dark:text-accent' : 'text-neutral-600 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800'}`}
              >
                智能创建
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded px-3 py-1.5 text-sm text-ink-2 hover:bg-surface-raised disabled:cursor-not-allowed disabled:opacity-40"
            >
              取消
            </button>
            {mode === 'smart' && generating && (
              <button
                type="button"
                data-testid="smart-cancel"
                onClick={cancelGenerate}
                className={BUTTON_SECONDARY}
              >
                取消生成
              </button>
            )}
            {mode === 'smart' && !generating && (
              <button
                type="button"
                data-testid="smart-generate"
                onClick={() => void generate()}
                disabled={!workspaceReady || !targetWorkspace || requirement.trim() === '' || adapterUnavailable || images.some((item) => item.status !== 'ready')}
                className="rounded bg-accent px-3 py-1.5 text-sm font-medium text-accent-ink ab-transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
              >
                生成草稿
              </button>
            )}
            {mode === 'manual' && (
              <button
                type="submit"
                data-testid="new-issue-submit"
                disabled={!targetWorkspace || !canSubmit}
                title={submitDisabledReason ?? undefined}
                aria-describedby={submitDisabledReason !== null ? 'new-issue-submit-hint' : undefined}
                className="rounded bg-accent px-3 py-1.5 text-sm font-medium text-accent-ink ab-transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
              >
                创建任务
              </button>
            )}
            {mode === 'manual' && allowCreateAnother && (
              <button
                type="submit"
                data-testid="new-issue-create-another"
                onClick={() => { keepOpenRef.current = true; }}
                disabled={!targetWorkspace || !canSubmit}
                title={submitDisabledReason ?? '创建后不关闭浮窗，继续录下一张'}
                className={BUTTON_SECONDARY}
              >
                创建并继续
              </button>
            )}
            {mode === 'manual' && submitDisabledReason !== null && (
              <span id="new-issue-submit-hint" className="sr-only">
                {submitDisabledReason}
              </span>
            )}
          </div>
        </div>
      </form>
    </NewIssueSurface>
  );
}
