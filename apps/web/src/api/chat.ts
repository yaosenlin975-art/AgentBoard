/**
 * chat 私聊域 REST（卡 3699c9e5）：会话列表/创建、消息读取、发消息、停止（退款）。
 * 路径只在这里拼接；类型与 chatRoutes.ts 响应形状对应。
 */
import { api } from './client';

export interface ChatSessionRow {
  id: string;
  agent_cli: string;
  model: string | null;
  created_at: number;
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

export function createChatSession(workspaceId: string, agentCli: string): Promise<ChatSessionRow> {
  return api.post<ChatSessionRow>('/api/chat/sessions', { workspace_id: workspaceId, agent_cli: agentCli });
}

export async function getChatMessages(workspaceId: string, sessionId: string): Promise<ChatMessageRow[]> {
  const res = await api.get<{ messages: ChatMessageRow[] }>(`/api/chat/sessions/${sessionId}/messages?workspace_id=${encodeURIComponent(workspaceId)}`);
  return res.messages;
}

/** 发消息入队一轮 run；服务端同会话串行，忙时 409。返回 run_id 供共享 key/停止引用 */
export function postChatMessage(workspaceId: string, sessionId: string, content: string, model?: string | null): Promise<{ run_id: string }> {
  return api.post<{ run_id: string }>(`/api/chat/sessions/${sessionId}/messages`, { workspace_id: workspaceId, content, ...(model ? { model } : {}) });
}

/** 停止进行中的 run；未产出回复时 refunded=true 且 content 回填本轮输入 */
export function stopChatRun(workspaceId: string, runId: string): Promise<{ refunded: boolean; content?: string }> {
  return api.post<{ refunded: boolean; content?: string }>(`/api/chat/runs/${runId}/stop`, { workspace_id: workspaceId });
}
