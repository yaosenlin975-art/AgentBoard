/**
 * 会话页左栏聊天列表（原侧栏 SessionDrawers 迁入，用户 2026-12-11 拍板）：
 * - 工作区为一级 dropdown；默认只展开当前工作区，切换当前工作区时自动展开新的当前工作区，
 *   其余工作区保持用户最后一次的展开/收起，不做持久化；
 * - 组内沿用 sessionMeta.groupSessions 的「置顶/今天/7 天内/更早/已归档」分组与折叠语义；
 * - 点会话项 = 切到该工作区并打开该会话（跨工作区一次点击可达）；
 * - 无会话的工作区不渲染；全部无会话时空态。
 *
 * 数据源：GET /api/chat/sessions/all（跨工作区一次拉全，服务端按 created_at 倒序）；
 * 工作区名走 /api/workspaces。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Workspace } from '@agentboard/shared';
import { api } from '../../api/client';
import { listAllChatSessions, type ChatSessionRow } from '../../api/chat';
import { formatSessionTime } from '../../lib/sessionTime';
import {
  groupSessions,
  harnessDotClass,
  sessionDisplayName,
  type SessionGroup,
  type SessionMetaRow,
} from './sessionMeta';
import { NewChatDialog } from './NewChatDialog';
import { usePatchSession } from './usePatchSession';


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
    <div className="relative" data-testid="chat-session-item-wrap" data-level="3">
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
        data-level="2"
        aria-expanded={collapsed ? 'false' : 'true'}
        onClick={() => setOverride(!collapsed)}
        className="mt-1 flex w-full items-center gap-1 rounded py-0.5 pl-1 pr-2 text-caption12 text-ink-3 transition-colors hover:bg-surface-raised focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
      >
        <span aria-hidden="true" className="inline-block w-2">{collapsed ? '▸' : '▾'}</span>
        {group.label}
        <span className="text-ink-3/70">{group.sessions.length}</span>
      </button>
      {!collapsed && (
        <div className="ml-2 border-l border-hairline pl-1">
          {group.sessions.map((chat) => (
            <SessionItem key={chat.id} chat={chat} active={chat.id === activeId} onSelect={() => onSelect(chat.id)} />
          ))}
        </div>
      )}
    </section>
  );
}

/** 按工作区首次出现顺序分组（服务端已按 created_at 倒序，取首现即最新会话所在工作区在前） */
function groupByWorkspace(rows: ChatSessionRow[]): Array<[string, ChatSessionRow[]]> {
  const map = new Map<string, ChatSessionRow[]>();
  for (const row of rows) {
    const bucket = map.get(row.workspace_id);
    if (bucket === undefined) map.set(row.workspace_id, [row]);
    else bucket.push(row);
  }
  return [...map.entries()];
}

export function SessionWorkspaceList({ currentWorkspaceId, activeId, onSelect }: {
  currentWorkspaceId: string | null;
  activeId: string | null;
  onSelect: (workspaceId: string, sessionId: string) => void;
}) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set<string>());
  /** 只在当前工作区变化（含首次拿到）时自动展开，避免列表刷新把用户手动收起的组重新展开 */
  const appliedCurrent = useRef<string | null>(null);

  const { data: sessions, isPending, isError, refetch } = useQuery({
    queryKey: ['chat-sessions-all'],
    queryFn: listAllChatSessions,
    staleTime: 30_000,
  });
  const { data: workspaces } = useQuery({
    queryKey: ['workspaces'],
    queryFn: () => api.get<Workspace[]>('/api/workspaces'),
    staleTime: 30_000,
  });

  const rows = sessions ?? [];
  const workspaceGroups = useMemo(() => groupByWorkspace(rows), [rows]);
  const timeGroups = useMemo(
    () => new Map(workspaceGroups.map(([wsId, wsRows]) => [wsId, groupSessions(wsRows, Date.now())])),
    [workspaceGroups],
  );
  const workspaceNames = useMemo(
    () => new Map((workspaces ?? []).map((workspace) => [workspace.id, workspace.name])),
    [workspaces],
  );

  useEffect(() => {
    if (currentWorkspaceId === null || appliedCurrent.current === currentWorkspaceId) return;
    appliedCurrent.current = currentWorkspaceId;
    setExpanded((prev) => (prev.has(currentWorkspaceId) ? prev : new Set(prev).add(currentWorkspaceId)));
  }, [currentWorkspaceId]);

  const toggle = (wsId: string): void => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(wsId)) next.delete(wsId);
      else next.add(wsId);
      return next;
    });
  };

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
          <p data-testid="chat-session-list-loading" className="px-2 py-1 text-caption12 text-ink-3">加载中…</p>
        ) : isError ? (
          <div data-testid="chat-session-list-error" className="px-2 py-1 text-caption12 text-ink-3">
            会话列表加载失败
            <button
              type="button"
              data-testid="chat-session-list-retry"
              onClick={() => void refetch()}
              className="ml-1 underline underline-offset-2"
            >
              重试
            </button>
          </div>
        ) : workspaceGroups.length === 0 ? (
          <p data-testid="chat-session-empty" className="px-2 py-1 text-caption12 text-ink-3">
            暂无会话，点「＋ 新建」开始
          </p>
        ) : (
          workspaceGroups.map(([wsId]) => {
            const open = expanded.has(wsId);
            const groups = timeGroups.get(wsId) ?? [];
            const count = groups.reduce((sum, group) => sum + group.sessions.length, 0);
            return (
              <section
                key={wsId}
                data-testid="chat-session-ws-group"
                data-ws-id={wsId}
                data-expanded={open ? 'true' : 'false'}
                className="mb-1"
              >
                <button
                  type="button"
                  data-testid="chat-session-ws-head"
                  data-level="1"
                  aria-expanded={open ? 'true' : 'false'}
                  onClick={() => toggle(wsId)}
                  className="flex w-full items-center gap-1 rounded py-1 pl-1 pr-2 text-label13 text-ink-2 transition-colors hover:bg-surface-raised focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
                >
                  <span aria-hidden="true" className="inline-block w-2 text-caption12 text-ink-3">{open ? '▾' : '▸'}</span>
                  <span className="min-w-0 flex-1 truncate text-left">
                    {workspaceNames.get(wsId) ?? wsId.slice(0, 8)}
                  </span>
                  <span data-testid="chat-session-ws-count" className="text-caption12 text-ink-3">{count}</span>
                </button>
                {open && (
                  <div className="mt-0.5 ml-2.5 border-l border-hairline pl-1.5">
                    {groups.map((group) => (
                      <SessionGroupSection
                        key={group.key}
                        group={group}
                        activeId={activeId}
                        onSelect={(id) => onSelect(wsId, id)}
                      />
                    ))}
                  </div>
                )}
              </section>
            );
          })
        )}
      </div>
      <NewChatDialog open={dialogOpen} onClose={() => setDialogOpen(false)} />
    </aside>
  );
}
