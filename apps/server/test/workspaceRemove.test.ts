import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import type { AgentAdapter } from '@agentboard/adapters';
import { createTestDb, issuePayload, type TestDb } from './helpers.js';
import { FakeAdapter, settle } from './fakeAdapter.js';
import { createApp, type CreatedApp } from '../src/index.js';
import { addMessage } from '../src/db/repos/message.js';
import { randomUUID } from 'node:crypto';
import type { Db } from '../src/db/connection.js';
import { getIssue } from '../src/db/repos/issue.js';
import { createWorkspace, getWorkspace } from '../src/db/repos/workspace.js';
import * as workspaceDbJobs from '../src/services/workspaceLocalizeJob.js';
import {
  createKnowledgePage,
  getWorkspaceKnowledgeOccupancy,
  reviseKnowledgePage,
  setKnowledgePageStatus,
} from '../src/db/repos/knowledge.js';

let t: TestDb;
let adapter: FakeAdapter;
let created: CreatedApp;
let app: Express;
let spaceDir: string;

function fakeResolver(id: string): AgentAdapter {
  if (id === 'fake') return adapter;
  throw new Error(`未知适配器 id: ${id}`);
}

/** RETIRE-CHAT：session repo 已删；历史表仍在，测试夹具用裸 SQL 造会话行 */
function insertSessionRow(db: Db, input: { workspace_id: string; issue_id?: string | null; cli: string; status: string }): string {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO session (id, workspace_id, issue_id, cli, model, status, adapter_session_id, created_at)
     VALUES (?, ?, ?, ?, NULL, ?, NULL, ?)`,
  ).run(id, input.workspace_id, input.issue_id ?? null, input.cli, input.status, Date.now());
  return id;
}

beforeEach(async () => {
  t = createTestDb({ legacyKnowledge: true });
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

afterEach(async () => {
  await settle();
  vi.restoreAllMocks();
  t.cleanup();
  rmSync(spaceDir, { recursive: true, force: true });
});

async function mkSpace(name: string): Promise<string> {
  const res = await request(app).post('/api/workspaces').send({ name, path: spaceDir });
  expect(res.status).toBe(200);
  return res.body.id as string;
}

async function mkIssue(workspaceId: string, title: string, parentIssueId?: string): Promise<string> {
  const body: Record<string, unknown> = issuePayload(workspaceId, { title });
  if (parentIssueId !== undefined) body.parent_issue_id = parentIssueId;
  const res = await request(app).post('/api/issues').send(body);
  expect(res.status).toBe(200);
  return res.body.id as string;
}

function counts(workspaceId: string) {
  const n = (sql: string): number => (t.db.prepare(sql).get(workspaceId) as { n: number }).n;
  return {
    issues: n('SELECT COUNT(*) AS n FROM issue WHERE workspace_id = ?'),
    sessions: n('SELECT COUNT(*) AS n FROM session WHERE workspace_id = ?'),
    messages: n('SELECT COUNT(*) AS n FROM message m JOIN session s ON s.id = m.session_id WHERE s.workspace_id = ?'),
    comments: n('SELECT COUNT(*) AS n FROM issue_comment c JOIN issue i ON i.id = c.issue_id WHERE i.workspace_id = ?'),
  };
}

const knowledgeBody = (workspaceId: string) => ({
  domain: 'knowledge',
  scope: 'workspace',
  workspace_id: workspaceId,
  slug: 'cache',
  title: '缓存知识',
  body_md: '缓存失效后 WAL',
  actor: 'codex',
  sources: [{ source_id: 's', source_type: 'agent', locator: 'issue:1', captured_at: 1, content_hash: '0123456789abcdef'.repeat(4), snapshot: 'verified' }],
  evidence: [{ source_id: 's', locator: 'issue:1' }],
});

describe('DELETE /api/workspaces/:id 移除工作空间', () => {
  it('数据库写入任务运行期间保留工作区，任务结束后允许移除', async () => {
    const wsId = await mkSpace('database-job');
    const activeJob = vi.spyOn(workspaceDbJobs, 'getActiveWorkspaceDbJob').mockReturnValueOnce({
      workspaceId: wsId, jobId: 'revert-test', kind: 'revert', status: 'running', stage: 'preflight',
      counts: {}, lastError: null, errorCode: null, result: null, backupPath: null, startedAt: Date.now(), finishedAt: null,
    });

    const refused = await request(app).delete(`/api/workspaces/${wsId}`).expect(409);
    expect(refused.body.error.code).toBe('WORKSPACE_DB_MIGRATING');
    expect(activeJob).toHaveBeenCalledWith(wsId);
    expect(getWorkspace(t.db, wsId)).not.toBeNull();
    await request(app).delete(`/api/workspaces/${wsId}`).expect(204);
  });

  it('空空间 → 204，列表移除且无孤儿', async () => {
    const wsId = await mkSpace('empty');
    const other = createWorkspace(t.db, { name: 'other', path: `${spaceDir}-other` }).id;

    const del = await request(app).delete(`/api/workspaces/${wsId}`);
    expect(del.status).toBe(204);
    expect(getWorkspace(t.db, wsId)).toBeNull();
    expect(counts(wsId)).toEqual({ issues: 0, sessions: 0, messages: 0, comments: 0 });
    // 未涉及的空间不受影响
    expect(getWorkspace(t.db, other)).not.toBeNull();
    expect((await request(app).get('/api/workspaces')).body.map((w: { id: string }) => w.id)).toEqual([other]);
  });

  it('任务+评论+已结束会话+消息 → 204，级联清空且无孤儿', async () => {
    const wsId = await mkSpace('withdata');
    const issueId = await mkIssue(wsId, '任务A');
    await mkIssue(wsId, '任务B');
    expect((await request(app).post(`/api/issues/${issueId}/comments`).send({ author: 'user', content: '评论' })).status).toBe(200);
    const sessionId = insertSessionRow(t.db, { workspace_id: wsId, issue_id: issueId, cli: 'fake', status: '已结束' });
    addMessage(t.db, { session_id: sessionId, role: 'user', content: 'hi' });
    addMessage(t.db, { session_id: sessionId, role: 'assistant', content: 'yo' });
    expect(counts(wsId)).toEqual({ issues: 2, sessions: 1, messages: 2, comments: 1 });

    const del = await request(app).delete(`/api/workspaces/${wsId}`);
    expect(del.status).toBe(204);
    expect(getWorkspace(t.db, wsId)).toBeNull();
    expect(counts(wsId)).toEqual({ issues: 0, sessions: 0, messages: 0, comments: 0 });
    expect((await request(app).get('/api/issues').query({ workspace: wsId })).status).toBe(404);
  });

  it('移除多层父子任务，保留其他工作区的父子关系', async () => {
    const wsId = await mkSpace('hierarchy');
    const parentId = await mkIssue(wsId, '父任务');
    const childId = await mkIssue(wsId, '子任务', parentId);
    await mkIssue(wsId, '孙任务', childId);
    const other = createWorkspace(t.db, { name: 'other', path: `${spaceDir}-other` }).id;
    const otherParent = await mkIssue(other, '其他工作区的父任务');
    const otherIssue = await mkIssue(other, '其他工作区的子任务', otherParent);

    const del = await request(app).delete(`/api/workspaces/${wsId}`);
    expect(del.status).toBe(204);
    expect(getWorkspace(t.db, wsId)).toBeNull();
    expect(counts(wsId).issues).toBe(0);
    expect(getIssue(t.db, otherIssue)).toMatchObject({ workspace_id: other, parent_issue_id: otherParent });
  });

  it('父子任务、历史会话、旧库知识一并移除，保留磁盘知识页', async () => {
    const wsId = createWorkspace(t.db, { name: 'all', path: spaceDir }).id;
    const parentId = await mkIssue(wsId, '父任务');
    await mkIssue(wsId, '子任务', parentId);
    insertSessionRow(t.db, { workspace_id: wsId, issue_id: null, cli: 'fake', status: '运行中' });
    createKnowledgePage(t.db, knowledgeBody(wsId));
    const docs = join(spaceDir, '.agentboard', 'Docs');
    mkdirSync(docs, { recursive: true });
    const pagePath = join(docs, 'cache.md');
    writeFileSync(pagePath, '# 知识页');

    const del = await request(app).delete(`/api/workspaces/${wsId}`);
    expect(del.status).toBe(204);
    expect(del.headers['x-knowledge-purged']).toBe('pages=1; revisions=1');
    expect(getWorkspace(t.db, wsId)).toBeNull();
    expect(counts(wsId)).toMatchObject({ issues: 0, sessions: 0 });
    expect(readFileSync(pagePath, 'utf8')).toBe('# 知识页');
  });
});

describe('DELETE /api/workspaces/:id 旧库知识清理', () => {
  const countIn = (sql: string, ...params: unknown[]): number => (t.db.prepare(sql).get(...params) as { n: number }).n;
  const state = (workspaceId: string) => ({
    pages: countIn('SELECT COUNT(*) AS n FROM knowledge_page WHERE workspace_id = ?', workspaceId),
    deletedPages: countIn("SELECT COUNT(*) AS n FROM knowledge_page WHERE workspace_id = ? AND status='deleted'", workspaceId),
    revisions: countIn(
      'SELECT COUNT(*) AS n FROM knowledge_revision r JOIN knowledge_page p ON p.id = r.page_id WHERE p.workspace_id = ?',
      workspaceId,
    ),
  });
  const ftsRows = (pageId: string) => countIn('SELECT COUNT(*) AS n FROM knowledge_fts WHERE page_id = ?', pageId);

  /** P2-01：占用/清除口径属旧库只读回退层——本组用例经 legacy repo 建页（REST 页走文件，无 db 行，不进占用） */
  function mkPage(workspaceId: string, slug: string): string {
    return createKnowledgePage(t.db, { ...knowledgeBody(workspaceId), slug, title: `页 ${slug}` }).id;
  }
  function softDeletePage(workspaceId: string, pageId: string, expectedRevision: number): void {
    const page = setKnowledgePageStatus(t.db, pageId, { scope: 'workspace', workspace_id: workspaceId }, expectedRevision, 'delete', 'user');
    expect(page.status).toBe('deleted');
  }

  it('占用口径单测：软删前计入，软删后页与其 revision 归零（行数不变、只改口径）', () => {
    const wsId = createWorkspace(t.db, { name: 'occupancy', path: spaceDir }).id;
    // 直建页必须逐字段内联：sources.source_type 靠上下文类型收窄成枚举，抽成公共常量会被推宽成 string
    const mkRepoPage = (slug: string) => createKnowledgePage(t.db, {
      scope: 'workspace',
      workspace_id: wsId,
      slug,
      title: `页 ${slug}`,
      body_md: '第一版',
      domain: 'knowledge',
      category: 'solved',
      actor: 'user',
      sources: [{ source_id: 's', source_type: 'agent', locator: 'issue:1', captured_at: 1, content_hash: '0123456789abcdef'.repeat(4), snapshot: 'verified' }],
      evidence: [{ source_id: 's', locator: 'issue:1' }],
    });
    const kept = mkRepoPage('kept');
    const doomed = mkRepoPage('doomed');
    reviseKnowledgePage(t.db, doomed.id, { scope: 'workspace', workspace_id: wsId }, 1, { body_md: '第二版', actor: 'user' });

    // 软删前：2 页 / 3 revision（kept 1 条 + doomed 2 条），两页 id 都点名
    const before = getWorkspaceKnowledgeOccupancy(t.db, wsId);
    expect(before.pages).toBe(2);
    expect(before.revisions).toBe(3);
    expect([...before.pageIds].sort()).toEqual([kept.id, doomed.id].sort());

    setKnowledgePageStatus(t.db, doomed.id, { scope: 'workspace', workspace_id: wsId }, 2, 'delete', 'user');

    // 软删后：只剩 kept 的 1 页 1 revision；doomed 的 3 条历史不再计入占用，也不再被点名
    const after = getWorkspaceKnowledgeOccupancy(t.db, wsId);
    expect(after).toEqual({ pages: 1, revisions: 1, pageIds: [kept.id] });
    // 口径变了但数据没动：软删页与其 revision 仍在库里，只有 delete-space 才硬删
    expect(state(wsId)).toEqual({ pages: 2, deletedPages: 1, revisions: 4 });
  });

  it('知识页已软删 → 204，页与 revision、FTS 幽灵行一并清除，历史不可变触发器原样复原', async () => {
    const wsId = await mkSpace('purged');
    const pageId = await mkPage(wsId, 'cache');
    await softDeletePage(wsId, pageId, 1);
    expect(state(wsId)).toEqual({ pages: 1, deletedPages: 1, revisions: 2 });

    const del = await request(app).delete(`/api/workspaces/${wsId}`);
    expect(del.status).toBe(204);
    // 将删除的计数必须可见（硬删不可逆；CLI 缺 --yes 根本不发这个请求）
    expect(del.headers['x-knowledge-purged']).toBe('pages=1; revisions=2');

    expect(getWorkspace(t.db, wsId)).toBeNull();
    expect(state(wsId)).toEqual({ pages: 0, deletedPages: 0, revisions: 0 });
    expect(ftsRows(pageId)).toBe(0);
    // 触发器是按 sqlite_master 原文建回的，历史保护仍然生效
    expect(
      t.db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name IN ('knowledge_revision_no_update','knowledge_revision_no_delete') ORDER BY name")
        .all(),
    ).toEqual([{ name: 'knowledge_revision_no_delete' }, { name: 'knowledge_revision_no_update' }]);
    const other = createWorkspace(t.db, { name: 'other', path: `${spaceDir}-other` }).id;
    const otherPage = await mkPage(other, 'other-page');
    expect(() => t.db.prepare('DELETE FROM knowledge_revision WHERE page_id = ?').run(otherPage)).toThrow(/immutable/i);
  });

  it('清除所有状态的旧库知识页、历史和 FTS，保留其他空间知识', async () => {
    const wsId = await mkSpace('mixed');
    const keptId = await mkPage(wsId, 'kept');
    const doomedId = await mkPage(wsId, 'doomed');
    await softDeletePage(wsId, doomedId, 1);
    const archivedId = mkPage(wsId, 'archived');
    setKnowledgePageStatus(t.db, archivedId, { scope: 'workspace', workspace_id: wsId }, 1, 'archive', 'user');
    const other = createWorkspace(t.db, { name: 'other', path: `${spaceDir}-other` }).id;
    const otherPageId = mkPage(other, 'other');

    const del = await request(app).delete(`/api/workspaces/${wsId}`);
    expect(del.status).toBe(204);
    expect(del.headers['x-knowledge-purged']).toBe('pages=3; revisions=5');
    expect(getWorkspace(t.db, wsId)).toBeNull();
    expect(state(wsId)).toEqual({ pages: 0, deletedPages: 0, revisions: 0 });
    expect([keptId, doomedId, archivedId].map(ftsRows)).toEqual([0, 0, 0]);
    expect(state(other)).toEqual({ pages: 1, deletedPages: 0, revisions: 1 });
    expect(ftsRows(otherPageId)).toBe(1);
  });
});
