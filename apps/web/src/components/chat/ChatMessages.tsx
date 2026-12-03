/**
 * chat 消息列表（卡 3699c9e5）：
 * - 落库消息（REST ['chat-messages', sessionId]）与流式 live 行（WS ['chat-live', sessionId]）共享 key `task:<runId>`：
 *   REST 回填出现同 run_id 的 assistant 行前保留 live 行（key 不变 → 不重挂、不重复）；
 *   回填后隐藏 live 行，列表瞬时由落库行接管。
 * - 跟随（follow latch）：仅当用户本就在底部时自动滚动到底；用户上滚即停跟随，
 *   手动滚回底部（≤24px 容差）恢复——新消息不再把读历史的用户拽下去。
 */
import { useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getChatMessages, type ChatMessageRow } from '../../api/chat';
import type { ChatLiveState } from '../../api/ws-updaters';
import MarkdownRenderer from '../../lib/markdownRenderer';

const FOLLOW_EPSILON_PX = 24;

/** WS live 行订阅：chat-live 只由 ws-updaters 的 setQueryData 写入，本组件只读缓存不 fetch */
function useChatLive(sessionId: string): ChatLiveState | undefined {
  const { data } = useQuery<ChatLiveState | null>({
    queryKey: ['chat-live', sessionId] as const,
    queryFn: async () => null,
    enabled: false,
  });
  return data ?? undefined;
}

export function ChatMessages({ workspaceId, sessionId }: { workspaceId: string; sessionId: string }) {
  const { data: messages } = useQuery({
    queryKey: ['chat-messages', sessionId],
    queryFn: () => getChatMessages(workspaceId, sessionId),
  });
  const live = useChatLive(sessionId);
  const streamRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);

  // follow latch：滚动位置驱动；新内容只在「本来就在底部」时跟随
  useEffect(() => {
    if (atBottomRef.current) streamRef.current?.scrollTo({ top: streamRef.current.scrollHeight });
  }, [messages, live?.text]);

  const rendered = messages ?? [];
  const liveVisible = live !== undefined
    // 落库行已含同 run_id 的 assistant/error → 落库行接管，live 行退场
    && (live.status === 'running' || !rendered.some((m) => m.run_id === live.runId && m.role !== 'user'));

  return (
    <div
      ref={streamRef}
      data-testid="chat-messages"
      className="flex-1 overflow-y-auto px-3 py-2"
      onScroll={(event) => {
        const el = event.currentTarget;
        atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= FOLLOW_EPSILON_PX;
      }}
    >
      {rendered.length === 0 && !liveVisible && (
        <p data-testid="chat-empty" className="py-8 text-center text-xs text-ink-3">发送第一条消息开始对话</p>
      )}
      {rendered.map((row: ChatMessageRow) => (
        <div key={row.run_id !== null ? `task:${row.run_id}` : row.id} data-testid="chat-message" data-role={row.role}>
          <MarkdownRenderer>{row.content}</MarkdownRenderer>
        </div>
      ))}
      {liveVisible && (
        <div key={`task:${live!.runId}`} data-testid="chat-live-message" data-status={live!.status}>
          <MarkdownRenderer>{live!.text}</MarkdownRenderer>
          {live!.error !== null && <p className="text-xs text-red-500">{live!.error}</p>}
        </div>
      )}
    </div>
  );
}
