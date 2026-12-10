/**
 * 会话整页（卡 3699c9e5；卡 ba9053d4 两栏布局；卡 30827ee1/f57aac5a 列表分组 + 顶部栏）：
 * - 左列会话列表：按「置顶/今天/7天内/更早/已归档」分组（组头可折叠，归档默认折叠，分组纯函数在
 *   sessionMeta.ts）；会话项带 harness 色点徽章；选中态强化；⋯ 菜单重命名/置顶/归档（PATCH meta）；
 * - 顶部栏：靠左当前会话标题（点击 inline 改名，PATCH title）；靠右 harness + 模型 dropdown——
 *   模型切换 PATCH model 持久化到会话，下一轮消息生效；harness 跨 CLI 切换不可行（会话与 CLI 绑死），
 *   按拍板展示但禁用并说明；
 * - 「＋ 新建」弹 NewChatDialog；左栏抽屉与新建弹窗的会话定位走 navStore.chatSessionFocus，本页消费一次即清除。
 */
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { listChatSessions, patchChatSession, type ChatSessionRow } from '../../api/chat';
import { useNavStore } from '../../state/navStore';
import { formatSessionTime } from '../../lib/sessionTime';
import { groupSessions, harnessDotClass, sessionDisplayName, type SessionGroup, type SessionMetaRow } from './sessionMeta';
import { ChatMessages } from './ChatMessages';
import { Composer } from './Composer';
import { NewChatDialog } from './NewChatDialog';

interface CliInfo {
  id: string;
  displayName: string;
  installed: boolean;
}

interface CliModel {
  id: string;
  source: 'probed' | 'static' | 'manual';
}

/** 会话 meta 变更后的缓存失效：工作区列表 + 跨工作区抽屉共用 */
function usePatchSession(workspaceId: string, sessionId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: { title?: string; archived?: boolean; pinned?: boolean; model?: string }) =>
      patchChatSession(workspaceId, sessionId, patch),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['chat-sessions', workspaceId] });
      void queryClient.invalidateQueries({ queryKey: ['chat-sessions-all'] });
    },
  });
}

/** ⋯ 菜单动作项通用的行样式 */
const MENU_ITEM_CLASS =
  'flex w-full items-center px-2 py-1 text-left text-caption12 text-ink-2 transition-colors hover:bg-surface-raised hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent';

function SessionItem({ chat, active, onSelect }: { chat: SessionMetaRow; active: boolean; onSelect: () => void }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(sessionDisplayName(chat));
  const patch = usePatchSession(chat.workspace_id, chat.id);

  const commitRename = (): void => {
    const title = draft.trim();
    setRenaming(false);
    if (title !== '' && title !== sessionDisplayName(chat)) patch.mutate({ title });
  };

  const metaText = `${chat.model ?? '默认模型'} · ${formatSessionTime(chat.created_at)}`;

  return (
    <div className="relative" data-testid="chat-session-item-wrap">
      {menuOpen && (
        /* 点击菜单外任意处关闭（透明遮罩在菜单层之下） */
        <button
          type="button"
          aria-label="关闭菜单"
          tabIndex={-1}
          onClick={() => setMenuOpen(false)}
          className="fixed inset-0 z-10 cursor-default"
        />
      )}
      <div
        className={`mb-0.5 flex w-full flex-col items-start gap-0.5 rounded-md px-2 py-1.5 transition-colors ${
          active
            ? 'bg-accent-soft text-accent ring-1 ring-inset ring-accent font-medium'
            : 'text-ink-2 hover:bg-surface-raised'
        }`}
        data-active={active ? 'true' : 'false'}
      >
        {renaming ? (
          <input
            data-testid="chat-session-rename-input"
            aria-label="重命名会话"
            value={draft}
            autoFocus
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commitRename}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                commitRename();
              }
              if (event.key === 'Escape') setRenaming(false);
            }}
            className="w-full rounded border border-hairline bg-surface-card px-1 py-0.5 text-label13 text-ink focus-visible:outline-2 focus-visible:outline-accent"
          />
        ) : (
          <button
            type="button"
            data-testid="chat-session-item"
            data-active={active ? 'true' : 'false'}
            onClick={onSelect}
            className="flex w-full flex-col items-start gap-0.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
          >
            <span className="flex w-full items-center gap-1.5">
              <span
                data-testid="chat-session-badge"
                aria-hidden="true"
                title={chat.agent_cli}
                className={`h-2 w-2 shrink-0 rounded-full ${harnessDotClass(chat.agent_cli)}`}
              />
              <span className="min-w-0 flex-1 truncate text-label13">{sessionDisplayName(chat)}</span>
            </span>
            <span className="w-full truncate text-caption12 text-ink-3">{metaText}</span>
          </button>
        )}
      </div>
      <button
        type="button"
        data-testid="chat-session-menu-button"
        aria-label={`会话操作：${sessionDisplayName(chat)}`}
        aria-haspopup="menu"
        aria-expanded={menuOpen ? 'true' : 'false'}
        onClick={() => {
          setDraft(sessionDisplayName(chat));
          setMenuOpen((value) => !value);
        }}
        className="absolute right-1 top-1 rounded px-1 text-caption12 leading-none text-ink-3 opacity-0 transition-opacity hover:text-ink focus-visible:opacity-100 group-hover:opacity-100 [div[data-active='true']_&]:opacity-100 data-[open]:opacity-100"
        data-open={menuOpen ? 'true' : undefined}
      >
        ⋯
      </button>
      {menuOpen && (
        <div
          data-testid="chat-session-menu"
          role="menu"
          aria-label="会话操作"
          className="absolute right-0 top-5 z-20 w-28 rounded-md border border-hairline bg-surface-card py-1 shadow-lg"
        >
          <button type="button" role="menuitem" data-testid="chat-session-menu-rename" className={MENU_ITEM_CLASS}
            onClick={() => { setMenuOpen(false); setRenaming(true); }}>
            重命名
          </button>
          <button type="button" role="menuitem" data-testid="chat-session-menu-pin" className={MENU_ITEM_CLASS}
            onClick={() => { setMenuOpen(false); patch.mutate({ pinned: !chat.pinned }); }}>
            {chat.pinned ? '取消置顶' : '置顶'}
          </button>
          <button type="button" role="menuitem" data-testid="chat-session-menu-archive" className={MENU_ITEM_CLASS}
            onClick={() => { setMenuOpen(false); patch.mutate({ archived: !chat.archived }); }}>
            {chat.archived ? '取消归档' : '归档'}
          </button>
        </div>
      )}
    </div>
  );
}

function SessionGroupSection({ group, activeId, onSelect }: {
  group: SessionGroup;
  activeId: string | null;
  onSelect: (id: string) => void;
}) {
  /** 折叠态：组默认值 + 用户显式 toggle 覆盖（会话数据刷新不冲掉用户操作） */
  const [override, setOverride] = useState<boolean | null>(null);
  const collapsed = override ?? group.collapsedByDefault;

  return (
    <section data-testid="chat-session-group" data-group={group.key}>
      <button
        type="button"
        data-testid="chat-session-group-head"
        aria-expanded={collapsed ? 'false' : 'true'}
        onClick={() => setOverride(!collapsed)}
        className="mt-1 flex w-full items-center gap-1 rounded px-2 py-0.5 text-caption12 text-ink-3 transition-colors hover:bg-surface-raised focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
      >
        <span aria-hidden="true" className="inline-block w-2">{collapsed ? '▸' : '▾'}</span>
        {group.label}
        <span className="text-ink-3/70">{group.sessions.length}</span>
      </button>
      {!collapsed &&
        group.sessions.map((chat) => (
          <SessionItem key={chat.id} chat={chat} active={chat.id === activeId} onSelect={() => onSelect(chat.id)} />
        ))}
    </section>
  );
}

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
  const groups = useMemo(() => groupSessions(rows, Date.now()), [rows]);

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
          groups.map((group) => (
            <SessionGroupSection key={group.key} group={group} activeId={activeId} onSelect={onSelect} />
          ))
        )}
      </div>
      {/* 新建弹窗成功后会失效 ['chat-sessions', ws] 并 focusChatSession，列表与激活态随之更新 */}
      <NewChatDialog open={dialogOpen} onClose={() => setDialogOpen(false)} />
    </aside>
  );
}

/** 卡 f57aac5a ②③：顶部栏——左：会话标题 inline 改名；右：harness（禁用说明）+ 模型 dropdown */
function ChatHeader({ workspaceId, sessionId }: { workspaceId: string; sessionId: string }) {
  const { data: sessions } = useQuery({
    queryKey: ['chat-sessions', workspaceId],
    queryFn: () => listChatSessions(workspaceId),
  });
  const chat = sessions?.find((row) => row.id === sessionId);
  const patch = usePatchSession(workspaceId, sessionId);

  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState('');
  const displayName = chat !== undefined ? sessionDisplayName(chat) : '…';

  const { data: clis } = useQuery({
    queryKey: ['clis'],
    queryFn: () => api.get<CliInfo[]>('/api/clis'),
  });
  const { data: models, isPending: modelsPending, isError: modelsError, refetch: refetchModels } = useQuery({
    queryKey: ['cli-models', chat?.agent_cli],
    queryFn: () => api.get<CliModel[]>(`/api/clis/${chat?.agent_cli}/models`),
    enabled: chat !== undefined,
  });

  const commitRename = (): void => {
    setRenaming(false);
    const title = draft.trim();
    if (title !== '' && title !== displayName) patch.mutate({ title });
  };

  const modelOptions = models ?? [];
  const currentModel = chat?.model ?? null;
  const modelMissing = currentModel !== null && !modelOptions.some((m) => m.id === currentModel);

  return (
    <div
      data-testid="chat-header"
      className="flex h-10 shrink-0 items-center gap-2 border-b border-hairline px-3"
    >
      {renaming ? (
        <input
          data-testid="chat-title-input"
          aria-label="会话标题"
          value={draft}
          autoFocus
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commitRename}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              commitRename();
            }
            if (event.key === 'Escape') setRenaming(false);
          }}
          className="min-w-0 max-w-[40%] flex-1 rounded border border-hairline bg-surface-card px-1.5 py-0.5 text-label13 text-ink focus-visible:outline-2 focus-visible:outline-accent"
        />
      ) : (
        <button
          type="button"
          data-testid="chat-title"
          title={displayName !== '…' ? `${displayName}（点击重命名）` : undefined}
          onClick={() => {
            setDraft(displayName);
            setRenaming(true);
          }}
          className="min-w-0 truncate rounded px-1 py-0.5 text-left text-label13 font-medium text-ink transition-colors hover:bg-surface-raised focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
        >
          {displayName}
        </button>
      )}
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        {/* harness：chat_session 与 CLI 绑死（UNIQUE workspace/user/cli，adapter 续接同一会话），跨 CLI 切换不可行 → 展示但禁用 */}
        <select
          data-testid="chat-harness-select"
          aria-label="Agent harness"
          title="会话与创建时的 harness 绑定；切换 harness 请新建会话"
          value={chat?.agent_cli ?? ''}
          disabled
          className="max-w-[9rem] rounded-md border border-hairline bg-surface-card px-1 py-0.5 text-caption12 text-ink-2"
        >
          {(clis ?? []).map((cli) => (
            <option key={cli.id} value={cli.id}>
              {cli.displayName}
            </option>
          ))}
          {chat !== undefined && (clis ?? []).every((cli) => cli.id !== chat.agent_cli) && (
            <option value={chat.agent_cli}>{chat.agent_cli}</option>
          )}
        </select>
        {modelsError ? (
          <span className="flex items-center gap-1 text-caption12 text-ink-3">
            模型清单加载失败
            <button
              type="button"
              data-testid="chat-model-retry"
              onClick={() => void refetchModels()}
              className="underline underline-offset-2"
            >
              重试
            </button>
          </span>
        ) : (
          <select
            data-testid="chat-model-select"
            aria-label="模型"
            title="切换后写入会话，下一轮消息生效"
            value={currentModel ?? ''}
            disabled={chat === undefined || modelsPending || (!modelsError && modelOptions.length === 0 && currentModel === null)}
            onChange={(event) => patch.mutate({ model: event.target.value })}
            className="max-w-[10rem] rounded-md border border-hairline bg-surface-card px-1 py-0.5 text-caption12 text-ink-2"
          >
            {modelOptions.length === 0 && currentModel === null ? (
              <option value="">未发现可用模型</option>
            ) : (
              <>
                {currentModel !== null && modelOptions.length === 0 && (
                  <option value={currentModel}>{currentModel}</option>
                )}
                {modelOptions.map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.id}
                  </option>
                ))}
                {modelMissing && currentModel !== null && <option value={currentModel}>{currentModel}</option>}
              </>
            )}
          </select>
        )}
      </div>
    </div>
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
            <ChatHeader workspaceId={workspaceId} sessionId={activeId} />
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
