/**
 * chat 私聊域 REST 全链路（卡 3699c9e5 验收 1）：
 * 1) 会话创建：同 (workspace,user,cli) 每次新建独立会话（卡 e2fd21e5 去掉旧 upsert 复用；归档不复活、
 *    model 落新行）；未装 CLI 400；
 * 2) 消息 → FakeAdapter run → chat:message/chat:status WS → assistant 落库（带 run_id）；
 * 3) 二次消息续接同一 adapter_session_id；
 * 4) 同会话上一轮未终态 409；停止未产出轮 → 退款（user message 删除 + content 回填）。
 */
import express, { type Express } from 'express';
import request from 'supertest';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './helpers.js';
import { createWorkspace } from '../src/db/repos/workspace.js';
import { createRouter, errorHandler } from '../src/api/routes.js';
import { closeWorkspaceDbs, resetResolverState } from '../src/db/resolver.js';
import { AttachmentStore } from '../src/services/attachments.js';
import { FakeAdapter, settle } from './fakeAdapter.js';
import type { ServerWsEvent } from '@agentboard/shared';

let t: TestDb;
let app: Express;
let ws: string;
let spaceDir: string;
let adapter: FakeAdapter;
let events: ServerWsEvent[];

beforeEach(() => {
  t = createTestDb();
  spaceDir = mkdtempSync(join(tmpdir(), 'agentboard-chat-'));
  ws = createWorkspace(t.db, { name: 'chat 区', path: spaceDir }).id;
  adapter = new FakeAdapter();
  events = [];
  app = express();
  app.use(express.json());
  app.use('/api', createRouter({ db: t.db, getAdapter: () => adapter, broadcast: (e) => events.push(e), attachments: new AttachmentStore(t.db, join(spaceDir, 'attachments'), { attachmentQuotaBytes: 64 * 1024 * 1024, attachmentStagedTtlMs: 24 * 60 * 60 * 1000, attachmentCleanupIntervalMs: 60 * 60 * 1000 }) }));
  app.use(errorHandler);
});

afterEach(() => {
  closeWorkspaceDbs('chat-domain');
  resetResolverState();
  rmSync(spaceDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  t.cleanup();
});

function createSession(): Promise<{ status: number; body: { id: string; agent_cli: string } }> {
  return request(app).post('/api/chat/sessions').send({ workspace_id: ws, agent_cli: 'codebuddy' });
}

async function sendMessage(sessionId: string, content: string) {
  return request(app).post(`/api/chat/sessions/${sessionId}/messages`).send({ workspace_id: ws, content });
}

describe('chat 私聊域 REST', () => {
  it('验收 1a（卡 e2fd21e5）：同 (workspace,user,cli) 二次创建得到两条独立新会话，不复用旧行；未装 CLI 400', async () => {
    const first = await createSession();
    expect(first.status).toBe(201);
    expect(first.body.agent_cli).toBe('codebuddy');
    const second = await createSession();
    expect(second.status).toBe(201);
    expect(second.body.id).not.toBe(first.body.id);
    const list = await request(app).get('/api/chat/sessions').query({ workspace_id: ws });
    expect(list.body.sessions.map((s: { id: string }) => s.id).sort()).toEqual([first.body.id, second.body.id].sort());

    adapter.detectedInstalled = false;
    const bad = await request(app).post('/api/chat/sessions').send({ workspace_id: ws, agent_cli: 'codebuddy' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('CLI_NOT_INSTALLED');
  });

  it('卡 e2fd21e5：同配置新建携带的 model 落到新会话行，不改写旧会话的 model', async () => {
    const first = await request(app).post('/api/chat/sessions').send({ workspace_id: ws, agent_cli: 'codebuddy', model: 'model-a' });
    expect(first.status).toBe(201);
    const second = await request(app).post('/api/chat/sessions').send({ workspace_id: ws, agent_cli: 'codebuddy', model: 'model-b' });
    expect(second.status).toBe(201);
    expect(second.body.id).not.toBe(first.body.id);
    expect(second.body.model).toBe('model-b');
    const list = await request(app).get('/api/chat/sessions').query({ workspace_id: ws });
    const models = Object.fromEntries(list.body.sessions.map((s: { id: string; model: string | null }) => [s.id, s.model]));
    expect(models).toEqual({ [first.body.id]: 'model-a', [second.body.id]: 'model-b' });
  });

  it('卡 e2fd21e5：已归档的旧会话不被新建拉回复用，新会话 archived=false、旧行保持归档', async () => {
    const first = await createSession();
    const arch = await request(app).patch(`/api/chat/sessions/${first.body.id}`).send({ workspace_id: ws, archived: true });
    expect(arch.status).toBe(200);
    expect(arch.body.archived).toBe(true);
    const second = await request(app).post('/api/chat/sessions').send({ workspace_id: ws, agent_cli: 'codebuddy' });
    expect(second.status).toBe(201);
    expect(second.body.id).not.toBe(first.body.id);
    expect(second.body.archived).toBe(false);
    const list = await request(app).get('/api/chat/sessions').query({ workspace_id: ws });
    const byId = Object.fromEntries(list.body.sessions.map((s: { id: string; archived: boolean }) => [s.id, s.archived]));
    expect(byId).toEqual({ [first.body.id]: true, [second.body.id]: false });
  });

  it('验收 1b：消息 → run 完成 → assistant 落库（run_id 关联）→ WS chat:message/chat:status', async () => {
    const { body: chat } = await createSession();
    const sent = await sendMessage(chat.id, '你好');
    expect(sent.status).toBe(201);
    expect(typeof sent.body.run_id).toBe('string');
    await settle();

    const messages = await request(app).get(`/api/chat/sessions/${chat.id}/messages`).query({ workspace_id: ws });
    expect(messages.body.messages.map((m: { role: string; content: string; run_id: string | null }) => ({ role: m.role, content: m.content, run_id: m.run_id }))).toEqual([
      { role: 'user', content: '你好', run_id: sent.body.run_id },
      { role: 'assistant', content: '回复0', run_id: sent.body.run_id },
    ]);

    const kinds = events.map((e) => e.type);
    expect(kinds).toContain('chat:message');
    const textEvent = events.find((e) => e.type === 'chat:message' && e.message.type === 'text') as { chat_session_id: string; run_id: string } | undefined;
    expect(textEvent?.chat_session_id).toBe(chat.id);
    expect(textEvent?.run_id).toBe(sent.body.run_id);
    const status = events.find((e) => e.type === 'chat:status') as { status: string; chat_session_id: string } | undefined;
    expect(status?.status).toBe('completed');
    expect(status?.chat_session_id).toBe(chat.id);
    // 首轮无续接
    expect(adapter.calls[0]!.adapterSessionId).toBeUndefined();
    // session 懒建且 issue_id 为空
    const session = t.db.prepare('SELECT issue_id FROM session WHERE id = (SELECT session_id FROM chat_session WHERE id = ?)').get(chat.id) as { issue_id: string | null };
    expect(session.issue_id).toBeNull();
  });

  it('验收 1c：二次消息续接同一 adapter_session_id', async () => {
    const { body: chat } = await createSession();
    await sendMessage(chat.id, '第一轮');
    await settle();
    const second = await sendMessage(chat.id, '第二轮');
    expect(second.status).toBe(201);
    await settle();
    expect(adapter.calls).toHaveLength(2);
    expect(adapter.calls[1]!.adapterSessionId).toBe('fake-as-0');
    const messages = await request(app).get(`/api/chat/sessions/${chat.id}/messages`).query({ workspace_id: ws });
    expect(messages.body.messages).toHaveLength(4); // user/assistant × 2
  });

  it('验收 1d：上一轮未终态 409；终态后恢复', async () => {
    const { body: chat } = await createSession();
    let hang: import('./fakeAdapter.js').FakeTurnControl | null = null;
    adapter.script = (control) => { hang = control; };
    const first = await sendMessage(chat.id, '进行中');
    expect(first.status).toBe(201);
    const busy = await sendMessage(chat.id, '再发一条');
    expect(busy.status).toBe(409);
    hang!.finish(0, 'fake-as-0');
    await settle();
    const next = await sendMessage(chat.id, '再发一条');
    expect(next.status).toBe(201);
    await settle();
    expect(adapter.calls[1]!.adapterSessionId).toBe('fake-as-0');
  });

  it('验收 1e：停止未产出轮 → 退款（user message 删除，content 回填）', async () => {
    const { body: chat } = await createSession();
    adapter.script = () => { /* 挂起 */ };
    const sent = await sendMessage(chat.id, '会被退款的话');
    const stop = await request(app).post(`/api/chat/runs/${sent.body.run_id}/stop`).send({ workspace_id: ws });
    expect(stop.status).toBe(200);
    expect(stop.body).toEqual({ refunded: true, content: '会被退款的话' });
    await settle();
    const messages = await request(app).get(`/api/chat/sessions/${chat.id}/messages`).query({ workspace_id: ws });
    expect(messages.body.messages).toEqual([]);
    const run = t.db.prepare('SELECT status FROM chat_run WHERE id = ?').get(sent.body.run_id) as { status: string };
    expect(run.status).toBe('cancelled');
  });

  it('验收 1f：适配器 error 事件 + stderr 为空 → 终态错误落库为事件文本，不落裸「退出码」', async () => {
    const { body: chat } = await createSession();
    adapter.script = (control) => {
      control.emit({ type: 'error', message: 'dsh 版本 0.4.0 不在已适配范围 0.2.x / 0.3.x，接口可能已变更' });
      control.finish(1);
    };
    const sent = await sendMessage(chat.id, 'test');
    expect(sent.status).toBe(201);
    await settle();
    const messages = await request(app).get(`/api/chat/sessions/${chat.id}/messages`).query({ workspace_id: ws });
    const error = messages.body.messages.find((m: { role: string }) => m.role === 'error');
    expect(error?.content).toBe('dsh 版本 0.4.0 不在已适配范围 0.2.x / 0.3.x，接口可能已变更');
    const status = events.find((e) => e.type === 'chat:status') as { status: string; error?: string } | undefined;
    expect(status?.status).toBe('failed');
    expect(status?.error).toBe('dsh 版本 0.4.0 不在已适配范围 0.2.x / 0.3.x，接口可能已变更');
  });
});

describe('卡 78654cab：聊天图片附件完整投递', () => {
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(24, 7)]);

  async function uploadImage(): Promise<{ id: string; download_url: string }> {
    const res = await request(app).post(`/api/workspaces/${ws}/attachments`)
      .set('Content-Type', 'image/png').set('X-File-Name', 'screenshot.png').send(PNG);
    expect(res.status).toBe(201);
    return res.body;
  }

  it('attachment_ids → runner 收到图片附件并绑定会话（staged→attached）', async () => {
    const { body: chat } = await createSession();
    const att = await uploadImage();
    const sent = await request(app).post(`/api/chat/sessions/${chat.id}/messages`)
      .send({ workspace_id: ws, content: `看图 ![截图.png](${att.download_url})`, attachment_ids: [att.id] });
    expect(sent.status).toBe(201);
    await settle();
    expect(adapter.calls[0]!.attachments).toEqual([{ path: expect.stringContaining('attachments'), mimeType: 'image/png' }]);
    const bound = t.db.prepare('SELECT attachment_id, position FROM session_attachment ORDER BY position').all() as Array<{ attachment_id: string }>;
    expect(bound.map((row) => row.attachment_id)).toEqual([att.id]);
    const row = t.db.prepare('SELECT status FROM attachment WHERE id = ?').get(att.id) as { status: string };
    expect(row.status).toBe('attached');
  });

  it('非图片附件 400、未知附件 id 404，均不起轮', async () => {
    const { body: chat } = await createSession();
    const file = await request(app).post(`/api/workspaces/${ws}/attachments`)
      .set('Content-Type', 'text/plain').set('X-File-Name', 'a.txt').send(Buffer.from('hello'));
    expect(file.status).toBe(201);
    const rejected = await request(app).post(`/api/chat/sessions/${chat.id}/messages`)
      .send({ workspace_id: ws, content: 'x', attachment_ids: [file.body.id] });
    expect(rejected.status).toBe(400);
    const missing = await request(app).post(`/api/chat/sessions/${chat.id}/messages`)
      .send({ workspace_id: ws, content: 'x', attachment_ids: ['no-such-id'] });
    expect(missing.status).toBe(404);
    expect(adapter.calls).toHaveLength(0);
  });
});
/**
 * 卡 77d1a6b5：左栏会话抽屉数据面。
 * 1) GET /api/chat/sessions/all——跨工作区聚合（每工作区库各查一份），created_at 倒序；
 *    无会话工作区自然不出现在响应里（前端按拍板②不渲染）。
 * 2) POST /api/chat/sessions 可带 model（拍板③链路：模型清单来自 /api/clis/:id/models，创建时落库）。
 */
describe('卡 77d1a6b5：sessions/all 跨工作区清单 + 带 model 创建', () => {
  it('GET /api/chat/sessions/all 聚合全部工作区会话并按 created_at 倒序', async () => {
    await createSession(); // ws（主工作区）
    const secondDir = join(spaceDir, 'second');
    mkdirSync(secondDir, { recursive: true });
    const ws2 = createWorkspace(t.db, { name: '第二区', path: secondDir }).id;
    await new Promise((resolve) => setTimeout(resolve, 5)); // 保证 created_at 严格递增
    await request(app).post('/api/chat/sessions').send({ workspace_id: ws2, agent_cli: 'codebuddy' });

    const res = await request(app).get('/api/chat/sessions/all');
    expect(res.status).toBe(200);
    expect(res.body.sessions).toHaveLength(2);
    expect(res.body.sessions.map((s: { workspace_id: string }) => s.workspace_id)).toEqual([ws2, ws]); // created_at 倒序：后建的 ws2 会话在前
    for (const s of res.body.sessions as Array<Record<string, unknown>>) {
      expect(Object.keys(s).sort()).toEqual(['agent_cli', 'archived', 'created_at', 'id', 'model', 'pinned', 'title', 'workspace_id']); // 卡 30827ee1/f57aac5a：meta 字段进响应
    }
  });

  it('全库无会话 → 空数组；GET /sessions（单工作区）仍正常', async () => {
    const res = await request(app).get('/api/chat/sessions/all');
    expect(res.status).toBe(200);
    expect(res.body.sessions).toEqual([]);
    const single = await request(app).get('/api/chat/sessions').query({ workspace_id: ws });
    expect(single.body.sessions).toEqual([]);
  });

  it('POST /api/chat/sessions 带 model 落库并回显；不带 model 为 null', async () => {
    const withModel = await request(app).post('/api/chat/sessions')
      .send({ workspace_id: ws, agent_cli: 'codebuddy', model: 'fake-model-x' });
    expect(withModel.status).toBe(201);
    expect(withModel.body.model).toBe('fake-model-x');

    const all = await request(app).get('/api/chat/sessions/all');
    expect(all.body.sessions).toHaveLength(1);
    expect(all.body.sessions[0]).toMatchObject({ workspace_id: ws, agent_cli: 'codebuddy', model: 'fake-model-x' });

    const single = await request(app).get('/api/chat/sessions').query({ workspace_id: ws });
    expect(single.body.sessions[0].model).toBe('fake-model-x');
  });
});
