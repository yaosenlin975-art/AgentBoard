/**
 * MCP-HARNESS（卡 77d25bd6）：Harness MCP 快速配置——把 AgentBoard 的 MCP server
 * 一键写进本机各 Harness 客户端配置文件（pi / codex / deepseek / zcode / workbuddy / qoder / trae / dsh）。
 *
 * - 目标状态全部来自 GET /api/system/mcp-targets（前端不读文件）：error 非空 → 错误，
 *   !exists → 未安装配置文件，configured → 已配置，其余 → 未配置；
 * - dsh（DeepSeek Harness）带 preview/requiresRestart：卡片展示将写入的 profile 补丁片段原文，
 *   按钮文案「写入 profile」，并提示需自行重启宿主才挂载生效；成功文案回显完整备份路径；
 * - install/uninstall 用响应里的 target 就地替换缓存中对应卡片（不整表 refetch）；
 *   changed=false 说明幂等未落盘，同样给行内成功文案；
 * - 行内反馈只挂在单张卡片；设置弹窗禁 role=alert（SettingsDialog.test 断言无 alert），
 *   错误文案一律普通 <p>；
 * - 长路径中间截断显示（title 保留完整值）。
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { BUTTON_PRIMARY, BUTTON_SECONDARY } from '../ui/buttonStyles';

export interface McpTargetStatus {
  id: string;
  label: string;
  configPath: string;
  exists: boolean;
  configured: boolean;
  error: string | null;
  /** cordis 目标（DeepSeek Harness）：将写入的 profile 补丁片段原文 */
  preview?: string;
  /** cordis 目标：写入后需用户自行重启宿主才挂载生效 */
  requiresRestart?: boolean;
}

interface McpTargetsResponse {
  mcp?: { entry_missing?: boolean };
  targets: McpTargetStatus[];
}

interface McpMutateResponse {
  ok: boolean;
  target: McpTargetStatus;
  changed: boolean;
  backup_path: string | null;
  backup_created: boolean;
}

type MutateAction = { id: string; action: 'install' | 'uninstall' };
type Feedback = { kind: 'ok' | 'error'; text: string };
type TargetState = ReturnType<typeof targetState>;

/** 长路径中间截断：首尾各留 20 字符；仅超长时截，title 始终给完整值 */
function truncateMiddle(text: string): string {
  const keep = 20;
  if (text.length <= keep * 2 + 1) return text;
  return `${text.slice(0, keep)}…${text.slice(-keep)}`;
}

/** 状态推导：error 优先于 exists/configured（文件读不了时其余字段不可信） */
function targetState(t: McpTargetStatus): 'error' | 'missing' | 'configured' | 'unconfigured' {
  if (t.error !== null && t.error !== '') return 'error';
  if (!t.exists) return 'missing';
  if (t.configured) return 'configured';
  return 'unconfigured';
}

const BADGE_TEXT: Record<TargetState, string> = {
  error: '错误',
  missing: '未安装配置文件',
  configured: '已配置',
  unconfigured: '未配置',
};

function badgeCls(state: TargetState): string {
  if (state === 'configured') return 'rounded-full bg-accent-soft px-2 py-0.5 text-[10px] font-medium text-accent';
  if (state === 'error') return 'rounded-full bg-surface-raised px-2 py-0.5 text-[10px] font-medium text-red-600 dark:text-red-400';
  if (state === 'missing') return 'rounded-full bg-surface-raised px-2 py-0.5 text-[10px] text-ink-3';
  return 'rounded-full border border-hairline px-2 py-0.5 text-[10px] text-ink-3';
}

function successText(action: MutateAction['action'], data: McpMutateResponse): string {
  if (!data.changed) return action === 'install' ? '配置已是最新，无需改动' : '配置中本就无 agentboard 条目';
  const backup = data.backup_path === null ? '' : `，备份：${data.backup_path}`;
  return `${action === 'install' ? '已写入' : '已移除'} agentboard 配置${backup}`;
}

export function HarnessMcpCards() {
  const queryClient = useQueryClient();
  const targets = useQuery({
    queryKey: ['system-mcp-targets'],
    queryFn: () => api.get<McpTargetsResponse>('/api/system/mcp-targets'),
    staleTime: 30_000,
  });
  const [feedback, setFeedback] = useState<Record<string, Feedback>>({});

  const mutate = useMutation({
    mutationFn: ({ id, action }: MutateAction) =>
      api.post<McpMutateResponse>(`/api/system/mcp-targets/${id}/${action}`),
    onSuccess: (data, vars) => {
      queryClient.setQueryData<McpTargetsResponse>(['system-mcp-targets'], (prev) =>
        prev === undefined ? prev : { ...prev, targets: prev.targets.map((t) => (t.id === vars.id ? data.target : t)) },
      );
      setFeedback((prev) => ({ ...prev, [vars.id]: { kind: 'ok', text: successText(vars.action, data) } }));
    },
    onError: (err, vars) => {
      const message = err instanceof Error ? err.message : '未知错误';
      setFeedback((prev) => ({
        ...prev,
        [vars.id]: { kind: 'error', text: `${vars.action === 'install' ? '写入' : '移除'}失败：${message}` },
      }));
    },
  });

  const data = targets.data;
  const list = data?.targets ?? [];
  const entryMissing = data?.mcp?.entry_missing === true;

  return (
    <div data-testid="settings-harness-mcp" className="mt-3 border-t border-hairline pt-2">
      <h4 className="text-xs font-medium text-ink-2">Harness 快速配置</h4>
      <p className="text-xs text-ink-3">把本机 MCP server 一键写进以下客户端配置（只动 agentboard 条目，写入前自动备份）。</p>

      {entryMissing && (
        <p data-testid="settings-harness-entry-missing" className="mt-1 text-xs text-amber-600 dark:text-amber-400">
          MCP 入口未构建（apps/mcp/dist 缺失），一键配置会被服务端拒绝；请先构建 apps/mcp。
        </p>
      )}

      {targets.isPending && <p data-testid="settings-harness-loading" className="mt-1 text-xs text-ink-3">读取 Harness 状态…</p>}
      {targets.isError && (
        <div className="mt-1 flex items-center gap-2">
          <p data-testid="settings-harness-error" className="text-xs text-red-600 dark:text-red-400">
            读取 Harness 配置状态失败：{targets.error instanceof Error ? targets.error.message : '未知错误'}
          </p>
          <button type="button" data-testid="settings-harness-retry" className={BUTTON_SECONDARY} onClick={() => void targets.refetch()}>
            重试
          </button>
        </div>
      )}

      {list.map((t) => {
        const state = targetState(t);
        const pending = mutate.isPending && mutate.variables?.id === t.id;
        const fb = feedback[t.id];
        return (
          <div key={t.id} data-testid={`harness-mcp-card-${t.id}`} className="mt-1.5 rounded border border-hairline bg-surface-card px-2 py-1.5">
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium text-ink">{t.label}</p>
                <p className="truncate font-mono text-[11px] text-ink-3" title={t.configPath}>{truncateMiddle(t.configPath)}</p>
                {typeof t.preview === 'string' && t.preview !== '' && (
                  <pre
                    data-testid={`harness-mcp-preview-${t.id}`}
                    className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded bg-surface-2 p-1.5 font-mono text-[11px] leading-4 text-ink-2"
                  >
                    {t.preview}
                  </pre>
                )}
                {t.requiresRestart === true && (
                  <p data-testid={`harness-mcp-restart-${t.id}`} className="mt-1 text-[11px] text-ink-3">
                    写入后需自行重启 {t.label} 才挂载生效（不会自动重启）。
                  </p>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <span data-testid={`harness-mcp-status-${t.id}`} className={badgeCls(state)}>{BADGE_TEXT[state]}</span>
                <button
                  type="button"
                  data-testid={`harness-mcp-install-${t.id}`}
                  disabled={pending || entryMissing}
                  className={BUTTON_PRIMARY}
                  onClick={() => mutate.mutate({ id: t.id, action: 'install' })}
                >
                  {pending && mutate.variables?.action === 'install' ? '写入中…' : t.preview ? '写入 profile' : t.configured ? '重新写入' : '一键配置'}
                </button>
                {t.configured && (
                  <button
                    type="button"
                    data-testid={`harness-mcp-uninstall-${t.id}`}
                    disabled={pending}
                    className={BUTTON_SECONDARY}
                    onClick={() => mutate.mutate({ id: t.id, action: 'uninstall' })}
                  >
                    {pending && mutate.variables?.action === 'uninstall' ? '移除中…' : '移除'}
                  </button>
                )}
              </div>
            </div>
            {state === 'error' && (
              <p data-testid={`harness-mcp-error-${t.id}`} className="mt-1 font-mono text-[11px] text-red-600 dark:text-red-400">{t.error}</p>
            )}
            {fb !== undefined && (
              <p
                data-testid={`harness-mcp-feedback-${t.id}`}
                className={`mt-1 text-xs ${fb.kind === 'ok' ? 'text-ink-2' : 'text-red-600 dark:text-red-400'}`}
              >
                {fb.text}
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}
