/**
 * P0-2（卡 1c1596d2）：会话复用四件套——续接查询 + 毒化 + 降级重跑 + 退役。
 * 1) 单测 lastResumableSession：毒化 reason 命中→不取；retired→跳过；正常→续接（旧健康 run 不复活毒化会话）
 * 2) 集成：二次派发同 (issue,agent) 传同一 adapterSessionId；resume 拒绝+零工具输出→自动 fresh 重跑一次且评论「上下文已断」
 * 3) 取消且零输出→退役，后续派发新建会话不续接；毒化失败后不续接；fresh 显式参数不续接
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import type { Db } from '../src/db/connection.js';
import { createTestDb, issuePayload, type TestDb } from './helpers.js';
import { FakeAdapter } from './fakeAdapter.js';
import { createApp } from '../src/index.js';
import { lastResumableSession, shouldRetryWithFreshSession, RESUME_UNSAFE_REASONS } from '../src/services/taskQueue.js';
import { classifySessionError } from '../src/services/messageSignals.js';

let t: TestDb;
let app: Express;
let wsId: string;
let spaceDir: string;
let adapter: FakeAdapter;

beforeEach(async () => {
  t = createTestDb();
  adapter = new FakeAdapter();
  app = (await createApp({ db: t.db, getAdapter: () => adapter, adapters: [adapter], refreshClisOnBoot: false })).app;
  spaceDir = mkdtempSync(join(tmpdir(), 'agentboard-sessionresume-'));
  wsId = ((await request(app).post('/api/workspaces').send({ name: 'ws', path: spaceDir })).body as { id: string }).id;
});

afterEach(() => {
  t.cleanup();
  rmSync(spaceDir, { recursive: true, force: true });
});

async function createIssue(title = '续接'): Promise<string> {
  const res = await request(app).post('/api/issues').send(issuePayload(wsId, { title }));
  expect(res.status).toBe(200);
  return res.body.id as string;
}

function seedSession(db: Db, issueId: string, opts: { adapterSessionId?: string | null; retiredAt?: number | null; cli?: string } = {}): string {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO session (id, workspace_id, issue_id, cli, model, status, adapter_session_id, created_at, retired_at)
     VALUES (?, ?, ?, ?, NULL, '已结束', ?, ?, ?)`,
  ).run(id, wsId, issueId, opts.cli ?? 'codebuddy', opts.adapterSessionId ?? null, Date.now(), opts.retiredAt ?? null);
  return id;
}

let runSeq = 0;
function seedRun(db: Db, issueId: string, sessionId: string, status: 'completed' | 'failed' | 'cancelled', failureReason: string | null = null, cli = 'codebuddy'): string {
  const id = randomUUID();
  const at = 1_000_000 + runSeq++ * 1000;
  db.prepare(
    `INSERT INTO agent_run (id, issue_id, session_id, cli, prompt, status, attempt, max_attempts, failure_reason, created_at, completed_at)
     VALUES (?, ?, ?, ?, 'p', ?, 1, 2, ?, ?, ?)`,
  ).run(id, issueId, sessionId, cli, status, failureReason, at, at + 10);
  return id;
}

describe('lastResumableSession：续接查询（GetLastTaskSession 等价）', () => {
  it('正常完成的会话→续接其 adapter_session_id', async () => {
    const issueId = await createIssue();
    const s = seedSession(t.db, issueId, { adapterSessionId: 'ses-ok' });
    seedRun(t.db, issueId, s, 'completed');
    expect(lastResumableSession(t.db, issueId, 'codebuddy')).toBe('ses-ok');
  });

  it('毒化 reason 命中→不取该 session；旧健康 run 不复活毒化会话', async () => {
    const issueId = await createIssue();
    const s = seedSession(t.db, issueId, { adapterSessionId: 'ses-bad' });
    seedRun(t.db, issueId, s, 'completed'); // 旧的健康 run
    seedRun(t.db, issueId, s, 'failed', 'ITERATION_LIMIT');
    expect(lastResumableSession(t.db, issueId, 'codebuddy')).toBeNull();
    // 其余毒化码逐个命中（各用一个 cli 隔离）
    for (const [i, reason] of ['CONTEXT_OVERFLOW', 'RESUME_OVERSIZED', 'RESUME_REJECTED'].entries()) {
      const cli = ['codex', 'opencode', 'dsh'][i]!;
      const other = seedSession(t.db, issueId, { adapterSessionId: `ses-${reason}`, cli });
      seedRun(t.db, issueId, other, 'failed', reason, cli);
      expect(lastResumableSession(t.db, issueId, cli)).toBeNull();
    }
  });

  it('非毒化失败（agent_error / RATE_LIMITED / 取消 manual）→会话仍可续接', async () => {
    const issueId = await createIssue();
    const cases: Array<[string, 'failed' | 'cancelled', string | null]> = [
      ['codex', 'failed', 'agent_error'], ['opencode', 'failed', 'RATE_LIMITED'], ['dsh', 'cancelled', 'manual'],
    ];
    for (const [cli, status, reason] of cases) {
      const s = seedSession(t.db, issueId, { adapterSessionId: `ses-${cli}`, cli });
      seedRun(t.db, issueId, s, status, reason, cli);
      expect(lastResumableSession(t.db, issueId, cli)).toBe(`ses-${cli}`);
    }
  });

  it('retired→跳过', async () => {
    const issueId = await createIssue();
    const s = seedSession(t.db, issueId, { adapterSessionId: 'ses-retired', retiredAt: Date.now() });
    seedRun(t.db, issueId, s, 'completed');
    expect(lastResumableSession(t.db, issueId, 'codebuddy')).toBeNull();
  });

  it('无会话 / 另一 cli → null', async () => {
    const issueId = await createIssue();
    expect(lastResumableSession(t.db, issueId, 'codebuddy')).toBeNull();
  });
});

describe('毒化词表与降级判定', () => {
  it('RESUME_UNSAFE_REASONS 覆盖 iteration_limit / context_overflow / resume_oversized 及续接被拒', () => {
    expect([...RESUME_UNSAFE_REASONS].sort()).toEqual(['CONTEXT_OVERFLOW', 'ITERATION_LIMIT', 'RESUME_OVERSIZED', 'RESUME_REJECTED']);
  });
  it('classifySessionError 新增码：迭代上限 / 续接体过大 / 续接被拒', () => {
    expect(classifySessionError('Agent reached max iterations (iteration limit)')).toMatchObject({ code: 'ITERATION_LIMIT', retryable: false });
    expect(classifySessionError('thread/resume failed: token too long')).toMatchObject({ code: 'RESUME_OVERSIZED', retryable: false });
    expect(classifySessionError('Error: session abc123 not found')).toMatchObject({ code: 'RESUME_REJECTED', retryable: false });
    expect(classifySessionError('resume rejected: unknown session')).toMatchObject({ code: 'RESUME_REJECTED', retryable: false });
    expect(classifySessionError('context length exceeded')).toEqual({ code: 'CONTEXT_OVERFLOW', retryable: false });
    expect(classifySessionError('429 rate limit')).toEqual({ code: 'RATE_LIMITED', retryable: true });
    expect(classifySessionError('好的，我来解释一下')).toBeNull();
  });

  it('shouldRetryWithFreshSession：有续接会话 + 零工具 + 续接被拒才重跑', () => {
    expect(shouldRetryWithFreshSession('ses-1', 0, 'session ses-1 not found')).toBe(true);
    expect(shouldRetryWithFreshSession('ses-1', 0, 'thread/resume failed: token too long')).toBe(true);
    expect(shouldRetryWithFreshSession('ses-1', 1, 'session ses-1 not found')).toBe(false); // 已有工具输出
    expect(shouldRetryWithFreshSession(undefined, 0, 'session ses-1 not found')).toBe(false); // 本来就是新会话
    expect(shouldRetryWithFreshSession('ses-1', 0, 'Error: something broke')).toBe(false);
  });
});

interface RunRow { id: string; session_id: string | null; status: string; attempt: number; failure_reason: string | null }

function dispatch(issueId: string, body: Record<string, unknown> = {}) {
  return request(app).post(`/api/issues/${issueId}/dispatch`).send({ cli: 'codebuddy', prompt: '修一下', ...body });
}

async function getRuns(issueId: string): Promise<RunRow[]> {
  const res = await request(app).get(`/api/issues/${issueId}/runs`);
  expect(res.status).toBe(200);
  return res.body.runs as RunRow[];
}

async function waitForTerminal(issueId: string, runId: string, timeoutMs = 5000): Promise<RunRow> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const run = (await getRuns(issueId)).find((r) => r.id === runId);
    expect(run).toBeDefined();
    if (['completed', 'failed', 'cancelled'].includes(run!.status)) return run!;
    if (Date.now() > deadline) throw new Error(`等待终态超时（当前 ${run!.status}）`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

async function agentComments(issueId: string): Promise<string[]> {
  const res = await request(app).get(`/api/issues/${issueId}/comments`);
  expect(res.status).toBe(200);
  return (res.body as Array<{ author: string; content: string }>).filter((c) => c.author === 'agent:codebuddy').map((c) => c.content);
}

describe('集成：派发默认续接 / 降级重跑 / 退役 / fresh', () => {
  it('验收：二次派发同 (issue,agent) → runTurn 收到同一 adapterSessionId；fresh:true 不续接', async () => {
    const issueId = await createIssue();
    const r1 = (await dispatch(issueId)).body.run as RunRow;
    await waitForTerminal(issueId, r1.id);
    expect(adapter.calls[0]!.adapterSessionId).toBeUndefined();

    const r2 = (await dispatch(issueId)).body.run as RunRow;
    await waitForTerminal(issueId, r2.id);
    expect(adapter.calls[1]!.adapterSessionId).toBe('fake-as-0');
    expect(r2.session_id).toBe(r1.session_id);

    const r3 = (await dispatch(issueId, { fresh: true })).body.run as RunRow;
    await waitForTerminal(issueId, r3.id);
    expect(adapter.calls[2]!.adapterSessionId).toBeUndefined();
    expect(r3.session_id).toBe(r1.session_id); // fresh 只换 adapter 会话，会话行不变
  });

  it('验收：resume 拒绝 + 零工具输出 → 自动 fresh 重跑一次，issue 出现「上下文已断」评论', async () => {
    const issueId = await createIssue();
    adapter.script = (c) => {
      if (c.callIndex === 0) { c.finish(0, 'S1'); return; } // 首轮：建立会话 S1
      if (adapter.calls[c.callIndex]!.adapterSessionId === 'S1') { c.finish(1, 'S1', ['Error: session S1 not found']); return; } // 续接被拒
      c.finish(0, 'S2'); // 降级后的新会话
    };
    const r1 = (await dispatch(issueId)).body.run as RunRow;
    await waitForTerminal(issueId, r1.id);

    const run = (await dispatch(issueId)).body.run as RunRow;
    const done = await waitForTerminal(issueId, run.id);
    expect(done.status).toBe('completed');
    expect(done.attempt).toBe(2);
    expect(adapter.calls.length).toBe(3);
    expect(adapter.calls[1]!.adapterSessionId).toBe('S1');
    expect(adapter.calls[2]!.adapterSessionId).toBeUndefined();
    expect(done.session_id).toBe(r1.session_id);
    const comments = await agentComments(issueId);
    expect(comments.some((c) => c.includes('上下文已断'))).toBe(true);
    const session = t.db.prepare('SELECT adapter_session_id FROM session WHERE id = ?').get(done.session_id) as { adapter_session_id: string | null };
    expect(session.adapter_session_id).toBe('S2');
    // 后续派发续接重跑后的新会话
    const next = (await dispatch(issueId)).body.run as RunRow;
    await waitForTerminal(issueId, next.id);
    expect(adapter.calls[3]!.adapterSessionId).toBe('S2');
  });

  it('验收：续接被拒但已有工具输出 → 不降级重跑，run 失败且会话不再续接', async () => {
    const issueId = await createIssue();
    adapter.script = (c) => {
      if (c.callIndex === 0) { c.finish(0, 'S1'); return; }
      c.emit({ type: 'tool', name: 'read', input: '{}' });
      c.finish(1, 'S1', ['Error: resume rejected: unknown session']);
    };
    const r1 = (await dispatch(issueId)).body.run as RunRow;
    await waitForTerminal(issueId, r1.id);
    const run = (await dispatch(issueId)).body.run as RunRow;
    const done = await waitForTerminal(issueId, run.id);
    expect(done.status).toBe('failed');
    expect(done.failure_reason).toBe('RESUME_REJECTED');
    expect(done.attempt).toBe(1);
    expect(adapter.calls.length).toBe(2);
    expect((await agentComments(issueId)).some((c) => c.includes('上下文已断'))).toBe(false);
    const next = (await dispatch(issueId)).body.run as RunRow;
    await waitForTerminal(issueId, next.id);
    expect(adapter.calls[2]!.adapterSessionId).toBeUndefined();
  });

  it('验收：取消且零输出 → 会话退役，后续派发新建会话行且不续接', async () => {
    const issueId = await createIssue();
    const r1 = (await dispatch(issueId)).body.run as RunRow;
    await waitForTerminal(issueId, r1.id);

    let release!: () => void;
    adapter.script = async () => { await new Promise<void>((resolve) => { release = resolve; }); };
    const r2 = (await dispatch(issueId)).body.run as RunRow;
    await new Promise((r) => setTimeout(r, 50));
    expect(adapter.calls.length).toBe(2);
    expect(adapter.calls[1]!.adapterSessionId).toBe('fake-as-0');
    const kill = await request(app).post(`/api/issues/${issueId}/runs/${r2.id}/kill`);
    expect(kill.status).toBe(200);
    const done = await waitForTerminal(issueId, r2.id);
    expect(done.status).toBe('cancelled');
    expect((t.db.prepare('SELECT retired_at FROM session WHERE id = ?').get(r2.session_id) as { retired_at: number | null }).retired_at).not.toBeNull();

    adapter.script = (c) => c.finish(0, 'S-fresh');
    const r3 = (await dispatch(issueId)).body.run as RunRow;
    await waitForTerminal(issueId, r3.id);
    expect(r3.session_id).not.toBe(r2.session_id);
    expect(adapter.calls[2]!.adapterSessionId).toBeUndefined();
    release(); // 释放被杀 run 的挂起脚本
  });

  it('验收：毒化失败（上下文溢出）→ 同会话行不续接，改用新 adapter 会话', async () => {
    const issueId = await createIssue();
    adapter.script = (c) => {
      if (c.callIndex === 0) { c.finish(0, 'S1'); return; }
      c.finish(1, 'S1', ['Error: context length exceeded']);
    };
    const r1 = (await dispatch(issueId)).body.run as RunRow;
    await waitForTerminal(issueId, r1.id);
    const r2 = (await dispatch(issueId)).body.run as RunRow;
    const done = await waitForTerminal(issueId, r2.id);
    expect(done.status).toBe('failed');
    expect(done.failure_reason).toBe('CONTEXT_OVERFLOW');
    expect(done.attempt).toBe(1); // 上下文溢出不属于「续接被拒」，不触发降级重跑
    expect(done.session_id).toBe(r1.session_id);
    expect(lastResumableSession(t.db, issueId, 'codebuddy')).toBeNull();
    const r3 = (await dispatch(issueId)).body.run as RunRow;
    await waitForTerminal(issueId, r3.id);
    expect(r3.session_id).toBe(r1.session_id);
    expect(adapter.calls[2]!.adapterSessionId).toBeUndefined();
  });
});
