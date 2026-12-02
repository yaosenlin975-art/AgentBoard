/**
 * P0-3（卡 1b679afe）：失败分类与自动重试白名单。
 * 1) 瞬态退出码（137=SIGKILL）→ 同 run attempt+1 自动重试并续接会话
 * 2) PROVIDER_NETWORK 文案 → 重试；AUTH_FAILED 文案 → 终局不重试且 failure_reason 落码
 * 3) attempt 达 max_attempts 上限停止（默认 2）
 * 4) 终局失败且无活跃 run：无主「进行中」卡回滚 待规划；有主卡不动
 * 5) 手动重跑：终局失败后再次 dispatch 续接原会话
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
  spaceDir = mkdtempSync(join(tmpdir(), 'agentboard-retrywl-'));
  wsId = ((await request(app).post('/api/workspaces').send({ name: 'ws', path: spaceDir })).body as { id: string }).id;
});

afterEach(() => {
  t.cleanup();
  rmSync(spaceDir, { recursive: true, force: true });
});

interface RunRow { id: string; status: string; attempt: number; failure_reason: string | null; session_id: string | null }

async function createIssue(title = '重试白名单卡'): Promise<string> {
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
    if (Date.now() > deadline) throw new Error(`等待 ${status} 超时（当前 ${run!.status}）`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

async function getIssue(issueId: string): Promise<{ id: string; status: string; claimed_by: string | null }> {
  const res = await request(app).get(`/api/issues/${issueId}`);
  expect(res.status).toBe(200);
  return res.body as { id: string; status: string; claimed_by: string | null };
}

/** 瞬态第 1 次、成功第 2 次的脚本 */
function transientThenSuccess(transient: { exitCode: number; stderrTail?: string[] }): void {
  adapter.script = async (control) => {
    if (control.callIndex === 0) control.finish(transient.exitCode, 'fake-as-0', transient.stderrTail);
    control.emit({ type: 'text', delta: `回复${control.callIndex}` });
    control.finish(0, 'fake-as-0');
  };
}

describe('P0-3 失败分类与自动重试白名单（卡 1b679afe）', () => {
  it('瞬态退出码 137 → 同 run attempt+1 自动重试并续接会话，最终 completed', async () => {
    const issueId = await createIssue();
    transientThenSuccess({ exitCode: 137 });
    const res = await dispatch(issueId);
    const runId = res.body.run.id as string;

    const done = await waitForRunStatus(issueId, runId, 'completed');
    expect(done.attempt).toBe(2); // 同一 run 行 attempt 递增后重试
    expect(adapter.calls.length).toBe(2); // 第二次 run 真实发生
    expect(adapter.calls[1]!.adapterSessionId).toBe('fake-as-0'); // 瞬态重试保留会话
  });

  it('PROVIDER_NETWORK 文案（fetch failed/connection reset）→ 自动重试后完成', async () => {
    const issueId = await createIssue();
    transientThenSuccess({ exitCode: 1, stderrTail: ['Error: fetch failed: connection reset'] });
    const res = await dispatch(issueId);
    const runId = res.body.run.id as string;

    const done = await waitForRunStatus(issueId, runId, 'completed');
    expect(done.attempt).toBe(2);
    expect(adapter.calls.length).toBe(2);
  });

  it('AUTH_FAILED 文案 → 终局失败不重试，failure_reason 落 AUTH_FAILED', async () => {
    const issueId = await createIssue();
    adapter.script = (control) => {
      control.finish(1, 'fake-as-0', ['Error: unauthorized: invalid api key']);
    };
    const res = await dispatch(issueId);
    const runId = res.body.run.id as string;

    const done = await waitForRunStatus(issueId, runId, 'failed');
    expect(done.attempt).toBe(1); // 终局错误不重试
    expect(adapter.calls.length).toBe(1);
    expect(done.failure_reason).toBe('AUTH_FAILED');
  });

  it('attempt 达 max_attempts 上限停止：连续 137 → 最终 failed，attempt=2，failure_reason=PROCESS_CRASH', async () => {
    const issueId = await createIssue();
    adapter.script = (control) => {
      control.finish(137, `fake-as-${control.callIndex}`);
    };
    const res = await dispatch(issueId);
    const runId = res.body.run.id as string;

    const done = await waitForRunStatus(issueId, runId, 'failed');
    expect(done.attempt).toBe(2);
    expect(adapter.calls.length).toBe(2); // 恰好一次重试，不无限
    expect(done.failure_reason).toBe('PROCESS_CRASH');
  });

  it('终局失败且无活跃 run：无主「进行中」卡回滚 待规划并留 system 评论', async () => {
    const issueId = await createIssue();
    // 直接置为无主的进行中（模拟孤儿卡，与 releaseRunning 的回滚对象同源）
    t.db.prepare(`UPDATE issue SET status = '进行中' WHERE id = ?`).run(issueId);
    expect((await getIssue(issueId)).status).toBe('进行中');

    adapter.script = (control) => control.finish(1, 'fake-as-0', ['Error: unauthorized']);
    const res = await dispatch(issueId);
    await waitForRunStatus(issueId, res.body.run.id as string, 'failed');

    const issue = await getIssue(issueId);
    expect(issue.status).toBe('待规划');
    const comments = await request(app).get(`/api/issues/${issueId}/comments`);
    const systemComment = (comments.body as Array<{ author: string; content: string }>)
      .find((c) => c.author === 'system');
    expect(systemComment).toBeDefined();
    expect(systemComment!.content).toContain('AUTH_FAILED');
  });

  it('终局失败：有主「进行中」卡不回滚（占用者的 fail 流程管状态）', async () => {
    const issueId = await createIssue();
    const claim = await request(app).post(`/api/issues/${issueId}/claim`).send({ agent_id: 'tester' });
    expect(claim.status).toBe(200);
    expect((await getIssue(issueId)).status).toBe('进行中');

    adapter.script = (control) => control.finish(1, 'fake-as-0', ['Error: unauthorized']);
    const res = await dispatch(issueId);
    await waitForRunStatus(issueId, res.body.run.id as string, 'failed');

    const issue = await getIssue(issueId);
    expect(issue.status).toBe('进行中');
    expect(issue.claimed_by).toBe('tester');
  });

  it('手动重跑：终局失败后再次 dispatch 续接原会话（不改 agent/目录/会话）', async () => {
    const issueId = await createIssue();
    adapter.script = (control) => control.finish(1, 'fake-as-0', ['Error: unauthorized']);
    const r1 = await dispatch(issueId);
    const run1 = r1.body.run.id as string;
    await waitForRunStatus(issueId, run1, 'failed');

    const r2 = await dispatch(issueId);
    expect(r2.status).toBe(201);
    const run2 = r2.body.run.id as string;
    const done2 = await waitForRunStatus(issueId, run2, 'failed');
    expect(adapter.calls.length).toBe(2);
    expect(adapter.calls[1]!.adapterSessionId).toBe('fake-as-0'); // 续接失败 run 的 adapter 会话
    const runs = await getRuns(issueId);
    expect(runs.find((r) => r.id === run2)!.session_id).toBe(runs.find((r) => r.id === run1)!.session_id);
    expect(done2.failure_reason).toBe('AUTH_FAILED');
  });
});
