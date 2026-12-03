/**
 * chat 输入区（卡 3699c9e5）：Enter 发送 / Shift+Enter 换行；
 * 轮次进行中显示停止按钮，停止后未产出的输入由服务端退款（refunded=true）回填输入框。
 */
import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { postChatMessage, stopChatRun } from '../../api/chat';
import type { ChatLiveState } from '../../api/ws-updaters';

export function Composer({ workspaceId, sessionId, disabled }: { workspaceId: string; sessionId: string; disabled?: boolean }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const textRef = useRef(text);
  textRef.current = text;
  // 进行中的轮次：有 live 行且未终态 → 可停止（chat-live 只由 ws-updaters 写入，这里只读缓存不 fetch）
  const { data: live } = useQuery<ChatLiveState | null>({
    queryKey: ['chat-live', sessionId] as const,
    queryFn: async () => null,
    enabled: false,
  });
  const streaming = live !== null && live !== undefined && live.status === 'running';

  const send = async (): Promise<void> => {
    const content = textRef.current.trim();
    if (content === '' || sending) return;
    setSending(true);
    try {
      await postChatMessage(workspaceId, sessionId, content);
      setText('');
    } finally {
      setSending(false);
    }
  };

  const stop = async (): Promise<void> => {
    if (live === null || live === undefined) return;
    const refunded = await stopChatRun(workspaceId, live.runId);
    if (refunded.refunded && typeof refunded.content === 'string') {
      setText(refunded.content);
    }
  };

  return (
    <div data-testid="chat-composer" className="flex items-end gap-2 border-t border-hairline px-3 py-2">
      <textarea
        data-testid="chat-input"
        aria-label="消息输入"
        value={text}
        disabled={disabled}
        rows={2}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void send();
          }
        }}
        className="flex-1 resize-none rounded-md border border-hairline bg-surface-card px-2 py-1.5 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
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
          disabled={disabled || text.trim() === '' || sending}
          onClick={() => void send()}
          className="h-9 shrink-0 rounded-md bg-accent px-3 text-sm text-ink disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
        >
          发送
        </button>
      )}
    </div>
  );
}
