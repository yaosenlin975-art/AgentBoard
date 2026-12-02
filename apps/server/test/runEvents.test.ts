/**
 * P0-4（卡 f905a47e）：task:* 事件族持久化 + WS 推送验收。
 * 1) dispatch 后 WS 客户端收到 task:queued→running→message(≥1)→completed 序列；seq 单调
 * 2) after_seq 增量拉取与 WS 帧一致（同 seq 同 payload）；重复上报同 seq 不产生重复行
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { WebSocket, type WebSocket as WsClient } from 'ws';
import type { Express } from 'express';
import type { ServerWsEvent, TaskEvent } from '@agentboard/shared';
import { createTestDb, issuePayload, type TestDb } from './helpers.js';
import { FakeAdapter } from './fakeAdapter.js';
import { createApp, type CreatedApp } from '../src/index.js';
import { createRunEventSink } from '../src/services/runEvents.js';

let t: TestDb;
let created: CreatedApp;
let app: Express;
let wsId: string;
let spaceDir: string;
let adapter: FakeAdapter;

beforeEach(async () => {
  t = createTestDb();
  adapter = new FakeAdapter();
  created = await createApp({ db: t.db, getAdapter: () => adapter, adapters: [adapter], refreshClisOnBoot: false });
  app = created.app;
  spaceDir = mkdtempSync(join(tmpdir(), 'agentboard-runevents-'));
  wsId = ((await request(app).post('/api/workspaces').send({ name: 'ws', path: spaceDir })).body as { id: string }).id;
});

afterEach(() => {
  t.cleanup();
  rmSync(spaceDir, { recursive: true, force: true });
});

async function createIssue(): Promise<string> {
  const res = await request(app).post('/api/issues').send(issuePayload(wsId, { title: '事件流' }));
  expect(res.status).toBe(200);
  return res.body.id as string;
}

function dispatch(issueId: string) {
  return request(app).post(`/api/issues/${issueId}/dispatch`).send({ cli: 'codebuddy', prompt: '修一下' });
}

/** 起 HTTP server + WS 客户端，收集全部 task:* 帧；返回帧列表与清理函数 */
async function collectTaskFrames(): Promise<{ frames: TaskEvent[]; close(): Promise<void> }> {
  const server = createServer(app);
  created.hub.attach(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const ws: WsClient = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  const frames: TaskEvent[] = [];
  ws.on('message', (data) => {
    const event = JSON.parse(data.toString()) as ServerWsEvent;
    if (event.type.startsWith('task:')) frames.push(event);
  });
  return {
    frames,
    close: async () => {
      ws.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe('task:* 事件族持久化 + WS 推送（卡 f905a47e）', () => {
  it('验收1：dispatch 后 WS 收到 queued→running→message(≥1)→completed，seq 单调', async () => {
    const issueId = await createIssue();
    const { frames, close } = await collectTaskFrames();
    const res = await dispatch(issueId);
    expect(res.status).toBe(201);
    const runId = res.body.run.id as string;

    await vi.waitFor(() => {
      expect(frames.some((f) => f.type === 'task:completed')).toBe(true);
    }, { timeout: 5000 });

    const types = frames.map((f) => f.type);
    expect(types[0]).toBe('task:queued');
    expect(types[1]).toBe('task:running');
    expect(types.filter((tp) => tp === 'task:message').length).toBeGreaterThanOrEqual(1);
    expect(types[types.length - 1]).toBe('task:completed');
    for (let i = 1; i < frames.length; i++) {
      expect(frames[i]!.seq).toBeGreaterThan(frames[i - 1]!.seq);
    }
    for (const frame of frames) {
      expect(frame.workspace_id).toBe(wsId);
      expect(frame.issue_id).toBe(issueId);
      expect(frame.run_id).toBe(runId);
      expect(typeof frame.session_id).toBe('string');
    }
    await close();
  });

  it('验收2：after_seq 增量拉取与 WS 帧一致；重复上报同 seq 不产生重复行', async () => {
    const issueId = await createIssue();
    const { frames, close } = await collectTaskFrames();
    const res = await dispatch(issueId);
    expect(res.status).toBe(201);
    const runId = res.body.run.id as string;
    await vi.waitFor(() => {
      expect(frames.some((f) => f.type === 'task:completed')).toBe(true);
    }, { timeout: 5000 });
    await close();

    // 全量拉取：seq 序列与 WS 帧一致，payload 逐字段相等（payload=完整 TaskEvent JSON）
    const all = await request(app).get(`/api/issues/${issueId}/runs/${runId}/events`);
    expect(all.status).toBe(200);
    const events = all.body.events as Array<{ seq: number; payload: TaskEvent }>;
    expect(events.length).toBeGreaterThanOrEqual(4);
    expect(events.map((e) => e.seq)).toEqual(frames.map((f) => f.seq));
    for (let i = 0; i < events.length; i++) {
      expect(events[i]!.payload).toEqual(frames[i]);
    }

    // after_seq 增量：跳过第一条后返回余下
    const inc = await request(app).get(`/api/issues/${issueId}/runs/${runId}/events?after_seq=${events[0]!.seq}`);
    expect(inc.status).toBe(200);
    expect((inc.body.events as Array<{ seq: number }>).map((e) => e.seq)).toEqual(events.slice(1).map((e) => e.seq));

    // 未知 run → 404
    expect((await request(app).get(`/api/issues/${issueId}/runs/not-a-run/events`)).status).toBe(404);

    // 重复上报同 seq 不产生重复行（INSERT OR IGNORE 幂等）
    const sink = createRunEventSink(() => undefined);
    const first = events[0]!.payload;
    sink.record(t.db, first);
    sink.record(t.db, first);
    const count = (t.db.prepare('SELECT COUNT(*) AS n FROM session_event WHERE session_id = ? AND seq = ?')
      .get(first.session_id, first.seq) as { n: number }).n;
    expect(count).toBe(1);
    // 去重后 REST 全量不变
    const again = await request(app).get(`/api/issues/${issueId}/runs/${runId}/events`);
    expect((again.body.events as unknown[]).length).toBe(events.length);
  });
});
