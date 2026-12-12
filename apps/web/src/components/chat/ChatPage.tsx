/**
 * 会话整页（卡 3699c9e5；卡 ba9053d4 两栏布局；卡 30827ee1/f57aac5a 列表分组 + 顶部栏；
 * 卡 773197df 列表迁入左列并按工作区 dropdown 分组）：
 * - 左列会话列表：工作区为一级 dropdown（默认只展开当前工作区，切工作区自动展开新的当前工作区），
 *   组内沿用「置顶/今天/7天内/更早/已归档」分组（SessionWorkspaceList）；
 * - 顶部栏：靠左当前会话标题（点击 inline 改名，PATCH title）；靠右 harness + 模型 dropdown——
 *   支持选择的 CLI 可 PATCH model 持久化到会话；只读 CLI 显示 profile 决定，不把历史 model 当成生效值；
 *   harness 跨 CLI 切换不可行（会话与 CLI 绑死），
 *   按拍板展示但禁用并说明；
 * - 「＋ 新建」在左列列表底部弹 NewChatDialog；新建后的会话定位走 navStore.chatSessionFocus，本页消费一次即清除。
 */
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import { listChatSessions } from '../../api/chat';
import { useClis } from '../../api/clis';
import { useAppStore } from '../../state/appStore';
import { useNavStore } from '../../state/navStore';
import { sessionDisplayName } from './sessionMeta';
import { usePatchSession } from './usePatchSession';
import { SessionWorkspaceList } from './SessionWorkspaceList';
import { ChatMessages } from './ChatMessages';
import { Composer } from './Composer';

interface CliModel {
  id: string;
  source: 'probed' | 'static' | 'manual';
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

  const { data: clis } = useClis();
  const modelSelection = clis?.find((cli) => cli.id === chat?.agent_cli)?.supportsModelSelection;
  const canSelectModel = modelSelection === true;
  const modelPolicyLabel = modelSelection === false ? '由 profile 配置决定' : '模型能力加载中或未知';
  const { data: models, isPending: modelsPending, isError: modelsError, refetch: refetchModels } = useQuery({
    queryKey: ['cli-models', chat?.agent_cli],
    queryFn: () => api.get<CliModel[]>(`/api/clis/${chat?.agent_cli}/models`),
    enabled: chat !== undefined && canSelectModel,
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
        {canSelectModel && modelsError ? (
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
            title={canSelectModel ? '切换后写入会话，下一轮消息生效' : modelPolicyLabel}
            value={canSelectModel ? currentModel ?? '' : ''}
            disabled={!canSelectModel || chat === undefined || modelsPending || (!modelsError && modelOptions.length === 0 && currentModel === null)}
            onChange={(event) => { if (canSelectModel) patch.mutate({ model: event.target.value }); }}
            className="max-w-[10rem] rounded-md border border-hairline bg-surface-card px-1 py-0.5 text-caption12 text-ink-2"
          >
            {!canSelectModel ? (
              <option value="">{modelPolicyLabel}</option>
            ) : modelOptions.length === 0 && currentModel === null ? (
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
  const selectWorkspace = useAppStore((state) => state.selectWorkspace);
  const [active, setActive] = useState<{ workspaceId: string; id: string } | null>(null);
  const focusSessionId = useNavStore((state) => state.chatSessionFocus);
  const clearChatSessionFocus = useNavStore((state) => state.clearChatSessionFocus);

  // 消费一次会话定位（NewChatDialog 设置）；hooks 须在早退 return 之前
  useEffect(() => {
    if (focusSessionId !== null) {
      if (workspaceId !== null && workspaceId !== '') {
        setActive({ workspaceId, id: focusSessionId });
      }
      clearChatSessionFocus();
    }
  }, [focusSessionId, workspaceId, clearChatSessionFocus]);

  const openSession = (sessionWorkspaceId: string, sessionId: string): void => {
    if (sessionWorkspaceId !== workspaceId) selectWorkspace(sessionWorkspaceId);
    setActive({ workspaceId: sessionWorkspaceId, id: sessionId });
  };

  return (
    <div data-testid="chat-page" className="flex h-full min-h-0">
      <SessionWorkspaceList
        currentWorkspaceId={workspaceId}
        activeId={active?.id ?? null}
        onSelect={openSession}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        {active !== null ? (
          <>
            <ChatHeader workspaceId={active.workspaceId} sessionId={active.id} />
            <ChatMessages workspaceId={active.workspaceId} sessionId={active.id} />
            <Composer workspaceId={active.workspaceId} sessionId={active.id} />
          </>
        ) : (
          <div data-testid="chat-empty-panel" className="flex flex-1 items-center justify-center text-sm text-ink-3">
            {workspaceId === null || workspaceId === ''
              ? '先选择工作区，或从左侧选择会话'
              : '从左侧选择会话，或点「＋ 新建」开始'}
          </div>
        )}
      </div>
    </div>
  );
}
