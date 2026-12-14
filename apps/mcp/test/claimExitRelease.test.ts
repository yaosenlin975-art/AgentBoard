/**
 * LEASE-EXPIRY：MCP 退出释放自己持有的占用。
 *
 * 防误释放口径：
 * - 只释放本进程正在心跳的占用；
 * - 缺 workspace_id 的占用**不释放**（服务端 release 不带 workspace_id 会退化成用户强制释放）；
 * - 服务端拒绝（已被别人接走 / 已收尾）只记 skipped，不抛；
 * - stopClaimHeartbeat（release/complete/fail 成功后调用）后不再重复释放。
 */
import { afterEach, expect, it, vi } from 'vitest';
import {
  type HeartbeatApi,
  heldClaimTaskIds,
  installClaimReleaseOnExit,
  releaseHeldClaims,
  startClaimHeartbeat,
  stopClaimHeartbeat,
} from '../src/claimHeartbeats.js';

/** mutate 是泛型方法，桩函数按 unknown 断言即可（与运行期行为无关） */
const apiOf = (mutate: ReturnType<typeof vi.fn>): HeartbeatApi => ({ mutate }) as unknown as HeartbeatApi;

afterEach(() => {
  for (const taskId of heldClaimTaskIds()) stopClaimHeartbeat(taskId);
  vi.useRealTimers();
});

it('退出释放：带 agent_id + workspace_id，释放后不再持有', async () => {
  const mutate = vi.fn(async () => undefined);
  startClaimHeartbeat(apiOf(mutate), 'agent-a', 'task-1', 'ws-1');
  expect(heldClaimTaskIds()).toEqual(['task-1']);

  const result = await releaseHeldClaims(apiOf(mutate));

  expect(result).toEqual({ released: ['task-1'], skipped: [] });
  expect(mutate).toHaveBeenCalledWith(
    'POST',
    '/issues/task-1/release',
    { agent_id: 'agent-a', workspace_id: 'ws-1' },
    expect.any(String),
  );
  expect(heldClaimTaskIds()).toEqual([]);
});

it('缺 workspace_id：不释放（宁可交给租约过期扫描，也不做强制释放）', async () => {
  const mutate = vi.fn(async () => undefined);
  startClaimHeartbeat(apiOf(mutate), 'agent-a', 'task-2');

  const result = await releaseHeldClaims(apiOf(mutate));

  expect(result).toEqual({ released: [], skipped: ['task-2'] });
  expect(mutate).not.toHaveBeenCalled();
});

it('服务端拒绝（占用已被别人接走）：只记 skipped，不抛', async () => {
  const mutate = vi.fn(async () => { throw new Error('NOT_TASK_OWNER'); });
  startClaimHeartbeat(apiOf(mutate), 'agent-a', 'task-3', 'ws-1');

  await expect(releaseHeldClaims(apiOf(mutate))).resolves.toEqual({ released: [], skipped: ['task-3'] });
});

it('stopClaimHeartbeat 后不再释放（收尾路径已释放过）', async () => {
  const mutate = vi.fn(async () => undefined);
  startClaimHeartbeat(apiOf(mutate), 'agent-a', 'task-4', 'ws-1');
  stopClaimHeartbeat('task-4');

  const result = await releaseHeldClaims(apiOf(mutate));

  expect(result).toEqual({ released: [], skipped: [] });
  expect(mutate).not.toHaveBeenCalled();
});

it('installClaimReleaseOnExit：SIGINT 触发释放并退出；卸载后不再响应', async () => {
  const mutate = vi.fn(async () => undefined);
  const exit = vi.fn();
  const log = vi.fn();
  startClaimHeartbeat(apiOf(mutate), 'agent-a', 'task-5', 'ws-1');
  const uninstall = installClaimReleaseOnExit(apiOf(mutate), { signals: ['SIGINT'], exit, log, stdin: null });

  process.emit('SIGINT');
  await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
  expect(mutate).toHaveBeenCalledWith('POST', '/issues/task-5/release', { agent_id: 'agent-a', workspace_id: 'ws-1' }, expect.any(String));
  expect(log).toHaveBeenCalledWith(expect.stringContaining('task-5'));

  uninstall();
  const before = mutate.mock.calls.length;
  process.emit('SIGINT');
  await new Promise((resolve) => setImmediate(resolve));
  expect(mutate.mock.calls.length).toBe(before);
});

it('installClaimReleaseOnExit：stdin 结束触发释放（客户端关管道）', async () => {
  const mutate = vi.fn(async () => undefined);
  const stdin = new (await import('node:stream')).PassThrough();
  startClaimHeartbeat(apiOf(mutate), 'agent-a', 'task-6', 'ws-1');
  const uninstall = installClaimReleaseOnExit(apiOf(mutate), { signals: [], stdin: stdin as never, log: () => {} });

  // PassThrough 只有在 flowing 模式下才会发 'end'
  stdin.resume();
  stdin.end();
  await vi.waitFor(() => expect(mutate).toHaveBeenCalledWith(
    'POST',
    '/issues/task-6/release',
    { agent_id: 'agent-a', workspace_id: 'ws-1' },
    expect.any(String),
  ));
  uninstall();
});
