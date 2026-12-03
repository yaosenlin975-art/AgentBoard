/**
 * HOME-02（卡 12aa03a4）：系统管理 owner-only；`/api/workspaces` 暴露 `can_manage`。
 * 真库 + 真实 HTTP；默认无身份头 = `user`（工作区 owner），角色行直接落中心库。
 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import type { AgentAdapter } from '@agentboard/adapters';
import { createTestDb, type TestDb, issuePayload } from './helpers.js';
import { FakeAdapter } from './fakeAdapter.js';
import { createApp } from '../src/index.js';
import { createWorkspace } from '../src/db/repos/workspace.js';

describe('system scope permissions (HOME-02)', () => {
  let t: TestDb;
  let app: Express;
  let dirs: string[];
  let ws: string;

  const addMember = (workspaceId: string, actor: string, role: 'member' | 'viewer'): void => {
    const now = Date.now();
    t.db.prepare(
      `INSERT INTO workspace_member (id, workspace_id, actor_id, role, created_at, updated_at)
       VALUES (?,?,?,?,?,?)`,
    ).run(randomUUID(), workspaceId, actor, role, now, now);
  };
  const newWorkspace = (name: string): string => {
    const dir = mkdtempSync(join(tmpdir(), 'agentboard-home-perm-'));
    dirs.push(dir);
    return createWorkspace(t.db, { name, path: dir }).id;
  };
  const createSystem = async (name: string): Promise<string> => {
    const res = await request(app).post(`/api/workspaces/${ws}/systems`).send({ name });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return (res.body as { id: string }).id;
  };
  const createIssue = async (title: string, extra: Record<string, unknown> = {}): Promise<string> => {
    const res = await request(app).post('/api/issues').send(issuePayload(ws, { title, ...extra }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body as { id: string }).id;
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
    ws = newWorkspace('权限空间');
    addMember(ws, 'agent:member', 'member');
    addMember(ws, 'agent:viewer', 'viewer');
  });

  afterEach(() => {
    t.cleanup();
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  it('exposes can_manage from workspace role and scopes workspace listing by membership', async () => {
    const other = newWorkspace('仅 owner 空间');
    const ownerRes = await request(app).get('/api/workspaces').query({ include_archived: 'true' });
    const ownerView = ownerRes.body as Array<{ id: string; can_manage: boolean }>;
    expect(ownerView.map(row => row.id).sort()).toEqual([other, ws].sort());
    expect(ownerView.find(row => row.id === ws)?.can_manage).toBe(true);

    const memberRes = await request(app).get('/api/workspaces').set('X-AgentBoard-Actor', 'agent:member');
    const memberView = memberRes.body as Array<{ id: string; can_manage: boolean }>;
    expect(memberView.map(row => row.id)).toEqual([ws]);
    expect(memberView.find(row => row.id === ws)?.can_manage).toBe(false);

    const viewerRes = await request(app).get('/api/workspaces').set('X-AgentBoard-Actor', 'agent:viewer');
    expect((viewerRes.body as Array<{ id: string }>).map(row => row.id)).toEqual([ws]);

    const strangerRes = await request(app).get('/api/workspaces').set('X-AgentBoard-Actor', 'agent:nobody');
    expect(strangerRes.status).toBe(200);
    expect(strangerRes.body).toEqual([]);

    const memberPage = await request(app).get('/api/workspaces').query({ limit: 1 }).set('X-AgentBoard-Actor', 'agent:member');
    expect((memberPage.body as { items: Array<{ id: string }>; next_offset: number | null }).items.map(row => row.id)).toEqual([ws]);
    expect(memberPage.body.next_offset).toBeNull();
  });

  it('allows owner and rejects member / viewer / non-member for system writes', async () => {
    const systemId = await createSystem('owner 系统');

    const forbidden = await request(app).post(`/api/workspaces/${ws}/systems`).set('X-AgentBoard-Actor', 'agent:member').send({ name: 'member 系统' });
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.error.code).toBe('ROLE_FORBIDDEN');

    const viewer = await request(app).put(`/api/workspaces/${ws}/systems/current`).set('X-AgentBoard-Actor', 'agent:viewer').send({ system_id: systemId });
    expect(viewer.status).toBe(403);
    expect(viewer.body.error.code).toBe('ROLE_FORBIDDEN');

    const patch = await request(app).patch(`/api/workspaces/${ws}/systems/${systemId}`).set('X-AgentBoard-Actor', 'agent:member').send({ name: '新名' });
    expect(patch.status).toBe(403);
    expect(patch.body.error.code).toBe('ROLE_FORBIDDEN');

    const remove = await request(app).delete(`/api/workspaces/${ws}/systems/${systemId}`).set('X-AgentBoard-Actor', 'agent:member');
    expect(remove.status).toBe(403);
    expect(remove.body.error.code).toBe('ROLE_FORBIDDEN');

    const stranger = await request(app).post(`/api/workspaces/${ws}/systems`).set('X-AgentBoard-Actor', 'agent:nobody').send({ name: '陌生人' });
    expect(stranger.status).toBe(403);
    expect(stranger.body.error.code).toBe('WORKSPACE_FORBIDDEN');

    const ownerSet = await request(app).put(`/api/workspaces/${ws}/systems/current`).send({ system_id: systemId });
    expect(ownerSet.status).toBe(200);
    expect(ownerSet.body.current_system_id).toBe(systemId);
    const systemsRes = await request(app).get(`/api/workspaces/${ws}/systems`);
    expect((systemsRes.body as Array<{ id: string }>).map(row => row.id)).toEqual([systemId]);
  });

  it('gates task classification behind owner', async () => {
    const systemId = await createSystem('归类系统');
    const issue = await createIssue('已归类卡', { system_id: systemId });

    const memberCreate = await request(app).post('/api/issues').set('X-AgentBoard-Actor', 'agent:member').send(issuePayload(ws, { title: '成员归类', system_id: systemId }));
    expect(memberCreate.status).toBe(403);
    expect(memberCreate.body.error.code).toBe('ROLE_FORBIDDEN');

    const memberPatch = await request(app).patch(`/api/issues/${issue}`).set('X-AgentBoard-Actor', 'agent:member').send({ system_id: null });
    expect(memberPatch.status).toBe(403);
    expect(memberPatch.body.error.code).toBe('ROLE_FORBIDDEN');

    const viewerPatch = await request(app).patch(`/api/issues/${issue}`).set('X-AgentBoard-Actor', 'agent:viewer').send({ system_id: systemId });
    expect(viewerPatch.status).toBe(403);
    expect(viewerPatch.body.error.code).toBe('ROLE_FORBIDDEN');

    const strangerPatch = await request(app).patch(`/api/issues/${issue}`).set('X-AgentBoard-Actor', 'agent:nobody').send({ system_id: null });
    expect(strangerPatch.status).toBe(403);
    expect(strangerPatch.body.error.code).toBe('WORKSPACE_FORBIDDEN');

    const ownerPatch = await request(app).patch(`/api/issues/${issue}`).send({ system_id: null });
    expect(ownerPatch.status).toBe(200);
    expect((ownerPatch.body as { system_id: string | null }).system_id).toBeNull();
  });
});
