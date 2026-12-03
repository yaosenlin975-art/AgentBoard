/**
 * ACP backend 集成（卡 8987fb67）：经 taskQueue 派发真实 runAcpTurn（注入假 ACP 子进程），
 * 验证完成回写评论、二次派发 session/load 续接、续接被拒后的 fresh 降级。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { runAcpTurn, type AcpEntry } from '@agentboard/adapters';
import { createTestDb, issuePayload, type TestDb } from './helpers.js';
import { FakeAdapter } from './fakeAdapter.js';
import { createApp } from '../src/index.js';

class AcpBackendAdapter extends FakeAdapter {
  readonly loadCalls: string[] = [];
  private seq = 0;
  rejectLoad = false;

  override runTurn(opts: Parameters<FakeAdapter['runTurn']>[0]) {
    const self = this;
    const openEntry = async (): Promise<AcpEntry> => {
      const listeners: AcpEntry['listeners'] = new Set();
      const sessionId = `acp-session-${++self.seq}`;
      const context = {
        async request(method: string, params: Record<string, unknown>) {
          if (method === 'session/new') return { sessionId };
          if (method === 'session/load') {
            const sessionId = String(params.sessionId);
            self.loadCalls.push(sessionId);
            if (self.rejectLoad) throw new Error(`session ${sessionId} not found`);
            return { configOptions: [] };
          }
          if (method === 'session/prompt') {
            for (const listener of listeners) listener.emit({ type: 'text', delta: `ACP-${self.seq}` });
            return { stopReason: 'end_turn' };
          }
          return {};
        },
      };
      return {
        key: 'acp-backend-test',
        child: {} as AcpEntry['child'],
        connection: { close() {} } as unknown as AcpEntry['connection'],
        context: context as unknown as AcpEntry['context'],
        listeners,
        askWaiters: new Map(),
        active: 0,
        disposed: false,
      } as AcpEntry;
    };
    return runAcpTurn({
      cwd: opts.cwd,
      prompt: opts.prompt,
      model: opts.model,
      sessionId: opts.adapterSessionId,
      form: { cmd: 'opencode', prefix: [] },
      openEntry,
    });
  }
}

let t: TestDb;
let app: Express;
let wsId: string;
let spaceDir: string;
let adapter: AcpBackendAdapter;

beforeEach(async () => {
  t = createTestDb();
  adapter = new AcpBackendAdapter();
  app = (await createApp({ db: t.db, getAdapter: () => adapter, adapters: [adapter], refreshClisOnBoot: false })).app;
  spaceDir = mkdtempSync(join(tmpdir(), 'agentboard-acpbackend-'));
  wsId = ((await request(app).post('/api/workspaces').send({ name: 'ws', path: spaceDir })).body as { id: string }).id;
});

afterEach(() => {
  t.cleanup();
  rmSync(spaceDir, { recursive: true, force: true });
});

async function createIssue(): Promise<string> {
  const res = await request(app).post('/api/issues').send(issuePayload(wsId, { title: 'ACP 后端集成' }));
  expect(res.status).toBe(200);
  return res.body.id as string;
}

function dispatch(issueId: string) {
  return request(app).post(`/api/issues/${issueId}/dispatch`).send({ cli: 'codebuddy', prompt: '执行' });
}

async function waitTerminal(issueId: string, runId: string): Promise<{ id: string; status: string; attempt: number; adapter_session_id?: string }> {
  const deadline = Date.now() + 5000;
  for (;;) {
    const res = await request(app).get(`/api/issues/${issueId}/runs`);
    expect(res.status).toBe(200);
    const run = (res.body.runs as Array<{ id: string; status: string; attempt: number }>).find((r) => r.id === runId);
    expect(run).toBeDefined();
    if (['completed', 'failed', 'cancelled'].includes(run!.status)) return run!;
    if (Date.now() > deadline) throw new Error(`等待终态超时（当前 ${run!.status}）`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

async function agentComments(issueId: string): Promise<string[]> {
  const res = await request(app).get(`/api/issues/${issueId}/comments`);
  expect(res.status).toBe(200);
  return (res.body as Array<{ author: string; content: string }>)
    .filter((c) => c.author === 'agent:codebuddy')
    .map((c) => c.content);
}

describe('taskQueue × ACP run', () => {
  it('首轮完成回写评论；二次派发用 session/load 续接并再次回写', async () => {
    const issueId = await createIssue();
    const first = (await dispatch(issueId)).body.run as { id: string };
    expect((await waitTerminal(issueId, first.id)).status).toBe('completed');
    expect((await agentComments(issueId)).some((c) => c.includes('ACP'))).toBe(true);

    const second = (await dispatch(issueId)).body.run as { id: string };
    expect((await waitTerminal(issueId, second.id)).status).toBe('completed');
    expect(adapter.loadCalls).toEqual(['acp-session-1']);
    expect((await agentComments(issueId)).some((c) => c.includes('ACP'))).toBe(true);
  });

  it('session/load 被拒时按既有降级路径重跑新会话', async () => {
    const issueId = await createIssue();
    const first = (await dispatch(issueId)).body.run as { id: string };
    await waitTerminal(issueId, first.id);
    adapter.rejectLoad = true;

    const second = (await dispatch(issueId)).body.run as { id: string };
    const done = await waitTerminal(issueId, second.id);
    expect(done.status).toBe('completed');
    expect(done.attempt).toBe(2);
    expect(adapter.loadCalls).toEqual(['acp-session-1']);
    expect((await agentComments(issueId)).some((c) => c.includes('上下文已断'))).toBe(true);
  });
});
