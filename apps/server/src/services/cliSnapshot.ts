import type { AgentAdapter } from '@agentboard/adapters';
import type { CliInfo } from '@agentboard/shared';
import { getCachedClis, refreshClis } from './cliDetect.js';

export const CLI_SNAPSHOT_TTL_MS = 60_000;
export interface CliSnapshot {
  clis: CliInfo[];
  stale: boolean;
}
export type ReadCliSnapshot = () => Promise<CliSnapshot>;

/** 按需重探测：无请求不做功，过期并发只探测一次。
 * 启动刷新仍由 createApp 执行；失败保留 cliDetect 的完整旧快照并退避一个 TTL，
 * stale 标记透出到 HTTP 响应头，异常交给日志钩子，不把探测错误伪装成卸载。
 */
export function createCliSnapshotReader(options: {
  adapters: AgentAdapter[];
  onChange: (clis: CliInfo[]) => void;
  onError: (error: unknown) => void;
  now?: () => number;
}): ReadCliSnapshot {
  const now = options.now ?? Date.now;
  let checkedAt = now();
  let stale = false;
  let inFlight: Promise<CliSnapshot> | undefined;
  return () => {
    if (inFlight !== undefined) return inFlight;
    if (now() - checkedAt < CLI_SNAPSHOT_TTL_MS) {
      return Promise.resolve({ clis: getCachedClis(), stale });
    }
    inFlight = (async () => {
      const before = JSON.stringify(getCachedClis());
      try {
        const clis = await refreshClis(options.adapters);
        stale = false;
        if (JSON.stringify(clis) !== before) options.onChange(clis);
      } catch (error) {
        stale = true;
        options.onError(error);
      } finally {
        checkedAt = now();
        inFlight = undefined;
      }
      return { clis: getCachedClis(), stale };
    })();
    return inFlight;
  };
}
