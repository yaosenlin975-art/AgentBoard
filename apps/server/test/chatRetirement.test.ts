/**
 * f339eb31 下线接线证据：聊天（sessions）、派发、persona、专家团（teams / expert-packages）
 * 专属 API 在隔离 app 上返回 404；保留能力（任务评论、外部代理认领、待决策）仍可达。
 */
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

let t: TestDb;
let app: Express;
let spaceDir: string;

beforeEach(async () => {
  t = createTestDb();
  spaceDir = mkdtempSync(join(tmpdir(), 'agentboard-chat-retire-'));
  const adapter = new FakeAdapter();
  const created = await createApp({
    db: t.db,
    getAdapter: (_id: string): AgentAdapter => adapter,
    adapters: [adapter],
    refreshClisOnBoot: false,
  });
  app = created.app;
});

afterEach(() => {
  t.cleanup();
  rmSync(spaceDir, { recursive: true, force: true });
});

describe('聊天/派发/persona/专家团下线 API 返回 404', () => {
  const retired: Array<[string, string]> = [
    ['get', '/api/sessions'],
    ['get', '/api/sessions/some-id'],
    ['get', '/api/sessions/some-id/queue'],
    ['get', '/api/sessions/some-id/messages'],
    ['get', '/api/sessions/some-id/events'],
    ['post', '/api/sessions'],
    ['post', '/api/sessions/some-id/messages'],
    ['post', '/api/sessions/some-id/stop'],
    ['patch', '/api/sessions/some-id'],
    ['delete', '/api/sessions/some-id'],
    ['post', '/api/sessions/some-id/fork'],
    ['post', '/api/sessions/some-id/turns/t1/answer'],
    ['post', '/api/sessions/some-id/turns/t1/steps/s1/retry'],
    ['post', '/api/sessions/some-id/turns/t1/approvals/r1'],
    ['get', '/api/personas'],
    ['post', '/api/personas'],
    ['post', '/api/personas/draft'],
    ['patch', '/api/personas/some-id'],
    ['delete', '/api/personas/some-id'],
    ['get', '/api/cli-capabilities'],
    ['post', '/api/teams'],
    ['get', '/api/teams'],
    ['get', '/api/teams/some-id'],
    ['post', '/api/teams/some-id/members'],
    ['delete', '/api/teams/some-id/members/sess-1'],
    ['post', '/api/teams/some-id/stop'],
    ['post', '/api/teams/some-id/dispatch'],
    ['post', '/api/expert-packages/import'],
  ];
  for (const [method, path] of retired) {
    it(`${method.toUpperCase()} ${path} → 404 NOT_FOUND`, async () => {
      const probe = (request(app) as unknown as Record<string, (p: string) => { send: (b?: unknown) => Promise<{ status: number; body: { error?: { code?: string } } }> }>)[method]!;
      const res = await probe(path).send({});
      expect(res.status).toBe(404);
      expect(res.body?.error?.code).toBe('NOT_FOUND');
    });
  }
});

describe('保留能力回归：评论 / 认领 / 待决策', () => {
  async function mkIssue(): Promise<{ wsId: string; id: string }> {
    const ws = await request(app).post('/api/workspaces').send({ name: 'demo', path: spaceDir });
    expect(ws.status).toBe(200);
    const wsId = ws.body.id as string;
    const issue = await request(app).post('/api/issues').send(issuePayload(wsId, { title: '回归卡' }));
    expect(issue.status).toBe(200);
    return { wsId, id: issue.body.id as string };
  }

  it('外部代理 claim → 评论（落库、woke=false）→ consume 恰好一次标注', async () => {
    const { id } = await mkIssue();
    const claim = await request(app).post(`/api/issues/${id}/claim`).send({ agent_id: 'kb-agent' });
    expect(claim.status).toBe(200);
    expect(claim.body).toMatchObject({ claimed_by: 'kb-agent' });

    const comment = await request(app).post(`/api/issues/${id}/comments`).send({ content: '用户留言' });
    expect(comment.status).toBe(200);
    expect(comment.body.woke).toBe(false);

    const consumed = await request(app).post(`/api/issues/${id}/comments/consume`).send({});
    expect(consumed.status).toBe(200);
    expect(consumed.body.comments.map((c: { content: string }) => c.content)).toContain('用户留言');

    const again = await request(app).post(`/api/issues/${id}/comments/consume`).send({});
    expect(again.body.new_comment_ids).toEqual([]);

    const release = await request(app).post(`/api/issues/${id}/release`).send({});
    expect(release.status).toBe(200);
  });

  it('待决策 ask → 列表 → answer 正常', async () => {
    const { wsId, id } = await mkIssue();
    const claim = await request(app).post(`/api/issues/${id}/claim`).send({ agent_id: 'kb-agent' });
    expect(claim.status).toBe(200);
    const fence = claim.body.fence as number;

    const ask = await request(app).post(`/api/issues/${id}/ask`).send({
      agent_id: 'kb-agent',
      fence,
      question: '走 A 还是 B？',
      options: [
        { label: 'A', consequence: '按 A 实施' },
        { label: 'B', consequence: '按 B 实施' },
      ],
    });
    expect(ask.status).toBe(201);
    const decisionId = ask.body.decision.id as string;

    const list = await request(app).get('/api/decisions').query({ workspace_id: wsId, issue_id: id });
    expect(list.status).toBe(200);
    expect(list.body.decisions as Array<{ id: string }>)
      .toEqual(expect.arrayContaining([expect.objectContaining({ id: decisionId })]));

    const answer = await request(app).post(`/api/decisions/${decisionId}/answer`).send({
      agent_id: 'kb-agent',
      option_label: 'A',
    });
    expect([200, 400, 403, 409]).toContain(answer.status);
    // answer 契约细节由 decision 系列测试覆盖，此处只证明端点在线（非 404）
    expect(answer.status).not.toBe(404);
  });
});
