import express, { type Express } from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRouter, errorHandler } from '../src/api/routes.js';
import { AttachmentStore } from '../src/services/attachments.js';
import { createWorkspace } from '../src/db/repos/workspace.js';
import { createIssue } from '../src/db/repos/issue.js';
import { insertDecision } from '../src/db/repos/decision.js';
import { createChangeLog } from '../src/db/repos/workspaceChangeLog.js';
import { createTestDb, type TestDb } from './helpers.js';

describe('id_prefix query filters (MCP 简化 C)', () => {
  let t: TestDb;
  let app: Express;
  let ws: string;
  const root = 'D:/WorkSpaces/任务看板/.agentboard/test-tmp';

  beforeEach(() => {
    t = createTestDb();
    const workspace = createWorkspace(t.db, { name: 'P', path: root });
    ws = workspace.id;
    app = express();
    app.use(express.json());
    app.use('/api', createRouter({
      db: t.db,
      getAdapter: () => { throw Error('unused'); },
      broadcast: () => {},
      attachments: new AttachmentStore(t.db, `${root}/attachments`),
    }));
    app.use(errorHandler);
  });
  afterEach(() => t.cleanup());

  it('GET /issues?id_prefix 过滤真实行，<8 位拒绝且响应结构不变', async () => {
    const uniqueId = 'aaaaaaa1-0000-4000-8000-000000000001';
    const a = 'aaaaaaaa-0000-4000-8000-000000000001';
    const b = 'aaaaaaaa-0000-4000-8000-000000000002';
    const c = createIssue(t.db, { workspace_id: ws, title: 'other' }).id;
    const first = createIssue(t.db, { workspace_id: ws, title: 'one' }).id;
    const second = createIssue(t.db, { workspace_id: ws, title: 'two' }).id;
    const third = createIssue(t.db, { workspace_id: ws, title: 'three' }).id;
    t.db.prepare('UPDATE issue SET id=? WHERE id=?').run(uniqueId, first);
    t.db.prepare('UPDATE issue SET id=? WHERE id=?').run(a, second);
    t.db.prepare('UPDATE issue SET id=? WHERE id=?').run(b, third);

    const unique = await request(app).get('/api/issues').query({ workspace: ws, id_prefix: 'aaaaaaa1' });
    expect(unique.status).toBe(200);
    expect(unique.body.map((row: { id: string }) => row.id)).toEqual([uniqueId]);
    expect(unique.body[0].title).toBe('one');

    const ambiguous = await request(app).get('/api/issues').query({ workspace: ws, id_prefix: 'aaaaaaaa' });
    expect(ambiguous.status).toBe(200);
    expect(ambiguous.body.map((row: { id: string }) => row.id).sort()).toEqual([a, b]);

    const missing = await request(app).get('/api/issues').query({ workspace: ws, id_prefix: 'deadbeef' });
    expect(missing.body).toEqual([]);
    expect((await request(app).get('/api/issues').query({ workspace: ws, id_prefix: 'aaa' })).status).toBe(400);
    expect((await request(app).get('/api/issues').query({ workspace: ws })).body.map((row: { id: string }) => row.id)).toContain(c);
  });

  it('GET /decisions?id_prefix 与 GET /changelog?id_prefix 过滤真实行', async () => {
    const issue1 = createIssue(t.db, { workspace_id: ws, title: 'decision host 1' });
    const issue2 = createIssue(t.db, { workspace_id: ws, title: 'decision host 2' });
    const d1 = insertDecision(t.db, {
      workspace_id: ws, issue_id: issue1.id, question: 'q1', created_by: 'tester',
      grace_seconds: 0, grace_until: Date.now(), state: 'open', now: Date.now(), options: [],
    });
    const d2 = insertDecision(t.db, {
      workspace_id: ws, issue_id: issue2.id, question: 'q2', created_by: 'tester',
      grace_seconds: 0, grace_until: Date.now(), state: 'open', now: Date.now(), options: [],
    });
    const decisions = await request(app).get('/api/decisions').query({ workspace_id: ws, id_prefix: d1.id.slice(0, 8) });
    expect(decisions.status).toBe(200);
    expect(decisions.body.decisions.map((row: { id: string }) => row.id)).toEqual([d1.id]);
    expect((await request(app).get('/api/decisions').query({ workspace_id: ws, id_prefix: 'aa' })).status).toBe(400);

    const workspaceRow = t.db.prepare('SELECT * FROM workspace WHERE id=?').get(ws) as Parameters<typeof createChangeLog>[1];
    const c1 = createChangeLog(t.db, workspaceRow, { title: 'log one', body_md: 'x', change_type: '调整', actor: 'tester' });
    createChangeLog(t.db, workspaceRow, { title: 'log two', body_md: 'y', change_type: '调整', actor: 'tester' });
    const logs = await request(app).get(`/api/workspaces/${ws}/changelog`).query({ id_prefix: c1.id.slice(0, 8) });
    expect(logs.status).toBe(200);
    expect(logs.body.items.map((row: { id: string }) => row.id)).toEqual([c1.id]);
    expect((await request(app).get(`/api/workspaces/${ws}/changelog`).query({ id_prefix: 'zz' })).status).toBe(400);
    expect(d2.id).not.toBe(d1.id);
  });
});
