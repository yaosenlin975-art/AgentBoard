/**
 * 注册/解析样板收敛（A 方案）：workspace 绑定 + task 前缀解析 + agent 校验一次取齐。
 *
 * `agentId` 是 getter：读取工具（get_task / list_tasks 等）不要求 AGENTBOARD_AGENT_ID，
 * 只有写工具在解构 `agentId` 时才触发 `AGENT_ID_REQUIRED`，与收敛前的校验时机一致。
 */
import type { McpConfig, WorkspaceFamily } from '../config.js';
import { requireAgentId, resolveWorkspaceId } from '../config.js';
import type { AgentBoardApiClient } from '../apiClient.js';
import { resolveTaskId } from './taskRef.js';

export interface WorkspaceContext {
  workspaceId: string;
  readonly agentId: string;
}

export interface TaskContext extends WorkspaceContext {
  taskId: string;
}

export function resolveWorkspaceContext(
  config: McpConfig,
  workspaceId: string | undefined,
  family: WorkspaceFamily = 'task',
): WorkspaceContext {
  return {
    workspaceId: resolveWorkspaceId(config, workspaceId, family),
    get agentId() {
      return requireAgentId(config);
    },
  };
}

export async function resolveTaskContext(
  config: McpConfig,
  api: AgentBoardApiClient,
  workspaceId: string | undefined,
  taskIdRef: string,
  family: WorkspaceFamily = 'task',
): Promise<TaskContext> {
  const context = resolveWorkspaceContext(config, workspaceId, family);
  const taskId = await resolveTaskId(api, context.workspaceId, taskIdRef);
  return {
    workspaceId: context.workspaceId,
    taskId,
    get agentId() {
      return requireAgentId(config);
    },
  };
}
