/**
 * chat 会话域 REST（卡 3699c9e5；卡 77d1a6b5 改名「会话」）：会话列表/创建、消息读取、发消息、停止（退款）。
 * 路径只在这里拼接；类型与 chatRoutes.ts 响应形状对应。
 */
import { api } from './client';

export interface ChatSessionRow {
  id: string;
  workspace_id: string;
  agent_cli: string;
  model: string | null;
  created_at: number;
  /** 卡 30827ee1/f57aac5a：列表 meta；旧响应/测试夹具可能缺省 → sessionMeta.normalizeSession 兜底 */
  title?: string | null;
  archived?: boolean;
  pinned?: boolean;
}

export interface ChatMessageRow {
  id: string;
  role: 'user' | 'assistant' | 'error';
  content: string;
  ts: number;
  run_id: string | null;
}

export async function listChatSessions(workspaceId: string): Promise<ChatSessionRow[]> {
  const res = await api.get<{ sessions: ChatSessionRow[] }>(`/api/chat/sessions?workspace_id=${encodeURIComponent(workspaceId)}`);
  return res.sessions;
}
/** 卡 77d1a6b5：左栏会话抽屉跨工作区清单（GET /api/chat/sessions/all），按 created_at 倒序 */
export async function listAllChatSessions(): Promise<ChatSessionRow[]> {
  const res = await api.get<{ sessions: ChatSessionRow[] }>('/api/chat/sessions/all');
  return res.sessions;
}

/** 卡 77d1a6b5：新建会话可带模型（服务端 upsertSchema 可选 model；模型清单来自 CLI 能力接口 /api/clis/:id/models） */
export function createChatSession(workspaceId: string, agentCli: string, model?: string | null): Promise<ChatSessionRow> {
  return api.post<ChatSessionRow>('/api/chat/sessions', { workspace_id: workspaceId, agent_cli: agentCli, ...(model ? { model } : {}) });
}

export async function getChatMessages(workspaceId: string, sessionId: string): Promise<ChatMessageRow[]> {
  const res = await api.get<{ messages: ChatMessageRow[] }>(`/api/chat/sessions/${sessionId}/messages?workspace_id=${encodeURIComponent(workspaceId)}`);
  return res.messages;
}

/** 发消息入队一轮 run；服务端同会话串行，忙时 409。返回 run_id 供共享 key/停止引用 */
export function postChatMessage(
  workspaceId: string,
  sessionId: string,
  content: string,
  options?: { model?: string | null; attachmentIds?: readonly string[] },
): Promise<{ run_id: string }> {
  return api.post<{ run_id: string }>(`/api/chat/sessions/${sessionId}/messages`, {
    workspace_id: workspaceId,
    content,
    ...(options?.model ? { model: options.model } : {}),
    ...(options?.attachmentIds !== undefined && options.attachmentIds.length > 0
      ? { attachment_ids: [...options.attachmentIds] }
      : {}),
  });
}

/** 停止进行中的 run；未产出回复时 refunded=true 且 content 回填本轮输入 */
export function stopChatRun(workspaceId: string, runId: string): Promise<{ refunded: boolean; content?: string }> {
  return api.post<{ refunded: boolean; content?: string }>(`/api/chat/runs/${runId}/stop`, { workspace_id: workspaceId });
}

/** 卡 30827ee1/f57aac5a：会话 meta 局部更新（重命名/归档/置顶/换模型）；PATCH /api/chat/sessions/:id */
export function patchChatSession(workspaceId: string, sessionId: string, patch: { title?: string; archived?: boolean; pinned?: boolean; model?: string }): Promise<ChatSessionRow> {
  return api.patch<ChatSessionRow>(`/api/chat/sessions/${sessionId}`, { workspace_id: workspaceId, ...patch });
}
