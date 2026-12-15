/**
 * chat 输入区（卡 3699c9e5；卡 f57aac5a ①④⑤⑥）：
 * - Enter 发送 / Shift+Enter 换行；textarea 行数自适应：初始 1 行（与发送按钮同高 min-h-9），
 *   随换行增长，上限 6 行，超出内部滚动（rows 属性驱动，jsdom 与真实浏览器行为一致）；
 * - 左侧附件按钮多选文件 → chip 预览（长名截断、可移除、按名称+体积去重）→ 发送时把文件名追加进消息文本；
 * - `@` 触发「任务卡 + 知识卡」联想浮层、`/` 触发技能浮层：关键词过滤，选中插入 `@标题 ` / `/技能名 `；
 *   浮层打开时 ↑/↓/Enter 归浮层，Esc 关闭；无候选时 Enter 回落为发送；
 * - 轮次进行中显示停止按钮，停止后未产出的输入由服务端退款（refunded=true）回填输入框。
 */
import { useEffect, useMemo, useRef, useState, type ClipboardEvent as ReactClipboardEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { postChatMessage, stopChatRun } from '../../api/chat';
import { listIssues } from '../../api/endpoints';
import { api } from '../../api/client';
import type { AttachmentUploadResult } from '../../api/client';
import { resolveKnowledgeScope } from '../../lib/knowledgeScope';
import type { ChatLiveState } from '../../api/ws-updaters';

/** 附件名追加进消息文本时的单名截断上限；超长取「头…尾」保留扩展名 */
export const ATTACHMENT_NAME_MAX = 18;

export function truncateFileName(name: string, max = ATTACHMENT_NAME_MAX): string {
  if (name.length <= max) return name;
  const head = Math.ceil((max - 1) / 2);
  const tail = max - 1 - head;
  return `${name.slice(0, head)}…${name.slice(name.length - tail)}`;
}

/** 发送内容组装：无附件 = 纯文本 trim（保持既有 POST content 契约逐字不变）；有附件 = 文本 + 附件名清单 */
export function composeMessageContent(text: string, fileNames: readonly string[]): string {
  const body = text.trim();
  if (fileNames.length === 0) return body;
  const list = fileNames.map((name) => `- ${truncateFileName(name)}`).join('\n');
  return body === '' ? `附件：\n${list}` : `${body}\n\n附件：\n${list}`;
}

/** 浮层触发 token：行首/空白之后的 `@` 或 `/`，从触发符到光标为过滤词（不含空白） */
const TRIGGER_RE = /(^|\s)([@/])([^\s]*)$/;

export interface ComposerTrigger {
  kind: 'mention' | 'skill';
  query: string;
  /** 触发符（@ 或 /）在全文中的下标 */
  tokenStart: number;
}

/** 纯函数：给定全文与光标判定浮层；不匹配返回 null（无副作用，可独立单测） */
export function detectTrigger(text: string, caret: number): ComposerTrigger | null {
  const match = TRIGGER_RE.exec(text.slice(0, Math.max(0, caret)));
  if (match === null) return null;
  const mark = match[2];
  const prefix = match[1];
  if (mark === undefined || prefix === undefined) return null;
  return {
    kind: mark === '@' ? 'mention' : 'skill',
    query: match[3] ?? '',
    tokenStart: match.index + prefix.length,
  };
}

interface MentionTask {
  id: string;
  title: string;
}

interface KbItem {
  page_id: string;
  title: string;
}

interface SkillItem {
  name: string;
  description: string;
}

interface MenuItem {
  key: string;
  label: string;
  /** 选中后写回输入框的文本（自带尾随空格，避免插入后再次触发浮层） */
  insert: string;
  source: string;
  hint?: string;
}

/** 浮层单类候选上限（任务卡吃满名额时知识卡不再重复铺屏） */
const MENU_LIMIT = 6;

export function Composer({ workspaceId, sessionId, disabled }: { workspaceId: string; sessionId: string; disabled?: boolean }) {
  const [text, setText] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  /** 卡 78654cab：粘贴图片上传后的附件 id，随消息一起投递给适配器 */
  const [imageIds, setImageIds] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [caret, setCaret] = useState(0);
  /** Esc 显式关闭浮层；输入一变即恢复（dismissed 只表达「不想看到」这一次） */
  const [dismissed, setDismissed] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const textRef = useRef(text);
  textRef.current = text;
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  /** 插入选中项后把光标放回插入文本末尾（状态提交后的下一轮 effect 消费） */
  const pendingCaretRef = useRef<number | null>(null);
  // 进行中的轮次：有 live 行且未终态 → 可停止（chat-live 只由 ws-updaters 写入，这里只读缓存不 fetch）
  const { data: live } = useQuery<ChatLiveState | null>({
    queryKey: ['chat-live', sessionId] as const,
    queryFn: async () => null,
    enabled: false,
  });
  const streaming = live !== null && live !== undefined && live.status === 'running';

  // 浮层数据只在浮层打开时拉取（关闭不发请求）
  const trigger = dismissed ? null : detectTrigger(text, caret);
  const mentionOpen = trigger?.kind === 'mention';
  const skillOpen = trigger?.kind === 'skill';

  const tasks = useQuery({
    queryKey: ['composer-tasks', workspaceId] as const,
    queryFn: () => listIssues(workspaceId),
    enabled: mentionOpen,
  });
  const kbScope = resolveKnowledgeScope(true);
  const kb = useQuery({
    queryKey: ['composer-kb', workspaceId, trigger?.query ?? ''] as const,
    queryFn: () => {
      const params = new URLSearchParams({ q: trigger?.query ?? '', scope: kbScope, limit: '8' });
      if (kbScope !== 'common') params.set('workspace_id', workspaceId);
      return api.get<KbItem[]>(`/api/knowledge/search?${params.toString()}`);
    },
    enabled: mentionOpen && (trigger?.query ?? '') !== '',
  });
  const skills = useQuery({
    queryKey: ['composer-skills'] as const,
    queryFn: () => api.get<SkillItem[]>('/api/skills'),
    enabled: skillOpen,
  });

  const menuItems: MenuItem[] = useMemo(() => {
    if (!mentionOpen && !skillOpen) return [];
    const needle = (trigger?.query ?? '').toLowerCase();
    if (skillOpen) {
      return (skills.data ?? [])
        .filter((skill) => skill.name.toLowerCase().includes(needle))
        .slice(0, MENU_LIMIT)
        .map((skill) => ({
          key: `skill:${skill.name}`,
          label: skill.name,
          insert: `/${skill.name} `,
          source: '技能',
          hint: skill.description,
        }));
    }
    const taskItems = (tasks.data ?? [])
      .filter((task) => task.title.toLowerCase().includes(needle))
      .slice(0, MENU_LIMIT)
      .map((task) => ({ key: `task:${task.id}`, label: task.title, insert: `@${task.title} `, source: '任务' }));
    const kbItems = (kb.data ?? [])
      .filter((item) => item.title.toLowerCase().includes(needle))
      .slice(0, MENU_LIMIT - taskItems.length)
      .map((item) => ({ key: `kb:${item.page_id}`, label: item.title, insert: `@${item.title} `, source: '知识' }));
    return [...taskItems, ...kbItems];
  }, [mentionOpen, skillOpen, trigger?.query, tasks.data, kb.data, skills.data]);

  // 查询词或候选集变化时高亮归位
  useEffect(() => {
    setHighlight(0);
  }, [mentionOpen, skillOpen, trigger?.query, menuItems.length]);

  // 插入选中项：用插入文本替换「触发符…光标」token；随后光标落在插入文本末尾
  const applyInsert = (item: MenuItem): void => {
    const el = textareaRef.current;
    const caretPos = el?.selectionStart ?? textRef.current.length;
    const hit = detectTrigger(textRef.current, caretPos);
    if (hit === null) return;
    pendingCaretRef.current = hit.tokenStart + item.insert.length;
    setText(textRef.current.slice(0, hit.tokenStart) + item.insert + textRef.current.slice(caretPos));
    setDismissed(false);
  };

  useEffect(() => {
    const pos = pendingCaretRef.current;
    if (pos === null) return;
    pendingCaretRef.current = null;
    const el = textareaRef.current;
    if (el !== null) {
      el.focus();
      el.setSelectionRange(pos, pos);
      setCaret(pos);
    }
  });

  const send = async (): Promise<void> => {
    const content = composeMessageContent(textRef.current, files.map((file) => file.name));
    if (content === '' || sending || uploading) return;
    setSending(true);
    try {
      await postChatMessage(workspaceId, sessionId, content, { attachmentIds: imageIds });
      setText('');
      setFiles([]);
      setImageIds([]);
    } finally {
      setSending(false);
    }
  };

  /** 粘贴图片：上传后在光标处插入 markdown 图片 tag，保持文字/图片顺序 */
  const insertImages = async (incoming: File[]): Promise<void> => {
    setUploading(true);
    setUploadError(null);
    try {
      const tags: string[] = [];
      const ids: string[] = [];
      for (const file of incoming) {
        const uploaded = await api.uploadAttachment(
          workspaceId,
          file,
          file.type as AttachmentUploadResult['mime_type'],
        );
        tags.push(`![${file.name === '' ? '图片' : file.name}](${uploaded.download_url})`);
        ids.push(uploaded.id);
      }
      const element = textareaRef.current;
      const start = element?.selectionStart ?? textRef.current.length;
      const end = element?.selectionEnd ?? start;
      const block = tags.join('\n');
      pendingCaretRef.current = start + block.length;
      setText(textRef.current.slice(0, start) + block + textRef.current.slice(end));
      setImageIds((prev) => [...prev, ...ids]);
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : '图片上传失败');
    } finally {
      setUploading(false);
    }
  };

  const onPaste = (event: ReactClipboardEvent<HTMLTextAreaElement>): void => {
    const pasted = Array.from(event.clipboardData?.items ?? [])
      .filter((item) => item.kind === 'file' && (item.type === 'image/png' || item.type === 'image/jpeg' || item.type === 'image/webp'))
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null);
    if (pasted.length === 0) return;
    event.preventDefault();
    void insertImages(pasted);
  };

  const stop = async (): Promise<void> => {
    if (live === null || live === undefined) return;
    const refunded = await stopChatRun(workspaceId, live.runId);
    if (refunded.refunded && typeof refunded.content === 'string') {
      setText(refunded.content);
      setCaret(0);
    }
  };

  const addFiles = (incoming: FileList | readonly File[] | null): void => {
    if (incoming === null) return;
    const incomingList = Array.from(incoming);
    if (incomingList.length === 0) return;
    setFiles((prev) => {
      const seen = new Set(prev.map((file) => `${file.name}:${file.size}`));
      const merged = [...prev];
      for (const file of incomingList) {
        const key = `${file.name}:${file.size}`;
        if (!seen.has(key)) {
          seen.add(key);
          merged.push(file);
        }
      }
      return merged;
    });
  };

  const rows = Math.min(6, Math.max(1, text.split('\n').length));

  return (
    <div data-testid="chat-composer" className="relative border-t border-hairline px-3 py-2">
      {trigger !== null && menuItems.length > 0 && (
        <div
          data-testid={mentionOpen ? 'chat-mention-menu' : 'chat-skill-menu'}
          role="listbox"
          aria-label={mentionOpen ? '任务与知识联想' : '技能联想'}
          className="absolute bottom-full left-2 z-20 mb-1 max-h-56 w-80 overflow-y-auto rounded-md border border-hairline bg-surface-card p-1 shadow-lg"
        >
          {menuItems.map((item, index) => (
            <button
              key={item.key}
              type="button"
              role="option"
              aria-selected={index === Math.min(highlight, menuItems.length - 1)}
              data-testid={mentionOpen ? 'chat-mention-item' : 'chat-skill-item'}
              title={item.hint ?? item.label}
              onMouseDown={(event) => {
                // mousedown 先于 textarea blur 完成插入，避免焦点丢失
                event.preventDefault();
                applyInsert(item);
              }}
              onClick={() => applyInsert(item)}
              className={`flex w-full items-center gap-2 rounded px-2 py-1 text-left text-sm transition-colors ${
                index === Math.min(highlight, menuItems.length - 1)
                  ? 'bg-accent-soft text-accent'
                  : 'text-ink-2 hover:bg-surface-raised'
              }`}
            >
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              <span className="shrink-0 text-caption12 text-ink-3">{item.source}</span>
            </button>
          ))}
        </div>
      )}
      {files.length > 0 && (
        <div data-testid="chat-attachment-list" className="mb-1.5 flex flex-wrap gap-1.5">
          {files.map((file) => (
            <span
              key={`${file.name}:${file.size}`}
              data-testid="chat-attachment-chip"
              title={file.name}
              className="flex items-center gap-1 rounded-md bg-surface-raised px-2 py-0.5 text-caption12 text-ink-2"
            >
              <span className="max-w-40 truncate">{truncateFileName(file.name)}</span>
              <button
                type="button"
                data-testid="chat-attachment-remove"
                aria-label={`移除附件 ${file.name}`}
                onClick={() =>
                  setFiles((prev) => prev.filter((kept) => !(kept.name === file.name && kept.size === file.size)))
                }
                className="text-ink-3 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      {uploadError !== null && (
        <p role="alert" data-testid="chat-upload-error" className="mb-1.5 text-caption12 text-red-600">
          {uploadError}
        </p>
      )}
      <div className="flex items-end gap-2">
        <button
          type="button"
          data-testid="chat-attach"
          aria-label="添加附件"
          title="添加附件（发送时文件名随消息文本附带）"
          disabled={disabled}
          onClick={() => fileInputRef.current?.click()}
          className="h-9 shrink-0 rounded-md border border-hairline px-2 text-sm text-ink-2 hover:bg-surface-raised disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
        >
          附件
        </button>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          data-testid="chat-attach-input"
          aria-hidden="true"
          tabIndex={-1}
          className="hidden"
          onChange={(event) => {
            addFiles(event.target.files);
            event.target.value = '';
          }}
        />
        <textarea
          ref={textareaRef}
          data-testid="chat-input"
          aria-label="消息输入"
          aria-autocomplete="list"
          value={text}
          disabled={disabled}
          rows={rows}
          onChange={(event) => {
            setText(event.target.value);
            setCaret(event.target.selectionStart ?? event.target.value.length);
            setDismissed(false);
          }}
          onKeyUp={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
          onClick={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
          onPaste={onPaste}
          onKeyDown={(event) => {
            const el = event.currentTarget;
            const hit = dismissed ? null : detectTrigger(textRef.current, el.selectionStart ?? caret);
            // 渲染态浮层与光标态触发一致时才接管按键，避免过期候选误插
            const liveItems =
              hit !== null && hit.kind === trigger?.kind && hit.query === trigger?.query ? menuItems : [];
            if (hit !== null && event.key === 'Escape') {
              event.preventDefault();
              setDismissed(true);
              return;
            }
            if (liveItems.length > 0) {
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const delta = event.key === 'ArrowDown' ? 1 : -1;
                setHighlight((prev) => (prev + delta + liveItems.length) % liveItems.length);
                return;
              }
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                const picked = liveItems[Math.min(highlight, liveItems.length - 1)];
                if (picked !== undefined) applyInsert(picked);
                return;
              }
            }
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void send();
            }
          }}
          className="min-h-9 flex-1 resize-none overflow-y-auto rounded-md border border-hairline bg-surface-card px-2 py-1.5 text-sm leading-5 text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
        />
        {streaming ? (
          <button
            type="button"
            data-testid="chat-stop"
            onClick={() => void stop()}
            className="h-9 shrink-0 rounded-md border border-hairline px-3 text-sm text-ink-2 hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
          >
            停止
          </button>
        ) : (
          <button
            type="button"
            data-testid="chat-send"
            disabled={disabled || sending || (text.trim() === '' && files.length === 0)}
            onClick={() => void send()}
            className="h-9 shrink-0 rounded-md bg-accent px-3 text-sm text-ink disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
          >
            发送
          </button>
        )}
      </div>
    </div>
  );
}
