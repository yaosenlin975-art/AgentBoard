/**
 * LEASE-EXPIRY：租约过期自动释放的**周期扫描**（骨架对齐 `startOrphanCleanup`）。
 *
 * 根因对应：改造前 `sweepExpiredLeases` 只在服务启动时跑一次、且只扫中心库 —— 服务不重启就永远不释放，
 * 「智能体死了但任务仍显示进行中」因此长期存在。这里改成常驻 ticker：
 * - 遍历范围 = `centerDb` + `listWorkspaceDbs()`（后者只含已下沉工作区库，**不含**中心库，两者都要扫）；
 * - 过期判定 = 租约到期 + 固定 15 分钟宽限期（`LEASE_EXPIRY_GRACE_MS`，不做配置项）；
 * - 释放走 `releaseRunning` 内核（回「待规划」+ `claim_fence+1` + system 评论 + 保留 git 基线 + 跳过 grace/open）；
 * - 单个库出错只记日志，不影响其余库；**只写 system 评论，不做额外通知**。
 */
import type { Db } from '../db/connection.js';
import type { WsHub } from '../ws/hub.js';
import { LEASE_EXPIRY_GRACE_MS, releaseExpiredLeasesInDb } from './releaseRunning.js';

/** 扫描周期：1 分钟（到期 + 15 分钟宽限的实际释放延迟上界 = 宽限期 + 一个周期） */
export const LEASE_SWEEP_INTERVAL_MS = 60_000;

export interface LeaseExpirySweepOptions {
  centerDb: Db;
  /** 已下沉工作区库（不含中心库）；单个打不开由调用方跳过 */
  listWorkspaceDbs: () => Db[];
  broadcast: WsHub['broadcast'];
  log: (message: string) => void;
  /** 测试注入：扫描周期（生产恒 LEASE_SWEEP_INTERVAL_MS） */
  intervalMs?: number;
  /** 测试注入：时钟（生产恒 Date.now） */
  now?: () => number;
  /** 测试注入：宽限期（生产恒 15 分钟，不做配置项） */
  graceMs?: number;
}

/** 跑一轮扫描，返回本轮释放的任务数（启动日志与用例断言用） */
export function sweepExpiredLeasesOnce(options: LeaseExpirySweepOptions): number {
  const now = options.now?.() ?? Date.now();
  const graceMs = options.graceMs ?? LEASE_EXPIRY_GRACE_MS;
  const dbs: Db[] = [options.centerDb];
  let workspaceDbs: Db[] = [];
  try {
    workspaceDbs = options.listWorkspaceDbs();
  } catch (error) {
    options.log(`租约过期扫描：列举工作区库失败（仅扫中心库）：${error instanceof Error ? error.message : String(error)}`);
  }
  dbs.push(...workspaceDbs);

  let total = 0;
  for (const db of dbs) {
    try {
      const released = releaseExpiredLeasesInDb(db, now, graceMs);
      for (const issue of released) options.broadcast({ type: 'issue.changed', issue });
      if (released.length > 0) {
        options.log(`租约过期自动释放：${released.length} 个任务退回待规划（库 ${db.name}）`);
      }
      total += released.length;
    } catch (error) {
      options.log(`租约过期扫描跳过库 ${db.name}：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return total;
}

/** 启动即扫一轮（覆盖原「启动清租」），随后按周期常驻；返回停止函数 */
export function startLeaseExpirySweep(options: LeaseExpirySweepOptions): () => void {
  const sweep = (): void => {
    try {
      sweepExpiredLeasesOnce(options);
    } catch (error) {
      options.log(`租约过期扫描异常：${error instanceof Error ? error.message : String(error)}`);
    }
  };
  sweep();
  const timer = setInterval(sweep, options.intervalMs ?? LEASE_SWEEP_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
