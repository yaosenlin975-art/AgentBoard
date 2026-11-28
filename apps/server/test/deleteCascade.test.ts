/**
 * 删除 issue 级联清理（设计 §7.4；RETIRE-CHAT 后口径）：
 * - 未占用删除：历史绑定会话与消息一并删（显式 DELETE，事务内），无关会话不受影响，广播 issue.deleted；
 * - 占用中 → 409 且不删；
 * - 会话运行时已下线：不再有 stopSession 停轮与 session.deleted 广播。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import type { AgentAdapter } from '@agentboard/adapters';
import { createTestDb, type TestDb, issuePayload } from './helpers.js';
import { FakeAdapter } from './fakeAdapter.js';
import { createApp, type CreatedApp } from '../src/index.js';
import { addMessage, listMessagesBySession } from '../src/db/repos/message.js';
import type { Db } from '../src/db/connection.js';
import { getIssue } from '../src/db/repos/issue.js';
import { addComment } from '../src/services/comments.js';

let t: TestDb;
let adapter: FakeAdapter;
let created: CreatedApp;
let app: Express;
let spaceDir: string;

function fakeResolver(id: string): AgentAdapter {
  if (id === 'fake') return adapter;
  throw new Error(`未知适配器 id: ${id}`);
}

beforeEach(async () => {
  t = createTestDb();
  adapter = new FakeAdapter();
  spaceDir = mkdtempSync(join(tmpdir(), 'agentboard-space-'));
  created = await createApp({
    db: t.db,
    getAdapter: fakeResolver,
    adapters: [adapter],
    maxConcurrentTurns: 3,
  });
  app = created.app;
  let clock = 1_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => ++clock);
});

afterEach(() => {
  vi.restoreAllMocks();
  t.cleanup();
  rmSync(spaceDir, { recursive: true, force: true });
});

async function mkSpace(): Promise<string> {
  const res = await request(app).post('/api/workspaces').send({ name: 'demo', path: spaceDir });
  expect(res.status).toBe(200);
  return res.body.id as string;
}

async function mkIssue(workspaceId: string): Promise<Record<string, unknown>> {
  const res = await request(app)
    .post('/api/issues')
    .send(issuePayload(workspaceId, { title: '待删任务' }));
  expect(res.status).toBe(200);
  return res.body as Record<string, unknown>;
}

/** RETIRE-CHAT：session repo 已删；历史表仍在，测试夹具用裸 SQL 造会话行 */
function insertSessionRow(db: Db, input: { workspace_id: string; issue_id?: string | null; cli: string }): string {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO session (id, workspace_id, issue_id, cli, model, status, adapter_session_id, created_at)
     VALUES (?, ?, ?, ?, NULL, '已结束', NULL, ?)`,
  ).run(id, input.workspace_id, input.issue_id ?? null, input.cli, Date.now());
  return id;
}
function getSessionRow(db: Db, id: string): unknown {
  return db.prepare('SELECT id FROM session WHERE id = ?').get(id);
}

/** 裸 SQL 造绑定会话（不起轮）并落数条消息，返回 session id */
function mkBoundSession(wsId: string, issueId: string, cli = 'fake'): string {
  const sessionId = insertSessionRow(t.db, { workspace_id: wsId, issue_id: issueId, cli });
  addMessage(t.db, { session_id: sessionId, role: 'user', content: `${cli} 指令` });
  addMessage(t.db, { session_id: sessionId, role: 'assistant', content: `${cli} 回复` });
  return sessionId;
}

describe('DELETE /api/issues/:id 级联清理', () => {
  it('未占用：2 个历史绑定会话与消息一并删除，无关会话保留；广播 issue.deleted', async () => {
    const wsId = await mkSpace();
    const issue = await mkIssue(wsId);
    const sidA = mkBoundSession(wsId, issue.id as string, 'fake');
    const sidB = mkBoundSession(wsId, issue.id as string, 'codebuddy');
    addComment(t.db, issue.id as string, 'user', '留言'); // DB 段同步完成，无需 await
    // 无关自由会话：不受级联影响
    const other = insertSessionRow(t.db, { workspace_id: wsId, issue_id: null, cli: 'fake' });
    addMessage(t.db, { session_id: other, role: 'user', content: '无关消息' });

    const spy = vi.spyOn(created.hub, 'broadcast');
    const del = await request(app).delete(`/api/issues/${issue.id}`);
    expect(del.status).toBe(204);

    expect(getIssue(t.db, issue.id as string)).toBeNull();
    expect(getSessionRow(t.db, sidA)).toBeUndefined();
    expect(getSessionRow(t.db, sidB)).toBeUndefined();
    expect(listMessagesBySession(t.db, sidA)).toEqual([]);
    expect(listMessagesBySession(t.db, sidB)).toEqual([]);

    // 无关会话与消息原样保留
    expect(getSessionRow(t.db, other)).toBeDefined();
    expect(listMessagesBySession(t.db, other)).toHaveLength(1);

    // 广播：issue.deleted 一条；RETIRE-CHAT 后不再广播 session.deleted
    const types = spy.mock.calls.map(([e]) => e.type);
    expect(types).toContain('issue.deleted');
    expect(types.filter((x) => x === 'session.deleted')).toHaveLength(0);
    expect(spy.mock.calls.map(([e]) => e).find((e) => e.type === 'issue.deleted')).toEqual({
      type: 'issue.deleted',
      issue_id: issue.id,
      workspace_id: wsId,
    });
  });

  it('占用中 → 409 且 issue/会话/消息都不删', async () => {
    const wsId = await mkSpace();
    const issue = await mkIssue(wsId);
    const sid = mkBoundSession(wsId, issue.id as string);

    await request(app).post(`/api/issues/${issue.id}/claim`).send({ agent_id: 'kb-agent' });
    const del = await request(app).delete(`/api/issues/${issue.id}`);
    expect(del.status).toBe(409);
    expect(del.body.error).toMatchObject({ code: 'CONFLICT' });

    expect(getIssue(t.db, issue.id as string)).not.toBeNull();
    expect(getSessionRow(t.db, sid)).toBeDefined();
    expect(listMessagesBySession(t.db, sid)).toHaveLength(2);
  });
});
