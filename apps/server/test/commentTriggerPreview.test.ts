/**
 * P1-6（卡 4b436266）：发送前 trigger preview 验收。
 * 1) preview 与随后真实评论产生的 triggers/run 一致（服务端两者共用 computeCommentTriggers/
 *    activeRunForCli，测试逐形态对齐）：@cli、/note、agent 作者三形态；
 * 2) 状态对齐：活跃 run（running）→ preview after_run ↔ triggers coalesced=true 同 run_id；
 *    queued run → preview start ↔ 同样合并进该 queued run；
 * 3) blocked：工作区无本地路径 → preview 返回 blocked_reason，真实评论不触发；
 * 4) suppress_agent_ids：改选 skip 的 cli 不派发，其余照常。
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
  spaceDir = mkdtempSync(join(tmpdir(), 'agentboard-triggerpreview-'));
  wsId = ((await request(app).post('/api/workspaces').send({ name: 'ws', path: spaceDir })).body as { id: string }).id;
});

afterEach(() => {
  t.cleanup();
  rmSync(spaceDir, { recursive: true, force: true });
});

interface TriggerRoute { cli: string; run_id: string; coalesced: boolean }
interface Recipient { agent: string; action: string; blocked_reason?: string }

async function createIssue(title = '预览卡'): Promise<string> {
  const res = await request(app).post('/api/issues').send(issuePayload(wsId, { title }));
  expect(res.status).toBe(200);
  return res.body.id as string;
}

const preview = (issueId: string, body: Record<string, unknown>) =>
  request(app).post(`/api/issues/${issueId}/comments/trigger-preview`).send(body);
const postComment = (issueId: string, body: Record<string, unknown>) =>
  request(app).post(`/api/issues/${issueId}/comments`).send(body);

async function getRuns(issueId: string): Promise<Array<{ id: string; cli: string; status: string; coalesced_comment_ids?: string | null }>> {
  const res = await request(app).get(`/api/issues/${issueId}/runs`);
  expect(res.status).toBe(200);
  return res.body.runs as Array<{ id: string; cli: string; status: string; coalesced_comment_ids?: string | null }>;
}

/** 每次 runTurn 挂起直到测试放行（同 commentTriggers.test.ts holdTurns） */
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
    if (['completed', 'failed', 'cancelled'].includes(run!.status)) throw new Error(`run 已终态 ${run!.status}，未等到 ${status}`);
    if (Date.now() > deadline) throw new Error(`等待 ${status} 超时（当前 ${run!.status}）`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe('发送前 trigger preview（卡 4b436266）', () => {
  it('验收1a：@cli preview=start ↔ 真实评论新建 run，收件人逐条一致', async () => {
    const issueId = await createIssue();
    const res = await preview(issueId, { content: '@codebuddy 帮我修一下 @opencode 一起看' });
    expect(res.status).toBe(200);
    expect(res.body.recipients).toEqual([
      { agent: 'codebuddy', action: 'start' },
      { agent: 'opencode', action: 'start' },
    ]);

    const real = await postComment(issueId, { content: '@codebuddy 帮我修一下 @opencode 一起看' });
    const triggers = real.body.triggers as TriggerRoute[];
    expect(triggers.map((r) => r.cli)).toEqual((res.body.recipients as Recipient[]).map((r) => r.agent));
    expect(triggers.every((r) => r.coalesced === false)).toBe(true);
    await settle();
    expect(await getRuns(issueId)).toHaveLength(2);
  });

  it('验收1b：/note preview ↔ 真实评论均不触发', async () => {
    const issueId = await createIssue();
    const res = await preview(issueId, { content: '/NOTE 提醒明天复查' });
    expect(res.body.recipients).toEqual([]);
    const real = await postComment(issueId, { content: '/NOTE 提醒明天复查' });
    expect(real.body.triggers).toEqual([]);
    await settle();
    expect(await getRuns(issueId)).toHaveLength(0);
  });

  it('验收1c：agent 作者 preview（含显式 @cli）↔ 真实评论均不触发', async () => {
    const issueId = await createIssue();
    const res = await preview(issueId, { content: '@codebuddy 我这边改完了', agent_id: 'codebuddy' });
    expect(res.body.recipients).toEqual([]);
    const real = await postComment(issueId, { content: '@codebuddy 我这边改完了', agent_id: 'codebuddy' });
    expect(real.body.triggers).toEqual([]);
  });

  it('验收2：活跃 run（running）preview=after_run ↔ 真实评论合并进同一 run', async () => {
    const issueId = await createIssue();
    const release = holdTurns(adapter);
    const dispatched = await request(app).post(`/api/issues/${issueId}/dispatch`).send({ cli: 'codebuddy', prompt: '修一下' });
    const runId = dispatched.body.run.id as string;
    await waitForRunStatus(issueId, runId, 'running');

    const res = await preview(issueId, { content: '@codebuddy 补充测试结果' });
    expect(res.body.recipients).toEqual([{ agent: 'codebuddy', action: 'after_run' }]);

    const real = await postComment(issueId, { content: '@codebuddy 补充测试结果' });
    expect(real.body.triggers).toEqual([{ cli: 'codebuddy', run_id: runId, coalesced: true }]);

    release(0);
    await waitForRunStatus(issueId, runId, 'completed');
  });

  it('验收2b：queued run preview=start（默认动作）↔ 真实评论同样合并进该 queued run', async () => {
    const issueId = await createIssue();
    const release = holdTurns(adapter);
    const dispatch = async (): Promise<{ id: string; status: string }> => {
      const res = await request(app).post(`/api/issues/${issueId}/dispatch`).send({ cli: 'codebuddy', prompt: '修一下' });
      expect(res.status).toBe(201);
      return res.body.run as { id: string; status: string };
    };
    const r1 = await dispatch();
    const r2 = await dispatch();
    await waitForRunStatus(issueId, r1.id, 'running');

    const res = await preview(issueId, { content: '@codebuddy 追加上下文' });
    expect(res.body.recipients).toEqual([{ agent: 'codebuddy', action: 'start' }]);

    const real = await postComment(issueId, { content: '@codebuddy 追加上下文' });
    expect(real.body.triggers).toEqual([{ cli: 'codebuddy', run_id: r2.id, coalesced: true }]);

    release(0);
    await waitForRunStatus(issueId, r2.id, 'running');
    release(1);
    await waitForRunStatus(issueId, r2.id, 'completed');
  });

  it('验收3：工作区无本地路径 → preview 带 blocked_reason，真实评论不触发', async () => {
    const issueId = await createIssue();
    t.db.prepare('UPDATE workspace SET path = ? WHERE id = ?').run('', wsId);
    const res = await preview(issueId, { content: '@codebuddy 看一下' });
    expect(res.body.recipients).toEqual([{ agent: 'codebuddy', action: 'start', blocked_reason: 'WORKSPACE_PATH_MISSING' }]);
    const real = await postComment(issueId, { content: '@codebuddy 看一下' });
    expect(real.body.triggers).toEqual([]);
    await settle();
    expect(await getRuns(issueId)).toHaveLength(0);
  });

  it('suppress_agent_ids：改选 skip 的 cli 不派发，其余照常', async () => {
    const issueId = await createIssue();
    const real = await postComment(issueId, { content: '@codebuddy 修 A @opencode 看 B', suppress_agent_ids: ['opencode'] });
    expect(real.body.triggers).toEqual([{ cli: 'codebuddy', run_id: expect.any(String), coalesced: false }]);
    await settle();
    const runs = await getRuns(issueId);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.cli).toBe('codebuddy');
  });

  it('preview 入参校验：空内容 400', async () => {
    const issueId = await createIssue();
    const res = await preview(issueId, { content: '   ' });
    expect(res.status).toBe(400);
  });
});
