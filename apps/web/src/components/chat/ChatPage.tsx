/**
 * chat 整页（卡 3699c9e5；卡 77d1a6b5 全局改名「会话」）：会话 chips + 消息流 + 输入区。
 * 「+ 新建」改弹 NewChatDialog（拍板③：CLI/模型/目标工作区三 dropdown，不再即时建会话）；
 * 左栏抽屉与新建弹窗的会话定位走 navStore.chatSessionFocus，本页消费一次即清除（镜像 boardFocus）。
 */
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { listChatSessions, type ChatSessionRow } from '../../api/chat';
import { useNavStore } from '../../state/navStore';
import { ChatMessages } from './ChatMessages';
import { Composer } from './Composer';
import { NewChatDialog } from './NewChatDialog';

function SessionChips({ workspaceId, activeId, onSelect }: {
  workspaceId: string;
  activeId: string | null;
  onSelect: (id: string) => void;
}) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const { data: sessions } = useQuery({
    queryKey: ['chat-sessions', workspaceId],
    queryFn: () => listChatSessions(workspaceId),
  });

  return (
    <>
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
          onClick={() => setDialogOpen(true)}
          className="shrink-0 rounded-full border border-dashed border-hairline px-2.5 py-1 text-xs text-ink-3 hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
          title="新建会话"
        >
          + 新建
        </button>
      </div>
      {/* 新建弹窗成功后会失效 ['chat-sessions', ws] 并 focusChatSession，chips 列表与激活态随之更新 */}
      <NewChatDialog open={dialogOpen} onClose={() => setDialogOpen(false)} />
    </>
  );
}

export function ChatPage({ workspaceId }: { workspaceId: string | null }) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const focusSessionId = useNavStore((state) => state.chatSessionFocus);
  const clearChatSessionFocus = useNavStore((state) => state.clearChatSessionFocus);

  // 消费一次会话定位（SessionDrawers / NewChatDialog 设置）；hooks 须在早退 return 之前
  useEffect(() => {
    if (focusSessionId !== null) {
      setActiveId(focusSessionId);
      clearChatSessionFocus();
    }
  }, [focusSessionId, clearChatSessionFocus]);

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
