/**
 * P1-5（卡 ae77b31b）：评论 @mention 触发路由验收。
 * 1) @cli → queued run；/note → 无 run；同 cli 双 @ → 单 run；回复 agent 评论 → 触发该 agent
 * 2) 前一 run 活跃时追评 → 合并（coalesced_comment_ids 含新评论）而非新 run
 * 3) agent 作者评论 → 不触发
 * 4) 隐式回落：顶层 assignee（claimed_by）、人对人回复不触发、email 形态不触发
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
  spaceDir = mkdtempSync(join(tmpdir(), 'agentboard-commenttrig-'));
  wsId = ((await request(app).post('/api/workspaces').send({ name: 'ws', path: spaceDir })).body as { id: string }).id;
});

afterEach(() => {
  t.cleanup();
  rmSync(spaceDir, { recursive: true, force: true });
});

interface TriggerRoute { cli: string; run_id: string; coalesced: boolean }

async function createIssue(title = '触发卡'): Promise<string> {
  const res = await request(app).post('/api/issues').send(issuePayload(wsId, { title }));
  expect(res.status).toBe(200);
  return res.body.id as string;
}

async function postComment(issueId: string, body: Record<string, unknown>) {
  return request(app).post(`/api/issues/${issueId}/comments`).send(body);
}

async function getRuns(issueId: string): Promise<Array<{ id: string; cli: string; status: string; trigger_comment_id?: string | null; coalesced_comment_ids?: string | null }>> {
  const res = await request(app).get(`/api/issues/${issueId}/runs`);
  expect(res.status).toBe(200);
  return res.body.runs as Array<{ id: string; cli: string; status: string; trigger_comment_id?: string | null; coalesced_comment_ids?: string | null }>;
}

async function getCommentId(issueId: string, content: string): Promise<string> {
  const res = await request(app).get(`/api/issues/${issueId}/comments`);
  const found = (res.body as Array<{ id: string; content: string }>).find((c) => c.content === content);
  expect(found).toBeDefined();
  return found!.id;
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

async function waitForRunStatus(issueId: string, runId: string, status: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const run = (await getRuns(issueId)).find((r) => r.id === runId);
    expect(run).toBeDefined();
    if (run!.status === status) return;
    if (['completed', 'failed', 'cancelled'].includes(run!.status)) {
      throw new Error(`run 已终态 ${run!.status}，未等到 ${status}`);
    }
    if (Date.now() > deadline) throw new Error(`等待 ${status} 超时（当前 ${run!.status}）`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe('评论 @mention 触发路由（卡 ae77b31b）', () => {
  it('验收1a：评论含 @cli → 产生 run（trigger_comment_id 记账）', async () => {
    const issueId = await createIssue();
    const res = await postComment(issueId, { content: '@codebuddy 帮我修一下' });
    expect(res.status).toBe(200);
    expect(res.body.woke).toBe(false);
    expect(res.body.triggers).toEqual([{ cli: 'codebuddy', run_id: expect.any(String), coalesced: false }]);
    await settle();
    const runs = await getRuns(issueId);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.cli).toBe('codebuddy');
    expect(runs[0]!.trigger_comment_id).toBe(res.body.comment.id as string);
  });

  it('验收1b：/note 评论 → 不触发', async () => {
    const issueId = await createIssue();
    const res = await postComment(issueId, { content: '/note 提醒一下明天复查' });
    expect(res.status).toBe(200);
    expect(res.body.triggers).toEqual([]);
    await settle();
    expect(await getRuns(issueId)).toHaveLength(0);
  });

  it('验收1c：同 cli 双 @ → 单 run（去重）', async () => {
    const issueId = await createIssue();
    const res = await postComment(issueId, { content: '@codebuddy 先修 A，@CODEBUDDY 再看 B' });
    expect(res.body.triggers).toHaveLength(1);
    await settle();
    expect(await getRuns(issueId)).toHaveLength(1);
  });

  it('验收1d：回复 agent 评论 → 触发该 agent（thread-parent 回落）', async () => {
    const issueId = await createIssue();
    const agent = await postComment(issueId, { content: '修完了', agent_id: 'codebuddy' });
    expect(agent.body.triggers).toEqual([]); // agent 作者评论不触发（验收3 同源断言）
    const parentId = agent.body.comment.id as string;
    const reply = await postComment(issueId, { content: '这个结论依据是什么？', parent_comment_id: parentId });
    expect(reply.body.triggers).toEqual([{ cli: 'codebuddy', run_id: expect.any(String), coalesced: false }]);
    const replyRow = reply.body.comment as { parent_comment_id: string; thread_root_comment_id: string };
    expect(replyRow.parent_comment_id).toBe(parentId);
    expect(replyRow.thread_root_comment_id).toBe(parentId);
    await settle();
    expect(await getRuns(issueId)).toHaveLength(1);
  });

  it('验收2：前一 run 活跃时追评 → 合并进活跃 run（coalesced_comment_ids 含新评论）而非新 run', async () => {
    const issueId = await createIssue();
    const release = holdTurns(adapter);
    const dispatched = await request(app).post(`/api/issues/${issueId}/dispatch`).send({ cli: 'codebuddy', prompt: '修一下' });
    expect(dispatched.status).toBe(201);
    const runId = dispatched.body.run.id as string;
    await waitForRunStatus(issueId, runId, 'running');

    const followUp = await postComment(issueId, { content: '@codebuddy 补充：还要跑一遍测试' });
    expect(followUp.body.triggers).toEqual([{ cli: 'codebuddy', run_id: runId, coalesced: true }]);
    const runs = await getRuns(issueId);
    expect(runs).toHaveLength(1);
    const ids = JSON.parse(runs[0]!.coalesced_comment_ids ?? '[]') as string[];
    expect(ids).toContain(followUp.body.comment.id as string);

    release(0);
    await waitForRunStatus(issueId, runId, 'completed');
  });

  it('验收2b：queued run 追评并入 prompt（run 启动时 agent 可见）', async () => {
    const issueId = await createIssue();
    const release = holdTurns(adapter);
    const dispatch = async () => {
      const res = await request(app).post(`/api/issues/${issueId}/dispatch`).send({ cli: 'codebuddy', prompt: '修一下' });
      expect(res.status).toBe(201);
      return res.body.run as { id: string; status: string };
    };
    const r1 = await dispatch();
    const r2 = await dispatch();
    await waitForRunStatus(issueId, r1.id, 'running');
    // 同 (issue,cli) 串行：r2/r3 排队不运行
    const r3 = await dispatch();
    expect(r3.status).toBe('queued');

    const followUp = await postComment(issueId, { content: '@codebuddy 追加上下文' });
    expect(followUp.body.triggers).toEqual([{ cli: 'codebuddy', run_id: r3.id, coalesced: true }]);
    const row = t.db.prepare('SELECT prompt, coalesced_comment_ids FROM agent_run WHERE id = ?').get(r3.id) as { prompt: string; coalesced_comment_ids: string };
    expect(JSON.parse(row.coalesced_comment_ids)).toHaveLength(1);
    expect(row.prompt).toContain('追加上下文');

    release(0);
    await waitForRunStatus(issueId, r2.id, 'running');
    release(1);
    await waitForRunStatus(issueId, r3.id, 'running');
    expect(adapter.calls[2]!.prompt).toContain('追加上下文');
    release(2);
    await waitForRunStatus(issueId, r3.id, 'completed');
  });

  it('验收3：agent 作者评论（含显式 @cli）→ 不触发', async () => {
    const issueId = await createIssue();
    const res = await postComment(issueId, { content: '@codebuddy 顺手把文档也改了', agent_id: 'codebuddy' });
    expect(res.status).toBe(200);
    expect(res.body.triggers).toEqual([]);
    await settle();
    expect(await getRuns(issueId)).toHaveLength(0);
  });

  it('隐式回落：顶层评论触发占用者（assignee）；人对人回复与 email 形态不触发', async () => {
    const issueId = await createIssue();
    const claimed = await request(app).post(`/api/issues/${issueId}/claim`).send({ agent_id: 'codebuddy' });
    expect(claimed.status).toBe(200);

    const top = await postComment(issueId, { content: '看一下进展' });
    expect(top.body.triggers).toEqual([{ cli: 'codebuddy', run_id: expect.any(String), coalesced: false }]);
    await settle();

    // 人对人回复：线程内无 agent 参与者 → 不触发（即使卡被占用）
    const humanRoot = await postComment(issueId, { content: '大家注意一下时间' });
    const humanReply = await postComment(issueId, {
      content: '收到',
      parent_comment_id: humanRoot.body.comment.id as string,
    });
    expect(humanReply.body.triggers).toEqual([]);
  });

  it('email 形态不触发（未占用卡顶层评论）', async () => {
    const issueId = await createIssue();
    const email = await postComment(issueId, { content: '联系 user@codebuddy.com 确认' });
    expect(email.body.triggers).toEqual([]);
    await settle();
    expect(await getRuns(issueId)).toHaveLength(0);
  });

  it('parent_comment_id 指向不存在的评论 → 400 COMMENT_PARENT_NOT_FOUND', async () => {
    const issueId = await createIssue();
    const res = await postComment(issueId, { content: '回复', parent_comment_id: '00000000-0000-4000-8000-000000000000' });
    expect(res.status).toBe(400);
    expect((res.body as { error?: { code?: string } }).error?.code).toBe('COMMENT_PARENT_NOT_FOUND');
  });
});
