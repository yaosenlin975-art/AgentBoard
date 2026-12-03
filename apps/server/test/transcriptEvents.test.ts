/**
 * 卡 33473e92：transcript 步骤折叠的数据链路（外部可达性 + 计数口径）。
 *
 * 1) 工具调用/结果经 REST run 事件接口可取到：call_id / phase / output / created_at 逐字段落地；
 * 2) 结果阶段的 tool 事件不计入「工具输出数」：降级重跑判定不被同一次调用的回执污染。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import type { TaskEvent } from '@agentboard/shared';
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
  app = (await createApp({ db: t.db, getAdapter: () => adapter, adapters: [adapter], refreshClisOnBoot: false })).app;
  spaceDir = mkdtempSync(join(tmpdir(), 'agentboard-transcript-'));
  wsId = ((await request(app).post('/api/workspaces').send({ name: 'ws', path: spaceDir })).body as { id: string }).id;
});

afterEach(() => {
  t.cleanup();
  rmSync(spaceDir, { recursive: true, force: true });
});

async function createIssue(): Promise<string> {
  const res = await request(app).post('/api/issues').send(issuePayload(wsId, { title: 'transcript' }));
  expect(res.status).toBe(200);
  return res.body.id as string;
}

async function waitTerminal(issueId: string, runId: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const res = await request(app).get(`/api/issues/${issueId}/runs`);
    const run = (res.body.runs as Array<{ id: string; status: string }>).find((r) => r.id === runId);
    if (run && ['completed', 'failed', 'cancelled'].includes(run.status)) return;
    if (Date.now() > deadline) throw new Error(`等待终态超时（当前 ${run?.status}）`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe('transcript 数据链路（卡 33473e92）', () => {
  it('验收1：REST run 事件可取到 tool 调用/结果的 call_id、phase、output 与 created_at', async () => {
    const issueId = await createIssue();
    adapter.script = (c) => {
      c.emit({ type: 'tool', name: 'read_file', input: '{"path":"a.txt"}', call_id: 'c1', phase: 'call' });
      c.emit({ type: 'tool', name: '', input: '', call_id: 'c1', phase: 'result', output: '内容' });
      c.finish(0, 'fake-as-0');
    };
    const res = await request(app).post(`/api/issues/${issueId}/dispatch`).send({ cli: 'codebuddy', prompt: '跑一下' });
    expect(res.status).toBe(201);
    const runId = res.body.run.id as string;
    await waitTerminal(issueId, runId);

    const eventsRes = await request(app).get(`/api/issues/${issueId}/runs/${runId}/events`);
    expect(eventsRes.status).toBe(200);
    const events = (eventsRes.body.events as Array<{ seq: number; payload: TaskEvent }>)
      .filter((e) => e.payload.type === 'task:message')
      .map((e) => e.payload);
    const call = events.find((e) => e.message?.phase === 'call');
    const result = events.find((e) => e.message?.phase === 'result');
    expect(call?.message?.call_id).toBe('c1');
    expect(call?.message?.name).toBe('read_file');
    expect(call?.message?.input).toBe('{"path":"a.txt"}');
    expect(result?.message?.call_id).toBe('c1');
    expect(result?.message?.output).toBe('内容');
    // 时间戳：两个阶段都有 created_at，且结果不早于调用（时长可算）
    expect(typeof call?.created_at).toBe('number');
    expect(typeof result?.created_at).toBe('number');
    expect(result!.created_at!).toBeGreaterThanOrEqual(call!.created_at!);
  });

  it('验收2：结果阶段的 tool 事件不计入工具输出数（降级重跑判定不被回执污染）', async () => {
    const issueId = await createIssue();
    adapter.script = (c) => {
      if (c.callIndex === 0) { c.finish(0, 'S1'); return; }
      if (adapter.calls[c.callIndex]!.adapterSessionId === 'S1') {
        // 只有结果、没有发起：按旧口径会算一次工具输出，从而阻止降级重跑
        c.emit({ type: 'tool', name: '', input: '', call_id: 'c9', phase: 'result', output: 'done' });
        c.finish(1, 'S1', ['Error: session S1 not found']);
        return;
      }
      c.finish(0, 'S2');
    };
    const first = await request(app).post(`/api/issues/${issueId}/dispatch`).send({ cli: 'codebuddy', prompt: '跑一下' });
    await waitTerminal(issueId, first.body.run.id as string);
    const second = await request(app).post(`/api/issues/${issueId}/dispatch`).send({ cli: 'codebuddy', prompt: '再跑' });
    const done = await waitTerminal(issueId, second.body.run.id as string);

    const runs = (await request(app).get(`/api/issues/${issueId}/runs`)).body.runs as Array<{ id: string; status: string; attempt: number }>;
    const run = runs.find((r) => r.id === second.body.run.id)!;
    expect(run.attempt).toBe(2); // 触发降级重跑
    expect(run.status).toBe('completed');
    expect(adapter.calls.length).toBe(3);
  });
});
