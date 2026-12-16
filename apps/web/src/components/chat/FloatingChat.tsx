/**
 * chat 浮窗（卡 3699c9e5）：Ctrl/Cmd+J 全局开关（SHORTCUT_EVENT 'chat'）；
 * 卡 77d1a6b5：改名「会话」；新增「创建任务」浮标（拍板④，点击弹 NewIssueDialog 直接新建卡）。
 * ChatMessages/Composer，状态都在 query cache 里互不干扰。
 */
import { Suspense, lazy, useEffect, useState } from 'react';
import { api } from '../../api/client';
import { createChatSession, listChatSessions } from '../../api/chat';
import { useWsEvent } from '../../api/wsBus';
import { SHORTCUT_EVENT, type ShortcutEventDetail } from '../../lib/shortcuts';
import { useNavStore } from '../../state/navStore';
import { ChatMessages } from './ChatMessages';
import { Composer } from './Composer';

// 拍板④：新建任务弹窗与 App/Board 同款 lazy 分包
const NewIssueDialog = lazy(
  () => import('../topbar/NewIssueDialog').then((m) => ({ default: m.NewIssueDialog })),
);

const CHAT_SHORTCUT: ShortcutEventDetail['action'] = 'chat';

export function FloatingChat({ workspaceId }: { workspaceId: string | null }) {
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  // 拍板④：创建任务浮标弹窗开关（仅 !open 且有当前工作区时出现）
  const [taskOpen, setTaskOpen] = useState(false);
  // 卡 c0d784b4：全页会话（view==='chat'）自身就是聊天界面，右下角 FAB 不再叠加
  const view = useNavStore((s) => s.view);

  // ⌘J 开关（App 级 useShortcuts 派发动作事件）
  useEffect(() => {
    const onShortcut = (event: Event): void => {
      if ((event as CustomEvent<ShortcutEventDetail>).detail?.action !== CHAT_SHORTCUT) return;
      setOpen((prev) => !prev);
      setUnread(0);
    };
    window.addEventListener(SHORTCUT_EVENT, onShortcut);
    return () => window.removeEventListener(SHORTCUT_EVENT, onShortcut);
  }, []);

  // 卡6（U5）：面板开合同步到 navStore.floatingChatOpen（不持久化），番茄浮标据此避让；
  // 只做状态同步，不改浮窗开关、位置与快捷键。卸载时复位 false。
  const setFloatingChatOpen = useNavStore((s) => s.setFloatingChatOpen);
  useEffect(() => {
    setFloatingChatOpen(open);
    return () => setFloatingChatOpen(false);
  }, [open, setFloatingChatOpen]);

  // Esc 关闭；关闭期间 WS 消息进未读计数
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      // 滑出面板/onboarding 气泡常驻 role=dialog；aria-hidden 或滑出视口的（关闭态）不算占用
      const visibleDialog = [...document.querySelectorAll('[role="dialog"]')].some((el) => {
        if (el.getAttribute('aria-hidden') === 'true') return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0
          && rect.left < window.innerWidth && rect.top < window.innerHeight;
      });
      if (visibleDialog) return;
      setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  useWsEvent((event) => {
    if (event.type === 'chat:message' && !open) setUnread((count) => count + 1);
  });

  if (!open && view === 'chat') return null;

  if (!open) {
    return (
      <>
        {/* 拍板④：创建任务浮标（有当前工作区才可建卡），位于 chat FAB 正上方、互不重叠 */}
        {workspaceId !== null && (
          <button
            type="button"
            data-testid="chat-task-fab"
            aria-label="创建任务"
            title="创建任务"
            onClick={() => setTaskOpen(true)}
            className="fixed bottom-[84px] right-6 z-40 flex size-12 items-center justify-center rounded-full border border-hairline bg-surface-card text-ink shadow-lg hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 5v14M5 12h14" />
            </svg>
          </button>
        )}
        <button
          type="button"
          data-testid="chat-fab"
          aria-label={`打开会话${unread > 0 ? `，${unread} 条未读` : ''}`}
          onClick={() => { setOpen(true); setUnread(0); }}
          className="fixed bottom-6 right-6 z-40 flex size-12 items-center justify-center rounded-full border border-hairline bg-surface-card text-ink shadow-lg hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 12a8 8 0 01-8 8H4l2.5-3A8 8 0 1121 12z" />
          </svg>
          {unread > 0 && (
            <span
              data-testid="chat-fab-unread"
              className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-accent px-1 text-[11px] font-medium text-white"
            >
              {unread > 99 ? '99+' : unread}
            </span>
          )}
        </button>
        {workspaceId !== null && (
          <Suspense fallback={null}>
            <NewIssueDialog open={taskOpen} workspaceId={workspaceId} onClose={() => setTaskOpen(false)} />
          </Suspense>
        )}
      </>
    );
  }

  return (
    <aside
      data-testid="chat-floating"
      aria-label="会话浮窗"
      className="fixed bottom-6 right-6 z-40 flex h-[600px] w-[420px] max-h-[80vh] flex-col overflow-hidden rounded-xl border border-hairline bg-surface-card shadow-lg"
    >
      <header className="flex items-center justify-between border-b border-hairline px-3 py-2">
        <span className="text-sm font-medium text-ink">会话</span>
        <button
          type="button"
          data-testid="chat-floating-close"
          aria-label="关闭会话浮窗"
          onClick={() => setOpen(false)}
          className="rounded-md p-1 text-ink-3 hover:bg-surface-raised hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </header>
      {workspaceId === null || workspaceId === ''
        ? <div className="flex flex-1 items-center justify-center text-sm text-ink-3">先选择工作区</div>
        : <FloatingStream workspaceId={workspaceId} />}
    </aside>
  );
}

/** 浮窗内部：复用最近会话或懒建（首个已装 CLI）后进入消息流 */
function FloatingStream({ workspaceId }: { workspaceId: string }) {
  const [sessionId, setSessionId] = useState<string | null>(null);
  if (sessionId === null) {
    return (
      <button
        type="button"
        data-testid="chat-floating-new"
        onClick={() => {
          void (async () => {
            const sessions = await listChatSessions(workspaceId);
            const chat = sessions[0] ?? await createChatSession(workspaceId, await firstInstalledCli());
            setSessionId(chat.id);
          })();
        }}
        className="flex-1 text-sm text-ink-3 hover:text-ink"
      >
        开始会话
      </button>
    );
  }
  return (
    <>
      <ChatMessages workspaceId={workspaceId} sessionId={sessionId} />
      <Composer workspaceId={workspaceId} sessionId={sessionId} />
    </>
  );
}

async function firstInstalledCli(): Promise<string> {
  const clis = await api.get<Array<{ id: string; installed: boolean }>>('/api/clis');
  const cli = clis.find((item) => item.installed);
  if (cli === undefined) throw new Error('没有可用的已安装 CLI');
  return cli.id;
}
