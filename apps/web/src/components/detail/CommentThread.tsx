/** 评论时间线与图片附件草稿；图片交付未验证时，服务端会保留评论为待读。 */
import { forwardRef, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso';
import { MarkdownView } from '../../lib/markdown';
import type { AttachmentMetadata, Issue, RecipientAction } from '@agentboard/shared';
import { api, type AttachmentUploadResult } from '../../api/client';
import { addIssueComment, listIssueComments } from '../../api/endpoints';
import type { AgentRunRow } from '../../api/runs';
import { useCommentTriggerPreview } from '../../use-comment-trigger-preview';
import { attachmentIdsFromText } from '../../lib/imageDraft';
import { ACTIVITY_VISIBLE_LIMIT, buildTimeline, RUN_STATUS_LABEL, type TimelineItem } from '../../lib/commentRuns';
import { deepLinkCommentId, timelineIndexOf, useLandingOverscan } from '../../lib/commentScroll';
import { InlineRunCard } from './InlineRunCard';
import { CommentTriggerChips } from './comment-trigger-chips';
import { SteerBadge } from './steer-badge';
import { Badge } from '../ui/Badge';
import { EmptyState } from '../ui/EmptyState';
import { ImageLightbox } from '../ui/ImageLightbox';
import { VirtuosoSeed } from '../ui/VirtuosoSeed';

const MAX_ATTACHMENTS = 5;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MIME_BY_EXTENSION: Record<string, AttachmentUploadResult['mime_type']> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};

interface PendingAttachment {
  localId: number;
  file: File;
  mimeType: AttachmentUploadResult['mime_type'];
  previewUrl: string;
  status: 'uploading' | 'ready' | 'error';
  attachmentId?: string;
  error?: string;
}

function authorCli(author: string): string {
  return author.startsWith('agent:') ? author.slice('agent:'.length) : author;
}

function AuthorBadge({ author }: { author: string }) {
  if (author === 'user') return <Badge tone="blue" title="用户">user</Badge>;
  if (author.startsWith('agent:')) return <Badge tone="purple" title={author}>{authorCli(author)}</Badge>;
  return <Badge tone="gray" title="系统">system</Badge>;
}

/**
 * P2-10：终态/已让位 run 的活动块。失败信息由 agent 作者 system 评论承载（MUL-7692：
 * 不重复渲染 run 错误块），行内只列状态与时间。
 */
function ActivityGroup({ runs }: { runs: AgentRunRow[] }) {
  const [expanded, setExpanded] = useState(true);
  const visible = expanded ? runs.slice(0, ACTIVITY_VISIBLE_LIMIT) : [];
  return (
    <li className="list-none">
      <div data-testid="activity-group" className="rounded border border-neutral-200 px-2.5 py-2 text-sm dark:border-neutral-800">
        <button
          type="button"
          data-testid="activity-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="text-xs font-medium text-ink-2 underline underline-offset-2"
        >
          历史执行 {runs.length} 条
        </button>
        {expanded && (
          <ul className="mt-1.5 space-y-1">
            {visible.map((run) => (
              <li
                key={run.id}
                data-testid={`activity-row-${run.id}`}
                className="flex flex-wrap items-center gap-2 text-xs text-ink-2"
              >
                <span className="font-medium">{RUN_STATUS_LABEL[run.status]}</span>
                <span>{run.cli || 'agent'}</span>
                <span className="text-neutral-400 dark:text-neutral-500">{new Date(run.created_at).toLocaleString()}</span>
              </li>
            ))}
          </ul>
        )}
        {expanded && runs.length > ACTIVITY_VISIBLE_LIMIT && (
          <p className="mt-1 text-[10.5px] text-ink-3">仅显示最近 {ACTIVITY_VISIBLE_LIMIT} 条</p>
        )}
      </div>
    </li>
  );
}

function getImageMimeType(file: File): AttachmentUploadResult['mime_type'] | null {
  if (file.type === 'image/png' || file.type === 'image/jpeg' || file.type === 'image/webp') return file.type;
  const extension = file.name.split('.').at(-1)?.toLowerCase();
  return extension ? MIME_BY_EXTENSION[extension] ?? null : null;
}

function fileSize(size: number): string {
  return size < 1024 * 1024 ? `${Math.max(1, Math.round(size / 1024))} KB` : `${(size / (1024 * 1024)).toFixed(1)} MiB`;
}

/**
 * DETAIL-D6：评论内联图 —— 点击打开统一灯箱；加载失败保留同款占位，不留破图。
 * 上传/投递链路不动；图片只作讨论内容，不作为证据 locator。
 */
function CommentAttachment({ attachment }: { attachment: AttachmentMetadata }) {
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const deliveryLabel = attachment.delivery_state === 'pending'
    ? '图片等待投递'
    : attachment.delivery_state === 'sending'
      ? '图片正在投递'
      : attachment.delivery_state === 'unknown'
        ? '图片投递结果未知，保持未读，请手动重试'
        : attachment.delivery_state === 'delivered'
          ? '图片输入投递回执已确认'
          : null;
  return (
    <figure className="m-0 max-w-full" data-testid={`comment-attachment-${attachment.id}`}>
      {failed ? (
        <span
          data-testid={`comment-attachment-fallback-${attachment.id}`}
          role="img"
          aria-label={`图片加载失败：${attachment.file_name}`}
          className="inline-flex max-w-full items-center gap-1.5 rounded border border-dashed border-neutral-300 bg-neutral-50 px-2 py-1 text-xs text-neutral-500 dark:border-neutral-700 dark:bg-neutral-800/60 dark:text-neutral-400"
        >
          <span aria-hidden>🖼</span>
          <span className="break-all">{attachment.file_name}（加载失败）</span>
        </span>
      ) : (
        <button
          type="button"
          data-testid={`comment-attachment-button-${attachment.id}`}
          aria-label={`放大图片：${attachment.file_name}`}
          onClick={() => setOpen(true)}
          className="block max-w-full cursor-zoom-in rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <img
            src={attachment.url}
            alt={attachment.file_name}
            onError={() => setFailed(true)}
            className="max-h-64 max-w-full rounded border border-neutral-200 object-contain dark:border-neutral-700"
          />
        </button>
      )}
      <figcaption className="mt-1 break-all text-xs text-neutral-500 dark:text-neutral-400">
        {attachment.file_name} · {fileSize(attachment.size_bytes)}
      </figcaption>
      {deliveryLabel && (
        <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400" data-testid={`attachment-delivery-${attachment.id}`}>
          {deliveryLabel}
        </p>
      )}
      {open && (
        <ImageLightbox src={attachment.url} alt={attachment.file_name} onClose={() => setOpen(false)} />
      )}
    </figure>
  );
}

const inputCls =
  'w-full rounded border border-neutral-300 px-2 py-1.5 text-sm outline-none focus:border-accent dark:border-neutral-700 dark:bg-neutral-800';

/** /api/clis 行（web 裁剪版）；@ 候选弹层用 */
interface CliInfo {
  id: string;
  installed: boolean;
}

/** 光标前缀处于「@词根」形态时返回词根（mention 弹层开启）；否则 null */
function mentionQueryAt(textarea: HTMLTextAreaElement | null): string | null {
  if (textarea === null) return null;
  const upto = textarea.value.slice(0, textarea.selectionStart ?? textarea.value.length);
  const match = /(?:^|[^\w@])@([A-Za-z][A-Za-z0-9_-]*)?$/.exec(upto);
  return match === null ? null : (match[1] ?? '').toLowerCase();
}

/** Virtuoso 列表容器：保持 ol 语义与行间距（Virtuoso 默认渲染 div）。 */
const OlList = forwardRef<HTMLOListElement, React.ComponentPropsWithoutRef<'ol'>>(function VirtuosoOl(props, ref) {
  return <ol ref={ref} className="space-y-2" {...props} />;
});

/** 时间线行的稳定 key 与深链 id 投影。 */
function timelineIdOf(item: TimelineItem): string | null {
  if (item.kind === 'comment') return item.comment.id;
  if (item.kind === 'run') return item.run.id;
  return 'activity-group';
}

const computeTimelineKey = (index: number, item: TimelineItem): string => timelineIdOf(item) ?? String(index);

export function CommentThread({
  issue,
  draft,
  onDraftChange,
  scrollParentRef,
}: {
  issue: Issue;
  /** 受控草稿（DetailPanel 持有并落 localStorage，关闭前可被「预填验收评论」写入） */
  draft?: string;
  onDraftChange?: (value: string) => void;
  /** P3-15：DetailPanel 滚动容器，Virtuoso customScrollParent 用 */
  scrollParentRef?: RefObject<HTMLDivElement | null>;
}) {
  const queryClient = useQueryClient();
  const [localContent, setLocalContent] = useState('');
  const content = draft ?? localContent;
  const setContent = onDraftChange ?? setLocalContent;
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [wokeResult, setWokeResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** P1-6：mention 候选弹层（非 null = 开启，值为 @ 后词根小写） */
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  /** P1-6：用户改选的收件人动作（agent → action）；agent 不在 preview 里时自动作废 */
  const [chosenActions, setChosenActions] = useState<Record<string, RecipientAction>>({});
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const nextLocalId = useRef(0);
  const attachmentsRef = useRef<PendingAttachment[]>([]);
  attachmentsRef.current = attachments;

  useEffect(() => () => {
    for (const item of attachmentsRef.current) URL.revokeObjectURL(item.previewUrl);
  }, []);

  const { data: comments } = useQuery({
    queryKey: ['comments', issue.id],
    queryFn: () => listIssueComments(issue.id),
  });

  // P1-6：@ 候选与发送前 preview（preview 在 hook 内 debounce 300ms，/note 或空草稿不查询）
  const { data: clis } = useQuery({
    queryKey: ['clis'],
    queryFn: () => api.get<CliInfo[]>('/api/clis'),
  });
  const mentionCandidates = (clis ?? []).filter((cli) => cli.id.toLowerCase().startsWith(mentionQuery ?? '')).slice(0, 8);
  const previewRecipients = useCommentTriggerPreview(issue.id, content);
  useEffect(() => {
    const valid = new Set((previewRecipients ?? []).map((r) => r.agent));
    setChosenActions((current) => {
      const next: Record<string, RecipientAction> = {};
      for (const [agent, action] of Object.entries(current)) {
        if (valid.has(agent)) next[agent] = action;
      }
      return next;
    });
  }, [previewRecipients]);
  /** 改选 skip 的收件人（提交时随 suppress_agent_ids 发送） */
  const suppressAgentIds = (previewRecipients ?? [])
    .filter((r) => (chosenActions[r.agent] ?? r.action) === 'skip')
    .map((r) => r.agent);

  const updateMentionQuery = (): void => setMentionQuery(mentionQueryAt(textareaRef.current));

  /** 选中候选：替换光标前 @词根 为 @cli + 空格 */
  const applyMention = (cliId: string): void => {
    const textarea = textareaRef.current;
    const caret = textarea?.selectionStart ?? content.length;
    const at = content.slice(0, caret).lastIndexOf('@');
    if (at < 0) { setMentionQuery(null); return; }
    setContent(`${content.slice(0, at)}@${cliId} ${content.slice(caret)}`);
    setMentionQuery(null);
  };

  /**
   * 展示顺序：时间正序（最早在最上，按用户意见）。只作用于渲染，不改接口与写入顺序。
   * 同一时间戳（ts 相同）用服务端返回下标升序做 tie-break，保持服务端次序稳定。
   *
   * IMG-IN-BODY（卡 1e94e0b3）：新建任务时图片已写进正文，服务端为保住附件（不 24h 过期）
   * 仍会留一条空评论做绑定；图已在正文里出现就不再把它当评论重复展示。
   * 正文没引用这些图的卡（CLI / 老数据）照常显示，不受影响。
   */
  const bodyAttachmentIds = useMemo(() => new Set(attachmentIdsFromText(issue.description)), [issue.description]);

  const orderedComments = useMemo(() => {
    const list = (comments ?? []).filter((comment) => {
      if (comment.content.trim() !== '') return true;
      const attached = comment.attachments ?? [];
      return attached.length === 0 || !attached.every((attachment) => bodyAttachmentIds.has(attachment.id));
    });
    return list
      .map((comment, index) => ({ comment, index }))
      .sort((a, b) => (a.comment.ts - b.comment.ts) || (a.index - b.index))
      .map((entry) => entry.comment);
  }, [comments, bodyAttachmentIds]);

  const claimedBy = issue.claimed_by;
  // P2-10：runs 只读缓存（WS patch 侧写入，enabled:false 不发请求）
  const { data: cachedRuns } = useQuery<AgentRunRow[]>({
    queryKey: ['runs', issue.id] as const,
    queryFn: () => [],
    enabled: false,
  });
  const timeline = useMemo(
    () => buildTimeline(orderedComments, cachedRuns ?? []),
    [orderedComments, cachedRuns],
  );
  // P3-15：深链 #comment-<id>。有目标时强制展开全部，否则默认折叠态渲染不到目标行
  const focusId = useMemo(() => deepLinkCommentId(window.location.hash), []);
  const [showAll, setShowAll] = useState(focusId !== null);
  // D3：默认只渲染最新 2 条评论（按正序切尾），展开后显示全部；run 卡与活动块不受折叠影响
  const visibleTimeline = useMemo(() => {
    if (showAll) return timeline;
    const commentIndexes = timeline
      .map((item: TimelineItem, index: number) => (item.kind === 'comment' ? index : -1))
      .filter((index: number) => index >= 0);
    const keep = new Set(commentIndexes.slice(-2));
    return timeline.filter((item: TimelineItem, index: number) => item.kind !== 'comment' || keep.has(index));
  }, [timeline, showAll]);

  // P3-15：虚拟化。滚动容器由 DetailPanel plumb；拿到前先平铺首帧种子（VirtuosoSeed）
  const [scrollParent, setScrollParent] = useState<HTMLElement | null>(null);
  const virtuosoRef = useRef<VirtuosoHandle>(null);
  useEffect(() => {
    setScrollParent(scrollParentRef?.current ?? null);
  }, [scrollParentRef]);
  const focusIndex = focusId !== null ? timelineIndexOf(timeline, focusId, timelineIdOf) : -1;
  const landing = focusIndex >= 0;
  const overscan = useLandingOverscan(landing);
  useEffect(() => {
    if (focusIndex < 0 || scrollParent === null) return;
    // Virtuoso 内部会等条目测量完成后再执行滚动（未测量时排队），无回跳
    virtuosoRef.current?.scrollToIndex({ index: focusIndex, align: 'start' });
  }, [focusIndex, scrollParent]);
  const hint =
    claimedBy === null
      ? '仅留言'
      : issue.session_id !== null
        ? `将唤醒 ${authorCli(claimedBy)}`
        : '留言待 agent 下次读取';

  const send = useMutation({
    mutationFn: (input: { text: string; attachmentIds: string[]; suppressAgentIds: string[] }) =>
      addIssueComment(issue.id, {
        content: input.text,
        ...(input.attachmentIds.length > 0
          ? { workspace_id: issue.workspace_id, attachment_ids: input.attachmentIds }
          : {}),
        ...(input.suppressAgentIds.length > 0 ? { suppress_agent_ids: input.suppressAgentIds } : {}),
      }),
    onSuccess: (res) => {
      for (const item of attachmentsRef.current) URL.revokeObjectURL(item.previewUrl);
      attachmentsRef.current = [];
      setAttachments([]);
      setContent('');
      if (res.warning === 'IMAGE_DELIVERY_UNVERIFIED') {
        setWokeResult('图片已保存，投递能力未验证，评论保持待读');
      } else {
        setWokeResult(res.woke ? `已唤醒 ${authorCli(claimedBy ?? '')}` : '未唤醒，仅留言');
      }
      void queryClient.invalidateQueries({ queryKey: ['comments', issue.id] });
    },
    onError: (e) => setError(e instanceof Error ? e.message : '发送失败'),
  });

  const patchAttachment = (localId: number, patch: Partial<PendingAttachment>): void => {
    setAttachments((current) => {
      const next = current.map((item) => item.localId === localId ? { ...item, ...patch } : item);
      attachmentsRef.current = next;
      return next;
    });
  };

  const upload = (item: PendingAttachment): void => {
    patchAttachment(item.localId, { status: 'uploading', error: undefined });
    void api.uploadAttachment(issue.workspace_id, item.file, item.mimeType).then((result) => {
      patchAttachment(item.localId, { status: 'ready', attachmentId: result.id, error: undefined });
    }).catch((e: unknown) => {
      patchAttachment(item.localId, {
        status: 'error',
        error: e instanceof Error ? e.message : '上传失败',
      });
    });
  };

  const addFiles = (files: FileList | File[]): void => {
    const accepted: PendingAttachment[] = [];
    let remaining = MAX_ATTACHMENTS - attachmentsRef.current.length;
    let rejection: string | null = null;
    for (const file of Array.from(files)) {
      if (file.size > MAX_IMAGE_BYTES) {
        rejection = '单张图片不能超过 10 MiB';
        continue;
      }
      const mimeType = getImageMimeType(file);
      if (!mimeType) {
        rejection = '仅支持 PNG、JPEG 和 WebP 图片';
        continue;
      }
      if (remaining <= 0) {
        rejection = '每条评论最多添加 5 张图片';
        continue;
      }
      accepted.push({
        localId: ++nextLocalId.current,
        file,
        mimeType,
        previewUrl: URL.createObjectURL(file),
        status: 'uploading',
      });
      remaining--;
    }
    if (accepted.length > 0) {
      const next = [...attachmentsRef.current, ...accepted];
      attachmentsRef.current = next;
      setAttachments(next);
      for (const item of accepted) upload(item);
    }
    setError(rejection);
  };

  const removeAttachment = (item: PendingAttachment): void => {
    URL.revokeObjectURL(item.previewUrl);
    const next = attachmentsRef.current.filter((candidate) => candidate.localId !== item.localId);
    attachmentsRef.current = next;
    setAttachments(next);
  };

  const submit = (): void => {
    const text = content.trim();
    if ((text === '' && attachments.length === 0) || send.isPending) return;
    if (attachments.some((item) => item.status !== 'ready' || !item.attachmentId)) return;
    setError(null);
    setWokeResult(null);
    send.mutate({ text, attachmentIds: attachments.map((item) => item.attachmentId!), suppressAgentIds });
  };

  const uploadPending = attachments.some((item) => item.status === 'uploading');
  const uploadFailed = attachments.some((item) => item.status === 'error');
  const canSend = (content.trim() !== '' || attachments.length > 0) && !uploadPending && !uploadFailed && !send.isPending;

  /** 时间线行渲染（种子帧与 Virtuoso 共用同一渲染路径，无第二套实现可漂移） */
  const renderTimelineItem = (_index: number, item: TimelineItem): ReactNode => {
    if (item.kind === 'comment') {
      const c = item.comment;
      return (
        <li
          data-testid={`comment-${c.id}`}
          className="rounded border border-neutral-200 px-2.5 py-2 text-sm dark:border-neutral-800"
        >
          <div className="mb-1 flex items-center gap-2">
            <span data-testid={`comment-author-${c.id}`}><AuthorBadge author={c.author} /></span>
            <span className="text-xs text-neutral-400 dark:text-neutral-500">
              {new Date(c.ts).toLocaleString()}
            </span>
          </div>
          {c.content !== '' && <MarkdownView compact>{c.content}</MarkdownView>}
          <SteerBadge issueId={issue.id} commentId={c.id} />
          {c.attachments && c.attachments.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-3">
              {c.attachments.map((attachment) => (
                <CommentAttachment key={attachment.id} attachment={attachment} />
              ))}
            </div>
          )}
        </li>
      );
    }
    if (item.kind === 'run') {
      return (
        <li className="list-none">
          <InlineRunCard issueId={issue.id} run={item.run} />
        </li>
      );
    }
    return <ActivityGroup runs={item.runs} />;
  };

  return (
    <section data-testid="detail-comments" aria-label="评论区" className="space-y-2">
      <h3 className="text-sm font-semibold">评论</h3>
      {visibleTimeline.length === 0 ? (
        <ol className="space-y-2">
          <li data-testid="comments-empty" className="list-none">
            <EmptyState compact title="暂无评论" hint="留言会实时送达占用者与验收人" />
          </li>
        </ol>
      ) : scrollParent === null ? (
        /* P3-15：首帧种子——滚动容器未就绪时平铺真实行切片，防白闪 */
        <ol className="space-y-2" data-testid="comment-timeline-seed">
          <VirtuosoSeed data={visibleTimeline} itemContent={renderTimelineItem} computeItemKey={computeTimelineKey} />
        </ol>
      ) : (
        <Virtuoso
          ref={virtuosoRef}
          data={visibleTimeline}
          customScrollParent={scrollParent}
          initialItemCount={Math.min(visibleTimeline.length, 30)}
          initialTopMostItemIndex={Math.max(0, focusIndex)}
          itemContent={renderTimelineItem}
          computeItemKey={computeTimelineKey}
          increaseViewportBy={{ top: overscan, bottom: overscan }}
          components={{ List: OlList }}
          className="space-y-2"
        />
      )}

      {orderedComments.length > 2 && (
        <div className="flex items-center justify-between gap-2">
          {!showAll && (
            <span data-testid="comments-collapsed-hint" className="text-[10.5px] text-ink-3">
              仅显示最新 2 条
            </span>
          )}
          <button
            type="button"
            data-testid="comments-toggle"
            aria-expanded={showAll}
            onClick={() => setShowAll((value) => !value)}
            className="ml-auto text-[11px] text-ink-2 underline underline-offset-2 hover:text-accent"
          >
            {showAll ? '收起评论' : `查看全部 ${orderedComments.length} 条`}
          </button>
        </div>
      )}

      <div
        data-testid="comment-dropzone"
        aria-label="评论内容与图片附件"
        className="space-y-2 rounded"
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          const files = event.dataTransfer.files;
          if (files.length === 0) return;
          event.preventDefault();
          addFiles(files);
        }}
      >
        <textarea
          ref={textareaRef}
          data-testid="comment-input"
          aria-label="评论内容"
          value={content}
          onChange={(e) => {
            setContent(e.target.value);
            updateMentionQuery();
          }}
          onKeyDown={(event) => {
            // I-04：输入框内首按 Esc 只失焦（同时拦住冒泡，避免 useDismissable 直接关面板）；
            // 焦点离开后再按 Esc 才由面板的全局监听关闭。无候选列表时「清候选」等价于结束编辑。
            if (event.key === 'Escape') {
              event.stopPropagation();
              if (mentionQuery !== null) setMentionQuery(null);
              else event.currentTarget.blur();
            }
          }}
          onPaste={(event) => {
            const pasted = Array.from(event.clipboardData.items)
              .filter((item) => item.kind === 'file')
              .map((item) => item.getAsFile())
              .filter((file): file is File => file !== null);
            if (pasted.length > 0) {
              event.preventDefault();
              addFiles(pasted);
            }
          }}
          rows={2}
          placeholder="追加评论（markdown，@执行器 触发）"
          className={inputCls}
        />
        {mentionQuery !== null && mentionCandidates.length > 0 && (
          <ul
            data-testid="mention-candidates"
            aria-label="执行器候选"
            className="flex flex-wrap gap-1 rounded border border-neutral-200 p-1.5 dark:border-neutral-700"
          >
            {mentionCandidates.map((cli) => (
              <li key={cli.id}>
                <button
                  type="button"
                  data-testid={`mention-candidate-${cli.id}`}
                  onClick={() => applyMention(cli.id)}
                  className="rounded border border-neutral-300 px-1.5 py-0.5 text-xs hover:border-accent hover:text-accent dark:border-neutral-700"
                >
                  @{cli.id}{cli.installed ? '' : '（未安装）'}
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            data-testid="comment-image-input"
            aria-label="选择图片"
            type="file"
            accept="image/png,image/jpeg,image/webp"
            multiple
            className="sr-only"
            tabIndex={-1}
            onChange={(event) => {
              if (event.currentTarget.files) addFiles(event.currentTarget.files);
              event.currentTarget.value = '';
            }}
          />
          <button
            type="button"
            data-testid="comment-image-picker"
            onClick={() => fileInputRef.current?.click()}
            className="rounded border border-neutral-300 px-2.5 py-1.5 text-xs dark:border-neutral-700"
          >
            添加图片
          </button>
          <span className="text-xs text-neutral-500 dark:text-neutral-400">
            支持 PNG、JPEG、WebP；单张不超过 10 MiB，每条评论最多 5 张。也可粘贴或拖入。
          </span>
        </div>

        {attachments.length > 0 && (
          <ul aria-label="待发送图片" className="flex flex-wrap gap-3">
            {attachments.map((item) => (
              <li key={item.localId} className="w-28 max-w-full rounded border border-neutral-200 p-2 dark:border-neutral-700">
                <img src={item.previewUrl} alt={item.file.name} className="h-20 w-full rounded object-cover" />
                <p className="mt-1 truncate text-xs" title={item.file.name}>{item.file.name}</p>
                <p className="text-xs text-neutral-500 dark:text-neutral-400">
                  {item.status === 'uploading' ? '上传中…' : item.status === 'ready' ? '已上传' : '上传失败'}
                </p>
                {item.error && <p role="alert" className="text-xs text-red-600 dark:text-red-400">{item.error}</p>}
                <div className="mt-1 flex flex-wrap gap-1">
                  {item.status === 'error' && (
                    <button type="button" aria-label={`重试上传 ${item.file.name}`} onClick={() => upload(item)} className="text-xs text-accent underline">
                      重试
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label={`移除图片 ${item.file.name}`}
                    disabled={item.status === 'uploading'}
                    onClick={() => removeAttachment(item)}
                    className="text-xs text-neutral-600 underline disabled:opacity-40 dark:text-neutral-300"
                  >
                    移除
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2">
          {error !== null && <span role="alert" className="text-xs text-red-600 dark:text-red-400">{error}</span>}
          {wokeResult !== null && (
            <span data-testid="comment-woke-result" className="text-xs text-neutral-500 dark:text-neutral-400">{wokeResult}</span>
          )}
          <span data-testid="comment-hint" className="text-xs text-neutral-500 dark:text-neutral-400">{hint}</span>
          <CommentTriggerChips
            recipients={previewRecipients ?? []}
            chosen={chosenActions}
            onChoose={(agent, action) => setChosenActions((current) => ({ ...current, [agent]: action }))}
          />
          <button
            type="button"
            data-testid="comment-send"
            onClick={submit}
            disabled={!canSend}
            className="rounded bg-accent px-3 py-1 text-xs font-medium text-accent-ink hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
          >
            发送
          </button>
        </div>
      </div>
    </section>
  );
}



