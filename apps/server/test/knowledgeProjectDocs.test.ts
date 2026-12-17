/**
 * 卡 572e632d：工作区 `<workspace>/Docs` 普通项目文档只读并入知识库视图层。
 *
 * 覆盖：列表 source_kind/path、检索 score<=0 与「项目文档」markdown、详情 body_md、
 * `knowledge:<id>` / slug resolve、反链、未解析、星图节点与边、以及唯一写入口
 * `PUT /api/knowledge/sources/detail` 之后只读视图可见。
 */
 import { createHash } from 'node:crypto';
 import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
 import { createApp } from '../src/index.js';

const sources = [{ source_id: 's', source_type: 'agent' as const, locator: 'issue:1', captured_at: 1, content_hash: '0123456789abcdef'.repeat(4), snapshot: 'verified' }];
const evidence = [{ source_id: 's', locator: 'issue:1' }];
 const MANAGED_ID = 'aaaaaaaa-1111-4111-8111-000000000001';
 /** 与 DocSourceIndex 的 docs 来源 id 公式一致：sha256('docs\n' + rel_path) 前 16 位 */
 const docIdOf = (rel: string): string => createHash('sha256').update(`docs\n${rel}`).digest('hex').slice(0, 16);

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

  it('星图节点来源标记：项目文档 source_kind/path 与 managed source_kind', async () => {
    const r = await request(app).get('/api/knowledge/graph').query({ scope: 'workspace', workspace_id: ws });
    expect(r.status).toBe(200);
    const projectNode = r.body.nodes.find((n: { id: string }) => n.id === docIdOf('guide/setup.md'));
    const managedNode = r.body.nodes.find((n: { id: string }) => n.id === MANAGED_ID);
    expect(projectNode).toBeTruthy();
    expect(managedNode).toBeTruthy();
    expect(projectNode.path).toBe('Docs/guide/setup.md');
    expect(projectNode.source_kind).toBe('project_doc');
    expect(managedNode.source_kind).toBe('managed');
  });
  it('嵌套 Docs 子目录文档进入 pages/search，工作区根 md 不进入', async () => {
    mkdirSync(join(projectDocs, 'sub'), { recursive: true });
    writeProject('sub/a.md', '嵌套项目文档正文');
    writeFileSync(join(wsPath, 'outside.md'), '工作区根目录文档', 'utf8');
    const id = docIdOf('sub/a.md');
    const pages = await request(app).get('/api/knowledge/pages').query({ scope: 'workspace', workspace_id: ws, status: 'all' });
    expect(pages.status).toBe(200);
    const row = pages.body.items.find((item: { id: string }) => item.id === id);
    expect(row).toBeTruthy();
    expect(row.source_kind).toBe('project_doc');
    expect(row.path).toBe('Docs/sub/a.md');
    expect(pages.body.items.some((item: { path: string }) => item.path === 'outside.md')).toBe(false);
    const search = await request(app).get('/api/knowledge/search').query({ q: '嵌套项目文档', scope: 'workspace', workspace_id: ws });
    expect(search.body.some((item: { id: string }) => item.id === id)).toBe(true);
  });

  it('项目文档 id 不能走 managed 写端点；原文件字节不变；sources/detail 写回后只读视图刷新', async () => {
    mkdirSync(join(projectDocs, 'sub'), { recursive: true });
    writeProject('sub/b.md', '写入隔离原文');
    const id = docIdOf('sub/b.md');
    const target = join(projectDocs, 'sub/b.md');
    const before = readFileSync(target);
    const put = await request(app).put(`/api/knowledge/pages/${id}`).send({
      scope: 'workspace', workspace_id: ws, expected_revision: 1, body_md: '篡改内容',
    });
    expect(put.status).toBeGreaterThanOrEqual(400);
    expect(readFileSync(target).equals(before)).toBe(true);

    const detail = await request(app).get('/api/knowledge/sources/detail').query({ workspace_id: ws, id });
    expect(detail.status).toBe(200);
    const edited = await request(app).put('/api/knowledge/sources/detail').send({
      workspace_id: ws, id, body_md: '# 改写后的标题\n\n改写正文唯一标记', expected_mtime_ms: detail.body.source.mtime_ms,
    });
    expect(edited.status).toBe(200);
    const search = await request(app).get('/api/knowledge/search').query({ q: '改写正文唯一标记', scope: 'workspace', workspace_id: ws });
    expect(search.body.some((item: { id: string }) => item.id === id)).toBe(true);
    const pages = await request(app).get('/api/knowledge/pages').query({ scope: 'workspace', workspace_id: ws, status: 'all' });
    const row = pages.body.items.find((item: { id: string }) => item.id === id);
    expect(row).toBeTruthy();
    expect(row.title).toBe('改写后的标题');
    const graph = await request(app).get('/api/knowledge/graph').query({ scope: 'workspace', workspace_id: ws, include_isolated: 'true' });
    const node = graph.body.nodes.find((item: { id: string }) => item.id === id);
    expect(node).toBeTruthy();
    expect(node.source_kind).toBe('project_doc');
    expect(node.path).toBe('Docs/sub/b.md');
  });

  it('/pages 合并分页与 status/invalid_only 行为', async () => {
    const archivedId = 'aaaaaaaa-1111-4111-8111-00000000000a';
    const { content: archivedContent } = renderDocWithHash({
      id: archivedId, slug: 'managed-archived', title: 'Managed 归档', revision: 1,
      scope: 'workspace' as const, workspace_id: ws, status: 'archived' as const,
      domain: 'knowledge', category: 'open', landed: null, sources, evidence,
      expires_at: null, created_at: 1, updated_at: 1, content_hash: '',
    } as unknown as Parameters<typeof renderDocWithHash>[0], '归档内容');
    writeFileSync(join(managedDocs, docFileNameFor('managed-archived')), archivedContent, 'utf8');
    writeFileSync(join(managedDocs, 'broken.md'), '没有 front matter 的坏页', 'utf8');

    const active = await request(app).get('/api/knowledge/pages').query({ scope: 'workspace', workspace_id: ws, status: 'active' });
    expect(active.body.items.some((item: { id: string }) => item.id === archivedId)).toBe(false);
    expect(active.body.items.some((item: { source_kind: string }) => item.source_kind === 'project_doc')).toBe(true);

    const all = await request(app).get('/api/knowledge/pages').query({ scope: 'workspace', workspace_id: ws, status: 'all' });
    expect(all.body.items.some((item: { id: string }) => item.id === archivedId)).toBe(true);

    const archived = await request(app).get('/api/knowledge/pages').query({ scope: 'workspace', workspace_id: ws, status: 'archived' });
    expect(archived.body.items.some((item: { id: string }) => item.id === archivedId)).toBe(true);
    expect(archived.body.items.some((item: { source_kind: string }) => item.source_kind === 'project_doc')).toBe(false);

    const deleted = await request(app).get('/api/knowledge/pages').query({ scope: 'workspace', workspace_id: ws, status: 'deleted' });
    expect(deleted.body.items.some((item: { source_kind: string }) => item.source_kind === 'project_doc')).toBe(false);

    const invalid = await request(app).get('/api/knowledge/pages').query({ scope: 'workspace', workspace_id: ws, invalid_only: 'true' });
    expect(invalid.body.items).toEqual([]);
    expect(invalid.body.invalid_count).toBeGreaterThan(0);
    expect(invalid.body.invalid.some((item: { file_name: string }) => item.file_name === 'broken.md')).toBe(true);

    const page1 = await request(app).get('/api/knowledge/pages').query({ scope: 'workspace', workspace_id: ws, status: 'all', limit: 1, offset: 0 });
    expect(page1.body.items).toHaveLength(1);
    expect(page1.body.next_offset).not.toBeNull();
  });

  async function loadProjectId(): Promise<string> {
    const list = await request(app).get('/api/knowledge/pages').query({ scope: 'workspace', workspace_id: ws });
    const project = list.body.items.find((row: { source_kind: string }) => row.source_kind === 'project_doc');
    return project.id as string;
  }
});

// RULE-3：真实 createApp() 装配下，知识库端点非 404 且项目文档可被列表/星图读到。
describe('knowledge 项目文档真实 createApp 装配（RULE-3）', () => {
  it('createApp() 下 /api/knowledge/pages 与 /graph 非 404 且可见项目文档', async () => {
    const t = createTestDb();
    const wsPath = mkdtempSync(join(tmpdir(), 'ab-kb-app-'));
    try {
      const ws = createWorkspace(t.db, { name: '真实装配', path: wsPath });
      const projectDocs = join(wsPath, 'Docs');
      mkdirSync(projectDocs, { recursive: true });
      writeFileSync(join(projectDocs, 'real.md'), '真实装配项目文档', 'utf8');
      const { app } = await createApp({ db: t.db, refreshClisOnBoot: false, attachmentStorageDir: join(wsPath, 'attachments') });
      const pages = await request(app).get('/api/knowledge/pages').query({ scope: 'workspace', workspace_id: ws.id, status: 'all' });
      expect(pages.status).toBe(200);
      expect(pages.body.items.some((item: { path: string }) => item.path === 'Docs/real.md')).toBe(true);
      const graph = await request(app).get('/api/knowledge/graph').query({ scope: 'workspace', workspace_id: ws.id, include_isolated: 'true' });
      expect(graph.status).toBe(200);
      expect(graph.body.nodes.some((node: { source_kind: string }) => node.source_kind === 'project_doc')).toBe(true);
    } finally {
      rmSync(wsPath, { recursive: true, force: true });
      t.cleanup();
    }
  });
});
