import { useMutation, useQueryClient } from '@tanstack/react-query';
import { patchChatSession } from '../../api/chat';

/** 会话 meta 变更后的缓存失效：跨工作区列表与单工作区缓存共用 */
export function usePatchSession(workspaceId: string, sessionId: string) {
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
