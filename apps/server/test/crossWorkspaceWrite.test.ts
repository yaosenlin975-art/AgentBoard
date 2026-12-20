/**
 * KB-FIX-SRV-2：跨工作区写闸门（§3.6）与 claims 忽略模板（§3.2）。
 *
 * 真实 app（createApp + 隔离 APPDATA/临时目录 + 独立端口）断言：
 * - 跨区非 GET 写 → 409 CROSS_WORKSPACE_WRITE，目标卡零写入；
 * - 带放行头 → 2xx；无 cwd 头 / cwd 头等于卡所属区 / GET → 放行；
 * - 快照导出后 .agentboard/.gitignore 含 claims/（旧模板文件自动改写）。
 * 不触碰生产 8787。
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
import { closeWorkspaceDbs, resetResolverState, workspaceStateDir } from '../src/db/resolver.js';
import { exportWorkspaceSnapshot } from '../src/services/workspaceSnapshot.js';

interface IssueRow {
  title: string;
  status: string;
  claimed_by: string | null;
  updated_at: number;
}

interface ApiResponse {
  id?: string;
  error?: { code?: string; message?: string };
  [key: string]: unknown;
}

describe('KB-FIX-SRV-2 跨工作区写闸门与 claims 忽略模板', () => {
  let t: TestDb;
  let app: Express;
  let server: Server;
  let baseUrl: string;
  let root: string;
  let wsAPath: string;
  let wsBPath: string;
  let wsA: string;
  let wsB: string;
  let savedAppData: string | undefined;

  const call = async (
    method: string,
    path: string,
    options: { cwd?: string; allow?: boolean; body?: unknown } = {},
  ): Promise<{ status: number; body: ApiResponse }> => {
    const headers: Record<string, string> = {};
    if (options.cwd !== undefined) headers['X-AgentBoard-CWD-Workspace'] = options.cwd;
    if (options.allow === true) headers['X-AgentBoard-Allow-Cross-Workspace'] = '1';
    if (options.body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    return { status: res.status, body: await res.json() as ApiResponse };
  };

  const mkIssue = async (workspaceId: string, title: string): Promise<string> => {
    const res = await call('POST', '/api/issues', { body: issuePayload(workspaceId, { title }) });
    expect(res.status).toBe(200);
    return res.body.id as string;
  };

  const rowOf = (id: string): IssueRow =>
    t.db.prepare('SELECT title, status, claimed_by, updated_at FROM issue WHERE id = ?').get(id) as IssueRow;

  const commentCountOf = (id: string): number =>
    (t.db.prepare('SELECT COUNT(*) AS n FROM issue_comment WHERE issue_id = ?').get(id) as { n: number }).n;

  beforeAll(async () => {
    savedAppData = process.env.APPDATA;
    root = mkdtempSync(join(tmpdir(), 'agentboard-srv2-crossws-'));
    // 隔离 APPDATA：createApp 的 configDir / 单例锁不碰真实 %APPDATA%
    process.env.APPDATA = join(root, 'appdata');
    t = createTestDb();
    wsAPath = join(root, 'ws-a');
    wsBPath = join(root, 'ws-b');
    mkdirSync(wsAPath, { recursive: true });
    mkdirSync(wsBPath, { recursive: true });
    const adapter = new FakeAdapter();
    const created = await createApp({
      db: t.db,
      getAdapter: (_id: string): AgentAdapter => adapter,
      adapters: [adapter],
      refreshClisOnBoot: false,
    });
    app = created.app;
    wsA = createWorkspace(t.db, { name: '甲工作区', path: wsAPath }).id;
    wsB = createWorkspace(t.db, { name: '乙工作区', path: wsBPath }).id;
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
    closeWorkspaceDbs('srv2-crossws-cleanup');
    resetResolverState();
    t?.cleanup();
    if (root !== undefined) rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    if (savedAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = savedAppData;
  });

  it('① 跨区非 GET（claim / PATCH / POST comments）→ 409 CROSS_WORKSPACE_WRITE 且目标卡零写入', async () => {
    const cases = [
      { name: 'claim', method: 'POST', path: (id: string) => `/api/issues/${id}/claim`, body: { agent_id: 'srv-02-tester' } },
      { name: 'PATCH', method: 'PATCH', path: (id: string) => `/api/issues/${id}`, body: { title: '被跨区改名' } },
      { name: 'comments', method: 'POST', path: (id: string) => `/api/issues/${id}/comments`, body: { content: '被跨区写评论' } },
    ];
    for (const item of cases) {
      const id = await mkIssue(wsB, `跨区目标-${item.name}`);
      const before = rowOf(id);
      const commentsBefore = commentCountOf(id);
      const res = await call(item.method, item.path(id), { cwd: wsA, body: item.body });
      expect(res.status, item.name).toBe(409);
      expect(res.body.error?.code, item.name).toBe('CROSS_WORKSPACE_WRITE');
      expect(res.body.error?.message, item.name).toContain(`卡 ${id} 属于工作区 乙工作区(${wsB})`);
      expect(res.body.error?.message, item.name).toContain(`当前目录属于工作区 甲工作区(${wsA})`);
      expect(res.body.error?.message, item.name).toContain('--allow-cross-workspace');
      expect(rowOf(id), item.name).toEqual(before);
      expect(commentCountOf(id), item.name).toBe(commentsBefore);
    }
  });

  it('② 同一请求带 X-AgentBoard-Allow-Cross-Workspace: 1 → 2xx 且真实写入', async () => {
    const id = await mkIssue(wsB, '授权跨区卡');
    const res = await call('PATCH', `/api/issues/${id}`, { cwd: wsA, allow: true, body: { title: '授权后改名' } });
    expect(res.status).toBe(200);
    expect(rowOf(id).title).toBe('授权后改名');
  });

  it('③ 无 cwd 头 / cwd 头等于卡所属区 / GET 全部放行', async () => {
    const id = await mkIssue(wsB, '放行卡');
    const noHeader = await call('PATCH', `/api/issues/${id}`, { body: { title: '无头放行' } });
    expect(noHeader.status).toBe(200);
    expect(rowOf(id).title).toBe('无头放行');

    const sameWorkspace = await call('PATCH', `/api/issues/${id}`, { cwd: wsB, body: { title: '同区放行' } });
    expect(sameWorkspace.status).toBe(200);
    expect(rowOf(id).title).toBe('同区放行');

    const get = await call('GET', `/api/issues/${id}`, { cwd: wsA });
    expect(get.status).toBe(200);
    expect(get.body.title).toBe('同区放行');
    expect(rowOf(id).title).toBe('同区放行');
  });

  it('④ 快照导出后 .agentboard/.gitignore 含 claims/（旧模板自动改写）', () => {
    const stateDir = workspaceStateDir(wsAPath);
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, '.gitignore'), [
      '# AgentBoard 运行态数据（库为准，不进 git）',
      '*.db',
      '*.db-wal',
      '*.db-shm',
      'localize.json',
      'attachments/',
      '',
    ].join('\n'), 'utf8');
    exportWorkspaceSnapshot({
      db: t.db,
      workspaceId: wsA,
      workspacePath: wsAPath,
      sourceDbPath: t.db.name,
    });
    const gitignore = readFileSync(join(stateDir, '.gitignore'), 'utf8');
    expect(gitignore).toContain('claims/');
    expect(gitignore).toContain('attachments/');
    expect(gitignore).toContain('localize.json');
  });
});
