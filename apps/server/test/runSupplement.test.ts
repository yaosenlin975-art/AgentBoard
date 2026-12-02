/**
 * P1-7（卡 77a8bc15）：运行中追加输入（steer）+ 回执验收。
 * 1) running run 收 supplement → delivered（fake adapter 断言注入调用）；
 * 2) 适配器不支持注入 → after_run 排队（回执 pending），下一轮 run start 并入 prompt → delivered；
 * 3) 注入失败 → failed + failure_reason，重投按钮（retry 端点）可再投；
 * 4) run 非 running → 409；评论 @cli 追评走 steer 通道。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createTestDb, issuePayload, type TestDb } from './helpers.js';
import { FakeAdapter, settle } from './fakeAdapter.js';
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
  spaceDir = mkdtempSync(join(tmpdir(), 'agentboard-supplement-'));
  wsId = ((await request(app).post('/api/workspaces').send({ name: 'ws', path: spaceDir })).body as { id: string }).id;
});

afterEach(() => {
  t.cleanup();
  rmSync(spaceDir, { recursive: true, force: true });
});

interface Receipt {
  id: string;
  comment_id: string | null;
  task_id: string;
  agent: string;
  status: 'pending' | 'delivering' | 'delivered' | 'failed';
  failure_reason: string | null;
  delivered_at: number | null;
}

async function createIssue(title = 'steer 卡'): Promise<string> {
  const res = await request(app).post('/api/issues').send(issuePayload(wsId, { title }));
  expect(res.status).toBe(200);
  return res.body.id as string;
}

/** 每次 runTurn 挂起直到测试放行 */
function holdTurns(a: FakeAdapter): (n: number) => void {
  const releases: Array<() => void> = [];
  a.script = async (control) => {
    await new Promise<void>((resolve) => { releases[control.callIndex] = resolve; });
    control.emit({ type: 'text', delta: `回复${control.callIndex}` });
    control.finish(0, `fake-as-${control.callIndex}`);
  };
  return (n: number): void => { releases[n]?.(); };
}

async function dispatch(issueId: string): Promise<string> {
  const res = await request(app).post(`/api/issues/${issueId}/dispatch`).send({ cli: 'codebuddy', prompt: '修一下' });
  expect(res.status).toBe(201);
  return res.body.run.id as string;
}

async function waitForRunStatus(issueId: string, runId: string, status: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const res = await request(app).get(`/api/issues/${issueId}/runs`);
    const run = (res.body.runs as Array<{ id: string; status: string }>).find((r) => r.id === runId);
    expect(run).toBeDefined();
    if (run!.status === status) return;
    if (['completed', 'failed', 'cancelled'].includes(run!.status)) throw new Error(`run 已终态 ${run!.status}`);
    if (Date.now() > deadline) throw new Error(`等待 ${status} 超时`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

async function listReceipts(issueId: string): Promise<Receipt[]> {
  const res = await request(app).get(`/api/issues/${issueId}/supplements`);
  expect(res.status).toBe(200);
  return res.body.supplements as Receipt[];
}

describe('运行中追加输入 steer 与回执（卡 77a8bc15）', () => {
  it('验收1：running run 收 supplement → 注入调用发生，回执 delivered', async () => {
    adapter.supportsSupplement = true;
    const issueId = await createIssue();
    const release = holdTurns(adapter);
    const runId = await dispatch(issueId);
    await waitForRunStatus(issueId, runId, 'running');

    const res = await request(app).post(`/api/issues/${issueId}/runs/${runId}/supplements`)
      .send({ content: '再补一条：先跑 lint' });
    expect(res.status).toBe(200);
    const receipt = res.body as Receipt;
    expect(receipt.task_id).toBe(runId);
    expect(receipt.agent).toBe('codebuddy');
    expect(receipt.status).toBe('delivering');

    await settle();
    expect(adapter.injectCalls).toEqual(['再补一条：先跑 lint']);
    const receipts = await listReceipts(issueId);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]!.status).toBe('delivered');
    expect(receipts[0]!.delivered_at).toBeTypeOf('number');
    expect(receipts[0]!.failure_reason).toBeNull();

    release(0);
    await waitForRunStatus(issueId, runId, 'completed');
  });

  it('验收2：适配器不支持注入 → after_run 排队（pending），下一轮 run 并入 prompt 后 delivered', async () => {
    adapter.supportsSupplement = false;
    const issueId = await createIssue();
    const release = holdTurns(adapter);
    const runId = await dispatch(issueId);
    await waitForRunStatus(issueId, runId, 'running');

    const res = await request(app).post(`/api/issues/${issueId}/runs/${runId}/supplements`)
      .send({ content: '排队内容：补测试' });
    expect(res.status).toBe(200);
    expect((res.body as Receipt).status).toBe('pending');

    const receipts = await listReceipts(issueId);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]!.status).toBe('pending');
    expect(receipts[0]!.failure_reason).toBeNull();

    // 能力落 run 行：after_run
    const runRow = t.db.prepare('SELECT supplement_capability FROM agent_run WHERE id = ?').get(runId) as { supplement_capability: string };
    expect(runRow.supplement_capability).toBe('after_run');

    // 下一轮 run start 时并入 prompt → delivered
    release(0);
    await waitForRunStatus(issueId, runId, 'completed');
    const run2 = await dispatch(issueId);
    await waitForRunStatus(issueId, run2, 'running');
    expect(adapter.calls[1]!.prompt).toContain('排队内容：补测试');

    const after = await listReceipts(issueId);
    expect(after[0]!.status).toBe('delivered');
    release(1);
    await waitForRunStatus(issueId, run2, 'completed');
  });

  it('验收3：注入失败 → 回执 failed + failure_reason；retry 端点可重投', async () => {
    adapter.supportsSupplement = true;
    adapter.injectError = '通道拒绝';
    const issueId = await createIssue();
    const release = holdTurns(adapter);
    const runId = await dispatch(issueId);
    await waitForRunStatus(issueId, runId, 'running');

    await request(app).post(`/api/issues/${issueId}/runs/${runId}/supplements`).send({ content: '会被拒绝' });
    await settle();
    const failed = await listReceipts(issueId);
    expect(failed[0]!.status).toBe('failed');
    expect(failed[0]!.failure_reason).toContain('通道拒绝');

    // 重投：注入恢复 → delivered
    adapter.injectError = null;
    const retry = await request(app).post(`/api/issues/${issueId}/supplements/${failed[0]!.id}/retry`);
    expect(retry.status).toBe(200);
    await settle();
    const delivered = await listReceipts(issueId);
    expect(delivered[0]!.status).toBe('delivered');
    expect(adapter.injectCalls).toEqual(['会被拒绝', '会被拒绝']);

    release(0);
    await waitForRunStatus(issueId, runId, 'completed');
  });

  it('验收4：run 非 running（已结束）→ 409；不存在的 run → 404', async () => {
    const issueId = await createIssue();
    const release = holdTurns(adapter);
    const runId = await dispatch(issueId);
    await waitForRunStatus(issueId, runId, 'running');
    release(0);
    await waitForRunStatus(issueId, runId, 'completed');

    const res = await request(app).post(`/api/issues/${issueId}/runs/${runId}/supplements`).send({ content: '太晚了' });
    expect(res.status).toBe(409);

    const missing = await request(app).post(`/api/issues/${issueId}/runs/00000000-0000-4000-8000-000000000000/supplements`)
      .send({ content: 'x' });
    expect(missing.status).toBe(404);
  });

  it('验收5：评论 @cli 追评 → 走 steer 通道（回执挂评论 id）', async () => {
    adapter.supportsSupplement = true;
    const issueId = await createIssue();
    const release = holdTurns(adapter);
    const runId = await dispatch(issueId);
    await waitForRunStatus(issueId, runId, 'running');

    const comment = await request(app).post(`/api/issues/${issueId}/comments`)
      .send({ content: '@codebuddy 追评：改用新方案' });
    expect(comment.status).toBe(200);
    expect(comment.body.triggers).toEqual([{ cli: 'codebuddy', run_id: runId, coalesced: true }]);
    await settle();

    const receipts = await listReceipts(issueId);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]!.comment_id).toBe(comment.body.comment.id as string);
    expect(receipts[0]!.status).toBe('delivered');
    expect(adapter.injectCalls).toEqual(['@codebuddy 追评：改用新方案']);

    release(0);
    await waitForRunStatus(issueId, runId, 'completed');
  });
});
