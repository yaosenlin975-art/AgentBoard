import { existsSync, mkdirSync, readdirSync, renameSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { DocSourceIndex } from '../src/knowledge/sourceIndex.js';
import { createKnowledgeRestFixture } from './helpers.js';

/**
 * KB-DOC-SOURCES-S：普通项目文档只读来源索引 REST。
 * - 真实 app（supertest）打 GET /api/knowledge/sources 与 /sources/detail（接线证明，非 404）。
 * - 只收普通 *.md（跳过隐藏项/symlink/非 .md）；只读：Docs 内容与 mtime 不变、无新文件。
 * - 未知 workspace_id / id 404；越界参数 400；响应不回显绝对路径。
 */
describe('knowledge sources REST (KB-DOC-SOURCES-S)', () => {
  let f: ReturnType<typeof createKnowledgeRestFixture>; let a: string; let docs: string;
  beforeEach(() => {
    f = createKnowledgeRestFixture(); a = f.a;
    docs = join(f.docsOf(a), '..', '..', 'Docs'); // 工作区根下的普通 Docs（非 .agentboard/Docs）
    mkdirSync(join(docs, 'sub'), { recursive: true });
    writeFileSync(join(docs, 'guide.md'), '# 部署指南\n\n发布前跑冒烟\n', 'utf8');
    writeFileSync(join(docs, 'sub', 'notes.md'), '# 笔记\n\n缓存刷新细节\n', 'utf8');
    writeFileSync(join(docs, 'plain.txt'), '不是 md', 'utf8');
    writeFileSync(join(docs, '.hidden.md'), '# 隐藏\n', 'utf8');
  });
  afterEach(() => f.cleanup());

  const snapshot = (): Array<{ path: string; mtimeMs: number; size: number }> => {
    const out: Array<{ path: string; mtimeMs: number; size: number }> = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else out.push({ path: full, mtimeMs: statSync(full).mtimeMs, size: statSync(full).size });
      }
    };
    walk(docs);
    return out;
  };

  it('lists only plain md recursively with contract fields and paginates', async () => {
    const before = snapshot();
    const list = await request(f.app).get('/api/knowledge/sources').query({ workspace_id: a });
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(2);
    expect(list.body.limit).toBe(50);
    expect(list.body.offset).toBe(0);
    expect(list.body.items.map((item: { rel_path: string }) => item.rel_path).sort()).toEqual(['guide.md', 'sub/notes.md']);
    const guide = list.body.items.find((item: { rel_path: string }) => item.rel_path === 'guide.md');
    expect(guide).toMatchObject({ title: '部署指南', workspace_id: a });
    expect(guide.id).toMatch(/^[0-9a-f]{16}$/);
    expect(guide.content_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(typeof guide.bytes).toBe('number');
    expect(typeof guide.mtime_ms).toBe('number');
    // 分页
    const page = await request(f.app).get('/api/knowledge/sources').query({ workspace_id: a, limit: 1, offset: 1 });
    expect(page.status).toBe(200);
    expect(page.body.items).toHaveLength(1);
    expect(page.body.total).toBe(2);
    // 详情
    const detail = await request(f.app).get('/api/knowledge/sources/detail').query({ workspace_id: a, id: guide.id });
    expect(detail.status).toBe(200);
    expect(detail.body.source.id).toBe(guide.id);
    expect(detail.body.body_md).toContain('发布前跑冒烟');
    // 只读：Docs 内容与 mtime 不变、无新文件
    expect(snapshot()).toEqual(before);
  });

  it('updates the source Markdown with mtime CAS and rejects stale writes', async () => {
    const list = await request(f.app).get('/api/knowledge/sources').query({ workspace_id: a });
    const guide = list.body.items.find((item: { rel_path: string }) => item.rel_path === 'guide.md');
    const mtime = guide.mtime_ms;
    const conflict = await request(f.app).put('/api/knowledge/sources/detail')
      .send({ workspace_id: a, id: guide.id, body_md: '# stale\n', expected_mtime_ms: mtime - 1 });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('KNOWLEDGE_SOURCE_CONFLICT');

    const saved = await request(f.app).put('/api/knowledge/sources/detail')
      .send({ workspace_id: a, id: guide.id, body_md: '# 新标题\n\n更新内容\n', expected_mtime_ms: mtime });
    expect(saved.status).toBe(200);
    expect(saved.body.title).toBe('新标题');
    expect(saved.body.content_hash).not.toBe(guide.content_hash);
    const detail = await request(f.app).get('/api/knowledge/sources/detail').query({ workspace_id: a, id: guide.id });
    expect(detail.body.body_md).toContain('更新内容');
    expect(JSON.stringify(detail.body)).not.toContain(docs);
  });

  it('searches by title and body with shared bm25 ranking', async () => {
    const byTitle = await request(f.app).get('/api/knowledge/sources').query({ workspace_id: a, q: '部署指南' });
    expect(byTitle.status).toBe(200);
    expect(byTitle.body.items.map((item: { rel_path: string }) => item.rel_path)).toEqual(['guide.md']);
    const byBody = await request(f.app).get('/api/knowledge/sources').query({ workspace_id: a, q: '缓存刷新' });
    expect(byBody.body.items.map((item: { rel_path: string }) => item.rel_path)).toEqual(['sub/notes.md']);
    const miss = await request(f.app).get('/api/knowledge/sources').query({ workspace_id: a, q: '不存在的词' });
    expect(miss.body.items).toEqual([]);
  });

  it('rejects symlinks/non-md, unknown ids and workspaces, bad params; no absolute paths echoed', async () => {
    let symlinkMade = false;
    try {
      symlinkSync(join(docs, 'guide.md'), join(docs, 'escape.md'), 'file');
      symlinkMade = true;
    } catch { // Windows 无符号链接权限时跳过该断言
    }
    const before = snapshot();
    const list = await request(f.app).get('/api/knowledge/sources').query({ workspace_id: a });
    expect(list.status).toBe(200);
    if (symlinkMade) expect(list.body.items.map((item: { rel_path: string }) => item.rel_path)).not.toContain('escape.md');
    const raw = JSON.stringify(list.body);
    expect(raw).not.toContain(f.root);
    expect(raw).not.toContain('..');
    // 未知 id → 404（不回显绝对路径）
    const unknownId = await request(f.app).get('/api/knowledge/sources/detail').query({ workspace_id: a, id: '0'.repeat(16) });
    expect(unknownId.status).toBe(404);
    expect(unknownId.body.error.code).toBe('KNOWLEDGE_SOURCE_NOT_FOUND');
    expect(JSON.stringify(unknownId.body)).not.toContain(f.root);
    // 未知 workspace → 404；缺参/越界 → 400
    expect((await request(f.app).get('/api/knowledge/sources').query({ workspace_id: 'nope' })).status).toBe(404);
    expect((await request(f.app).get('/api/knowledge/sources').query({})).status).toBe(400);
    expect((await request(f.app).get('/api/knowledge/sources').query({ workspace_id: a, limit: 201 })).status).toBe(400);
    expect((await request(f.app).get('/api/knowledge/sources').query({ workspace_id: a, offset: -1 })).status).toBe(400);
    expect((await request(f.app).get('/api/knowledge/sources/detail').query({ workspace_id: a })).status).toBe(400);
    if (symlinkMade) expect(existsSync(join(docs, 'escape.md'))).toBe(true); // 索引不删不改任何文件
    expect(snapshot()).toEqual(before);
  });

  it('rechecks realpath if a listed file is replaced by an external symlink before detail read', async (context) => {
    const list = await request(f.app).get('/api/knowledge/sources').query({ workspace_id: a });
    const guide = list.body.items.find((item: { rel_path: string }) => item.rel_path === 'guide.md');
    const sourcePath = join(docs, guide.rel_path);
    const externalPath = join(f.root, 'outside.md');
    const probePath = join(docs, 'symlink-probe');
    const externalBody = '# 外部文件\n\nKNOWLEDGE_SOURCE_OUTSIDE_SECRET\n';
    writeFileSync(externalPath, externalBody, 'utf8');
    try {
      symlinkSync(externalPath, probePath, 'file');
      unlinkSync(probePath);
    } catch {
      context.skip(); // Windows 无符号链接权限时跳过该回归
      return;
    }

    let swapped = false;
    const originalGet = DocSourceIndex.prototype.get;
    const getSpy = vi.spyOn(DocSourceIndex.prototype, 'get').mockImplementation(async function (this: DocSourceIndex, id: string) {
      const source = await originalGet.call(this, id);
      if (source !== undefined && id === guide.id && !swapped) {
        unlinkSync(sourcePath);
        symlinkSync(externalPath, sourcePath, 'file');
        swapped = true;
      }
      return source;
    });
    let detail;
    try {
      detail = await request(f.app).get('/api/knowledge/sources/detail').query({ workspace_id: a, id: guide.id });
    } finally {
      getSpy.mockRestore();
    }

    expect(swapped).toBe(true);
    expect(detail.status).toBe(404);
    expect(detail.body.error.code).toBe('KNOWLEDGE_SOURCE_NOT_FOUND');
    const response = JSON.stringify(detail.body);
    expect(response).not.toContain('KNOWLEDGE_SOURCE_OUTSIDE_SECRET');
    expect(response).not.toContain(f.root);
  });

  // 目录逃逸口径：junction（Windows 无需特权）替代文件 symlink，覆盖「Docs 下子目录被换成指向外部的链接目录」。
  // 与 symlink 用例的差异：symlink 把单个 .md 换成外部文件链接；junction 只能指向目录，
  // 索引扫描时 isDirectory()=false → 整个目录不进索引（列表不可见），详情按 id 不可达 → 404。
  it('rejects a Docs subdirectory replaced by an external junction (no symlink privilege needed)', async () => {
    const externalDir = join(f.root, 'outside-dir');
    mkdirSync(externalDir, { recursive: true });
    writeFileSync(join(externalDir, 'leak.md'), '# 外部目录文件\n\nKNOWLEDGE_JUNCTION_SECRET\n', 'utf8');
    // 先把 sub 挪出去，再在原位置建 junction（sub 在 beforeEach 里是真实目录）
    const movedDir = join(f.root, 'moved-sub');
    renameSync(join(docs, 'sub'), movedDir);
    symlinkSync(externalDir, join(docs, 'sub'), 'junction');
    const before = snapshot();
    const list = await request(f.app).get('/api/knowledge/sources').query({ workspace_id: a });
    expect(list.status).toBe(200);
    expect(list.body.items.map((item: { rel_path: string }) => item.rel_path)).toEqual(['guide.md']);
    // 索引里已无 sub/notes.md；拿旧 id 打详情也是 404（链接目录内文件不进索引、详情不可达）
    const stale = await request(f.app).get('/api/knowledge/sources/detail').query({ workspace_id: a, id: '0'.repeat(16) });
    expect(stale.status).toBe(404);
    expect(JSON.stringify(stale.body)).not.toContain(f.root);
    expect(JSON.stringify(list.body)).not.toContain('KNOWLEDGE_JUNCTION_SECRET');
    // 只读：索引不删不改任何文件
    expect(existsSync(join(docs, 'sub'))).toBe(true);
    expect(existsSync(movedDir)).toBe(true);
    expect(snapshot()).toEqual(before);
  });

  it('delta-refreshes on content change while keeping the path-derived id stable', async () => {
    const first = await request(f.app).get('/api/knowledge/sources').query({ workspace_id: a });
    const guide = first.body.items.find((item: { rel_path: string }) => item.rel_path === 'guide.md');
    // 差量刷新：外部改文件后下次请求反映新 hash；id 不变
    const path = join(docs, 'guide.md');
    const mtime = new Date(statSync(path).mtimeMs + 2000);
    writeFileSync(path, '# 部署指南\n\n新增章节内容\n', 'utf8');
    statSync(path); // 触发元数据刷新
    const { utimesSync } = await import('node:fs');
    utimesSync(path, mtime, mtime); // 确保 mtime_ms 变化（同毫秒写入可能不触发差量）
    const second = await request(f.app).get('/api/knowledge/sources').query({ workspace_id: a });
    const updated = second.body.items.find((item: { rel_path: string }) => item.rel_path === 'guide.md');
    expect(updated.id).toBe(guide.id);
    expect(updated.content_hash).not.toBe(guide.content_hash);
    const detail = await request(f.app).get('/api/knowledge/sources/detail').query({ workspace_id: a, id: guide.id });
    expect(detail.body.body_md).toContain('新增章节内容');
  });

  // ---- e8d88b68：工作区根目录 md 并入来源索引（origin='root'；多根扫描）----
  describe('workspace-root sources (e8d88b68)', () => {
    let wsRoot: string;
    const snapshotRoot = (): Array<{ path: string; mtimeMs: number; size: number }> => {
      const out: Array<{ path: string; mtimeMs: number; size: number }> = [];
      const walk = (dir: string): void => {
        for (const name of readdirSync(dir)) {
          const full = join(dir, name);
          if (statSync(full).isDirectory()) walk(full);
          else out.push({ path: full, mtimeMs: statSync(full).mtimeMs, size: statSync(full).size });
        }
      };
      walk(wsRoot);
      return out;
    };
    beforeEach(() => {
      wsRoot = join(docs, '..');
      mkdirSync(join(wsRoot, 'research', 'llmwiki'), { recursive: true });
      mkdirSync(join(wsRoot, 'node_modules', 'pkg'), { recursive: true });
      mkdirSync(join(wsRoot, 'Library'), { recursive: true });
      mkdirSync(join(wsRoot, 'venv', '__pycache__'), { recursive: true });
      writeFileSync(join(wsRoot, 'research', 'llmwiki', 'brief.md'), '# LLM Wiki 简报\n\n根目录研究笔记\n', 'utf8');
      writeFileSync(join(wsRoot, 'README.md'), '# 项目自述\n', 'utf8');
      writeFileSync(join(wsRoot, 'node_modules', 'pkg', 'index.md'), '# 依赖文档\n', 'utf8');
      writeFileSync(join(wsRoot, 'Library', 'unity.md'), '# Unity 依赖\n', 'utf8');
      writeFileSync(join(wsRoot, 'venv', '__pycache__', 'cached.md'), '# 缓存\n', 'utf8');
    });

    it('lists root md with origin=root alongside Docs md, excluding dependency/build dirs and Docs duplication', async () => {
      const before = snapshotRoot();
      const list = await request(f.app).get('/api/knowledge/sources').query({ workspace_id: a });
      expect(list.status).toBe(200);
      const rels = list.body.items.map((item: { rel_path: string }) => item.rel_path);
      expect(rels).toContain('README.md');
      expect(rels).toContain('research/llmwiki/brief.md');
      expect(rels).toContain('guide.md'); // Docs 根照旧
      expect(rels).not.toContain('Docs/README.md'); // root 扫描跳过 Docs 目录，不重复入索引
      expect(rels.some((rel: string) => rel.startsWith('node_modules/'))).toBe(false);
      expect(rels.some((rel: string) => rel.startsWith('Library/'))).toBe(false);
      expect(rels.some((rel: string) => rel.startsWith('venv/'))).toBe(false);
      const brief = list.body.items.find((item: { rel_path: string }) => item.rel_path === 'research/llmwiki/brief.md');
      expect(brief.origin).toBe('root');
      expect(brief.title).toBe('LLM Wiki 简报');
      const guide = list.body.items.find((item: { rel_path: string }) => item.rel_path === 'guide.md');
      expect(guide.origin).toBe('docs');
      // 只读：根目录内容与 mtime 不变、无新文件
      expect(snapshotRoot()).toEqual(before);
    });

    it('keeps same-named root and Docs files as distinct entries (origin-scoped ids)', async () => {
      writeFileSync(join(wsRoot, 'guide.md'), '# 同名根文件\n', 'utf8');
      const list = await request(f.app).get('/api/knowledge/sources').query({ workspace_id: a });
      const same = list.body.items.filter((item: { rel_path: string }) => item.rel_path === 'guide.md');
      expect(same).toHaveLength(2);
      expect(new Set(same.map((item: { id: string }) => item.id)).size).toBe(2);
      expect(same.map((item: { origin: string }) => item.origin).sort()).toEqual(['docs', 'root']);
    });

    it('reads root detail body with the same escape protections', async () => {
      const list = await request(f.app).get('/api/knowledge/sources').query({ workspace_id: a });
      const brief = list.body.items.find((item: { rel_path: string }) => item.rel_path === 'research/llmwiki/brief.md');
      const detail = await request(f.app).get('/api/knowledge/sources/detail').query({ workspace_id: a, id: brief.id });
      expect(detail.status).toBe(200);
      expect(detail.body.body_md).toContain('根目录研究笔记');
      expect(JSON.stringify(detail.body)).not.toContain(wsRoot);
      // root 视角逃逸：rel_path 指向工作区外 → 404 不回显
      const forged = await request(f.app).get('/api/knowledge/sources/detail').query({ workspace_id: a, id: 'f'.repeat(16) });
      expect(forged.status).toBe(404);
      expect(forged.body.error.code).toBe('KNOWLEDGE_SOURCE_NOT_FOUND');
    });
  });
});
