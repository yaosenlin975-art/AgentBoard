/**
 * P2-12（卡 9c88b4d2）：agent presence 两维指示。
 * availability 只看 CLI 探测健康（复用 /api/clis 的 installed+version），
 * workload 只看 taskQueue run 状态；两维独立计算，互不污染。
 * 纯函数，无 React 依赖。
 */
import type { CliInfo } from '@agentboard/shared';
import type { AgentRunRow } from '../api/runs';

export type Availability = 'online' | 'unstable' | 'offline';
export type Workload = 'working' | 'queued' | 'idle';

/** 行级 hover 卡开门延迟（蓝图 OPEN_DELAY_MS=900，防路过误触） */
export const OPEN_DELAY_MS = 900;
/** header chip hover 卡开门延迟 */
export const HEADER_OPEN_DELAY_MS = 150;

export const AVAILABILITY_LABEL: Record<Availability, string> = {
  online: '在线',
  unstable: '不稳定',
  offline: '离线',
};

export const WORKLOAD_LABEL: Record<Workload, string> = {
  working: '执行中',
  queued: '排队中',
  idle: '空闲',
};

/**
 * CLI 探测健康 → 三色：
 * 探测列表缺该 agent（undefined）或 installed=false → offline；
 * installed 但 version 探测失败（null）→ unstable；两者齐全 → online。
 */
export function availabilityOf(cli: Pick<CliInfo, 'installed' | 'version'> | undefined): Availability {
  if (cli === undefined || !cli.installed) return 'offline';
  return cli.version === null ? 'unstable' : 'online';
}

/** run 状态 → workload：本 agent 有 running → working；有 queued/dispatched → queued；否则 idle */
export function workloadOf(runs: readonly AgentRunRow[] | undefined, cliId: string): Workload {
  const mine = (runs ?? []).filter((run) => run.cli === cliId);
  if (mine.some((run) => run.status === 'running')) return 'working';
  if (mine.some((run) => run.status === 'queued' || run.status === 'dispatched')) return 'queued';
  return 'idle';
}
