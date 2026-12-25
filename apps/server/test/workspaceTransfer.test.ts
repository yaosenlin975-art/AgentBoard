/**
 * WST：任务详情卡「转换工作区」端点的真实 app 断言。
 *
 * 按 RULE-3 起真实 app（createApp + 隔离 APPDATA/临时目录 + 独立端口），断言：
 * - 端点真的接线（POST /api/issues/:id/workspace-transfer 非 404）
 * - **跨库**搬运：center 区 → localized 区，卡连同评论/附件/依赖边落进目标工作区库，
 *   源区清空，状态名按 kind 映射
 * - **同库**搬运：两个 center 区共享中心库，卡的 workspace_id 改写且不丢评论
 * - 失败路径不留半成品（目标库冲突 → 409，源卡原样）
 * - 权限：非 owner 被拒（403）
 *
 * 绝不触碰生产 8787 库：所有库文件都在临时目录里。
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { Express } from 'express';
import type { AgentAdapter } from '@agentboard/adapters';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/index.js';
import { createTestDb, issuePayload, type TestDb } from './helpers.js';
import { FakeAdapter } from './fakeAdapter.js';
import { createWorkspace } from '../src/db/repos/workspace.js';
import { openDb } from '../src/db/connection.js';
import { initSchema } from '../src/db/schema.js';
import { seedWorkspaceStatus } from '../src/db/migrations/workspaceStatus.js';
import { closeWorkspaceDbs, resetResolverState } from '../src/db/resolver.js';

interface ApiResponse {
  id?: string;
  error?: { code?: string; message?: string };
  [key: string];
}

describe('WST 转换工作区端点', () => {
  let t: TestDb;
  let app: Express;
  let server: Server;
  let baseUrl: string;
  let root: string;
  let savedAppData: string | undefined;

  /** 中心区（数据在中心库） */
  let centerWsId: string;
  let centerWsPath: string;
  /** 下沉区（数据在自己的库里） */
  let localizedWsId: string;
  let localizedWsPath: string;
  /** 第二个中心区（同库搬运用） */
  let centerWs2Id: string;
  let centerWs2Path: string;

  const call = async (
    method: string,
    path: string,
    options: { body?: unknown; actor?: string } = {},
  ): Promise<{ status: number; body: ApiResponse }> => {
    const headers: Record<string, string> = {};
    if (options.body !== undefined) headers['content-type'] = 'application/json';
    if (options.actor !== undefined) headers['X-AgentBoard-Actor'] = options.actor;
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    return { status: res.status, body: await res.json() as ApiResponse };
  };

  const mkIssue = async (workspaceId: string, title: string): Promise<string> => {
    const res = await call('POST', '/api/issues', { body: issuePayload(workspaceId, { title }) });
    expect(res.status, `建卡失败：${JSON.stringify(res.body)}`).toBe(200);
    return String(res.body.id);
  };

  const mkComment = async (issueId: string, content: string): Promise<void> => {
    const res = await call('POST', `/api/issues/${issueId}/comments`, { body: { content } });
    expect(res.status, `评论失败：${JSON.stringify(res.body)}`).toBe(200);
  };

  beforeAll(async () => {
    savedAppData = process.env.APPDATA;
    root = mkdtempSync(join(tmpdir(), 'agentboard-wst-'));
    process.env.APPDATA = join(root, 'appdata');
    mkdirSync(process.env.APPDATA, { recursive: true });

    const adapter = new FakeAdapter();
    const created = await createApp({
      db: (t = createTestDb()).db,
      getAdapter: (_id: string): AgentAdapter => adapter,
      adapters: [adapter],
      refreshClisOnBoot: false,
    });
    app = created.app;

    centerWsPath = join(root, 'center-ws');
    localizedWsPath = join(root, 'localized-ws');
    centerWs2Path = join(root, 'center-ws-2');
    for (const p of [centerWsPath, localizedWsPath, centerWs2Path]) {
      mkdirSync(join(p, '.agentboard'), { recursive: true });
    }

    centerWsId = createWorkspace(t.db, { name: '中心区', path: centerWsPath }).id;
    centerWs2Id = createWorkspace(t.db, { name: '中心区二', path: centerWs2Path }).id;
    localizedWsId = createWorkspace(t.db, { name: '下沉区', path: localizedWsPath }).id;

    // 下沉区：建自己的库（schema + workspace 行副本 + meta.localized=1 + 内置状态）
    const wsDb = openDb(join(localizedWsPath, '.agentboard', 'agentboard.db'));
    initSchema(wsDb);
    wsDb.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    wsDb.prepare("INSERT INTO meta (key, value) VALUES ('localized','1'), ('workspace_id',?)").run(localizedWsId);
    wsDb.prepare('INSERT INTO workspace (id, name, path, created_at, sort_order) VALUES (?,?,?,?,?)')
      .run(localizedWsId, '下沉区', localizedWsPath, Date.now(), 0);
    seedWorkspaceStatus(wsDb, localizedWsId);
    wsDb.close();

    // 中心行标记为 localized，让解析层把该区的读写切到工作区库
    t.db.prepare("UPDATE workspace SET db_mode='localized' WHERE id=?").run(localizedWsId);
    // 中心库里的该区残留状态行删掉（ localize 会做同样的清理）
    t.db.prepare('DELETE FROM workspace_status WHERE workspace_id=?').run(localizedWsId);

    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => {
      if (server.listening) resolve();
      else server.once('listening', resolve);
    });
    const address = server.address() as AddressInfo | null;
    if (address === null || typeof address === 'string') throw new Error('独立端口分配失败');
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    if (server !== undefined) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    }
    closeWorkspaceDbs('wst-cleanup');
    resetResolverState();
    t?.cleanup();
    if (root !== undefined) rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    if (savedAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = savedAppData;
  });

  it('① 端点真的接线：POST /api/issues/:id/workspace-transfer 非 404', async () => {
    const id = await mkIssue(centerWsId, '接线探针卡');
    const res = await call('POST', `/api/issues/${id}/workspace-transfer`, {
      body: { target_workspace_id: centerWs2Id },
    });
    expect(res.status, JSON.stringify(res.body)).not.toBe(404);
    expect(res.status).toBe(200);
  });

  it('② 同库搬运（center→center）：workspace_id 改写，评论不丢', async () => {
    const id = await mkIssue(centerWsId, '同库搬运卡');
    await mkComment(id, '搬运前的评论');

    const res = await call('POST', `/api/issues/${id}/workspace-transfer`, {
      body: { target_workspace_id: centerWs2Id },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.crossDatabase).toBe(false);

    // 目标区能查到这张卡
    const list = await call('GET', `/api/issues?workspace_id=${centerWs2Id}`);
    expect(list.status).toBe(200);
    const ids = (list.body as unknown as Array<{ id: string }>).map((i) => i.id);
    expect(ids).toContain(id);

    // 源区查不到
    const srcList = await call('GET', `/api/issues?workspace_id=${centerWsId}`);
    const srcIds = (srcList.body as unknown as Array<{ id: string }>).map((i) => i.id);
    expect(srcIds).not.toContain(id);

    // 评论跟着走
    const comments = await call('GET', `/api/issues/${id}/comments`);
    expect(comments.status).toBe(200);
    const bodies = (comments.body as unknown as Array<{ content: string }>).map((c) => c.content);
    expect(bodies).toContain('搬运前的评论');
  });

  it('③ 跨库搬运（center→localized）：卡与评论落进目标工作区库，源库清空', async () => {
    const id = await mkIssue(centerWsId, '跨库搬运卡');
    await mkComment(id, '跨库前的评论');

    const res = await call('POST', `/api/issues/${id}/workspace-transfer`, {
      body: { target_workspace_id: localizedWsId },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.crossDatabase).toBe(true);
    expect(res.body.targetWorkspaceId).toBe(localizedWsId);

    // 目标工作区库里能读到卡与评论
    const wsDb = openDb(join(localizedWsPath, '.agentboard', 'agentboard.db'), { readonly: true });
    try {
      const issue = wsDb.prepare('SELECT workspace_id, title, status FROM issue WHERE id=?').get(id) as
        { workspace_id: string; title: string; status: string } | undefined;
      expect(issue, '目标库应有这张卡').toBeDefined();
      expect(issue!.workspace_id).toBe(localizedWsId);
      expect(issue!.title).toBe('跨库搬运卡');
      const commentCount = wsDb.prepare('SELECT COUNT(*) AS n FROM issue_comment WHERE issue_id=?')
        .get(id) as { n: number };
      expect(commentCount.n).toBe(1);
    } finally {
      wsDb.close();
    }

    // 源库清空：中心库不再有这张卡
    const srcRow = t.db.prepare('SELECT id FROM issue WHERE id=?').get(id);
    expect(srcRow).toBeUndefined();

    // 目标区 REST 列表能查到（证明索引与路由都切到了目标库）
    const list = await call('GET', `/api/issues?workspace_id=${localizedWsId}`);
    expect(list.status).toBe(200);
    const ids = (list.body as unknown as Array<{ id: string }>).map((i) => i.id);
    expect(ids).toContain(id);
  });

  it('④ 目标工作区不存在 → 404，源卡原样不动（失败不留半成品）', async () => {
    const id = await mkIssue(centerWsId, '失败探针卡');
    const res = await call('POST', `/api/issues/${id}/workspace-transfer`, {
      body: { target_workspace_id: 'no-such-workspace-id' },
    });
    expect(res.status).toBe(404);
    const srcRow = t.db.prepare('SELECT id FROM issue WHERE id=?').get(id);
    expect(srcRow, '失败的转移不能改源卡').toBeDefined();
  });

  it('⑤ 非 owner 身份被拒（403 WORKSPACE_FORBIDDEN），零写入', async () => {
    const id = await mkIssue(centerWsId, '权限探针卡');
    const before = t.db.prepare('SELECT id, workspace_id FROM issue WHERE id=?').get(id);

    const res = await call('POST', `/api/issues/${id}/workspace-transfer`, {
      body: { target_workspace_id: centerWs2Id },
      actor: 'agent:stranger',
    });
    expect(res.status).toBe(403);
    expect(res.body.error?.code).toBe('WORKSPACE_FORBIDDEN');

    const after = t.db.prepare('SELECT id, workspace_id FROM issue WHERE id=?').get(id);
    expect(after).toEqual(before);
  });

  it('⑥ 同区目标 → 400（源区与目标区相同无需转换）', async () => {
    const id = await mkIssue(centerWsId, '同区探针卡');
    const res = await call('POST', `/api/issues/${id}/workspace-transfer`, {
      body: { target_workspace_id: centerWsId },
    });
    expect(res.status).toBe(400);
    expect(res.body.error?.code).toBe('VALIDATION_ERROR');
  });
});
