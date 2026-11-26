import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createTestDb, type TestDb } from './helpers.js';
import { createWorkspace } from '../src/db/repos/workspace.js';
import { listWorkspaceStatuses } from '../src/services/workspaceStatus.js';
import { listCommentsByIssue } from '../src/db/repos/comment.js';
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
    .send({ workspace_id: workspaceId, title: '任务', description: '描述' });
  expect(created.status).toBe(200);
  const claimed = await request(app).post(`/api/issues/${created.body.id}/claim`)
    .send({ workspace_id: workspaceId, agent_id: 'agent-a' });
  expect(claimed.status).toBe(200);
  const current = await request(app).get(`/api/issues/${created.body.id}`);
  expect(current.status).toBe(200);
  return current.body as { id: string; updated_at: number };
}

describe('POST /issues/:id/fail to_status', () => {
  it('流转到自定义 open 状态并释放占用，reason 落评论', async () => {
    const issue = await seedClaimedIssue();
    const customStatus = '等待用户拍板';
    const createdStatus = await request(app).post(`/api/workspaces/${workspaceId}/statuses`)
      .send({ name: customStatus, kind: 'open' });
    expect(createdStatus.status).toBe(201);
    expect(listWorkspaceStatuses(t.db, workspaceId).some((row) => row.name === customStatus && row.kind === 'open')).toBe(true);

    const failed = await request(app).post(`/api/issues/${issue.id}/fail`)
      .send({ workspace_id: workspaceId, agent_id: 'agent-a', reason: '需要人工决策', to_status: customStatus });
    expect(failed.status).toBe(200);
    expect(failed.body).toMatchObject({ status: customStatus, claimed_by: null });
    expect(listCommentsByIssue(t.db, issue.id)).toMatchObject([{ author: 'agent:agent-a', content: '需要人工决策' }]);
  });

  it('review 目标 400 INVALID_FAIL_TARGET，卡零写入', async () => {
    const issue = await seedClaimedIssue();
    const failed = await request(app).post(`/api/issues/${issue.id}/fail`)
      .send({ workspace_id: workspaceId, agent_id: 'agent-a', reason: '原因', to_status: '待验收' });
    expect(failed.status).toBe(400);
    expect(failed.body.error).toMatchObject({ code: 'INVALID_FAIL_TARGET' });
    expect(failed.body.error.message).toContain('待规划');
    const current = await request(app).get(`/api/issues/${issue.id}`);
    expect(current.body).toMatchObject({ status: '进行中', claimed_by: 'agent-a', updated_at: issue.updated_at });
    expect(listCommentsByIssue(t.db, issue.id)).toHaveLength(0);
  });

  it('未定义目标 400 INVALID_FAIL_TARGET，卡零写入', async () => {
    const issue = await seedClaimedIssue();
    const failed = await request(app).post(`/api/issues/${issue.id}/fail`)
      .send({ workspace_id: workspaceId, agent_id: 'agent-a', reason: '原因', to_status: '不存在状态' });
    expect(failed.status).toBe(400);
    expect(failed.body.error).toMatchObject({ code: 'INVALID_FAIL_TARGET' });
    const current = await request(app).get(`/api/issues/${issue.id}`);
    expect(current.body).toMatchObject({ status: '进行中', claimed_by: 'agent-a', updated_at: issue.updated_at });
  });

  it('缺省 to_status 逐字保持待规划', async () => {
    const issue = await seedClaimedIssue();
    const failed = await request(app).post(`/api/issues/${issue.id}/fail`)
      .send({ workspace_id: workspaceId, agent_id: 'agent-a', reason: '依赖缺失' });
    expect(failed.status).toBe(200);
    expect(failed.body).toMatchObject({ status: '待规划', claimed_by: null });
  });
});
