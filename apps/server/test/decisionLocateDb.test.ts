/**
 * 41e70496：decision show 对已存在决策 id 报 NOT_FOUND。
 *
 * 根因：issue_decision 无 entity_locator 索引，locateDecisionDb 只扫中心行 db_mode='localized' 的区；
 * 中心行漂移为 center、但工作区库文件 meta.localized=1 的区（真实 History 区形态）被跳过 → 详情 404，
 * 而 decisions 列表走 dbForWorkspace（文件+meta 判定）能命中。
 * 回归：GET /decisions/:id 与列表同源命中漂移区的工作区库；其余定位路径行为不变。
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express, { type Express } from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRouter, errorHandler } from '../src/api/routes.js';
import { AttachmentStore } from '../src/services/attachments.js';
import { createWorkspace } from '../src/db/repos/workspace.js';
import { createIssue } from '../src/db/repos/issue.js';
import { insertDecision } from '../src/db/repos/decision.js';
import { openDb } from '../src/db/connection.js';
import { initSchema } from '../src/db/schema.js';
import { closeWorkspaceDbs, resetResolverState } from '../src/db/resolver.js';
import { createTestDb, type TestDb } from './helpers.js';

describe('41e70496：中心行 db_mode=center 但文件已下沉的区，决策 get-by-id 仍命中', () => {
  let center: TestDb;
  let root: string;
  let wsId: string;
  let decisionId: string;
  let app: Express;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'agentboard-decision-locate-'));
    const wsPath = join(root, 'ws');
    mkdirSync(join(wsPath, '.agentboard'), { recursive: true });

    center = createTestDb();
    const workspace = createWorkspace(center.db, { name: 'hist', path: wsPath });
    wsId = workspace.id;
    // 中心行漂移：登记仍是 center（真实 History 区「期望与实际不一致」形态）
    center.db.prepare("UPDATE workspace SET db_mode='center' WHERE id=?").run(wsId);

    // 工作区库文件：meta.localized=1 + 决策与任务只在这里（中心库无决策行）
    const wsDb = openDb(join(wsPath, '.agentboard', 'agentboard.db'));
    initSchema(wsDb);
    wsDb.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    wsDb.prepare("INSERT INTO meta (key, value) VALUES ('localized','1'), ('workspace_id',?)").run(wsId);
    // 工作区库的 workspace 行（列表 JOIN workspace 需要）
    wsDb.prepare('INSERT INTO workspace (id, name, path, created_at, sort_order) VALUES (?,?,?,?,?)')
      .run(wsId, 'hist', wsPath, Date.now(), 0);
    const issue = createIssue(wsDb, { workspace_id: wsId, title: '下沉后的决策卡' });
    const decision = insertDecision(wsDb, {
      workspace_id: wsId, issue_id: issue.id, question: '继续还是停止？', created_by: 'agent-1',
      grace_seconds: 60, grace_until: Date.now() + 60_000, state: 'open', now: Date.now(), options: [],
    });
    decisionId = decision.id;
    wsDb.close();

    app = express();
    app.use(express.json());
    app.use('/api', createRouter({
      db: center.db,
      getAdapter: () => { throw new Error('unused'); },
      broadcast: () => {},
      attachments: new AttachmentStore(center.db, join(root, 'attachments')),
    }));
    app.use(errorHandler);
  });

  afterEach(() => {
    // resolver 句柄/锁按装配 instanceId（deps.instance 缺省 inst-unset）关闭后再删临时目录
    closeWorkspaceDbs('inst-unset');
    resetResolverState();
    center.cleanup();
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });

  it('GET /decisions/:id 命中漂移区的工作区库（修复前 404）', async () => {
    const detail = await request(app).get(`/api/decisions/${decisionId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.decision.id).toBe(decisionId);
    expect(detail.body.decision.workspace_id).toBe(wsId);
    expect(detail.body.decision.question).toBe('继续还是停止？');
  });

  it('GET /decisions?workspace_id 列表口径不受影响（对照）', async () => {
    const list = await request(app).get('/api/decisions').query({ workspace_id: wsId, state: 'open' });
    expect(list.status).toBe(200);
    expect(list.body.decisions.map((row: { id: string }) => row.id)).toContain(decisionId);
  });

  it('真不存在的决策定位仍 404，不因扩大候选而变形', async () => {
    expect((await request(app).get('/api/decisions/00000000-0000-4000-8000-000000000000')).status).toBe(404);
  });
});
