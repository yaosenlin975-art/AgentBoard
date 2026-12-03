/**
 * P2-12（卡 9c88b4d2）：agent presence 两维指示组件。
 * availability 点（3 色）+ workload chip 两维独立展示；
 * 行级 hover 卡 900ms 开门防路过误触，header 变体 150ms；hover 卡只读。
 */
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { CliInfo } from '@agentboard/shared';
import { api } from '../../api/client';
import { unionRuns } from '../../api/runs';
import type { AgentRunRow } from '../../api/runs';
import { listIssueRuns } from '../../api/endpoints';
import {
  AVAILABILITY_LABEL,
  HEADER_OPEN_DELAY_MS,
  OPEN_DELAY_MS,
  WORKLOAD_LABEL,
  availabilityOf,
  workloadOf,
  type Availability,
  type Workload,
} from '../../lib/agentPresence';

const AVAILABILITY_TONE: Record<Availability, string> = {
  online: 'bg-emerald-500',
  unstable: 'bg-amber-500',
  offline: 'bg-zinc-400',
};

const WORKLOAD_TONE: Record<Workload, string> = {
  working: 'bg-accent text-accent-ink',
  queued: 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300',
  idle: 'bg-surface-raised text-ink-3',
};

export function AgentPresence({
  cliId,
  issueId,
  variant = 'row',
}: {
  cliId: string;
  /** 提供时才读 ['runs', issueId] 缓存并渲染 workload chip；不提供只渲染 availability 点 */
  issueId?: string;
  /** row=看板卡面/详情行级（900ms）；header=顶栏 chip（150ms） */
  variant?: 'row' | 'header';
}): React.JSX.Element | null {
  const { data: clis } = useQuery<CliInfo[]>({
    queryKey: ['clis'],
    queryFn: () => api.get<CliInfo[]>('/api/clis'),
    staleTime: Infinity,
  });
  const { data: runs } = useQuery<AgentRunRow[]>({
    queryKey: ['runs', issueId ?? 'disabled'] as const,
    queryFn:
      issueId !== undefined
        ? () => listIssueRuns(issueId)
        : async (): Promise<AgentRunRow[]> => [],
    enabled: issueId !== undefined,
    structuralSharing: (prev, next) => unionRuns(prev as readonly AgentRunRow[] | undefined, next as readonly AgentRunRow[]),
  });

  const [open, setOpen] = useState(false);
  const timer = useRef<number | null>(null);
  const openDelay = variant === 'header' ? HEADER_OPEN_DELAY_MS : OPEN_DELAY_MS;

  useEffect(() => () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
  }, []);

  const enter = (): void => {
    timer.current = window.setTimeout(() => setOpen(true), openDelay);
  };
  const leave = (): void => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    setOpen(false);
  };

  const cli = (clis ?? []).find((item) => item.id === cliId);
  const availability = availabilityOf(cli);
  const runsForCli = issueId === undefined ? undefined : runs;
  const workload = runsForCli === undefined ? null : workloadOf(runsForCli, cliId);

  return (
    <span
      data-testid={`presence-${cliId}`}
      className="relative inline-flex items-center gap-1 align-middle"
      onMouseEnter={enter}
      onMouseLeave={leave}
    >
      <span
        data-testid={`presence-dot-${cliId}`}
        data-availability={availability}
        title={AVAILABILITY_LABEL[availability]}
        className={`inline-block h-2 w-2 rounded-full ${AVAILABILITY_TONE[availability]}`}
      />
      {workload !== null && (
        <span
          data-testid={`presence-chip-${cliId}`}
          data-workload={workload}
          className={`rounded px-1 py-0.5 text-[10px] leading-none ${WORKLOAD_TONE[workload]}`}
        >
          {WORKLOAD_LABEL[workload]}
        </span>
      )}
      {open && (
        <span
          data-testid={`presence-card-${cliId}`}
          role="tooltip"
          className="absolute left-0 top-full z-30 mt-1 w-max max-w-56 rounded border border-hairline bg-surface-card p-2 text-left text-[11px] shadow-lg"
        >
          <span className="block font-medium text-ink">{cli?.displayName ?? cliId}</span>
          <span className="block text-ink-3">CLI：{cliId}{cli?.version !== undefined && cli.version !== null ? ` · v${cli.version}` : ''}</span>
          <span className="block text-ink-3">可用性：{AVAILABILITY_LABEL[availability]}</span>
          <span className="block text-ink-3">负载：{workload === null ? '—' : WORKLOAD_LABEL[workload]}</span>
        </span>
      )}
    </span>
  );
}
