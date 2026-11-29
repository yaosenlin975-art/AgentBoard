import type { Db } from '../db/connection.js';
import type { WsHub } from '../ws/hub.js';
import { releaseOrphanRunning } from './releaseRunning.js';

const SCAN_INTERVAL_MS = 5 * 60_000;

interface OrphanCleanupOptions {
  workspaceIds: readonly string[];
  getWritableDb: (workspaceId: string) => Db;
  broadcast: WsHub['broadcast'];
  log: (message: string) => void;
}

export function startOrphanCleanup({ workspaceIds, getWritableDb, broadcast, log }: OrphanCleanupOptions): () => void {
  const sweep = (): void => {
    const now = Date.now();
    for (const id of workspaceIds) {
      try {
        const released = releaseOrphanRunning(getWritableDb(id), id, now);
        for (const issue of released) broadcast({ type: 'issue.changed', issue });
      } catch (error) {
        log(`无主任务定时清理跳过工作区 ${id}：${error instanceof Error ? error.message : String(error)}`);
      }
    }
  };
  sweep();
  const timer = setInterval(sweep, SCAN_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
