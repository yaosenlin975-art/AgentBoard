/**
 * 卡 572e632d：工作区 `<workspace>/Docs` 普通项目文档只读并入知识库视图层。
 *
 * 覆盖：列表 source_kind/path、检索 score<=0 与「项目文档」markdown、详情 body_md、
 * `knowledge:<id>` / slug resolve、反链、未解析、星图节点与边、以及唯一写入口
 * `PUT /api/knowledge/sources/detail` 之后只读视图可见。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import express, { type Express } from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
import { createTestDb, type TestDb } from './helpers.js';
import { createWorkspace } from '../src/db/repos/workspace.js';
import { createKnowledgeRouter } from '../src/api/knowledgeRoutes.js';
import { errorHandler } from '../src/api/routes.js';
import { renderDocWithHash } from '../src/knowledge/frontMatter.js';
import { docFileNameFor } from '@agentboard/shared';

const sources = [{ source_id: 's', source_type: 'agent' as const, locator: 'issue:1', captured_at: 1, content_hash: '0123456789abcdef'.repeat(4), snapshot: 'verified' }];
const evidence = [{ source_id: 's', locator: 'issue:1' }];
const MANAGED_ID = 'aaaaaaaa-1111-4111-8111-000000000001';

describe('knowledge 项目文档只读合并（572e632d）', () => {
  let t: TestDb;
  let root: string;
  let wsPath: string;
  let ws: string;
  let projectDocs: string;
  let managedDocs: string;
  let app: Express;

  const writeManaged = (body: string): void => {
    const meta = {
      id: MANAGED_ID, slug: 'managed-目标', title: 'Managed 目标', revision: 1,
      scope: 'workspace' as const, workspace_id: ws, status: 'active' as const,
      domain: 'knowledge', category: 'open', landed: null, sources, evidence,
      expires_at: null, created_at: 1000, updated_at: 1000,
      created_by: 'tester', updated_by: 'tester', change_note: '',
    } as unknown as Parameters<typeof renderDocWithHash>[0];
    const { content } = renderDocWithHash(meta, body);
    writeFileSync(join(managedDocs, docFileNameFor('managed-目标')), content, 'utf8');
  };

  const writeProject = (rel: string, content: string): void => {
    const full = join(projectDocs, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
  };

  beforeEach(() => {
    t = createTestDb();
    root = mkdtempSync(join(tmpdir(), 'agentboard-project-docs-'));
    wsPath = join(root, 'ws');
    mkdirSync(wsPath, { recursive: true });
    managedDocs = join(wsPath, '.agentboard', 'Docs');
    projectDocs = join(wsPath, 'Docs');
    mkdirSync(managedDocs, { recursive: true });
    mkdirSync(projectDocs, { recursive: true });
    ws = createWorkspace(t.db, { name: 'WS', path: wsPath }).id;
    writeManaged('缓存失效 的运维记录。[[guide/setup]] [[项目缺失]]');
    writeProject('guide/setup.md', '# 项目指南\n\n这是项目文档正文，包含 缓存失效 关键词。\n\n[[managed-目标]]\n\n[[missing-doc]]\n');
    app = express();
    app.use(express.json());
    app.use('/api/knowledge', createKnowledgeRouter({
      getWorkspaceRow: (workspaceId) => {
        const row = t.db.prepare('SELECT id, name, path FROM workspace WHERE id=?').get(workspaceId) as { id: string; name: string; path: string } | undefined;
        return row ?? null;
      },
      listWorkspaceRows: () => [{ id: ws, path: wsPath }],
    }));
    app.use(errorHandler);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    t.cleanup();
  });

  it('列表合并：项目文档带 source_kind=project_doc 与 path，托管页为 managed；common 不含项目文档', async () => {
    const res = await request(app).get('/api/knowledge/pages').query({ scope: 'workspace', workspace_id: ws });
    expect(res.status).toBe(200);
    const project = res.body.items.find((row: { source_kind: string }) => row.source_kind === 'project_doc');
    const managed = res.body.items.find((row: { id: string }) => row.id === MANAGED_ID);
    expect(project).toMatchObject({ scope: 'workspace', workspace_id: ws, path: 'Docs/guide/setup.md', title: '项目指南', status: 'active', revision: 1 });
    expect(project.id).toMatch(/^[0-9a-f]{16}$/);
    expect(managed).toMatchObject({ source_kind: 'managed', id: MANAGED_ID });
    const common = await request(app).get('/api/knowledge/pages').query({ scope: 'common' });
    expect(common.body.items).toEqual([]);
  });

  it('检索合并：项目文档 score<=0 且 link_info.markdown 含「项目文档」，托管仍为「知识卡」', async () => {
    const res = await request(app).get('/api/knowledge/search').query({ scope: 'workspace', workspace_id: ws, q: '缓存失效' });
    expect(res.status).toBe(200);
    const project = res.body.find((row: { source_kind: string }) => row.source_kind === 'project_doc');
    const managed = res.body.find((row: { id: string }) => row.id === MANAGED_ID);
    expect(project.score).toBeLessThanOrEqual(0);
    expect(project.link).toBe(`knowledge:${project.id}`);
    expect(project.link_info.markdown).toContain('项目文档');
    expect(project.path).toBe('Docs/guide/setup.md');
    expect(managed.score).toBeLessThanOrEqual(0);
    expect(managed.link_info.markdown).toContain('知识卡');
    const short = await request(app).get('/api/knowledge/search').query({ scope: 'workspace', workspace_id: ws, q: '项目' });
    expect(short.body).toHaveLength(2);
    const shortProject = short.body.find((row: { source_kind: string }) => row.source_kind === 'project_doc');
    const shortManaged = short.body.find((row: { id: string }) => row.id === MANAGED_ID);
    expect(shortProject).toMatchObject({ score: -1 });
    expect(shortManaged).toMatchObject({ score: 0 });
    expect(shortProject.link_info.markdown).toContain('项目文档');
  });

  it('详情：项目文档返回 body_md 与「项目文档」link_info，统计反链/出链/未解析', async () => {
    const list = await request(app).get('/api/knowledge/pages').query({ scope: 'workspace', workspace_id: ws });
    const project = list.body.items.find((row: { source_kind: string }) => row.source_kind === 'project_doc');
    const res = await request(app).get(`/api/knowledge/pages/${project.id}`).query({ scope: 'workspace', workspace_id: ws });
    expect(res.status).toBe(200);
    expect(res.body.body_md).toContain('项目指南');
    expect(res.body.link).toBe(`knowledge:${project.id}`);
    expect(res.body.link_info.markdown).toContain('项目文档');
    expect(res.body.sources).toEqual([]);
    expect(res.body.backlinks_count).toBeGreaterThanOrEqual(1);
    expect(res.body.links_out_count).toBeGreaterThanOrEqual(1);
    expect(res.body.unresolved_links.map((item: { raw_target: string }) => item.raw_target)).toContain('missing-doc');
  });

  it('resolve：knowledge:<id> 与 slug 命中项目文档；managed 仍解析为「知识卡」', async () => {
    const list = await request(app).get('/api/knowledge/pages').query({ scope: 'workspace', workspace_id: ws });
    const project = list.body.items.find((row: { source_kind: string }) => row.source_kind === 'project_doc');
    const byId = await request(app).get('/api/knowledge/resolve').query({ scope: 'workspace', workspace_id: ws, ref: `knowledge:${project.id}` });
    expect(byId.status).toBe(200);
    expect(byId.body.id).toBe(project.id);
    expect(byId.body.link_info.markdown).toContain('项目文档');
    const bySlug = await request(app).get('/api/knowledge/resolve').query({ scope: 'workspace', workspace_id: ws, ref: 'guide/setup' });
    expect(bySlug.status).toBe(200);
    expect(bySlug.body.id).toBe(project.id);
    const managed = await request(app).get('/api/knowledge/resolve').query({ scope: 'workspace', workspace_id: ws, ref: `knowledge:${MANAGED_ID}` });
    expect(managed.status).toBe(200);
    expect(managed.body.link_info.markdown).toContain('知识卡');
  });

  it('反链：managed→项目文档 与 项目文档→managed 双向合并', async () => {
    const list = await request(app).get('/api/knowledge/pages').query({ scope: 'workspace', workspace_id: ws });
    const project = list.body.items.find((row: { source_kind: string }) => row.source_kind === 'project_doc');
    const projectBacklinks = await request(app).get(`/api/knowledge/pages/${project.id}/backlinks`).query({ scope: 'workspace', workspace_id: ws });
    expect(projectBacklinks.status).toBe(200);
    expect(projectBacklinks.body.items.map((row: { page_id: string }) => row.page_id)).toContain(MANAGED_ID);
    const managedBacklinks = await request(app).get(`/api/knowledge/pages/${MANAGED_ID}/backlinks`).query({ scope: 'workspace', workspace_id: ws });
    expect(managedBacklinks.status).toBe(200);
    expect(managedBacklinks.body.items.map((row: { page_id: string }) => row.page_id)).toContain(project.id);
  });

  it('未解析：项目文档缺目标与 managed 缺目标分别报告', async () => {
    const list = await request(app).get('/api/knowledge/pages').query({ scope: 'workspace', workspace_id: ws });
    const project = list.body.items.find((row: { source_kind: string }) => row.source_kind === 'project_doc');
    const projectUnresolved = await request(app).get(`/api/knowledge/pages/${project.id}/unresolved`).query({ scope: 'workspace', workspace_id: ws });
    expect(projectUnresolved.status).toBe(200);
    expect(projectUnresolved.body.items.map((item: { raw_target: string }) => item.raw_target)).toContain('missing-doc');
    const managedUnresolved = await request(app).get(`/api/knowledge/pages/${MANAGED_ID}/unresolved`).query({ scope: 'workspace', workspace_id: ws });
    expect(managedUnresolved.status).toBe(200);
    expect(managedUnresolved.body.items.map((item: { raw_target: string }) => item.raw_target)).toContain('项目缺失');
  });

  it('星图：项目文档成为节点，managed→项目文档生成 link 边', async () => {
    const list = await request(app).get('/api/knowledge/pages').query({ scope: 'workspace', workspace_id: ws });
    const project = list.body.items.find((row: { source_kind: string }) => row.source_kind === 'project_doc');
    const res = await request(app).get('/api/knowledge/graph').query({ scope: 'workspace', workspace_id: ws, edge_kinds: 'link' });
    expect(res.status).toBe(200);
    expect(res.body.nodes.some((node: { id: string }) => node.id === project.id)).toBe(true);
    const edge = res.body.edges.find((item: { source: string; target: string; kind: string }) => item.kind === 'link'
      && ((item.source === MANAGED_ID && item.target === project.id) || (item.source === project.id && item.target === MANAGED_ID)));
    expect(edge).toBeDefined();
    // 双向互链在图聚合中合并为一条无向边，weight 为两侧之和
    expect(edge.weight).toBe(2);
  });

  it('写入口隔离：PUT /sources/detail 更新项目文档后只读视图可见；根目录其它 md 不提升', async () => {
    writeFileSync(join(wsPath, 'root-note.md'), '# 根目录笔记\n\n不应被提升。\n', 'utf8');
    const projectId = await loadProjectId();
    const sources = await request(app).get('/api/knowledge/sources').query({ workspace_id: ws });
    const source = sources.body.items.find((item: { id: string }) => item.id === projectId);
    expect(source).toBeDefined();
    const put = await request(app).put('/api/knowledge/sources/detail').send({
      workspace_id: ws, id: source.id, body_md: '# 项目指南（已更新）\n\n新正文。\n', expected_mtime_ms: source.mtime_ms,
    });
    expect(put.status).toBe(200);
    const list = await request(app).get('/api/knowledge/pages').query({ scope: 'workspace', workspace_id: ws });
    const project = list.body.items.find((row: { source_kind: string }) => row.source_kind === 'project_doc');
    expect(project.path).toBe('Docs/guide/setup.md');
    expect(list.body.items.some((row: { path: string }) => row.path === 'Docs/root-note.md')).toBe(false);
    const detail = await request(app).get(`/api/knowledge/pages/${project.id}`).query({ scope: 'workspace', workspace_id: ws });
    expect(detail.body.body_md).toContain('项目指南（已更新）');
  });

  async function loadProjectId(): Promise<string> {
    const list = await request(app).get('/api/knowledge/pages').query({ scope: 'workspace', workspace_id: ws });
    const project = list.body.items.find((row: { source_kind: string }) => row.source_kind === 'project_doc');
    return project.id as string;
  }
});
