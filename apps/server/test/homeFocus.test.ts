/**
 * HOME-FOCUS（卡 014e3dc3）：跨工作区个人重点 + 决策队列系统标注。
 * 真库 + 真实 HTTP（supertest），不 mock 仓储层。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import type { AgentAdapter } from '@agentboard/adapters';
import { createTestDb, issuePayload, type TestDb } from './helpers.js';
import { FakeAdapter } from './fakeAdapter.js';
import { createApp } from '../src/index.js';
import { createWorkspace } from '../src/db/repos/workspace.js';
import { claimIssue } from '../src/services/claim.js';

interface FocusItem {
  issue_id: string;
  workspace_id: string;
  workspace_name: string;
  title: string;
  status: string;
  system_id: string | null;
  system_name: string | null;
  sort_order: number;
}

interface Candidate {
  issue_id: string;
  workspace_id: string;
  workspace_name: string;
  title: string;
  system_name: string | null;
}

describe('home focus (HOME-FOCUS)', () => {
  let t: TestDb;
  let app: Express;
  let dirs: string[];
  let ws: string;

  const focusPath = '/api/home/focus';
  const newWorkspace = (name: string, ownerActor = 'user'): string => {
    const dir = mkdtempSync(join(tmpdir(), 'agentboard-home-focus-'));
    dirs.push(dir);
    const id = createWorkspace(t.db, { name, path: dir }).id;
    if (ownerActor !== 'user') {
      t.db.prepare('DELETE FROM workspace_member WHERE workspace_id=? AND actor_id=?').run(id, 'user');
      const now = Date.now();
      t.db.prepare(
        `INSERT INTO workspace_member (id, workspace_id, actor_id, role, created_at, updated_at)
          VALUES (?, ?, ?, 'owner', ?, ?)`,
      ).run(randomUUID(), id, ownerActor, now, now);
    }
    return id;
  };
  const createIssue = async (title: string, extra: Record<string, unknown> = {}, workspaceId = ws): Promise<string> => {
    const res = await request(app).post('/api/issues').send(issuePayload(workspaceId, { title, ...extra }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body as { id: string }).id;
  };
  const createSystem = async (name: string): Promise<string> => {
    const res = await request(app).post(`/api/workspaces/${ws}/systems`).send({ name });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return (res.body as { id: string }).id;
  };
  const addMember = (workspaceId: string, actor: string, role: 'owner' | 'member' | 'viewer'): void => {
    const now = Date.now();
    t.db.prepare(
      `INSERT OR IGNORE INTO workspace_member (id, workspace_id, actor_id, role, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(randomUUID(), workspaceId, actor, role, now, now);
  };
  const addFocus = async (issueId: string, actor?: string): Promise<FocusItem> => {
    const req = request(app).post(focusPath).send({ issue_id: issueId });
    const res = actor === undefined ? await req : await req.set('X-AgentBoard-Actor', actor);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.item as FocusItem;
  };
  const listFocus = async (actor?: string): Promise<FocusItem[]> => {
    const req = request(app).get(focusPath);
    const res = actor === undefined ? await req : await req.set('X-AgentBoard-Actor', actor);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.items as FocusItem[];
  };

  beforeEach(async () => {
    t = createTestDb();
    dirs = [];
    const adapter = new FakeAdapter();
    const created = await createApp({
      db: t.db,
      getAdapter: (id: string): AgentAdapter => {
        if (id === 'fake') return adapter;
        throw new Error(`未知适配器 id: ${id}`);
      },
      adapters: [adapter],
      refreshClisOnBoot: false,
    });
    app = created.app;
    ws = newWorkspace('重点空间');
  });

  afterEach(() => {
    t.cleanup();
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  it('adds, lists, reorders and removes focus per user', async () => {
    const first = await createIssue('重点一');
    const second = await createIssue('重点二');
    const third = await createIssue('重点三');

    const added = await addFocus(first);
    expect(added).toMatchObject({
      issue_id: first,
      workspace_id: ws,
      workspace_name: '重点空间',
      title: '重点一',
      sort_order: 1,
    });
    await addFocus(second);
    await addFocus(third);

    // 重复加入幂等，不产生第二行
    const duplicate = await addFocus(first);
    expect(duplicate.sort_order).toBe(1);
    expect(await listFocus()).toHaveLength(3);

    const reordered = await request(app).put(`${focusPath}/order`)
      .send({ issue_ids: [third, first, second] });
    expect(reordered.status).toBe(200);
    expect((reordered.body.items as FocusItem[]).map(row => row.issue_id))
      .toEqual([third, first, second]);
    expect((await listFocus()).map(row => row.sort_order)).toEqual([1, 2, 3]);

    // 未传的既有项附在末尾，其余顺序保留
    await request(app).put(`${focusPath}/order`).send({ issue_ids: [second, first] });
    expect((await listFocus()).map(row => row.issue_id)).toEqual([second, first, third]);

    const removed = await request(app).delete(`${focusPath}/${third}`);
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({ issue_id: third });
    expect((await listFocus()).map(row => row.issue_id)).toEqual([second, first]);
    const missing = await request(app).delete(`${focusPath}/${third}`);
    expect(missing.status).toBe(404);

    const badOrder = await request(app).put(`${focusPath}/order`).send({ issue_ids: 'nope' });
    expect(badOrder.status).toBe(400);
  });

  it('isolates focus rows by actor and only projects accessible active open issues', async () => {
    const mine = await createIssue('我的重点');
    addMember(ws, 'agent:a', 'viewer');
    addMember(ws, 'agent:b', 'viewer');
    const inaccessible = newWorkspace('他人空间', 'agent:other');
    addMember(inaccessible, 'agent:a', 'viewer');
    const otherIssue = await createIssue('他人重点', {}, inaccessible);
    await addFocus(mine, 'agent:a');
    await addFocus(mine, 'agent:b');
    await addFocus(otherIssue, 'agent:a');

    expect((await listFocus('agent:a')).map(row => row.issue_id)).toEqual([mine, otherIssue]);
    expect((await listFocus('agent:b')).map(row => row.issue_id)).toEqual([mine]);
    expect(await listFocus('agent:anonymous')).toEqual([]);

    // agent:a 重排不影响 agent:b
    const reordered = await request(app).put(`${focusPath}/order`)
      .set('X-AgentBoard-Actor', 'agent:a')
      .send({ issue_ids: [otherIssue, mine] });
    expect(reordered.status).toBe(200);
    expect((await listFocus('agent:b')).map(row => row.issue_id)).toEqual([mine]);
    // 无身份头沿用默认 user，不串到 agent 身份
    expect(await listFocus()).toEqual([]);
  });

  it('excludes closed and archived issues, and validates inaccessible focus adds', async () => {
    const closed = await createIssue('已关闭重点');
    const close = await request(app).patch(`/api/issues/${closed}`).send({ status: '已关闭' });
    expect(close.status, JSON.stringify(close.body)).toBe(200);
    const denied = await request(app).post(focusPath).send({ issue_id: closed });
    expect(denied.status).toBe(409);
    expect(denied.body.error.code).toBe('FOCUS_ISSUE_CLOSED');

    const deprecated = await createIssue('已废弃重点');
    const deprecate = await request(app).patch(`/api/issues/${deprecated}`).send({ status: '已废弃' });
    expect(deprecate.status, JSON.stringify(deprecate.body)).toBe(200);
    const deprecatedDenied = await request(app).post(focusPath).send({ issue_id: deprecated });
    expect(deprecatedDenied.status).toBe(409);
    expect(deprecatedDenied.body.error.code).toBe('FOCUS_ISSUE_CLOSED');

    const missing = await request(app).post(focusPath).send({ issue_id: 'no-such-issue' });
    expect(missing.status).toBe(404);

    const foreign = newWorkspace('只读外部区', 'agent:foreign');
    const foreignIssue = await createIssue('外部任务', {}, foreign);
    const forbidden = await request(app).post(focusPath).send({ issue_id: foreignIssue });
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.error.code).toBe('WORKSPACE_FORBIDDEN');

    const active = await createIssue('仍可见重点');
    await addFocus(active);
    const viewer = 'agent:focus-viewer';
    addMember(ws, viewer, 'viewer');
    const viewerIssue = await createIssue('只读成员重点');
    await addFocus(viewerIssue, viewer);
    expect((await listFocus(viewer)).map(row => row.issue_id)).toEqual([viewerIssue]);
    // 失权后既存重点静默退出投影
    t.db.prepare('DELETE FROM workspace_member WHERE workspace_id=? AND actor_id=?').run(ws, viewer);
    expect(await listFocus(viewer)).toEqual([]);
    const archive = await request(app).patch(`/api/workspaces/${ws}`).send({ archived: true, reason: '测试' });
    expect(archive.status, JSON.stringify(archive.body)).toBe(200);
    expect(await listFocus()).toEqual([]);
    const candidates = await request(app).get(`${focusPath}/candidates`);
    expect(candidates.status).toBe(200);
    expect(candidates.body.items).toEqual([]);
  });

  it('lists open candidates across accessible workspaces with system names', async () => {
    const system = await createSystem('交付系统');
    const inSystem = await createIssue('系统内候选', { system_id: system });
    const otherWs = newWorkspace('候选第二区');
    const otherIssue = await createIssue('第二区候选', {}, otherWs);
    const closed = await createIssue('已关闭候选');
    await request(app).patch(`/api/issues/${closed}`).send({ status: '已关闭' });

    const res = await request(app).get(`${focusPath}/candidates`);
    expect(res.status).toBe(200);
    expect(res.body.items as Candidate[]).toEqual([
      expect.objectContaining({ issue_id: inSystem, workspace_name: '重点空间', system_name: '交付系统' }),
      expect.objectContaining({ issue_id: otherIssue, workspace_name: '候选第二区', system_name: null }),
    ]);
  });

  it('exposes the focused issue system id on decision list items', async () => {
    const system = await createSystem('决策系统');
    const issue = await createIssue('决策系统卡', { system_id: system });
    const claimed = claimIssue(t.db, issue, 'fake-agent', null);
    const asked = await request(app).post(`/api/issues/${issue}/ask`).send({
      agent_id: 'fake-agent',
      fence: claimed.claim_fence,
      question: '继续还是停止？',
      options: [
        { label: '继续', consequence: '继续执行' },
        { label: '停止', consequence: '停在检查点' },
      ],
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    const decisionId = (asked.body as { decision: { id: string } }).decision.id;

    const list = await request(app).get(`/api/decisions?workspace_id=${ws}`);
    expect(list.status).toBe(200);
    const item = (list.body.decisions as Array<{ id: string; issue_system_id?: string | null }>)
      .find(row => row.id === decisionId);
    expect(item?.issue_system_id).toBe(system);
  });
});
