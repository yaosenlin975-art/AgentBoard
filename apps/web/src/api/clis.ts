import { useQuery } from '@tanstack/react-query';
import type { CliInfo } from '@agentboard/shared';
import { api } from './client';

/** WS 仍是即时更新来源；一分钟前台对账兜住 clis.changed 漏帧。
 * GET /clis 只读服务端快照，不在浏览器轮询中触发适配器/磁盘探测。
 * 共用原 key，保留 WS setQueryData 与并发请求去重；关闭弹窗不启动对账。
 */
export const CLIS_RECONCILE_MS = 60_000;

export function useClis(enabled = true) {
  return useQuery({
    queryKey: ['clis'],
    queryFn: () => api.get<CliInfo[]>('/api/clis'),
    enabled,
    staleTime: CLIS_RECONCILE_MS,
    refetchInterval: CLIS_RECONCILE_MS,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
}
