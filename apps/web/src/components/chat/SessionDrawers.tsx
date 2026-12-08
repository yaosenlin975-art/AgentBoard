/**
 * 左栏会话区（卡 77d1a6b5，用户 2026-12-08 拍板①②）：
 * - 按工作区分抽屉的会话列表；点某工作区抽屉 = 展开列表同时切换当前工作区（手风琴），再点同一个全收起；
 * - 无聊天的工作区完全不渲染（不是灰置/折叠）；全部工作区都无会话时空态
 *   「暂无会话，点「＋ 新建会话」开始」；
 * - 「＋ 新建会话」弹 NewChatDialog（agent CLI / 该 CLI 模型 / 目标工作区 三个 dropdown）；
 * - 会话项点击：切到该工作区并进入会话整页定位该会话（focusChatSession）。
 *
 * 数据源：GET /api/chat/sessions/all（跨工作区一次拉全，服务端按 created_at 倒序）；
 * 工作区名走 /api/workspaces（与新建任务弹窗同源）。四态齐备：加载/错误+重试/空态/列表。
 */
import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Workspace } from '@agentboard/shared';
import { api } from '../../api/client';
import { listAllChatSessions, type ChatSessionRow } from '../../api/chat';
import { useAppStore } from '../../state/appStore';
import { useNavStore } from '../../state/navStore';
import { NewChatDialog } from './NewChatDialog';

/** 紧凑时间戳：MM-DD HH:mm（会话行元信息用，不需要跨年精度） */
function formatSessionTime(ts: number): string {
  const date = new Date(ts);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function SessionDrawers({ currentWorkspaceId }: { currentWorkspaceId: string | null }) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const selectWorkspace = useAppStore((state) => state.selectWorkspace);
  const focusChatSession = useNavStore((state) => state.focusChatSession);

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

  /** 决策②：无聊天的工作区不渲染——只保留确有会话的工作区分组（顺序沿用服务端 created_at 倒序） */
  const groups = useMemo(() => {
    const map = new Map<string, ChatSessionRow[]>();
    for (const session of sessions ?? []) {
      const list = map.get(session.workspace_id);
      if (list === undefined) map.set(session.workspace_id, [session]);
      else list.push(session);
    }
    return [...map.entries()];
  }, [sessions]);

  const wsIds = useMemo(() => new Set(groups.map(([wsId]) => wsId)), [groups]);
  /** 拍板①「优先展开当前工作区列表」：当前工作区变化（或有会话数据首次到位）时跟随展开；当前工作区无会话则全收起 */
  useEffect(() => {
    setExpandedId((prev) => (currentWorkspaceId !== null && wsIds.has(currentWorkspaceId) ? currentWorkspaceId : null));
  }, [currentWorkspaceId, wsIds]);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const toggleDrawer = (wsId: string): void => {
    if (expandedId === wsId) {
      // 手风琴：再点同一个全收起（原型同款语义），不切当前工作区
      setExpandedId(null);
      return;
    }
    setExpandedId(wsId);
    // 拍板①：展开某工作区抽屉 = 同时切换当前工作区
    if (wsId !== currentWorkspaceId) selectWorkspace(wsId);
  };

  const openSession = (wsId: string, sessionId: string): void => {
    if (wsId !== currentWorkspaceId) selectWorkspace(wsId);
    focusChatSession(sessionId);
  };

  const wsName = (wsId: string): string =>
    workspaces?.find((workspace) => workspace.id === wsId)?.name ?? wsId;

  return (
    <section data-testid="sidebar-session-section" aria-label="会话">
      <div className="flex items-center justify-between px-3 pb-1 pt-2">
        <span className="text-label13 font-medium text-ink-2">会话</span>
        <button
          type="button"
          data-testid="session-new-button"
          onClick={() => setDialogOpen(true)}
          className="rounded-md border border-dashed border-hairline px-1.5 py-0.5 text-caption12 text-ink-3 transition-colors hover:bg-surface-raised hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
        >
          ＋ 新建会话
        </button>
      </div>

      {isPending ? (
        <p data-testid="session-drawers-loading" className="px-3 py-1 text-caption12 text-ink-3">加载中…</p>
      ) : isError ? (
        <div data-testid="session-drawers-error" className="px-3 py-1 text-caption12 text-ink-3">
          会话列表加载失败
          <button
            type="button"
            data-testid="session-drawers-retry"
            onClick={() => void refetch()}
            className="ml-1 underline underline-offset-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
          >
            重试
          </button>
        </div>
      ) : groups.length === 0 ? (
        <p data-testid="session-drawers-empty" className="px-3 py-1 text-caption12 text-ink-3">
          暂无会话，点「＋ 新建会话」开始
        </p>
      ) : (
        <ul className="flex flex-col gap-0.5 px-2">
          {groups.map(([wsId, wsSessions]) => {
            const expanded = expandedId === wsId;
            return (
              <li key={wsId} data-testid="session-drawer" data-ws-id={wsId} data-expanded={expanded ? 'true' : 'false'}>
                <button
                  type="button"
                  data-testid="session-drawer-head"
                  aria-expanded={expanded}
                  onClick={() => toggleDrawer(wsId)}
                  className="flex w-full items-center gap-1 rounded-md px-1.5 py-1 text-caption12 text-ink-2 transition-colors hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                >
                  <span aria-hidden="true" className="shrink-0 text-ink-3">{expanded ? '▾' : '▸'}</span>
                  <span className="min-w-0 flex-1 truncate text-left" title={wsName(wsId)}>{wsName(wsId)}</span>
                  {wsId === currentWorkspaceId && (
                    <span className="shrink-0 rounded-full bg-accent-soft px-1 text-micro11 text-accent">当前</span>
                  )}
                  <span className="shrink-0 text-micro11 text-ink-3">{wsSessions.length}</span>
                </button>
                {expanded && (
                  <ul className="ml-4 border-l border-hairline">
                    {wsSessions.map((session) => (
                      <li key={session.id}>
                        <button
                          type="button"
                          data-testid="session-item"
                          data-session-id={session.id}
                          onClick={() => openSession(wsId, session.id)}
                          className="flex w-full flex-col rounded-md px-1.5 py-1 text-left transition-colors hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
                        >
                          <span className="truncate text-caption12 text-ink">{session.agent_cli}</span>
                          <span className="truncate text-micro11 text-ink-3">
                            {session.model ?? '默认模型'} · {formatSessionTime(session.created_at)}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <NewChatDialog open={dialogOpen} onClose={() => setDialogOpen(false)} />
    </section>
  );
}
