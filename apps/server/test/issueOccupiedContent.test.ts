import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createTestDb, type TestDb } from './helpers.js';
import { createWorkspace } from '../src/db/repos/workspace.js';
import { createIssue } from '../src/db/repos/issue.js';
import { createApp } from '../src/index.js';

let t: TestDb;
let workspaceId: string;
let app: Express;

beforeEach(async () => {
  t = createTestDb();
  workspaceId = createWorkspace(t.db, { name: 'ws', path: 'D:\\ws' }).id;
  app = (await createApp({ db: t.db, refreshClisOnBoot: false })).app;
});

describe('任务文本编码校验', () => {
  it('建卡拒绝明显乱码，保留中文、emoji 和常规问号', async () => {
    const payload = { workspace_id: workspaceId, title: '版本?? 现在发布吗？🙂', description: '原文保留 ? 和 ??。' };
    for (const patch of [{ title: 'codegraph-indicator ? 4 ??????defineTool ???' }, { description: '内容\uFFFD' }]) {
      const response = await request(app).post('/api/issues').send({ ...payload, ...patch });
      expect(response.status).toBe(400);
      expect(response.body.error).toMatchObject({ code: 'VALIDATION_ERROR', message: expect.stringContaining('UTF-8') });
    }
    const listed = await request(app).get('/api/issues').query({ workspace: workspaceId });
    expect(listed.body).toEqual([]);
    const created = await request(app).post('/api/issues').send(payload);
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({ title: payload.title, description: payload.description });
  });

  it('已有乱码卡可读取、更新其他字段和修复标题', async () => {
    const issue = createIssue(t.db, { workspace_id: workspaceId, title: '?? /clear ????????', description: '原描述' });
    const url = `/api/issues/${issue.id}`;
    expect((await request(app).get(url)).body.title).toBe(issue.title);
    expect((await request(app).patch(url).send({ description: '新描述' })).status).toBe(200);
    expect((await request(app).patch(url).send({ title: '修复 /clear 在模型不可用时失败' })).body.title)
      .toBe('修复 /clear 在模型不可用时失败');
  });

  it('拒绝乱码改卡、评论、收尾、失败原因和变更日志，保留任务状态', async () => {
    const issue = await seedClaimedIssue();
    const url = `/api/issues/${issue.id}`;
    const actor = { workspace_id: workspaceId, agent_id: 'agent-a' };
    const logUrl = `/api/workspaces/${workspaceId}/changelog`;
    for (const response of [
      await request(app).patch(url).send({ ...actor, title: '???' }),
      await request(app).post(`${url}/comments`).send({ ...actor, content: '运行 ???' }),
      await request(app).post(`${url}/done`).send({ ...actor, notes: '验收 ???' }),
      await request(app).post(`${url}/fail`).send({ ...actor, reason: '原因 ???' }),
      await request(app).post(logUrl).send({ title: '日志', body_md: '???', change_type: '修复', actor: 'agent-a' }),
    ]) {
      expect(response.status).toBe(400);
      expect(response.body.error).toMatchObject({ code: 'VALIDATION_ERROR', message: expect.stringContaining('UTF-8') });
    }
    expect((await request(app).get(url)).body).toMatchObject({ title: '原标题', status: '进行中', claimed_by: 'agent-a' });
    expect((await request(app).get(`${url}/comments`)).body).toEqual([]);
  });

  it('编码损坏报错附带 PowerShell UTF-8 管道修复提示（KB-ENC-PS）', async () => {
    const response = await request(app).post('/api/issues')
      .send({ workspace_id: workspaceId, title: '中文标题变 ???', description: '描述' });
    expect(response.body.error).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: expect.stringMatching(/PowerShell.*OutputEncoding.*--title-stdin/),
    });
  });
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
