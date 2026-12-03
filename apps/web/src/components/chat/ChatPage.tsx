/**
 * chat 整页（卡 3699c9e5）：会话 chips + 消息流 + 输入区。
 * 会话按 (workspace, user, cli) 幂等创建；无会话时先建一个再进入。
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { createChatSession, listChatSessions, type ChatSessionRow } from '../../api/chat';
import { ChatMessages } from './ChatMessages';
import { Composer } from './Composer';

interface CliInfoLike {
  id: string;
  displayName: string;
  installed: boolean;
}

function SessionChips({ workspaceId, activeId, onSelect }: {
  workspaceId: string;
  activeId: string | null;
  onSelect: (id: string) => void;
}) {
  const queryClient = useQueryClient();
  const { data: sessions } = useQuery({
    queryKey: ['chat-sessions', workspaceId],
    queryFn: () => listChatSessions(workspaceId),
  });
  const { data: clis } = useQuery({
    queryKey: ['clis'],
    queryFn: () => api.get<CliInfoLike[]>('/api/clis'),
  });
  const create = useMutation({
    mutationFn: async () => {
      const cli = (clis ?? []).find((item) => item.installed);
      if (cli === undefined) throw new Error('没有可用的已安装 CLI');
      return createChatSession(workspaceId, cli.id);
    },
    onSuccess: (chat) => {
      void queryClient.invalidateQueries({ queryKey: ['chat-sessions', workspaceId] });
      onSelect(chat.id);
    },
  });

  return (
    <div data-testid="chat-session-chips" className="flex items-center gap-1.5 overflow-x-auto px-3 py-2">
      {(sessions ?? []).map((chat: ChatSessionRow) => (
        <button
          key={chat.id}
          type="button"
          data-testid="chat-session-chip"
          data-active={chat.id === activeId ? 'true' : 'false'}
          onClick={() => onSelect(chat.id)}
          className={`shrink-0 rounded-full border border-hairline px-2.5 py-1 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent ${
            chat.id === activeId ? 'bg-accent-soft text-accent' : 'text-ink-2 hover:bg-surface-raised'
          }`}
        >
          {chat.agent_cli}
        </button>
      ))}
      <button
        type="button"
        data-testid="chat-new-session"
        disabled={create.isPending}
        onClick={() => create.mutate()}
        className="shrink-0 rounded-full border border-dashed border-hairline px-2.5 py-1 text-xs text-ink-3 hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
        title={(clis ?? []).some((item) => item.installed) ? '新建私聊' : '没有可用的已安装 CLI'}
      >
        + 新建
      </button>
    </div>
  );
}

export function ChatPage({ workspaceId }: { workspaceId: string | null }) {
  const [activeId, setActiveId] = useState<string | null>(null);

  if (workspaceId === null || workspaceId === '') {
    return <div className="flex flex-1 items-center justify-center text-sm text-ink-3">先选择工作区</div>;
  }

  return (
    <div data-testid="chat-page" className="flex h-full flex-col">
      <SessionChips workspaceId={workspaceId} activeId={activeId} onSelect={setActiveId} />
      {activeId !== null && (
        <>
          <ChatMessages workspaceId={workspaceId} sessionId={activeId} />
          <Composer workspaceId={workspaceId} sessionId={activeId} />
        </>
      )}
    </div>
  );
}
