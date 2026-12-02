/**
 * RUN-QUEUE（卡 08c3cc81）：run 状态机 + 常驻执行器验收。
 * 1) dispatch → run queued→running→completed，issue 出现 agent 评论
 * 2) 同 (issue,cli) 前一 run 活跃时排队不并行；不同 cli 并行
 * 3) kill 执行中 run → cancelled，租约/心跳列有值
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createTestDb, issuePayload, type TestDb } from './helpers.js';
import { FakeAdapter } from './fakeAdapter.js';
import { createApp } from '../src/index.js';

/** 换 id 的 codex 替身：用于「不同 cli 可并行」 */
function makeFakeCodex(): FakeAdapter {
  const a = new FakeAdapter();
  (a as unknown as { id: string }).id = 'codex';
  return a;
}

let t: TestDb;
let app: Express;
let wsId: string;
let spaceDir: string;
let adapter: FakeAdapter;

beforeEach(async () => {
  t = createTestDb();
  adapter = new FakeAdapter();
  const created = await createApp({ db: t.db, getAdapter: () => adapter, adapters: [adapter], refreshClisOnBoot: false });
  app = created.app;
  spaceDir = mkdtempSync(join(tmpdir(), 'agentboard-runqueue-'));
  wsId = ((await request(app).post('/api/workspaces').send({ name: 'ws', path: spaceDir })).body as { id: string }).id;
});

afterEach(() => {
  t.cleanup();
  rmSync(spaceDir, { recursive: true, force: true });
});

interface RunRow { id: string; status: string; lease_expires_at?: number | null; last_heartbeat_at?: number | null }

async function createIssue(title = '跑卡'): Promise<string> {
  const res = await request(app).post('/api/issues').send(issuePayload(wsId, { title }));
  expect(res.status).toBe(200);
  return res.body.id as string;
}

async function dispatch(issueId: string, body: Record<string, unknown> = {}) {
  return request(app).post(`/api/issues/${issueId}/dispatch`)
    .send({ cli: 'codebuddy', prompt: '修一下', ...body });
}

async function getRuns(issueId: string): Promise<RunRow[]> {
  const res = await request(app).get(`/api/issues/${issueId}/runs`);
  expect(res.status).toBe(200);
  return res.body.runs as RunRow[];
}

async function waitForRunStatus(issueId: string, runId: string, status: string, timeoutMs = 5000): Promise<RunRow> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const run = (await getRuns(issueId)).find((r) => r.id === runId);
    expect(run).toBeDefined();
    if (run!.status === status) return run!;
    if (['completed', 'failed', 'cancelled'].includes(run!.status)) {
      throw new Error(`run 已终态 ${run!.status}，未等到 ${status}`);
    }
    if (Date.now() > deadline) throw new Error(`等待 ${status} 超时（当前 ${run!.status}）`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** 每次 runTurn 挂起直到测试放行（按 callIndex 索引） */
function holdTurns(a: FakeAdapter): (callIndex: number) => void {
  const releases: Array<() => void> = [];
  a.script = async (control) => {
    await new Promise<void>((resolve) => { releases[control.callIndex] = resolve; });
    control.emit({ type: 'text', delta: `回复${control.callIndex}` });
    control.finish(0, `fake-as-${control.callIndex}`);
  };
  return (n) => releases[n]?.();
}

describe('run 状态机与常驻执行器（卡 08c3cc81）', () => {
  it('验收1：dispatch → run queued→running→completed，issue 出现 agent 评论', async () => {
    const issueId = await createIssue();
    const release = holdTurns(adapter);
    const res = await dispatch(issueId);
    expect(res.status).toBe(201);
    const runId = res.body.run.id as string;
    expect(res.body.run.status).toBe('queued');

    await waitForRunStatus(issueId, runId, 'running');
    release(0);
    const done = await waitForRunStatus(issueId, runId, 'completed');
    expect((done as unknown as { result: { text: string } }).result.text).toContain('回复0');

    const comments = await request(app).get(`/api/issues/${issueId}/comments`);
    expect(comments.status).toBe(200);
    const agentComment = (comments.body as Array<{ author: string; content: string }>)
      .find((c) => c.author === 'agent:codebuddy');
    expect(agentComment).toBeDefined();
    expect(agentComment!.content).toContain('回复0');
  });

  it('验收2：同 (issue,cli) 前一 run 活跃时排队不并行，前一完成后才执行并续接 adapter session', async () => {
    const issueId = await createIssue();
    const release = holdTurns(adapter);
    const r1 = await dispatch(issueId);
    expect(r1.status).toBe(201);
    const run1 = r1.body.run.id as string;
    await waitForRunStatus(issueId, run1, 'running');

    const r2 = await dispatch(issueId);
    expect(r2.status).toBe(201);
    const run2 = r2.body.run.id as string;
    expect(r2.body.run.status).toBe('queued');
    expect(adapter.calls.length).toBe(1); // 未并行：第二个 run 未进 runTurn

    release(0);
    await waitForRunStatus(issueId, run1, 'completed');
    release(1); // run2 在 run1 完成后才被泵起 → 其挂起点此时才可放行
    await waitForRunStatus(issueId, run2, 'completed');
    expect(adapter.calls.length).toBe(2);
    expect(adapter.calls[1]!.adapterSessionId).toBe('fake-as-0'); // 续接前一 run 的 adapter session
    // 同链串行：run2 的 started_at 晚于 run1 的 completed_at
    const runs = await getRuns(issueId);
    const first = runs.find((r) => r.id === run1)! as RunRow & { completed_at: number };
    const second = runs.find((r) => r.id === run2)! as RunRow & { started_at: number };
    expect(second.started_at).toBeGreaterThanOrEqual(first.completed_at);
  });

  it('验收3：不同 cli 可并行', async () => {
    const a = new FakeAdapter();
    const b = makeFakeCodex();
    const created = await createApp({
      db: t.db,
      getAdapter: (id) => (id === 'codex' ? b : a),
      adapters: [a, b],
      refreshClisOnBoot: false,
    });
    app = created.app;
    const releaseA = holdTurns(a); // codebuddy 挂起，codex 用默认立即完成脚本

    const i1 = await createIssue('并行甲');
    const i2 = await createIssue('并行乙');
    const r1 = await dispatch(i1); // codebuddy
    const r2 = await dispatch(i2, { cli: 'codex', prompt: '另一路' });
    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    const run1 = r1.body.run.id as string;
    const run2 = r2.body.run.id as string;

    await waitForRunStatus(i1, run1, 'running');
    // codebuddy 还挂起时 codex 已完成 → 两路并行
    await waitForRunStatus(i2, run2, 'completed');
    await waitForRunStatus(i1, run1, 'running');
    expect(a.calls.length).toBe(1);
    expect(b.calls.length).toBe(1);

    releaseA(0);
    await waitForRunStatus(i1, run1, 'completed');
  });

  it('验收4：kill 执行中 run → cancelled，租约/心跳列有值', async () => {
    const issueId = await createIssue();
    const release = holdTurns(adapter);
    const res = await dispatch(issueId);
    const runId = res.body.run.id as string;
    await waitForRunStatus(issueId, runId, 'running');

    const kill = await request(app).post(`/api/issues/${issueId}/runs/${runId}/kill`);
    expect(kill.status).toBe(200);

    const done = await waitForRunStatus(issueId, runId, 'cancelled');
    expect(done.lease_expires_at).not.toBeNull();
    expect(done.lease_expires_at).toBeGreaterThan(0);
    expect(done.last_heartbeat_at).not.toBeNull();
    expect(done.last_heartbeat_at).toBeGreaterThan(0);

    release(0); // 收尾，避免悬挂 handle
    await new Promise((r) => setTimeout(r, 50));
  });
});
