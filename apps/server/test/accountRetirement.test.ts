/**
 * 53f0fe3c 下线接线证据：账号管理/签到/额度/CLI 账号/凭据导入/无痕浏览器 API 在隔离 app 上返回 404，
 * 保留能力（设置、工作区、任务与评论）仍可达。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import type { AgentAdapter } from '@agentboard/adapters';
import { createTestDb, type TestDb } from './helpers.js';
import { FakeAdapter } from './fakeAdapter.js';
import { createApp } from '../src/index.js';
import { resetSessionManager } from '../src/services/sessionManager.js';

let t: TestDb;
let app: Express;
let spaceDir: string;
let cfgDir: string;
let savedAppData: string | undefined;

beforeEach(async () => {
  t = createTestDb();
  spaceDir = mkdtempSync(join(tmpdir(), 'agentboard-retire-space-'));
  cfgDir = mkdtempSync(join(tmpdir(), 'agentboard-retire-cfg-'));
  savedAppData = process.env.APPDATA;
  process.env.APPDATA = cfgDir;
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
  resetSessionManager();
  t.cleanup();
  rmSync(spaceDir, { recursive: true, force: true });
  rmSync(cfgDir, { recursive: true, force: true });
  if (savedAppData === undefined) delete process.env.APPDATA;
  else process.env.APPDATA = savedAppData;
});

describe('账号下线 API 返回 404', () => {
  const retired: Array<[string, string]> = [
    ['get', '/api/managed-accounts'],
    ['post', '/api/managed-accounts/minimax/capture-current'],
    ['patch', '/api/managed-accounts/some-id'],
    ['get', '/api/managed-account-capabilities'],
    ['get', '/api/managed-account-quotas'],
    ['get', '/api/cli-accounts'],
    ['post', '/api/cli-accounts/import'],
    ['delete', '/api/cli-accounts/some-id'],
    ['get', '/api/cli-account-quotas'],
    ['post', '/api/cli-accounts/some-id/switch'],
    ['post', '/api/accounts/import-credentials'],
    ['post', '/api/checkin-runs'],
    ['get', '/api/checkin-runs/some-batch'],
    ['post', '/api/checkin-authorizations/start'],
    ['get', '/api/add-account-protocols'],
    ['post', '/api/add-account-sessions'],
    ['get', '/api/travel-recoveries'],
    ['get', '/api/account-operations'],
    ['get', '/api/account-operations/some-id'],
    ['post', '/api/browser/open-incognito'],
  ];
  for (const [method, path] of retired) {
    it(`${method.toUpperCase()} ${path} → 404 NOT_FOUND`, async () => {
      const res = await (request(app) as unknown as Record<string, (p: string) => { send: (b?: unknown) => Promise<{ status: number; body: { error?: { code?: string } } }> }>)[method](path).send({});
      expect(res.status).toBe(404);
      expect(res.body?.error?.code).toBe('NOT_FOUND');
    });
  }
});

describe('保留能力仍可达', () => {
  it('settings GET/PATCH 正常且不再暴露 travelAutoRecover', async () => {
    const get = await request(app).get('/api/settings');
    expect(get.status).toBe(200);
    expect(get.body.travelAutoRecover).toBeUndefined();
    const patch = await request(app).patch('/api/settings').send({ travelAutoRecover: true });
    expect(patch.status).toBe(400);
    const ok = await request(app).patch('/api/settings').send({ maxConcurrentTurns: 2 });
    expect(ok.status).toBe(200);
    expect(ok.body.maxConcurrentTurns).toBe(2);
  });

  it('工作区 → 任务 → 评论链路正常', async () => {
    const ws = await request(app).post('/api/workspaces').send({ name: 'demo', path: spaceDir });
    expect(ws.status).toBe(200);
    const issue = await request(app).post('/api/issues').send({ workspace_id: ws.body.id, title: 't', description: 'probe' });
    expect(issue.status).toBe(200);
    const comment = await request(app).post(`/api/issues/${issue.body.id}/comments`).send({ content: 'hello' });
    expect(comment.status).toBe(200);
    const list = await request(app).get(`/api/issues/${issue.body.id}/comments`);
    expect(list.status).toBe(200);
    expect(Array.isArray(list.body)).toBe(true);
    expect(list.body).toHaveLength(1);
  });
});
