/**
 * 新建会话弹窗（卡 77d1a6b5，用户 2026-12-08 拍板③）：
 * 三个 dropdown——Agent CLI / 该 CLI 的模型清单 / 目标工作区。
 * - CLI 清单来自 GET /api/clis（只留 installed）；模型清单来自后端 CLI 能力接口
 *   GET /api/clis/:id/models（真实探测，不做硬编码映射）：加载中禁选、失败给空态+重试、
 *   空清单提示「未发现可用模型」且允许不带模型创建；数据到位自动选中首个。
 * - 目标工作区默认当前工作区（带「（当前）」标记）；无当前工作区时落到清单首位。
 * - 创建成功：失效会话缓存 → 切到目标工作区 → focusChatSession 进会话整页。
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Workspace } from '@agentboard/shared';
import { api } from '../../api/client';
import { createChatSession } from '../../api/chat';
import { useClis } from '../../api/clis';
import { useAppStore } from '../../state/appStore';
import { useNavStore } from '../../state/navStore';
import { Modal } from '../ui/Modal';
import { BUTTON_PRIMARY, BUTTON_SECONDARY, FIELD_CLASS } from '../ui/buttonStyles';

interface CliModel {
  id: string;
  source: 'probed' | 'static' | 'manual';
}

export function NewChatDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const workspaceId = useAppStore((state) => state.workspaceId);
  const selectWorkspace = useAppStore((state) => state.selectWorkspace);
  const focusChatSession = useNavStore((state) => state.focusChatSession);
  const [cliId, setCliId] = useState<string | null>(null);
  const [modelId, setModelId] = useState<string | null>(null);
  const [targetWsId, setTargetWsId] = useState<string | null>(null);

  const { data: clis } = useClis(open);
  const installedClis = (clis ?? []).filter((cli) => cli.installed);
  // 未显式选择时派生默认值：CLI=首个已安装（模型/工作区默认值在下方 query 之后派生）
  const effectiveCliId = cliId ?? installedClis[0]?.id ?? null;
  // 能力必须显式为 true：只读/旧服务端缺能力时既不展示静态候选，也不提交无效 model。
  const modelSelection = clis?.find((cli) => cli.id === effectiveCliId)?.supportsModelSelection;
  const canSelectModel = modelSelection === true;
  const modelPolicyLabel = modelSelection === false ? '由 profile 配置决定' : '模型能力加载中或未知';

  const { data: workspaces } = useQuery({
    queryKey: ['workspaces'],
    queryFn: () => api.get<Workspace[]>('/api/workspaces'),
    enabled: open,
  });

  // 模型清单跟「生效 CLI」走：打开弹窗即按默认 CLI 拉取（不能只跟用户显式选择，否则默认态拿不到模型），
  // 切 CLI 时 cliId 变化 → queryKey 变化 → 级联重取；数据全来自 GET /api/clis/:id/models，无前端硬编码映射。
  const { data: models, isPending: modelsPending, fetchStatus: modelsFetchStatus, isError: modelsError, refetch: refetchModels } = useQuery({
    queryKey: ['cli-models', effectiveCliId],
    queryFn: () => api.get<CliModel[]>(`/api/clis/${effectiveCliId}/models`),
    enabled: open && effectiveCliId !== null && canSelectModel,
  });
  /** v5：禁用查询 isPending=true 但 fetchStatus='idle'，加载中必须两者同时成立 */
  const modelsLoading = modelsPending && modelsFetchStatus === 'fetching';

  // 模型=该 CLI 清单首个；工作区=当前（否则清单首位）
  const effectiveModelId = modelId ?? models?.[0]?.id ?? null;
  const effectiveWsId = targetWsId ?? workspaceId ?? workspaces?.[0]?.id ?? null;

  const create = useMutation({
    mutationFn: () => {
      if (effectiveCliId === null || effectiveWsId === null) throw new Error('未选择 Agent CLI 或目标工作区');
      return createChatSession(effectiveWsId, effectiveCliId, canSelectModel ? effectiveModelId : undefined);
    },
    onSuccess: (chat) => {
      void queryClient.invalidateQueries({ queryKey: ['chat-sessions-all'] });
      void queryClient.invalidateQueries({ queryKey: ['chat-sessions', chat.workspace_id] });
      selectWorkspace(chat.workspace_id);
      focusChatSession(chat.id);
      onClose();
    },
  });

  const canSubmit = effectiveCliId !== null && effectiveWsId !== null && !modelsLoading;

  return (
    <Modal open={open} title="新建会话" onClose={onClose}>
      <form
        data-testid="chat-new-dialog"
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSubmit && !create.isPending) create.mutate();
        }}
      >
        <label className="flex flex-col gap-1 text-xs text-ink-2">
          Agent CLI
          <select
            data-testid="chat-new-cli"
            className={`${FIELD_CLASS} w-full`}
            value={effectiveCliId ?? ''}
            disabled={installedClis.length === 0}
            onChange={(event) => {
              setCliId(event.target.value);
              setModelId(null); // 切换 CLI 后模型清单属于新 CLI，重置以免残留旧选择
            }}
          >
            {installedClis.length === 0 ? (
              <option value="">没有可用的已安装 CLI</option>
            ) : (
              installedClis.map((cli) => (
                <option key={cli.id} value={cli.id}>{cli.displayName}</option>
              ))
            )}
          </select>
        </label>

        <label className="flex flex-col gap-1 text-xs text-ink-2">
          模型
          {canSelectModel && modelsError ? (
            <span className="flex items-center gap-2">
              <span className="text-xs text-ink-2">模型清单加载失败</span>
              <button type="button" data-testid="chat-model-retry" className={BUTTON_SECONDARY} onClick={() => void refetchModels()}>
                重试
              </button>
            </span>
          ) : (
            <select
              data-testid="chat-new-model"
              className={`${FIELD_CLASS} w-full`}
              value={canSelectModel ? effectiveModelId ?? '' : ''}
              disabled={!canSelectModel || effectiveCliId === null || modelsLoading || (models?.length ?? 0) === 0}
              onChange={(event) => setModelId(event.target.value)}
            >
              {effectiveCliId === null ? (
                <option value="">先选择 Agent CLI</option>
              ) : !canSelectModel ? (
                <option value="">{modelPolicyLabel}</option>
              ) : modelsLoading ? (
                <option value="">模型清单加载中…</option>
              ) : (models?.length ?? 0) === 0 ? (
                <option value="">未发现可用模型</option>
              ) : (
                (models ?? []).map((model) => (
                  <option key={model.id} value={model.id}>{model.id}</option>
                ))
              )}
            </select>
          )}
        </label>

        <label className="flex flex-col gap-1 text-xs text-ink-2">
          目标工作区
          <select
            data-testid="chat-new-workspace"
            className={`${FIELD_CLASS} w-full`}
            value={effectiveWsId ?? ''}
            onChange={(event) => setTargetWsId(event.target.value)}
          >
            {(workspaces ?? []).map((ws) => (
              <option key={ws.id} value={ws.id}>
                {ws.name}
                {ws.id === workspaceId ? '（当前）' : ''}
              </option>
            ))}
          </select>
        </label>

        {create.isError && (
          <p data-testid="chat-new-error" className="text-xs text-red-600" role="alert">
            创建失败：{create.error instanceof Error ? create.error.message : String(create.error)}
          </p>
        )}

        <div className="mt-1 flex justify-end gap-2">
          <button type="button" className={BUTTON_SECONDARY} onClick={onClose}>
            取消
          </button>
          <button
            type="submit"
            className={BUTTON_PRIMARY}
            data-testid="chat-new-submit"
            disabled={!canSubmit || create.isPending}
          >
            {create.isPending ? '创建中…' : '创建'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
