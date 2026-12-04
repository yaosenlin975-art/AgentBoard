import { CLAIM_LEASE_MS } from '@agentboard/shared';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { startClaimHeartbeat, stopClaimHeartbeat } from '../src/claimHeartbeats.js';

const mutate = vi.fn(async () => undefined);
const taskId = 'heartbeat-test-task';

beforeEach(() => {
  mutate.mockClear();
  vi.useFakeTimers();
});

afterEach(() => {
  stopClaimHeartbeat(taskId);
  vi.useRealTimers();
});

it('renews the claim lease every half lease window', async () => {
  startClaimHeartbeat({ mutate }, 'agent-a', taskId);
  await vi.advanceTimersByTimeAsync(CLAIM_LEASE_MS / 2);
  expect(mutate).toHaveBeenCalledTimes(1);
  expect(mutate).toHaveBeenCalledWith('POST', `/issues/${encodeURIComponent(taskId)}/heartbeat`, { agent_id: 'agent-a' }, '');
  await vi.advanceTimersByTimeAsync(CLAIM_LEASE_MS / 2);
  expect(mutate).toHaveBeenCalledTimes(2);
});

it('stops renewing after stopClaimHeartbeat', async () => {
  startClaimHeartbeat({ mutate }, 'agent-a', taskId);
  stopClaimHeartbeat(taskId);
  await vi.advanceTimersByTimeAsync(CLAIM_LEASE_MS);
  expect(mutate).not.toHaveBeenCalled();
});
