/**
 * 知识写端点 → WS 广播接线（卡 c972376a）：
 * POST /pages 与 PUT /pages/:id 成功路径必须经 options.broadcast 发出 { type: 'knowledge.changed' }，
 * 前端据此失效知识缓存前缀族（['knowledge']/['knowledge-graph']/['knowledge-page']/['knowledge-recent']）。
 * 其余写端点（actions/rename/import）由同一行实现覆盖，不重复断言。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express, { type Express } from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ServerWsEvent } from '@agentboard/shared';
import { createKnowledgeRouter } from '../src/api/knowledgeRoutes.js';
import { errorHandler } from '../src/api/routes.js';
import { createTestDb, type TestDb } from './helpers.js';

const sources = [{ source_id: 's', source_type: 'agent' as const, locator: 'issue:1', captured_at: 1, content_hash: '3f79bb7b435b05321651daefd374cdc681dc06faa65e374e38337b88ca4c7ac0', snapshot: 'verified' }];
const evidence = [{ source_id: 's', locator: 'issue:1' }];

describe('知识写端点广播 knowledge.changed（WS 接线）', () => {
  let t: TestDb;
  let commonDocs: string;
  let app: Express;
  let events: ServerWsEvent[];

  beforeEach(() => {
    t = createTestDb();
    commonDocs = mkdtempSync(join(tmpdir(), 'agentboard-kbbroadcast-'));
    events = [];
    app = express();
    app.use(express.json());
    app.use('/api/knowledge', createKnowledgeRouter({
      docsPaths: { commonDocsDir: () => commonDocs },
      broadcast: (event) => events.push(event),
    }));
    app.use(errorHandler);
  });

  afterEach(() => {
    rmSync(commonDocs, { recursive: true, force: true });
    t.cleanup();
  });

  it('POST /pages 创建成功 → broadcast 收到 { type: knowledge.changed }', async () => {
    const res = await request(app).post('/api/knowledge/pages').send({
      domain: 'knowledge', scope: 'common', slug: 'bcast-create', title: '广播建页', body_md: '正文',
      sources, evidence, actor: 'tester',
    });
    expect(res.status).toBe(200);
    expect(events).toEqual([{ type: 'knowledge.changed' }]);
  });

  it('PUT /pages/:id 修订成功 → broadcast 收到 { type: knowledge.changed }', async () => {
    const created = await request(app).post('/api/knowledge/pages').send({
      domain: 'knowledge', scope: 'common', slug: 'bcast-revise', title: '广播修订', body_md: '旧文',
      sources, evidence, actor: 'tester',
    });
    expect(created.status).toBe(200);
    const page = created.body as { id: string; revision: number };
    events.length = 0;

    const res = await request(app).put(`/api/knowledge/pages/${page.id}`).send({
      scope: 'common', expected_revision: page.revision, body_md: '新文', actor: 'tester',
    });
    expect(res.status).toBe(200);
    expect(events).toEqual([{ type: 'knowledge.changed' }]);
  });

  it('写失败（slug 冲突 409）→ 不广播', async () => {
    const body = {
      domain: 'knowledge', scope: 'common', slug: 'bcast-conflict', title: '冲突页', body_md: '正文',
      sources, evidence, actor: 'tester',
    };
    expect((await request(app).post('/api/knowledge/pages').send(body)).status).toBe(200);
    events.length = 0;
    const res = await request(app).post('/api/knowledge/pages').send({ ...body, title: '重名页' });
    expect(res.status).toBe(409);
    expect(events).toEqual([]);
  });
});
