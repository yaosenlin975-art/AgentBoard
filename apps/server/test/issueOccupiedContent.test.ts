import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createTestDb, type TestDb } from './helpers.js';
import { createWorkspace } from '../src/db/repos/workspace.js';
import { createApp } from '../src/index.js';

let t: TestDb;
let workspaceId: string;
let app: Express;

beforeEach(async () => {
  t = createTestDb();
  workspaceId = createWorkspace(t.db, { name: 'ws', path: 'D:\\ws' }).id;
  app = (await createApp({ db: t.db, refreshClisOnBoot: false })).app;
});

afterEach(() => t.cleanup());

async function seedClaimedIssue() {
  const created = await request(app).post('/api/issues')
    .send({ workspace_id: workspaceId, title: '原标题', description: '原描述' });
  expect(created.status).toBe(200);
  const claimed = await request(app).post(`/api/issues/${created.body.id}/claim`)
    .send({ workspace_id: workspaceId, agent_id: 'agent-a' });
  expect(claimed.status).toBe(200);
  return created.body as { id: string; description: string };
}

describe('占用中卡内容守卫', () => {
  it('非占用者带 agent_id 改内容 → 409 NOT_TASK_OWNER 且内容不变', async () => {
    const issue = await seedClaimedIssue();
    const denied = await request(app).patch(`/api/issues/${issue.id}`)
      .send({ agent_id: 'agent-b', description: 'x' });
    expect(denied.status).toBe(409);
    expect(denied.body.error).toMatchObject({ code: 'NOT_TASK_OWNER' });
    expect(denied.body.error.message).toBe('只有当前占用者（agent-a）或用户可修改占用中的卡内容');
    expect((await request(app).get(`/api/issues/${issue.id}`)).body.description).toBe('原描述');
  });

  it('不带 agent_id 放行；占用者放行；CAS 分支同样拒绝非占用者', async () => {
    const issue = await seedClaimedIssue();
    const legacy = await request(app).patch(`/api/issues/${issue.id}`).send({ description: 'x' });
    expect(legacy.status).toBe(200);
    const owner = await request(app).patch(`/api/issues/${issue.id}`)
      .send({ agent_id: 'agent-a', description: 'x' });
    expect(owner.status).toBe(200);
    const conflict = await request(app).patch(`/api/issues/${issue.id}`)
      .send({ workspace_id: workspaceId, agent_id: 'agent-b', description: 'y', expected_updated_at: owner.body.updated_at });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error).toMatchObject({ code: 'NOT_TASK_OWNER' });
    expect((await request(app).get(`/api/issues/${issue.id}`)).body.description).toBe('x');
  });
});
