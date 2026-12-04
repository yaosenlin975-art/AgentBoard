import { CLAIM_LEASE_MS } from '@agentboard/shared';
import type { AgentBoardApiClient } from './apiClient.js';

type HeartbeatApi = Pick<AgentBoardApiClient, 'mutate'>;

const timers = new Map<string, ReturnType<typeof setInterval>>();

export function startClaimHeartbeat(api: HeartbeatApi, agentId: string, taskId: string): void {
  stopClaimHeartbeat(taskId);
  const intervalMs = Math.max(1000, Math.floor(CLAIM_LEASE_MS / 2));
  const timer = setInterval(() => {
    // Heartbeat has no idempotency key; an empty request id keeps it cheap and repeatable.
    void api.mutate('POST', `/issues/${encodeURIComponent(taskId)}/heartbeat`, { agent_id: agentId }, '')
      .catch(() => stopClaimHeartbeat(taskId));
  }, intervalMs);
  timer.unref?.();
  timers.set(taskId, timer);
}

export function stopClaimHeartbeat(taskId: string): void {
  const timer = timers.get(taskId);
  if (timer !== undefined) {
    clearInterval(timer);
    timers.delete(taskId);
  }
}
