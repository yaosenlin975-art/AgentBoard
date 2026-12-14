import { CLAIM_LEASE_MS } from '@agentboard/shared';
import { randomUUID } from 'node:crypto';
import type { AgentBoardApiClient } from './apiClient.js';

/** 心跳/释放只需 mutate（测试可注入桩） */
export type HeartbeatApi = Pick<AgentBoardApiClient, 'mutate'>;

const timers = new Map<string, ReturnType<typeof setInterval>>();
/** 本进程当前持有（正在心跳）的占用：taskId → { agentId, workspaceId } */
const held = new Map<string, { agentId: string; workspaceId: string | null }>();

/**
 * 领取成功后开始续租。
 * `workspaceId` 是退出释放的硬前提：服务端 release 不带 workspace_id 会退化成「用户强制释放」（绕过占用者校验），
 * 所以拿不到工作区 id 的占用**宁可不释放**，交给服务端租约过期扫描兜底。
 */
export function startClaimHeartbeat(api: HeartbeatApi, agentId: string, taskId: string, workspaceId?: string): void {
  stopClaimHeartbeat(taskId);
  held.set(taskId, { agentId, workspaceId: workspaceId ?? null });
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
  held.delete(taskId);
}

/** 本进程仍在续租的占用（测试与退出释放用） */
export function heldClaimTaskIds(): string[] {
  return [...held.keys()];
}

export interface ReleaseHeldResult {
  released: string[];
  /** 缺 workspace_id 或服务端拒绝（已被别人接走等）：一律不动，不做强制释放 */
  skipped: string[];
}

/**
 * LEASE-EXPIRY：释放本进程持有的全部占用（先停心跳，避免与 release 竞态）。
 * 只做「占用者释放」语义：带 agent_id + workspace_id + 幂等键；任何失败只记入 skipped，不抛。
 */
export async function releaseHeldClaims(api: HeartbeatApi): Promise<ReleaseHeldResult> {
  const entries = [...held.entries()];
  const result: ReleaseHeldResult = { released: [], skipped: [] };
  for (const [taskId] of entries) stopClaimHeartbeat(taskId);
  for (const [taskId, claim] of entries) {
    if (claim.workspaceId === null) {
      result.skipped.push(taskId);
      continue;
    }
    try {
      await api.mutate('POST', `/issues/${encodeURIComponent(taskId)}/release`, {
        agent_id: claim.agentId,
        workspace_id: claim.workspaceId,
      }, randomUUID());
      result.released.push(taskId);
    } catch {
      result.skipped.push(taskId);
    }
  }
  return result;
}

export interface ExitReleaseOptions {
  /** 要拦截的信号（缺省 SIGINT / SIGTERM） */
  signals?: readonly NodeJS.Signals[];
  /** 释放完成后退出（缺省 process.exit；测试注入） */
  exit?: (code: number) => void;
  /** 释放结果日志（缺省写 stderr） */
  log?: (message: string) => void;
  /** 监听 stdin 结束（stdin 关闭即 MCP 会话结束）；缺省监听 process.stdin */
  stdin?: NodeJS.ReadStream | null;
}

/**
 * LEASE-EXPIRY：MCP 进程退出时释放自己持有的占用。
 * - SIGINT/SIGTERM：停心跳 → 释放 → 退出（0）；
 * - stdin 结束（客户端关管道）：停心跳 → 释放（请求本身让事件循环存活到完成）；
 * - 强杀（SIGKILL / 任务管理器）捕获不到 —— 由服务端「租约到期 + 15 分钟宽限期」周期扫描兜底。
 * 返回卸载函数（测试用）。
 */
export function installClaimReleaseOnExit(api: HeartbeatApi, options: ExitReleaseOptions = {}): () => void {
  const signals = options.signals ?? ['SIGINT', 'SIGTERM'];
  const exit = options.exit ?? ((code: number) => { process.exit(code); });
  const log = options.log ?? ((message: string) => { process.stderr.write(`${message}\n`); });
  const stdin = options.stdin === undefined ? process.stdin : options.stdin;
  let done = false;

  const run = async (): Promise<void> => {
    if (done) return;
    done = true;
    const { released, skipped } = await releaseHeldClaims(api);
    if (released.length > 0) log(`agentboard-mcp 退出释放占用：${released.join(', ')}`);
    if (skipped.length > 0) log(`agentboard-mcp 退出未释放（缺工作区 id 或已被他人接走，交给租约过期扫描兜底）：${skipped.join(', ')}`);
  };

  const onSignal = (): void => {
    void run().finally(() => exit(0));
  };
  const onStdinEnd = (): void => {
    void run();
  };

  for (const signal of signals) process.on(signal, onSignal);
  stdin?.on('end', onStdinEnd);
  stdin?.on('close', onStdinEnd);

  return () => {
    for (const signal of signals) process.off(signal, onSignal);
    stdin?.off('end', onStdinEnd);
    stdin?.off('close', onStdinEnd);
  };
}
