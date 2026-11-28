import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { WebSocket, type WebSocket as WsClient } from 'ws';
import type { Express } from 'express';
import type { AgentAdapter } from '@agentboard/adapters';
import type { ServerWsEvent, WsEvent } from '@agentboard/shared';
import { createTestDb, type TestDb, issuePayload } from './helpers.js';
import { FakeAdapter, settle } from './fakeAdapter.js';
import { createApp, type CreatedApp } from '../src/index.js';

let t: TestDb;
let adapter: FakeAdapter;
let created: CreatedApp;
let app: Express;
let spaceDir: string;

function fakeResolver(id: string): AgentAdapter {
  if (id === 'fake' || id === 'codebuddy') return adapter;
  throw new Error(`未知适配器 id: ${id}`);
}

beforeEach(async () => {
  t = createTestDb();
  adapter = new FakeAdapter();
  spaceDir = mkdtempSync(join(tmpdir(), 'agentboard-space-'));
  // 夹具空间做成真 git 仓库：否则每个 done 都会按 GIT-ON-DONE 落「跳过自动提交」系统评论，污染评论/WS 断言
  execFileSync('git', ['init', '-q'], { cwd: spaceDir, windowsHide: true });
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

/** 建工作空间（合法目录），返回 id */
async function mkSpace(name = 'demo'): Promise<string> {
  const res = await request(app).post('/api/workspaces').send({ name, path: spaceDir });
  expect(res.status).toBe(200);
  return res.body.id as string;
}

async function mkIssue(workspaceId: string, title = '任务'): Promise<Record<string, unknown>> {
  const res = await request(app)
    .post('/api/issues')
    .send({ workspace_id: workspaceId, title, description: '描述', priority: '高', labels: ['p1'] });
  expect(res.status).toBe(200);
  return res.body as Record<string, unknown>;
}

describe('workspaces', () => {
  it('POST 建空间（目录存在）→ GET 列表 → DELETE → 级联清空', async () => {
    const res = await request(app).post('/api/workspaces').send({ name: 'demo', path: spaceDir });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: 'demo', path: spaceDir });
    expect(typeof res.body.id).toBe('string');
    expect(typeof res.body.created_at).toBe('number');

    const list = await request(app).get('/api/workspaces');
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(1);

    const del = await request(app).delete(`/api/workspaces/${res.body.id}`);
    expect(del.status).toBe(204);
    expect((await request(app).get('/api/workspaces')).body).toHaveLength(0);
  });

  it('POST path 不存在/不是目录 → 400；缺 name → 400', async () => {
    const bad = await request(app).post('/api/workspaces').send({ name: 'x', path: 'D:\\no\\such\\dir' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('VALIDATION_ERROR');

    const missing = await request(app).post('/api/workspaces').send({ path: spaceDir });
    expect(missing.status).toBe(400);
  });

  it('name 留空 → 从 path basename 兜底：D:\\a\\b\\my-project → my-project', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'agentboard-wsname-'));
    const dir = join(parent, 'my-project');
    mkdirSync(dir);
    try {
      const res = await request(app).post('/api/workspaces').send({ name: '', path: dir });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ name: 'my-project', path: dir });
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it('name 留空且 path 带尾部反斜杠：D:\\a\\b\\my-project\\ → my-project', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'agentboard-wsname-'));
    const dir = join(parent, 'my-project');
    mkdirSync(dir);
    try {
      const res = await request(app).post('/api/workspaces').send({ name: '', path: dir + '\\' });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ name: 'my-project', path: dir + '\\' });
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it('DELETE 不存在 → 404', async () => {
    const res = await request(app).delete('/api/workspaces/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});

describe('issues 全生命周期', () => {
  it('POST → GET 列表 → PATCH 字段 → DELETE', async () => {
    const wsId = await mkSpace();
    const issue = await mkIssue(wsId);
    expect(issue).toMatchObject({
      workspace_id: wsId,
      title: '任务',
      description: '描述',
      priority: '高',
      labels: ['p1'],
      status: '待规划',
      claimed_by: null,
      session_id: null,
    });

    const list = await request(app).get(`/api/issues?workspace=${wsId}`);
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0].id).toBe(issue.id);

    // GET /api/issues/:id（kb show 依赖）：返回单条完整字段；未知 id → 404
    const one = await request(app).get(`/api/issues/${issue.id}`);
    expect(one.status).toBe(200);
    expect(one.body).toMatchObject({ id: issue.id, workspace_id: wsId, title: '任务', priority: '高' });
    const missing = await request(app).get('/api/issues/no-such-id');
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({ error: { code: 'NOT_FOUND', message: '任务不存在' } });

    const patched = await request(app)
      .patch(`/api/issues/${issue.id}`)
      .send({ title: '改名', labels: ['a', 'b'], sort_order: 2 });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ title: '改名', labels: ['a', 'b'], sort_order: 2 });

    const del = await request(app).delete(`/api/issues/${issue.id}`);
    expect(del.status).toBe(204);
    expect((await request(app).get(`/api/issues?workspace=${wsId}`)).body).toHaveLength(0);
  });

  it('校验与 404：workspace 不存在 → 404；缺参数 → 400；PATCH 空体 → 400；未知 id → 404', async () => {
    const res = await request(app).post('/api/issues').send(issuePayload('nope', { title: 'x' }));
    expect(res.status).toBe(404);

    const noQuery = await request(app).get('/api/issues');
    expect(noQuery.status).toBe(400);

    const badQuery = await request(app).get('/api/issues?workspace=nope');
    expect(badQuery.status).toBe(404);

    const wsId = await mkSpace();
    const issue = await mkIssue(wsId);
    const empty = await request(app).patch(`/api/issues/${issue.id}`).send({});
    expect(empty.status).toBe(400);

    const missing = await request(app).patch('/api/issues/nope').send({ title: 'x' });
    expect(missing.status).toBe(404);
  });

  // CARD-FACE：服务端是空描述校验唯一权威；allow_empty 是唯一逃生口
  it('建卡空描述 → 400 且提示验收标准；纯空白 / 只有模板段名同判空；allow_empty=true 放行；描述很短但有正文不算空', async () => {
    const wsId = await mkSpace();

    for (const description of [undefined, '', '   ', '验收标准：', '# 目标\n\n## 验收\n']) {
      const res = await request(app).post('/api/issues').send({ workspace_id: wsId, title: '空面卡', description });
      expect(res.status).toBe(400);
      expect(res.body.error.message).toContain('描述不能为空');
      expect(res.body.error.message).toContain('验收标准');
    }

    const allowed = await request(app)
      .post('/api/issues')
      .send({ workspace_id: wsId, title: '纯父卡', allow_empty: true });
    expect(allowed.status).toBe(200);
    expect(allowed.body).toMatchObject({ title: '纯父卡', description: '' });

    const short = await request(app).post('/api/issues').send({ workspace_id: wsId, title: '短描述卡', description: '修一个按钮' });
    expect(short.status).toBe(200);
    expect(short.body).toMatchObject({ description: '修一个按钮' });
  });

  // CREATE-STATUS：建卡初始状态仅待规划 / 待验收；待验收必须同时填验收标准
  it('建卡 status：待验收+验收标准 → 待验收且无占用无评论；待验收空面 → 400；非法状态 → 400 点名允许值且不建卡；缺省 → 待规划', async () => {
    const wsId = await mkSpace();

    const accepted = await request(app)
      .post('/api/issues')
      .send({ workspace_id: wsId, title: '建卡即待验收', description: '验收标准：GET 详情返回待验收', status: '待验收' });
    expect(accepted.status).toBe(200);
    expect(accepted.body).toMatchObject({ status: '待验收', claimed_by: null, comment_count: 0 });
    const shown = await request(app).get(`/api/issues/${accepted.body.id}`);
    expect(shown.body).toMatchObject({ status: '待验收', claimed_by: null, comment_count: 0 });

    // 显式空面 + 待验收：验证的正是「空描述被拒」语义，不使用 issuePayload（其默认 allow_empty）
    const noFace = await request(app).post('/api/issues').send({ workspace_id: wsId, title: '待验收无面', status: '待验收' });
    expect(noFace.status).toBe(400);
    expect(noFace.body.error.message).toContain('验收标准');

    const before = (await request(app).get(`/api/issues?workspace=${wsId}`)).body.length;
    for (const status of ['进行中', '已关闭']) {
      const bad = await request(app).post('/api/issues').send({ workspace_id: wsId, title: '非法状态', description: '正文', status });
      expect(bad.status).toBe(400);
      expect(bad.body.error.message).toContain('待规划');
      expect(bad.body.error.message).toContain('待验收');
    }
    expect((await request(app).get(`/api/issues?workspace=${wsId}`)).body.length).toBe(before);

    const dflt = await mkIssue(wsId, '默认状态卡');
    expect(dflt.status).toBe('待规划');
  });

  it('claim：占用登记（session_id=null）→ 状态进行中；重复 claim 409；PATCH status 占用中 409、字段放行；release 回待规划 + system 评论', async () => {
    const wsId = await mkSpace();
    const issue = await mkIssue(wsId);
    const id = issue.id as string;

    const claim = await request(app).post(`/api/issues/${id}/claim`).send({ agent_id: 'kb-agent' });
    expect(claim.status).toBe(200);
    expect(claim.body).toMatchObject({ status: '进行中', claimed_by: 'kb-agent', session_id: null });

    const dup = await request(app).post(`/api/issues/${id}/claim`).send({ agent_id: 'another' });
    expect(dup.status).toBe(409);
    expect(dup.body.error).toMatchObject({ code: 'ISSUE_CLAIMED' });
    expect(dup.body.error.message).toContain('已被 kb-agent 占用');

    const patchStatus = await request(app).patch(`/api/issues/${id}`).send({ status: '待验收' });
    expect(patchStatus.status).toBe(409);
    const patchTitle = await request(app).patch(`/api/issues/${id}`).send({ title: '占用中改名' });
    expect(patchTitle.status).toBe(200);

    const release = await request(app).post(`/api/issues/${id}/release`);
    expect(release.status).toBe(200);
    expect(release.body).toMatchObject({ status: '待规划', claimed_by: null });
    const comments = await request(app).get(`/api/issues/${id}/comments`);
    expect(comments.body).toEqual([
      expect.objectContaining({ author: 'system', content: '用户强制释放' }),
    ]);
  });

  it('done：未占用 409；占用后 done → 待验收 + 释放 + notes 评论；fail → 待规划 + reason 评论', async () => {
    const wsId = await mkSpace();
    const id = (await mkIssue(wsId)).id as string;

    const doneFree = await request(app).post(`/api/issues/${id}/done`).send({ agent_id: 'a', notes: 'n' });
    expect(doneFree.status).toBe(409);

    await request(app).post(`/api/issues/${id}/claim`).send({ agent_id: 'a' });
    const done = await request(app)
      .post(`/api/issues/${id}/done`)
      .send({ agent_id: 'a', notes: '已完成主体' });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ status: '待验收', claimed_by: null });
    let comments = await (await request(app).get(`/api/issues/${id}/comments`)).body;
    expect(comments).toEqual([expect.objectContaining({ author: 'agent:a', content: '已完成主体' })]);

    // 拖回待规划后重新占用，再 fail
    await request(app).patch(`/api/issues/${id}`).send({ status: '待规划' });
    await request(app).post(`/api/issues/${id}/claim`).send({ agent_id: 'b' });
    const fail = await request(app).post(`/api/issues/${id}/fail`).send({ agent_id: 'b', reason: '依赖缺失' });
    expect(fail.status).toBe(200);
    expect(fail.body).toMatchObject({ status: '待规划', claimed_by: null });
    comments = await (await request(app).get(`/api/issues/${id}/comments`)).body;
    expect(comments[1]).toMatchObject({ author: 'agent:b', content: '依赖缺失' });

    const failNoReason = await request(app).post(`/api/issues/${id}/fail`).send({ agent_id: 'b' });
    expect(failNoReason.status).toBe(400);
  });

  it('done/fail/release 自动评论补 WS 推送：先 comment.added 后 issue.changed；done 无 notes 不广播 comment.added；响应 issue 字段 + comment 附加', async () => {
    const wsId = await mkSpace();
    const id = (await mkIssue(wsId)).id as string;

    // done 带 notes：广播 comment.added（内容=notes）+ issue.changed，顺序与手动评论端点一致
    await request(app).post(`/api/issues/${id}/claim`).send({ agent_id: 'a' });
    const spy = vi.spyOn(created.hub, 'broadcast');
    const done = await request(app)
      .post(`/api/issues/${id}/done`)
      .send({ agent_id: 'a', notes: '已完成主体' });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ status: '待验收', claimed_by: null });
    expect(done.body.comment).toMatchObject({ author: 'agent:a', content: '已完成主体' });
    const doneEvents = spy.mock.calls.map(([e]) => e);
    expect(doneEvents.map((e) => e.type)).toEqual(['comment.added', 'issue.changed']);
    expect(doneEvents[0]).toEqual({ type: 'comment.added', comment: done.body.comment });

    // done 无 notes：只广播 issue.changed，响应 comment 为 null
    await request(app).patch(`/api/issues/${id}`).send({ status: '待规划' });
    await request(app).post(`/api/issues/${id}/claim`).send({ agent_id: 'b' });
    spy.mockClear();
    const doneSilent = await request(app).post(`/api/issues/${id}/done`).send({ agent_id: 'b' });
    expect(doneSilent.status).toBe(200);
    expect(doneSilent.body.comment).toBeNull();
    expect(spy.mock.calls.map(([e]) => e.type)).toEqual(['issue.changed']);

    // fail：reason 评论广播
    await request(app).patch(`/api/issues/${id}`).send({ status: '待规划' });
    await request(app).post(`/api/issues/${id}/claim`).send({ agent_id: 'c' });
    spy.mockClear();
    const fail = await request(app).post(`/api/issues/${id}/fail`).send({ agent_id: 'c', reason: '依赖缺失' });
    expect(fail.status).toBe(200);
    expect(fail.body.comment).toMatchObject({ author: 'agent:c', content: '依赖缺失' });
    expect(spy.mock.calls.map(([e]) => e.type)).toEqual(['comment.added', 'issue.changed']);

    // release：system 评论广播
    await request(app).post(`/api/issues/${id}/claim`).send({ agent_id: 'd' });
    spy.mockClear();
    const release = await request(app).post(`/api/issues/${id}/release`);
    expect(release.status).toBe(200);
    expect(release.body.comment).toMatchObject({ author: 'system', content: '用户强制释放' });
    expect(spy.mock.calls.map(([e]) => e.type)).toEqual(['comment.added', 'issue.changed']);
  });

  it('DELETE 占用中 → 409', async () => {
    const wsId = await mkSpace();
    const id = (await mkIssue(wsId)).id as string;
    await request(app).post(`/api/issues/${id}/claim`).send({ agent_id: 'a' });
    const del = await request(app).delete(`/api/issues/${id}`);
    expect(del.status).toBe(409);
  });
});

describe('comments', () => {
  it('未占用：woke=false；ts 升序返回', async () => {
    const wsId = await mkSpace();
    const id = (await mkIssue(wsId)).id as string;

    const first = await request(app).post(`/api/issues/${id}/comments`).send({ content: '第一条' });
    expect(first.status).toBe(200);
    expect(first.body.woke).toBe(false);
    expect(first.body.comment).toMatchObject({ author: 'user', content: '第一条' });

    await request(app).post(`/api/issues/${id}/comments`).send({ content: '第二条' });
    const list = await request(app).get(`/api/issues/${id}/comments`);
    expect(list.body.map((c: { content: string }) => c.content)).toEqual(['第一条', '第二条']);

    const missing = await request(app).post('/api/issues/nope/comments').send({ content: 'x' });
    expect(missing.status).toBe(404);
  });

  it('带 agent_id → author=agent:<agent_id>（agent 写评论身份）', async () => {
    const wsId = await mkSpace();
    const id = (await mkIssue(wsId)).id as string;

    const res = await request(app)
      .post(`/api/issues/${id}/comments`)
      .send({ content: 'agent 进展汇报', agent_id: 'coder-bot' });
    expect(res.status).toBe(200);
    expect(res.body.comment).toMatchObject({ author: 'agent:coder-bot', content: 'agent 进展汇报' });

    const list = await request(app).get(`/api/issues/${id}/comments`);
    expect(list.body).toEqual([expect.objectContaining({ author: 'agent:coder-bot' })]);
  });

  it('不带 agent_id → author=user（既有行为不变）；agent_id 空串 → 400', async () => {
    const wsId = await mkSpace();
    const id = (await mkIssue(wsId)).id as string;

    const res = await request(app).post(`/api/issues/${id}/comments`).send({ content: '用户留言' });
    expect(res.status).toBe(200);
    expect(res.body.comment).toMatchObject({ author: 'user', content: '用户留言' });

    const bad = await request(app)
      .post(`/api/issues/${id}/comments`)
      .send({ content: 'x', agent_id: '   ' });
    expect(bad.status).toBe(400);
  });
});

describe('clis', () => {
  it('GET /api/clis 来自启动探测缓存；models 端点；未知 CLI 404', async () => {
    const res = await request(app).get('/api/clis');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      {
        id: 'codebuddy',
        displayName: 'Fake CLI',
        installed: true,
        version: 'fake-1.0',
        supportsModelSelection: true,
        streaming: 'block',
      },
    ]);

    const models = await request(app).get('/api/clis/codebuddy/models');
    expect(models.status).toBe(200);
    expect(models.body).toEqual([]);

    const unknown = await request(app).get('/api/clis/nope/models');
    expect(unknown.status).toBe(404);
  });
});

describe('错误响应统一', () => {
  it('未知 /api 路由 → 404 JSON；非法 JSON 体 → 400 INVALID_JSON', async () => {
    const nf = await request(app).get('/api/definitely-not-here');
    expect(nf.status).toBe(404);
    expect(nf.body.error).toMatchObject({ code: 'NOT_FOUND' });

    const bad = await request(app)
      .post('/api/workspaces')
      .set('Content-Type', 'application/json')
      .send('{not json');
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('INVALID_JSON');
  });
});

describe('WS', () => {
  it('客户端连上 /ws 后，REST 变更推送 issue.changed', async () => {
    const server = createServer(app);
    created.hub.attach(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;

    const ws: WsClient = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    const events: WsEvent[] = [];
    ws.on('message', (data) => events.push(JSON.parse(data.toString()) as WsEvent));

    const wsId = await mkSpace('ws-ws');
    await mkIssue(wsId, 'WS 推送任务');
    await vi.waitFor(() => {
      expect(events.some((e) => e.type === 'issue.changed')).toBe(true);
    });

    const issueEvents = events.filter((e) => e.type === 'issue.changed');
    expect((issueEvents[0] as { issue: { title: string } }).issue.title).toBe('WS 推送任务');
    // 非 /ws 升级路径应被拒
    ws.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
});
