/**
 * LEASE-EXPIRY：占用续租（心跳）+ 退出释放。
 *
 * 根因对应：改造前 `kb` CLI 完全不发心跳，占用只靠领取时写下的 15 分钟租约；
 * 服务端周期扫描上线后，没有心跳的占用会在「租约到期 + 15 分钟宽限期」后被自动释放。
 *
 * 口径（以**不误释放**为第一优先）：
 * - 单次：`kb heartbeat <issue-id>` / `kb heartbeat --all`（本机 `.agentboard/claims` 下当前身份的全部占用）；
 * - 常驻：`--watch` 按间隔循环续租，收到 SIGINT/SIGTERM 才退出；
 * - 退出释放：`--watch` 退出时**只释放本进程成功续租过的占用**，且一律带 fence
 *   （服务端校验「当前占用者 + 当前代次」，租约已被别人抢走时直接 409，不会误释放他人占用）；
 *   `--no-release-on-exit` 关闭该行为。
 * - 释放必须带 workspace_id（否则服务端退化成「用户强制释放」，会绕过占用者校验）——
 *   这里先 GET 卡面拿 workspace_id，拿不到就跳过并告警，**不做强制释放**。
 */
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { CLAIM_LEASE_MS } from '@agentboard/shared';
import type { Issue } from '@agentboard/shared';
import { writeAgentRecord } from '../agentOutput.js';
import { request } from '../api.js';
import { clearClaimedFence, listStoredClaims, loadClaimedFence } from '../claimStore.js';
import type { Ctx } from '../io.js';
import { normalizeIssueRef } from '../issueRef.js';

export interface HeartbeatArgs {
  /** 对本机当前身份的全部占用续租（忽略位置参数） */
  all?: boolean;
  /** 常驻循环续租，直到 SIGINT/SIGTERM */
  watch?: boolean;
  /** 循环间隔（秒）；缺省 = 租约窗的一半 */
  intervalSeconds?: number;
  /** `--watch` 退出时释放本进程续租过的占用（缺省 true；commander 的 --no-release-on-exit 置 false） */
  releaseOnExit?: boolean;
  /** 显式 fence（优先于本地 claim 文件） */
  fence?: number;
  /** `--watch` 的优雅停止文件：文件出现即按「退出释放」收尾（Windows 无法向别的进程投递 SIGTERM） */
  stopFile?: string;
}

interface HeartbeatReply {
  claimed_by: string;
  claim_fence: number;
  claim_lease_until: number;
  last_heartbeat_at: number;
  stop_requested?: boolean;
}

interface Target {
  issueId: string;
  fence: number | undefined;
}

interface BeatResult {
  issueId: string;
  reply: HeartbeatReply;
}

export const HEARTBEAT_DEFAULT_INTERVAL_MS = Math.max(1000, Math.floor(CLAIM_LEASE_MS / 2));

/**
 * LEASE-EXPIRY：任意带卡 id 的 kb 命令顺带续租（设计页判定口径「任何 kb 命令都续上」）。
 * 仅本机存在当前身份的占用记录时发一次心跳；短 id 按前缀匹配。失败一律静默，
 * 不改变原命令的结果与输出——续租是宽限期内的救回手段，不是命令的成功条件。
 */
export async function autoRenewOnCommand(ctx: Ctx, id: string | undefined): Promise<void> {
  if (typeof id !== 'string' || id === '') return;
  const stored = listStoredClaims(ctx.agentId);
  const record = stored.find((item) => item.issue_id === id)
    ?? (id.length >= 8 ? stored.find((item) => item.issue_id.startsWith(id)) : undefined);
  if (record === undefined) return;
  try {
    await request(ctx.base, 'POST', `/api/issues/${encodeURIComponent(record.issue_id)}/heartbeat`, {
      agent_id: ctx.agentId,
      fence: record.fence,
    });
  } catch {
    // 静默：占用可能已被他人接走（STALE_FENCE）或服务暂不可达，原命令照常执行
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function resolveTargets(ctx: Ctx, id: string | undefined, args: HeartbeatArgs): Promise<Target[]> {
  if (args.all === true) {
    const stored = listStoredClaims(ctx.agentId);
    if (stored.length === 0) {
      throw new Error('本机没有当前身份的占用记录（.agentboard/claims 为空或身份不符）；先 kb claim 或显式给任务 id');
    }
    return stored.map((record) => ({ issueId: record.issue_id, fence: record.fence }));
  }
  if (id === undefined) throw new Error('缺少任务 id：kb heartbeat <issue-id> 或 kb heartbeat --all');
  const target = await normalizeIssueRef(ctx, id);
  const fence = args.fence ?? await loadClaimedFence(ctx.base, target.id, ctx.agentId);
  return [{ issueId: target.id, fence }];
}

/** 续租一轮；成功者记入 held（退出释放只动这些），失败者告警并剔除 */
async function beatOnce(ctx: Ctx, targets: Target[], held: Map<string, number | undefined>, strict: boolean): Promise<BeatResult[]> {
  const results: BeatResult[] = [];
  for (const target of targets) {
    try {
      const reply = await request<HeartbeatReply>(
        ctx.base,
        'POST',
        `/api/issues/${encodeURIComponent(target.issueId)}/heartbeat`,
        { agent_id: ctx.agentId, ...(target.fence === undefined ? {} : { fence: target.fence }) },
      );
      held.set(target.issueId, reply.claim_fence);
      results.push({ issueId: target.issueId, reply });
      if (reply.stop_requested === true) {
        ctx.io.writeErr(`任务 ${target.issueId} 已被请求停止（stop_requested=true）；请按卡面要求停手并收尾\n`);
      }
    } catch (error) {
      // 单条失败（未被占用 / 非当前占用者 / STALE_FENCE / 服务不可达）：不误释放，只剔除并告警
      held.delete(target.issueId);
      if (strict && targets.length === 1) throw error;
      ctx.io.writeErr(`心跳失败（${target.issueId}）：${errorText(error)}\n`);
    }
  }
  return results;
}

/** 退出释放：只放本进程续租过的占用，带 fence + workspace_id；任何失败只告警不抛 */
async function releaseHeld(ctx: Ctx, held: Map<string, number | undefined>): Promise<void> {
  for (const [issueId, fence] of held) {
    try {
      const issue = await request<Issue>(ctx.base, 'GET', `/api/issues/${encodeURIComponent(issueId)}`);
      if (issue.claimed_by !== ctx.agentId) {
        ctx.io.writeErr(`跳过退出释放（${issueId}）：当前占用者已不是 ${ctx.agentId}\n`);
        continue;
      }
      await request<Issue>(
        ctx.base,
        'POST',
        `/api/issues/${encodeURIComponent(issueId)}/release`,
        { agent_id: ctx.agentId, workspace_id: issue.workspace_id, ...(fence === undefined ? {} : { fence }) },
        randomUUID(),
      );
      await clearClaimedFence(ctx.base, issueId);
      ctx.io.writeErr(`退出释放占用：${issueId}\n`);
    } catch (error) {
      ctx.io.writeErr(`退出释放失败（${issueId}）：${errorText(error)}；占用将由服务端租约过期扫描兜底\n`);
    }
  }
  held.clear();
}

/** 循环续租直到收到 SIGINT/SIGTERM（Windows 下 Ctrl+C 走 SIGINT）或停止文件出现 */
function watchUntilSignal(intervalMs: number, tick: () => Promise<void>, stopFile?: string): Promise<void> {
  return new Promise<void>((resolve) => {
    let running = false;
    let stopWatcher: ReturnType<typeof setInterval> | undefined;
    const timer = setInterval(() => {
      if (running) return;
      running = true;
      void tick().catch(() => { /* 单轮失败已在 tick 内告警 */ }).finally(() => { running = false; });
    }, intervalMs);
    const stop = (): void => {
      clearInterval(timer);
      if (stopWatcher !== undefined) clearInterval(stopWatcher);
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      resolve();
    };
    if (stopFile !== undefined) {
      stopWatcher = setInterval(() => {
        if (existsSync(stopFile)) stop();
      }, 1000);
      stopWatcher.unref?.();
    }
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  });
}

export async function heartbeat(ctx: Ctx, id: string | undefined, args: HeartbeatArgs = {}): Promise<void> {
  const targets = await resolveTargets(ctx, id, args);
  const held = new Map<string, number | undefined>();
  const strict = args.watch !== true;

  if (args.watch === true) {
    const intervalMs = args.intervalSeconds === undefined
      ? HEARTBEAT_DEFAULT_INTERVAL_MS
      : Math.max(1, Math.floor(args.intervalSeconds * 1000));
    ctx.io.writeErr(`心跳常驻：${targets.length} 个占用，每 ${Math.round(intervalMs / 1000)}s 续租一次；Ctrl+C 退出${args.releaseOnExit === false ? '' : '并释放本进程续租过的占用'}\n`);
    // 先注册信号/停止文件监听再发首轮心跳：否则「首轮心跳期间到达的 SIGINT」会丢，进程挂着不退
    const watching = watchUntilSignal(
      intervalMs,
      () => beatOnce(ctx, targets, held, false).then(() => undefined),
      args.stopFile,
    );
    await beatOnce(ctx, targets, held, false);
    await watching;
    if (args.releaseOnExit !== false) await releaseHeld(ctx, held);
    return;
  }

  const results = await beatOnce(ctx, targets, held, strict);
  if (ctx.json) {
    ctx.io.write(`${JSON.stringify(results, null, 2)}\n`);
    return;
  }
  if (ctx.outputMode === 'agent-v1') {
    for (const { issueId, reply } of results) {
      writeAgentRecord(ctx, [
        `OK heartbeat id=${issueId}`,
        `fence=${reply.claim_fence}`,
        `lease_until=${reply.claim_lease_until}`,
        `stop_requested=${reply.stop_requested === true}`,
      ]);
    }
    return;
  }
  for (const { issueId, reply } of results) {
    ctx.io.write(`心跳成功：${issueId} 租约至 ${new Date(reply.claim_lease_until).toISOString()}（fence=${reply.claim_fence}）\n`);
  }
}
