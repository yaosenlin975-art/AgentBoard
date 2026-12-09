/**
 * 会话整页（卡 3699c9e5；卡 77d1a6b5 改名「会话」；卡 ba9053d4 两栏布局）：
 * 左列聊天列表（当前工作区的会话 + 新建入口），右侧通栏聊天界面（消息流 + 输入区）。
 * 「+ 新建」弹 NewChatDialog（CLI/模型/目标工作区三 dropdown，不再即时建会话）；
 * 左栏抽屉与新建弹窗的会话定位走 navStore.chatSessionFocus，本页消费一次即清除（镜像 boardFocus）。
 */
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { listChatSessions, type ChatSessionRow } from '../../api/chat';
import { useNavStore } from '../../state/navStore';
import { formatSessionTime } from '../../lib/sessionTime';
import { ChatMessages } from './ChatMessages';
import { Composer } from './Composer';
import { NewChatDialog } from './NewChatDialog';

function SessionList({ workspaceId, activeId, onSelect }: {
  workspaceId: string;
  activeId: string | null;
  onSelect: (id: string) => void;
}) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const { data: sessions, isPending, isError, refetch } = useQuery({
    queryKey: ['chat-sessions', workspaceId],
    queryFn: () => listChatSessions(workspaceId),
  });
  const rows = sessions ?? [];

  return (
    <aside
      data-testid="chat-session-list"
      aria-label="聊天列表"
      className="flex w-[220px] shrink-0 flex-col border-r border-hairline"
    >
      <div className="flex items-center justify-between px-3 py-2">
        <span className="text-label13 font-medium text-ink-2">聊天列表</span>
        <button
          type="button"
          data-testid="chat-new-session"
          onClick={() => setDialogOpen(true)}
          className="rounded-md border border-dashed border-hairline px-1.5 py-0.5 text-caption12 text-ink-3 transition-colors hover:bg-surface-raised hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
          title="新建会话"
        >
          ＋ 新建
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {isPending ? (
          <p className="px-2 py-1 text-caption12 text-ink-3">加载中…</p>
        ) : isError ? (
          <div className="px-2 py-1 text-caption12 text-ink-3">
            会话列表加载失败
            <button type="button" onClick={() => void refetch()} className="ml-1 underline underline-offset-2">
              重试
            </button>
          </div>
        ) : rows.length === 0 ? (
          <p data-testid="chat-session-empty" className="px-2 py-1 text-caption12 text-ink-3">
            暂无会话，点「＋ 新建」开始
          </p>
        ) : (
          rows.map((chat: ChatSessionRow) => (
            <button
              key={chat.id}
              type="button"
              data-testid="chat-session-item"
              data-active={chat.id === activeId ? 'true' : 'false'}
              onClick={() => onSelect(chat.id)}
              className={`mb-0.5 flex w-full flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent ${
                chat.id === activeId ? 'bg-accent-soft text-accent' : 'text-ink-2 hover:bg-surface-raised'
              }`}
            >
              <span className="w-full truncate text-label13">{chat.agent_cli}</span>
              <span className="w-full truncate text-caption12 text-ink-3">
                {chat.model ?? '默认模型'} · {formatSessionTime(chat.created_at)}
              </span>
            </button>
          ))
        )}
      </div>
      {/* 新建弹窗成功后会失效 ['chat-sessions', ws] 并 focusChatSession，列表与激活态随之更新 */}
      <NewChatDialog open={dialogOpen} onClose={() => setDialogOpen(false)} />
    </aside>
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
    <div data-testid="chat-page" className="flex h-full min-h-0">
      <SessionList workspaceId={workspaceId} activeId={activeId} onSelect={setActiveId} />
      <div className="flex min-w-0 flex-1 flex-col">
        {activeId !== null ? (
          <>
            <ChatMessages workspaceId={workspaceId} sessionId={activeId} />
            <Composer workspaceId={workspaceId} sessionId={activeId} />
          </>
        ) : (
          <div data-testid="chat-empty-panel" className="flex flex-1 items-center justify-center text-sm text-ink-3">
            从左侧选择会话，或点「＋ 新建」开始
          </div>
        )}
      </div>
    </div>
  );
}
