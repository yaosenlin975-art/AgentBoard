/**
 * 卡 9c88b4d2 组件测试：agent presence 两维指示。
 * availability（CLI 探测健康 3 色点）与 workload（run 状态 chip）两维独立；
 * 行级 hover 卡 900ms 开门防路过误触（900ms 内移开不弹卡）、header 变体 150ms。
 */
import { describe, expect, it, vi, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import type { CliInfo } from '@agentboard/shared';
import type { AgentRunRow } from '../api/runs';
import { AgentPresence } from '../components/ui/AgentPresence';
import {
  OPEN_DELAY_MS,
  HEADER_OPEN_DELAY_MS,
  availabilityOf,
  workloadOf,
} from '../lib/agentPresence';
import { server } from './server';

function makeRun(overrides: Partial<AgentRunRow> = {}): AgentRunRow {
  return {
    id: 'run-1',
    issue_id: 'iss-1',
    session_id: 'sess-1',
    cli: 'webdev',
    model: null,
    prompt: '',
    cwd: null,
    status: 'queued',
    attempt: 1,
    max_attempts: 1,
    failure_reason: null,
    error: null,
    result: null,
    lease_expires_at: null,
    last_heartbeat_at: null,
    trigger_comment_id: null,
    coalesced_comment_ids: null,
    supplement_capability: null,
    created_at: 1000,
    dispatched_at: null,
    started_at: null,
    completed_at: null,
    ...overrides,
  };
}

function cliInfo(overrides: Partial<CliInfo> = {}): CliInfo {
  return { id: 'webdev', displayName: 'WebDev', installed: true, version: '1.2.3', supportsModelSelection: true, ...overrides };
}

function renderPresence(
  props: Parameters<typeof AgentPresence>[0],
  opts: { clis?: CliInfo[]; runs?: AgentRunRow[] } = {},
): void {
  server.use(http.get('/api/clis', () => HttpResponse.json(opts.clis ?? [])));
  server.use(http.get('/api/issues/:id/runs', () => HttpResponse.json({ runs: opts.runs ?? [] })));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <AgentPresence {...props} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('P2-12 agentPresence 纯函数', () => {
  it('availabilityOf：installed+version→online；installed 无 version→unstable；未装/缺失→offline', () => {
    expect(availabilityOf(cliInfo())).toBe('online');
    expect(availabilityOf(cliInfo({ version: null }))).toBe('unstable');
    expect(availabilityOf(cliInfo({ installed: false, version: null }))).toBe('offline');
    expect(availabilityOf(undefined)).toBe('offline');
  });

  it('workloadOf：running→working；queued/dispatched→queued；其余→idle；只看本 agent 的 run', () => {
    expect(workloadOf([makeRun({ status: 'running' })], 'webdev')).toBe('working');
    expect(workloadOf([makeRun({ status: 'queued' })], 'webdev')).toBe('queued');
    expect(workloadOf([makeRun({ status: 'dispatched' })], 'webdev')).toBe('queued');
    expect(workloadOf([makeRun({ status: 'completed' })], 'webdev')).toBe('idle');
    expect(workloadOf(undefined, 'webdev')).toBe('idle');
    // 其他 agent 的 run 不计入
    expect(workloadOf([makeRun({ cli: 'other', status: 'running' })], 'webdev')).toBe('idle');
  });
});

describe('P2-12 agent presence 两维独立', () => {
  it('CLI 离线但 run 排队中 → 灰点（offline）+ queued chip，两维互不影响', async () => {
    renderPresence(
      { cliId: 'webdev', issueId: 'iss-1' },
      { clis: [cliInfo({ installed: false, version: null })], runs: [makeRun({ status: 'queued' })] },
    );
    const dot = await screen.findByTestId('presence-dot-webdev');
    expect(dot).toHaveAttribute('data-availability', 'offline');
    const chip = await screen.findByTestId('presence-chip-webdev');
    expect(chip).toHaveAttribute('data-workload', 'queued');
    expect(chip).toHaveTextContent('排队中');
  });

  it('在线且无 run 数据（未传 issueId）→ 只渲染点不渲染 chip', async () => {
    renderPresence({ cliId: 'webdev' }, { clis: [cliInfo()] });
    const dot = screen.getByTestId('presence-dot-webdev');
    await waitFor(() => expect(dot).toHaveAttribute('data-availability', 'online'));
    expect(screen.queryByTestId('presence-chip-webdev')).toBeNull();
  });
});

describe('P2-12 hover 卡开门延迟', () => {
  it('行级 900ms 内移开不弹卡；满 900ms 才弹', () => {
    vi.useFakeTimers();
    renderPresence({ cliId: 'webdev' }, { clis: [cliInfo()] });
    const root = screen.getByTestId('presence-webdev');
    fireEvent.mouseEnter(root);
    act(() => { vi.advanceTimersByTime(OPEN_DELAY_MS - 1); });
    fireEvent.mouseLeave(root);
    expect(screen.queryByTestId('presence-card-webdev')).toBeNull();
    act(() => { vi.advanceTimersByTime(OPEN_DELAY_MS); });
    expect(screen.queryByTestId('presence-card-webdev')).toBeNull();
  });

  it('行级停留满 900ms 弹只读卡', async () => {
    vi.useFakeTimers();
    renderPresence({ cliId: 'webdev' }, { clis: [cliInfo()] });
    // 先等 clis 查询落缓存，再进入 900ms 计时（fake timers 不推动 fetch）
    await act(async () => { await Promise.resolve(); });
    fireEvent.mouseEnter(screen.getByTestId('presence-webdev'));
    act(() => { vi.advanceTimersByTime(OPEN_DELAY_MS); });
    const card = screen.getByTestId('presence-card-webdev');
    expect(card).toHaveTextContent('WebDev');
    expect(card).toHaveTextContent('在线');
  });

  it('header 变体 150ms 开门', () => {
    vi.useFakeTimers();
    renderPresence({ cliId: 'webdev', variant: 'header' }, { clis: [cliInfo()] });
    fireEvent.mouseEnter(screen.getByTestId('presence-webdev'));
    act(() => { vi.advanceTimersByTime(HEADER_OPEN_DELAY_MS); });
    expect(screen.getByTestId('presence-card-webdev')).toBeInTheDocument();
  });
});
