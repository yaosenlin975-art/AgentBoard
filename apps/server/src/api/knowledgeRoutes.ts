/**
 * P2-01（方向 B §7.2）：知识路由——数据源从 SQLite 换成 `Docs/*.md` 文件仓储。
 *
 * 签名变更：`createKnowledgeRouter(options)` 不再接收 `Db` 与跨库注入（getWorkspaceDb/listWorkspaceDbs
 * 已删，知识数据不再走任何 SQLite）；工作区路径来自中心库注册表的注入 `getWorkspaceRow`（M13：
 * 中心库只存注册表/成员/账号元数据），旧库只读探测仅在图片兼容读取时注入。
 *
 * 端点契约（路径与响应形状尽量不变，Docs/api.md 由 P2-04 同步）：
 * - 页面 CRUD / 列表 / 检索 / 图 / 反链 / resolve / find-source 全部走文件仓储（knowledge/* 层）；
 * - `page_commit` 每页 git 快照随文件事实源退出：响应带 `committed=false + skipped=true` 的显式标记
 *   （文件写成功即命令成功，写文件成败即端点成败）；
 * - `/pages/:id/revisions` 返回空集（§8 #5 已定：放弃单页历史；旧库历史走 export-legacy 只读导出）；
 * - `/reparse` 语义改为「重建两目录扫描索引 + reconcile 只读报告」（响应形状向后兼容，报告为附加字段）；
 * - 新增 409 `KNOWLEDGE_FILE_CONFLICT`（外部编辑/锁冲突；CLI 409 → exit 2）。
 */
import express, { Router } from 'express';
import { z } from 'zod';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { KnowledgePage, KnowledgeScope, ServerWsEvent } from '@agentboard/shared';
import { normalizeDocSlug } from '@agentboard/shared';
import type { Db } from '../db/connection.js';
import { ApiError, NotFoundError, ValidationError } from '../errors.js';
import { KnowledgeErrorCode } from './knowledgeCodes.js';
import { zhZodIssue } from './zod.js';
import { GRAPH_MAX_EDGES, GRAPH_MAX_NODES, GRAPH_MAX_PAGES, GRAPH_SOURCE_HASH_MAX_COOCCURRENCE, GRAPH_SOURCE_LOCATOR_MAX_COOCCURRENCE, buildKnowledgeGraph, type GraphInputRow } from '../services/knowledgeGraph.js';
import { knowledgeLinkFields } from '../services/knowledgeResolve.js';
import type { KnowledgeLinkInfo, KnowledgeResolveResult, ResolveScope } from '../services/knowledgeResolve.js';
import { KNOWLEDGE_IMAGE_MAX_BYTES, type KnowledgeImageStore } from '../services/knowledgeImages.js';
import {
  defaultFileSystemDeps,
  defaultOpenProcessDeps,
  openLocalFile,
  resolveLocalFile,
  type FileSystemDeps,
  type OpenProcessDeps,
} from '../services/fileOpener.js';
import { httpMutation } from '../services/idempotency.js';
import { parseMultipart } from '../services/multipart.js';
import { knowledgeCreateSchema, knowledgeReviseSchema, knowledgeActionSchema, knowledgeImportSchema, knowledgeScopeFields } from './schemas.js';
import { planImport, buildSources, slugifyTitle } from '../services/knowledgeImport.js';
import { validateKnowledgeScope } from '../services/knowledge.js';
import { normalizeLinkTarget, parseKnowledgeRefs } from '../services/knowledgeLinks.js';
import type { KnowledgePageListRow } from '../db/repos/knowledgeSearch.js';
import { knowledgeDocsStore, type ScopeSelector } from '../knowledge/store.js';
import { reconcileDocsDir } from '../knowledge/reconcile.js';
import { DocSourceIndex } from '../knowledge/sourceIndex.js';
import { ProjectDocKnowledge, type ProjectDocRow, type ProjectDocSearchHit, type ProjectDocPage, type ProjectDocLink, type ProjectDocUnresolved, type ProjectDocBacklink } from '../knowledge/projectDocsKnowledge.js';
import { ATTACHMENTS_DIR_NAME, assertInsideDocsDir } from '../knowledge/paths.js';
import { docFileNameFor, type KnowledgeFileMeta } from '@agentboard/shared';
import type { DocsDirOverrides } from '../knowledge/paths.js';
import type { DocsIndex } from '../knowledge/index.js';

/**
 * CLI-UX：把 zod 的英文 issue 转成中文并附可用值（服务端仍以 VALIDATION_ERROR 返回）。
 *
 * 查询参数一律用 `z.object({...})` 的默认 strip 语义，**不加 `.strict()`**：
 * strict 会对未知键报 Unrecognized key，等于「CLI 一加新参数，未升级的服务端整个命令全挂」。
 * 请求体（POST/PUT body）继续保持 `.strict()`，那是写入契约，拼错必须报错。
 */
function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw);
  if (!result.success) throw new ValidationError(result.error.issues.map(issue => zhZodIssue(issue)).join('; '));
  return result.data;
}
const integerQuery = (fallback: number, max: number) => z.coerce.number().int().min(0).max(max).default(fallback);
function scopeOf(raw: unknown): KnowledgeScope {
  const value = parse(z.object(knowledgeScopeFields), raw) as KnowledgeScope;
  validateKnowledgeScope(value);
  return value;
}

export interface KnowledgeRouterOptions {
  /** KB-IMG-1：知识页图片存储（legacy 兼容存储；测试注入；生产由 routes.ts 按解析器装配） */
  imageStore?: KnowledgeImageStore;
  /** 单次图聚合可加载的最大页数；默认 GRAPH_MAX_PAGES */
  maxGraphPages?: number;
  /** PROV-B：路径安全边界用到的 fs 视图（仅测试注入） */
  fileSystem?: FileSystemDeps;
  /** PROV-B：打开器用到的进程视图（仅测试注入） */
  openProcess?: OpenProcessDeps;
  /** M13：工作区注册表读取（中心库；返回注册行的 name/path），未知工作区返回 null */
  getWorkspaceRow?: (workspaceId: string) => { id: string; name: string; path: string } | null;
  /** /reparse 重扫候选：全部已注册工作区（中心库注册表；M13） */
  listWorkspaceRows?: () => Array<{ id: string; path: string }>;
  /** P2-01：Docs 目录覆盖（测试注入临时目录） */
  docsPaths?: DocsDirOverrides;
  /** P2-01：写锁实例标识（多实例区分） */
  instanceId?: string;
  /** 写幂等记录库（idempotency 表属服务基础设施，非知识数据；缺省不做幂等记录） */
  mutationDb?: Db;
  /** 旧库只读探测（图片兼容读取的 403/404 区分；页不在 Docs 时按旧库行判断归属） */
  legacyPageOwner?: (pageId: string) => { scope: 'common' | 'workspace'; workspace_id: string | null } | null;
  /** 知识写端点成功后广播 WS 事件（缺省不广播；测试注入收集器） */
  broadcast?: (event: ServerWsEvent) => void;
}

/** PROV-B 请求体（schema 内联，schemas.ts 属禁改集） */
const knowledgeFileOpenSchema = z.object({
  workspace_id: z.string().min(1).max(64),
  path: z.string().min(1).max(1000),
  line: z.number().int().min(1).max(1_000_000_000).optional(),
}).strict();

/** 文件事实源下的 page_commit 显式标记（committed=false + skipped=true = 不是失败） */
function fileCommitMarker(page: KnowledgePage, docsDir: string, workspacePath: string | null): { path: string; relative_path: string; committed: boolean; commit: string | null; reason: string; skipped?: boolean } {
  const filePath = `${docsDir.replace(/\\/g, '/')}/${docFileNameFor(page.slug)}`;
  const relativePath = workspacePath !== null
    ? relative(workspacePath, filePath).replace(/\\/g, '/')
    : relative(process.cwd(), filePath).replace(/\\/g, '/');
  return {
    path: filePath,
    relative_path: relativePath,
    committed: false,
    commit: null,
    reason: '知识页已是文件事实源（Docs/*.md），落盘即提交，不再产生每页 git 快照（BORROW-5.1 随文件仓储退役）',
    skipped: true,
  };
}

export function createKnowledgeRouter(options: KnowledgeRouterOptions = {}): Router {
  const maxGraphPages = options.maxGraphPages ?? GRAPH_MAX_PAGES;
  /** 合并检索时 managed 全量取数上限（项目文档命中需与 managed 同池按 score 排序，不能只取 limit+1） */
  const SEARCH_MERGE_FETCH_LIMIT = 100_000;
  const images = options.imageStore;
  const getWorkspaceRow = options.getWorkspaceRow ?? ((): null => null);
  const requireWorkspaceRow = (workspaceId: string | null | undefined): { id: string; name: string; path: string } => {
    if (workspaceId === undefined || workspaceId === null || workspaceId === '') throw new ValidationError('该 scope 必须提供 workspace_id');
    const row = getWorkspaceRow(workspaceId);
    if (row === null) throw new ApiError(404, 'WORKSPACE_NOT_FOUND', '工作空间不存在');
    return row;
  };

  /** scope selector + 两目录视图（索引按目录缓存；ensureFresh 在每次读前差量刷新） */
  const viewFor = (selector: ScopeSelector, workspaceId?: string | null) => {
    const workspacePath = selector.scope === 'common' ? null : requireWorkspaceRow(workspaceId ?? selector.workspace_id ?? undefined).path;
    return knowledgeDocsStore.view(selector, workspacePath, options.docsPaths);
  };
  /** scope 对应的目录与仓储（写路径用；identity 与目录一一对应） */
  const targetFor = (scope: 'workspace' | 'common', workspaceId?: string | null): { repo: ReturnType<typeof knowledgeDocsStore.repoFor>; workspacePath: string | null; docsDir: string } => {
    const identity = scope === 'workspace'
      ? { scope: 'workspace' as const, workspace_id: workspaceId ?? null }
      : { scope: 'common' as const, workspace_id: null };
    const workspacePath = scope === 'workspace' ? requireWorkspaceRow(workspaceId ?? undefined).path : null;
    const docsDir = knowledgeDocsStore.resolveDir(identity, workspacePath, options.docsPaths);
    return { repo: knowledgeDocsStore.repoFor(docsDir, identity, options.instanceId === undefined ? {} : { instanceId: options.instanceId }), workspacePath, docsDir };
  };

  const mutation = <T>(req: { headers: Record<string, unknown>; body?: unknown; query?: unknown; method: string; path: string }, perform: () => T): T => {
    if (options.mutationDb === undefined) return perform();
    return httpMutation(options.mutationDb, req as Parameters<typeof httpMutation>[1], perform).result;
  };

  /** 图片可见性：common 页对所有工作区可读；workspace 页只对同工作区可读；跨区/旧库行 → 403/404 区分 */
  function requireVisiblePage(pageId: string, rawScope: unknown, rawWorkspaceId: unknown) {
    const page = viewFor({ scope: 'common' }).pageById(pageId);
    const workspaceId = typeof rawWorkspaceId === 'string' && rawWorkspaceId !== '' ? rawWorkspaceId : null;
    if (page) return page.page;
    if (workspaceId === null) throw new ApiError(404, 'PAGE_NOT_FOUND', '知识页不存在');
    const scoped = viewFor({ scope: 'workspace', workspace_id: workspaceId }).pageById(pageId);
    if (scoped) return scoped.page;
    // 旧库兼容：页不在 Docs（未导出），按旧库行判断归属以区分 403/404
    const owner = options.legacyPageOwner?.(pageId) ?? null;
    if (owner !== null) throw new ApiError(403, KnowledgeErrorCode.SCOPE_FORBIDDEN, '该知识页属于其它工作区，无权访问其图片');
    throw new ApiError(404, 'PAGE_NOT_FOUND', '知识页不存在');
  }

  /** 页面出链统计（详情页 linkStats；从索引取，不落库。embed 未命中也计入 unresolved，P2-03） */
  function linkStatsOf(page: KnowledgePage, view: ReturnType<typeof viewFor>): { backlinks_count: number; links_out_count: number; unresolved_links: Array<{ raw_target: string; alias: string | null; heading: string | null }> } {
    const index = page.scope === 'common' ? view.common : view.requireWorkspace();
    const entry = index.getByIdIncludeArchived(page.id);
    const parsed = entry !== null ? parseKnowledgeRefs(entry.body, entry.meta.slug) : null;
    const pageRefs = parsed === null ? [] : [...parsed.links, ...parsed.embeds];
    const unresolved = pageRefs
      .filter(link => index.lookupTarget(link.target_slug_norm) === null
        && (page.scope === 'common' || view.common.lookupTarget(link.target_slug_norm) === null))
      .map(link => ({ raw_target: link.raw_target, alias: link.alias, heading: 'heading' in link ? (link.heading as string | null) : null }))
      .sort((a, b) => a.raw_target.localeCompare(b.raw_target));
    return {
      backlinks_count: view.backlinks(page.id).length,
      links_out_count: pageRefs.length,
      unresolved_links: unresolved,
    };
  }

  const router = Router();

  /** KB-DOC-SOURCES-S：普通项目文档只读来源索引（`<workspacePath>/Docs` + 工作区根 e8d88b68；按工作区缓存实例） */
  const sourceIndexes = new Map<string, DocSourceIndex>();
  const sourceIndexFor = (workspace: { id: string; path: string }): DocSourceIndex => {
    let index = sourceIndexes.get(workspace.id);
    if (index === undefined) {
      index = new DocSourceIndex(join(workspace.path, 'Docs'), workspace.id, workspace.path);
      sourceIndexes.set(workspace.id, index);
    }
    return index;
  };
  /** KB-KNOWLEDGE-SERVER：`<workspace>/Docs` 只读项目文档视图（按工作区 id 缓存） */
  const projectKnowledges = new Map<string, ProjectDocKnowledge>();
  const projectKnowledgeFor = (workspace: { id: string; path: string }): ProjectDocKnowledge => {
    let knowledge = projectKnowledges.get(workspace.id);
    if (knowledge === undefined) {
      knowledge = new ProjectDocKnowledge(join(workspace.path, 'Docs'), workspace.id);
      projectKnowledges.set(workspace.id, knowledge);
    }
    return knowledge;
  };
  /** scope 对应的项目文档视图；common 或未注册工作区返回 null（与「库内无行」一致，不 404） */
  const projectKnowledgeForScope = (scope: ScopeSelector, workspaceId?: string | null): ProjectDocKnowledge | null => {
    if (scope.scope === 'common') return null;
    const id = workspaceId ?? scope.workspace_id ?? undefined;
    if (id === undefined || id === null) return null;
    const row = getWorkspaceRow(id);
    return row === null ? null : projectKnowledgeFor(row);
  };
  /** 合并解析器：managed 工作区优先、再公共（M2），最后项目文档；供项目出链/反链/星图使用 */
  const combinedLookupFor = (view: ReturnType<typeof viewFor>, project: ProjectDocKnowledge | null) => {
    return async (slugNorm: string): Promise<string | null> => {
      view.common.ensureFresh();
      view.workspace?.ensureFresh();
      const workspaceHit = view.workspace?.lookupTarget(slugNorm) ?? null;
      if (workspaceHit !== null) return workspaceHit;
      const commonHit = view.common.lookupTarget(slugNorm);
      if (commonHit !== null) return commonHit;
      return project === null ? null : project.lookupTarget(slugNorm);
    };
  };

  // ---- 检索（bm25 排序 + 1–2 字符子串 + snippet，由 .index.json/内存索引承载）----
  router.get('/search', async (req, res) => {
    const input = parse(z.object({ scope: z.enum(['common', 'workspace', 'both']), workspace_id: z.string().min(1).optional(), q: z.string(), limit: integerQuery(5, 20).refine(n => n > 0) }), req.query);
    type SearchItem = { page_id: string; title: string; slug: string; scope: string; workspace_id: string | null; revision: number; score: number; source_kind?: string };
    const withLink = (row: { page_id: string; title: string; slug: string; scope: string; workspace_id: string | null; revision: number }) => ({
      ...row,
      ...knowledgeLinkFields({ id: row.page_id, title: row.title, slug: row.slug, scope: row.scope as 'common' | 'workspace', workspace_id: row.workspace_id, revision: row.revision }),
    });
    // 未知工作区：与旧「库内无行」一致，返回空集（不 404）
    const workspacePath = input.scope === 'common' ? null : (input.workspace_id !== undefined ? getWorkspaceRow(input.workspace_id)?.path ?? null : null);
    if (input.scope !== 'common' && workspacePath === null && input.workspace_id !== undefined) {
      res.json([]);
      return;
    }
    const selector: ScopeSelector = input.scope === 'common' ? { scope: 'common' } : { scope: input.scope, workspace_id: input.workspace_id ?? null };
    const view = knowledgeDocsStore.view(selector, workspacePath, options.docsPaths);
    const project = projectKnowledgeForScope(selector, input.workspace_id);
    const projectHits: SearchItem[] = project === null ? [] : await project.search(input.q, SEARCH_MERGE_FETCH_LIMIT);
    let items: SearchItem[];
    let truncated: boolean;
    if (projectHits.length === 0) {
      // 无项目文档命中：保持既有 managed 排序与 truncated 口径（旧行为不变）
      const managed = view.search({ query: input.q, limit: input.limit, now: Date.now() });
      items = managed.items;
      truncated = managed.truncated;
    } else {
      // 有项目文档命中：managed 全量 + 项目文档同池，按 score 升序（越小越相关），同分保持既有顺序
      const managed = view.search({ query: input.q, limit: SEARCH_MERGE_FETCH_LIMIT, now: Date.now() });
      const merged = [...managed.items, ...projectHits]
        .map((row, index) => ({ row, index }))
        .sort((left, right) => ((left.row.score - right.row.score) || (left.index - right.index)))
        .map(entry => entry.row);
      items = merged.slice(0, input.limit);
      truncated = merged.length > input.limit;
    }
    if (input.scope === 'both') res.set('X-Knowledge-Truncated', truncated ? 'true' : 'false');
    res.json(items.map(item => item.source_kind === 'project_doc'
      ? { ...item, ...projectDocLinkFields(item as unknown as { id: string; title: string; slug: string; scope: 'workspace'; workspace_id: string; revision: number }) }
      : withLink(item)));
  });

  // ---- 普通项目文档只读来源索引（Docs/**/*.md；.agentboard/Docs managed 知识不并入，KB-DOC-SOURCES-S）----
  router.get('/sources', async (req, res) => {
    const input = parse(z.object({
      workspace_id: z.string().min(1),
      q: z.string().optional(),
      limit: integerQuery(50, 200).refine(n => n > 0),
      offset: integerQuery(0, 1_000_000),
    }), req.query);
    const workspace = requireWorkspaceRow(input.workspace_id);
    const index = sourceIndexFor(workspace);
    const all = input.q !== undefined && input.q !== '' ? await index.search(input.q) : await index.list();
    res.json({ items: all.slice(input.offset, input.offset + input.limit), total: all.length, limit: input.limit, offset: input.offset });
  });

  router.get('/sources/detail', async (req, res) => {
    const input = parse(z.object({ workspace_id: z.string().min(1), id: z.string().min(1) }), req.query);
    const workspace = requireWorkspaceRow(input.workspace_id);
    const source = await sourceIndexFor(workspace).get(input.id);
    if (source === undefined) throw new ApiError(404, 'KNOWLEDGE_SOURCE_NOT_FOUND', '知识来源不存在');
    res.json({ source, body_md: await sourceIndexFor(workspace).readBody(source) });
  });

  // ---- 普通项目文档源文件编辑（来源索引仍是只读检索；body_md 写回原始 .md 文件）----
  router.put('/sources/detail', async (req, res) => {
    const body = parse(z.object({
      workspace_id: z.string().min(1),
      id: z.string().min(1),
      body_md: z.string().min(1),
      expected_mtime_ms: z.number().nonnegative(),
    }), req.body);
    const workspace = requireWorkspaceRow(body.workspace_id);
    const index = sourceIndexFor(workspace);
    const source = await index.get(body.id);
    if (source === undefined) throw new ApiError(404, 'KNOWLEDGE_SOURCE_NOT_FOUND', '知识来源不存在');
    if (source.mtime_ms !== body.expected_mtime_ms) {
      throw new ApiError(409, 'KNOWLEDGE_SOURCE_CONFLICT', '文档已更新，请重新读取');
    }
    const saved = await index.writeBody(source, body.body_md);
    options.broadcast?.({ type: 'knowledge.changed' });
    res.json(saved);
  });

  // ---- 图聚合（rows 从索引；links/embeds 由正文引用解析，tag/attachment/unresolved 合成节点，P2-03）----
  router.get('/graph', async (req, res) => {
    const input = parse(z.object({
      scope: z.enum(['common', 'workspace', 'both']).default('both'),
      workspace_id: z.string().min(1).optional(),
      limit_nodes: integerQuery(GRAPH_MAX_NODES, 5000).refine(n => n > 0),
      limit_edges: integerQuery(GRAPH_MAX_EDGES, 20000).refine(n => n > 0),
      edge_kinds: z.string().default('link,source,keyword'),
      include_isolated: z.enum(['true', 'false']).default('false'),
    }), req.query);
    if (input.scope !== 'common' && !input.workspace_id) throw new ValidationError('该 scope 必须提供 workspace_id');
    const kinds = input.edge_kinds.split(',').map(kind => kind.trim()).filter(kind => kind !== '');
    const allowedKinds = ['link', 'source', 'keyword', 'embed'] as const;
    if (kinds.length === 0 || kinds.some(kind => !allowedKinds.includes(kind as typeof allowedKinds[number]))) throw new ValidationError('edge_kinds 仅支持 link,source,keyword,embed');
    const uniqueKinds = [...new Set(kinds)] as Array<'link' | 'source' | 'keyword' | 'embed'>;
    const view = viewFor({ scope: input.scope, workspace_id: input.workspace_id ?? null }, input.workspace_id);
    const project = projectKnowledgeForScope({ scope: input.scope, workspace_id: input.workspace_id ?? null }, input.workspace_id);
    const lookup = combinedLookupFor(view, project);
    // rows：managed 两目录 + 项目文档合并去重（按 id 排序，对齐旧跨库合并口径）
    const workspaceRows = input.scope === 'common' ? null : view.requireWorkspace().graphRows(maxGraphPages);
    const commonRows = input.scope === 'workspace' ? null : view.common.graphRows(maxGraphPages);
    const projectRows = project === null ? [] : await project.graphRows();
    const projectIds = new Set(projectRows.map(row => row.id));
    const mergedRows = [
      ...(workspaceRows?.rows ?? []).map(row => ({ ...row, source_kind: 'managed' as const })),
      ...(commonRows?.rows ?? []).map(row => ({ ...row, source_kind: 'managed' as const })),
      ...projectRows,
    ]
      .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
      .filter((row, index, all) => index === 0 || all[index - 1]!.id !== row.id)
      .slice(0, maxGraphPages);
    const pageTotal = (workspaceRows?.pageTotal ?? 0) + (commonRows?.pageTotal ?? 0) + projectRows.length;
    const pagesTruncated = (workspaceRows?.pagesTruncated ?? false) || (commonRows?.pagesTruncated ?? false) || mergedRows.length > maxGraphPages;
    if (pagesTruncated) {
      console.warn('[knowledge-graph] 页面集合被上限截断：图只覆盖已加载页', {
        scope: input.scope, workspace_id: input.workspace_id ?? null, loaded: mergedRows.length, limit: maxGraphPages,
      });
    }
    // P2-03：合成节点（tag/attachment/unresolved）与 tag/attachment 边；unresolved 边并入 links（kind:'link'）
    const managedGraph = view.graphLinks();
    const { links, unresolved } = project === null
      ? { links: managedGraph.links, unresolved: managedGraph.unresolved }
      : await mergeProjectGraph(view, project, lookup, managedGraph, projectIds);
    const unresolvedById = new Map<string, { ref: string; raw_target: string }>();
    const unresolvedEdges: Array<{ source: string; target: string; weight: number; kind: 'link' }> = [];
    for (const item of unresolved) {
      const nodeId = `unresolved:${item.ref}`;
      const existing = unresolvedById.get(nodeId);
      if (existing === undefined) unresolvedById.set(nodeId, { ref: item.ref, raw_target: item.raw_target });
      unresolvedEdges.push({ source: item.source, target: nodeId, weight: item.weight, kind: 'link' });
    }
    const tagRows: GraphInputRow[] = managedGraph.tags.map(tag => ({
      id: `tag:${tag.tag_norm}`,
      title: `#${tag.raw_tag}`,
      scope: 'common' as const,
      workspace_id: null,
      body_md: '',
      body_chars: 0,
      sources: [],
      category: null,
      landed: null,
      node_type: 'tag' as const,
    }));
    const attachmentRows: GraphInputRow[] = managedGraph.attachments.map(attachment => ({
      id: attachment.node_id,
      title: attachment.name,
      scope: attachment.scope,
      workspace_id: attachment.workspace_id,
      body_md: '',
      body_chars: 0,
      sources: [],
      category: null,
      landed: null,
      node_type: 'attachment' as const,
    }));
    const unresolvedRows: GraphInputRow[] = [...unresolvedById.entries()].map(([id, value]) => ({
      id,
      title: value.raw_target,
      scope: 'common' as const,
      workspace_id: null,
      body_md: '',
      body_chars: 0,
      sources: [],
      category: null,
      landed: null,
      node_type: 'unresolved' as const,
    }));
    const tagEdges = managedGraph.tags.flatMap(tag => tag.refs.map(ref => ({ source: ref.source, target: `tag:${tag.tag_norm}`, weight: ref.weight, kind: 'link' as const })));
    const attachmentEdges = managedGraph.attachments.flatMap(attachment => attachment.refs.map(ref => ({ source: ref.source, target: attachment.node_id, weight: ref.weight, kind: 'embed' as const })));
    const syntheticRows: GraphInputRow[] = [...tagRows, ...attachmentRows, ...unresolvedRows];
    const graph = buildKnowledgeGraph([...mergedRows, ...syntheticRows], {
      pagesTruncated,
      pageTotal,
      edgeKinds: uniqueKinds,
      links: [
        ...links.map(({ source, target, weight, kind }) => ({ source, target, weight, kind })),
        ...unresolvedEdges,
        ...tagEdges,
        ...attachmentEdges,
      ],
      includeIsolated: input.include_isolated === 'true',
      limitNodes: Math.min(input.limit_nodes, GRAPH_MAX_NODES),
      limitEdges: Math.min(input.limit_edges, GRAPH_MAX_EDGES),
    });
    // S3：来源共现超限必须有声音（对齐上面 pagesTruncated 的 warn 口径），不静默丢弃
    if (graph.source_skipped_keys > 0) {
      console.warn('[knowledge-graph] 来源共现超上限，相关边已跳过（数据质量问题：检查是否有大批页共用同一 locator/content_hash）', {
        scope: input.scope,
        workspace_id: input.workspace_id ?? null,
        skipped_keys: graph.source_skipped_keys,
        source_max_cooccurrence: graph.source_max_cooccurrence,
        limit: { locator: GRAPH_SOURCE_LOCATOR_MAX_COOCCURRENCE, content_hash: GRAPH_SOURCE_HASH_MAX_COOCCURRENCE },
      });
    }
    res.json(graph);
  });

  // ---- 列表 ----
  // K3：坏页不再被静默吞掉——响应新增 invalid_count 与 invalid[]（只给 slug/文件名/issues，不返回正文），
  // 判据为「本范围内解析或校验失败的文件」。items 结构与既有字段不变。
  router.get('/pages', async (req, res) => {
    const input = parse(z.object({ scope: z.enum(['common', 'workspace', 'both']), workspace_id: z.string().min(1).optional(), status: z.enum(['active', 'archived', 'deleted', 'all']).default('active'), include_expired: z.enum(['true', 'false']).default('false'), invalid_only: z.enum(['true', 'false']).default('false'), offset: integerQuery(0, Number.MAX_SAFE_INTEGER), limit: integerQuery(20, 100).refine(n => n > 0) }), req.query);
    if (input.scope !== 'both') validateKnowledgeScope(input as KnowledgeScope);
    else if (!input.workspace_id) throw new ValidationError('both 必须提供 workspace_id');
    const includeExpired = input.include_expired === 'true';
    const now = Date.now();
    const statusFilter = (meta: { status: string; expires_at: number | null }): boolean => {
      if (input.status !== 'all' && meta.status !== input.status) return false;
      if (!includeExpired && meta.expires_at !== null && meta.expires_at <= now) return false;
      return true;
    };
    const workspacePath = input.scope === 'common' ? null : (input.workspace_id !== undefined ? getWorkspaceRow(input.workspace_id)?.path ?? null : null);
    if (input.scope !== 'common' && workspacePath === null && input.workspace_id !== undefined) {
      res.json({ items: [], next_offset: null, invalid_count: 0, invalid: [] });
      return;
    }
    const selector: ScopeSelector = input.scope === 'common' ? { scope: 'common' } : { scope: input.scope, workspace_id: input.workspace_id ?? null };
    const view = knowledgeDocsStore.view(selector, workspacePath, options.docsPaths);
    const project = projectKnowledgeForScope(selector, input.workspace_id);
    const fetch = (index: DocsIndex) => index.allEntries()
      .filter(entry => entry.issues.length === 0 && statusFilter(entry.meta))
      .map(entry => ({ ...entryToRow(entry), source_kind: 'managed' as const }))
      .sort((left, right) => (right.updated_at - left.updated_at) || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
    // 坏页清单：status 过滤按 meta.status 尽力判断（meta 读不出时 store 侧不过滤，宁可多报不可漏报）
    const invalidRows = view.invalidFiles(meta => input.status === 'all' || statusFilter(meta));
    if (input.invalid_only === 'true') {
      res.json({ items: [], next_offset: null, invalid_count: invalidRows.length, invalid: invalidRows });
      return;
    }
    // managed 全量（合并项目文档后重新计算窗口 next_offset）
    const managed = view.listPages(fetch, 0, Number.MAX_SAFE_INTEGER).items;
    // 项目文档只读合并：仅 active/all 可见（项目文档没有归档/软删态）
    const projectRows: ProjectDocRow[] = project === null || (input.status !== 'active' && input.status !== 'all')
      ? []
      : await project.rows();
    const merged = [...managed, ...projectRows]
      .sort((left, right) => (right.updated_at - left.updated_at) || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
    const end = input.offset + input.limit;
    const items = merged.slice(input.offset, end);
    const next_offset = merged.length > end ? end : null;
    res.json({
      items: items.map(row => row.source_kind === 'project_doc'
        ? { ...row, ...projectDocLinkFields(row) }
        : { ...row, ...knowledgeLinkFields(row) }),
      next_offset,
      invalid_count: invalidRows.length,
      invalid: invalidRows,
    });
  });

  // ---- 历史（§8 #5：放弃单页历史；旧库历史走 export-legacy 只读导出）----
  router.get('/pages/:id/revisions', (_req, res) => {
    res.json({ items: [], next_offset: null });
  });
  router.get('/pages/:id/revisions/:revision', () => {
    throw new ApiError(404, KnowledgeErrorCode.REVISION_NOT_FOUND, '文件事实源不保留单页历史；旧库历史可通过 export-legacy 只读导出');
  });

  // ---- 引用解析（四态；uuid/短前缀/slug；`knowledge:<uuid|slug>` 输入别名剥前缀后同轨解析）----
  router.get('/resolve', async (req, res) => {
    const ref = (typeof req.query.ref === 'string' ? req.query.ref : '').trim().replace(/^knowledge:/i, '').trim();
    if (ref === '') throw new ValidationError('ref 不能为空');
    const rawScope = typeof req.query.scope === 'string' ? req.query.scope : 'both';
    if (!['common', 'workspace', 'both'].includes(rawScope)) throw new ValidationError('scope 取值必须是：workspace / common / both');
    const workspaceId = typeof req.query.workspace_id === 'string' ? req.query.workspace_id : undefined;
    if (rawScope === 'workspace' || rawScope === 'both') {
      requireWorkspaceRow(workspaceId);
    }
    const scope: ResolveScope = rawScope === 'common'
      ? { scope: 'common' }
      : rawScope === 'workspace'
        ? { scope: 'workspace', workspace_id: workspaceId! }
        : { scope: 'both', workspace_id: workspaceId! };
    const view = viewFor(scope, workspaceId);
    const project = projectKnowledgeForScope(scope, workspaceId);
    const result = resolveRefInFiles(ref, scope, view, options.legacyPageOwner ?? null);
    if (result.state === 'resolved') { res.json(result); return; }
    if (result.state === 'deleted') throw new ApiError(410, KnowledgeErrorCode.DELETED, result.message);
    // K3：文件存在但校验失败——独立于 404/403，文案直指问题与修法
    if (result.state === 'invalid') throw new ApiError(422, KnowledgeErrorCode.INVALID, result.message);
    if (result.state === 'ambiguous') {
      throw new ApiError(409, KnowledgeErrorCode.REF_AMBIGUOUS, result.message, result.candidates === undefined ? undefined : { candidates: result.candidates });
    }
    // 项目文档兜底：managed 四态未命中时，按 id / ≥8 位前缀 / slug 解析 `<workspace>/Docs/**/*.md`
    if (project !== null && result.state === 'not_found') {
      const resolved = await project.resolveRef(ref);
      if (resolved.state === 'resolved') {
        const page = await project.pageById(resolved.id);
        if (page !== null) {
          res.json({
            state: 'resolved',
            id: page.id,
            title: page.title,
            scope: 'workspace',
            workspace_id: page.workspace_id,
            slug: page.slug,
            revision: 1,
            status: 'active',
            ...projectDocLinkFields(page),
            redirect_to: null,
          });
          return;
        }
      }
      if (resolved.state === 'ambiguous') {
        throw new ApiError(409, KnowledgeErrorCode.REF_AMBIGUOUS, `引用 ${ref} 命中 ${resolved.candidates.length} 个项目文档，请用完整 id`, { candidates: resolved.candidates });
      }
    }
    // not_found：uuid 引用若存在但属于别的范围/别的工作区 → 403（**不回显标题**）
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref)) {
      const id = ref.trim();
      const crossEntry = scope.scope === 'workspace' ? view.common.getByIdIncludeArchived(id) : null;
      const legacy = options.legacyPageOwner?.(id) ?? null;
      if (crossEntry !== null) {
        throw new ApiError(403, KnowledgeErrorCode.SCOPE_FORBIDDEN, '该知识页属于 common 范围，请用 --scope common 解析');
      }
      if (legacy !== null) {
        throw new ApiError(403, KnowledgeErrorCode.SCOPE_FORBIDDEN, legacy.scope === 'common'
          ? '该知识页属于 common 范围，请用 --scope common 解析'
          : '该知识页属于另一个工作区，当前范围无权读取');
      }
    }
    throw new ApiError(404, KnowledgeErrorCode.NOT_FOUND, result.message);
  });

  // ---- 来源反查（扫 front matter sources[]）----
  router.get('/find-source', (req, res) => {
    const input = parse(z.object({
      path: z.string().min(1),
      scope: z.enum(['common', 'workspace', 'both']).default('both'),
      workspace_id: z.string().min(1).optional(),
    }), req.query);
    if (input.scope !== 'common' && !input.workspace_id) throw new ValidationError('scope=workspace/both 时必须提供 workspace_id');
    const view = viewFor({ scope: input.scope, workspace_id: input.workspace_id ?? null }, input.workspace_id);
    const term = input.path.trim();
    const indexes = input.scope === 'common' ? [view.common] : input.scope === 'workspace' ? [view.requireWorkspace()] : [view.requireWorkspace(), view.common];
    const items = indexes.flatMap(index => index.allEntries()
      .filter(entry => entry.issues.length === 0 && entry.meta.status !== 'archived')
      .filter(entry => entry.meta.sources.some(source => source.locator === term || source.content_hash === term || source.source_id === term))
      .map(entry => ({
        id: entry.meta.id, slug: entry.meta.slug, title: entry.meta.title,
        scope: entry.meta.scope, workspace_id: entry.meta.workspace_id, revision: entry.meta.revision, status: entry.meta.status,
      })))
      .sort((left, right) => (right.id < left.id ? 1 : right.id > left.id ? -1 : 0))
      .map(item => ({ ...item, ...knowledgeLinkFields(item) }));
    res.json({ path: input.path, items });
  });

  // ---- PROV-B 打开本机文件（工作区根只能来自注册表）----
  router.post('/files/open', async (req, res) => {
    const input = parse(knowledgeFileOpenSchema, req.body ?? {});
    const row = requireWorkspaceRow(input.workspace_id);
    // fileOpener.resolveLocalFile 以 getWorkspace(db, id) 取根；最小 shim 复用同一实现，不引入 Db 注入
    const shimDb = { prepare: () => ({ get: () => row }) } as unknown as Db;
    const file = resolveLocalFile(shimDb, input, options.fileSystem ?? defaultFileSystemDeps);
    const opened = await openLocalFile(file, options.openProcess ?? defaultOpenProcessDeps);
    res.json({ ok: true, opened_with: opened.opened_with, path: file.relativePath, line: input.line ?? null });
  });

  // ---- 详情 ----
  router.get('/pages/:id', async (req, res) => {
    const scope = scopeOf(req.query);
    const view = viewFor(scope, scope.workspace_id);
    const project = projectKnowledgeForScope(scope, scope.workspace_id);
    const found = view.pageById(req.params.id!);
    if (!found) {
      // 项目文档详情：`body_md` + `link_info`（markdown 前缀「项目文档」）+ 反链/出链/未解析统计
      if (project !== null) {
        const projectPage = await project.pageById(req.params.id!);
        if (projectPage !== null) {
          const lookup = combinedLookupFor(view, project);
          const refs = await project.linksAndUnresolved(lookup);
          const backlinks = await mergedBacklinks(view, project, projectPage.id, lookup);
          res.json({
            ...projectPage,
            ...projectDocLinkFields(projectPage),
            backlinks_count: backlinks.length,
            links_out_count: refs.links.length,
            unresolved_links: refs.unresolved.map(item => ({ raw_target: item.raw_target, alias: item.alias, heading: item.heading })),
          });
          return;
        }
      }
      throw new ApiError(404, KnowledgeErrorCode.NOT_FOUND, '知识页不存在');
    }
    res.json({
      ...found.page,
      ...knowledgeLinkFields(found.page),
      ...linkStatsOf(found.page, view),
    });
  });

  // ---- 反链 ----
  router.get('/pages/:id/backlinks', async (req, res) => {
    const scope = parse(z.object({
      scope: z.enum(['workspace', 'common', 'both']),
      workspace_id: z.string().min(1).optional(),
    }), req.query);
    const workspaceId = scope.scope === 'common' ? null : scope.workspace_id;
    if (scope.scope !== 'common' && !workspaceId) throw new ValidationError('scope=workspace/both 时必须提供 workspace_id');
    const view = viewFor(scope, workspaceId);
    const project = projectKnowledgeForScope(scope, workspaceId);
    const found = scope.scope === 'common'
      ? view.common.getById(req.params.id!)
      : scope.scope === 'workspace'
        ? view.requireWorkspace().getById(req.params.id!)
        : (view.common.getById(req.params.id!) ?? view.requireWorkspace().getById(req.params.id!));
    if (found !== null && found.issues.length > 0) throw new ApiError(404, KnowledgeErrorCode.NOT_FOUND, '知识页不存在');
    const projectPage = found === null && project !== null ? await project.pageById(req.params.id!) : null;
    if (found === null && projectPage === null) throw new ApiError(404, KnowledgeErrorCode.NOT_FOUND, '知识页不存在');
    const input = parse(z.object({
      scope: z.enum(['common', 'workspace', 'both']).optional(),
      workspace_id: z.string().min(1).optional(),
      offset: integerQuery(0, Number.MAX_SAFE_INTEGER),
      limit: integerQuery(20, 100),
    }), req.query);
    const targetId = found?.meta.id ?? projectPage!.id;
    const all = project === null
      ? view.backlinks(targetId)
      : await mergedBacklinks(view, project, targetId, combinedLookupFor(view, project));
    res.json({
      items: all.slice(input.offset, input.offset + input.limit),
      page_total: all.length,
    });
  });

  // ---- 未解析出链（S-5：unresolved 端点返回未命中目标；与详情端点 unresolved_links 同口径）----
  router.get('/pages/:id/unresolved', async (req, res) => {
    const scope = scopeOf(req.query);
    const view = viewFor(scope, scope.workspace_id);
    const project = projectKnowledgeForScope(scope, scope.workspace_id);
    const found = scope.scope === 'common'
      ? view.common.getById(req.params.id!)
      : scope.scope === 'workspace'
        ? view.requireWorkspace().getById(req.params.id!)
        : (view.common.getById(req.params.id!) ?? view.requireWorkspace().getById(req.params.id!));
    if (found !== null && found.issues.length > 0) throw new ApiError(404, KnowledgeErrorCode.NOT_FOUND, '知识页不存在');
    if (found === null) {
      if (project === null) throw new ApiError(404, KnowledgeErrorCode.NOT_FOUND, '知识页不存在');
      const projectPage = await project.pageById(req.params.id!);
      if (projectPage === null) throw new ApiError(404, KnowledgeErrorCode.NOT_FOUND, '知识页不存在');
      const items = await project.unresolved(projectPage.id, combinedLookupFor(view, project));
      res.json({ items });
      return;
    }
    const index = found.meta.scope === 'common' ? view.common : view.requireWorkspace();
    const parsed = parseKnowledgeRefs(found.body, found.meta.slug);
    const lookup = project === null ? null : combinedLookupFor(view, project);
    const items: Array<{ raw_target: string; alias: string | null; heading: string | null }> = [];
    for (const link of [...parsed.links, ...parsed.embeds]) {
      const managedResolved = index.lookupTarget(link.target_slug_norm) !== null
        || (found.meta.scope === 'common' ? false : view.common.lookupTarget(link.target_slug_norm) !== null);
      const projectResolved = lookup !== null && await lookup(link.target_slug_norm) !== null;
      if (managedResolved || projectResolved) continue;
      items.push({ raw_target: link.raw_target, alias: link.alias, heading: 'heading' in link ? (link.heading as string | null) : null });
    }
    res.json({ items: items.sort((a, b) => a.raw_target.localeCompare(b.raw_target)) });
  });

  // ---- P2-03：vault 附件上传（本体落 <Docs>/_attachments/，正文用相对路径 ![[_attachments/x.png]]，§8 #3）----
  router.post('/pages/:id/attachments', express.raw({ type: () => true, limit: KNOWLEDGE_IMAGE_MAX_BYTES + 7 * 1024 * 1024 }), (req, res) => {
    if (!Buffer.isBuffer(req.body)) throw new ValidationError('附件请求体必须为 multipart/form-data');
    const parts = parseMultipart(req.body, req.get('Content-Type'));
    const file = parts.files[0];
    if (!file) throw new ValidationError('multipart 里没有附件文件（字段名任意，需带 filename）');
    const page = requireVisiblePage(req.params.id!, parts.fields.scope, parts.fields.workspace_id);
    const { repo, docsDir } = targetFor(page.scope, page.workspace_id);
    const attachmentsDir = repo.ensureAttachmentsDir();
    const base = attachmentFileNameFor(file.filename ?? 'attachment');
    // 重名自动加序号（x.png → x-2.png，最多 20 次；vault 内不覆盖既有文件）
    let fileName = base;
    for (let i = 2; i <= 20 && existsSync(join(attachmentsDir, fileName)); i += 1) {
      const dot = base.lastIndexOf('.');
      fileName = dot <= 0 ? `${base}-${i}` : `${base.slice(0, dot)}-${i}${base.slice(dot)}`;
    }
    writeFileSync(join(attachmentsDir, fileName), file.data);
    const query = new URLSearchParams({ scope: page.scope, ...(page.scope === 'workspace' && page.workspace_id !== null ? { workspace_id: page.workspace_id } : {}) }).toString();
    res.status(201).json({
      file_name: fileName,
      bytes: file.data.length,
      mime: file.contentType,
      path: `${ATTACHMENTS_DIR_NAME}/${fileName}`,
      url: `/api/knowledge/attachments/${encodeURIComponent(fileName)}?${query}`,
    });
  });

  // ---- P2-03：附件读取（相对路径正文渲染的数据源；仅认 <Docs>/_attachments/ 内文件，防路径逃逸）----
  router.get('/attachments/:fileName', (req, res) => {
    const rawScope = typeof req.query.scope === 'string' ? req.query.scope : '';
    if (rawScope !== 'workspace' && rawScope !== 'common') throw new ValidationError('scope 取值必须是：workspace / common');
    const workspaceId = typeof req.query.workspace_id === 'string' && req.query.workspace_id !== '' ? req.query.workspace_id : null;
    if (rawScope === 'workspace' && workspaceId === null) throw new ValidationError('scope=workspace 时必须提供 workspace_id');
    const { docsDir } = targetFor(rawScope, workspaceId);
    const fileName = attachmentFileNameFor(req.params.fileName ?? '');
    const filePath = join(docsDir, ATTACHMENTS_DIR_NAME, fileName);
    assertInsideDocsDir(docsDir, filePath);
    let data: Buffer;
    try {
      data = readFileSync(filePath);
    } catch {
      throw new ApiError(404, 'ATTACHMENT_NOT_FOUND', '附件不存在');
    }
    res.type(attachmentMimeOf(fileName));
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(data);
  });

  // ---- reconcile（P2：只读报告端点；`KNOWLEDGE_FILE_CONFLICT` 的标准处置入口）----
  // 复用 `reconcileDocsDir`，不另写检测逻辑。**只读**：不传 `fix`，且只调 `ensureFresh()`
  // （不碰 `persist()`），因此 `.md` 与 `.index.json` 都不会被改。
  router.get('/reconcile', (req, res) => {
    const started = Date.now();
    const input = parse(z.object({
      scope: z.enum(['common', 'workspace', 'both']),
      workspace_id: z.string().min(1).optional(),
    }), req.query);
    if (input.scope !== 'common' && input.workspace_id === undefined) throw new ValidationError('scope=workspace/both 时必须提供 workspace_id');
    if (input.scope === 'common' && input.workspace_id !== undefined) throw new ValidationError('scope=common 时不能提供 workspace_id');
    if (input.scope !== 'both') validateKnowledgeScope(input as KnowledgeScope);
    const workspacePath = input.scope === 'common' ? null : getWorkspaceRow(input.workspace_id!)?.path ?? null;
    if (input.scope !== 'common' && workspacePath === null) throw new NotFoundError(`工作区不存在：${input.workspace_id!}`);
    const view = knowledgeDocsStore.view(
      input.scope === 'common' ? { scope: 'common' } : { scope: input.scope, workspace_id: input.workspace_id ?? null },
      workspacePath,
      options.docsPaths,
    );
    const reports = (input.scope === 'common'
      ? [view.common]
      : input.scope === 'workspace'
        ? [view.requireWorkspace()]
        : [view.requireWorkspace(), view.common]
    ).map(index => reconcileDocsDir(index, { cross: index === view.common ? null : view.common }));
    // 跨目录合并：issues 汇总、计数相加；docsDir 逐目录列在 reports 里供定位
    const issues = reports.flatMap(report => report.issues.map(issue => ({ ...issue, docs_dir: report.docsDir })));
    res.json({
      scope: input.scope,
      workspace_id: input.workspace_id ?? null,
      checked: reports.reduce((sum, report) => sum + report.total_files, 0),
      valid: reports.reduce((sum, report) => sum + report.valid_files, 0),
      issues,
      stale_tmp: reports.flatMap(report => report.stale_tmp.map(name => ({ name, docs_dir: report.docsDir }))),
      stale_locks: reports.flatMap(report => report.stale_locks.map(name => ({ name, docs_dir: report.docsDir }))),
      docs_dirs: reports.map(report => report.docsDir),
      duration_ms: Date.now() - started,
    });
  });

  // ---- 重扫（语义改为：重建两目录扫描索引 + reconcile 只读报告）----
  router.post('/reparse', (req, res) => {
    parse(z.object({ batch_size: z.number().int().min(1).max(2000).optional() }).strict(), req.body ?? {});
    const started = Date.now();
    const reports: unknown[] = [];
    let pages = 0;
    let links = 0;
    const rebuild = (selector: ScopeSelector, workspaceId?: string | null) => {
      const view = viewFor(selector, workspaceId);
      const indexes = selector.scope === 'common'
        ? [view.common]
        : selector.scope === 'workspace'
          ? [view.requireWorkspace()]
          : [view.requireWorkspace(), view.common];
      for (const index of indexes) {
        index.hydrateOrRebuild();
        pages += index.allEntries().length;
        const { links: resolvedLinks } = view.resolvedLinks();
        links += resolvedLinks.length;
        reports.push(reconcileDocsDir(index, { cross: index === view.common ? null : view.common }));
      }
    };
    for (const row of options.listWorkspaceRows?.() ?? []) {
      rebuild({ scope: 'workspace', workspace_id: row.id }, row.id);
    }
    rebuild({ scope: 'common' });
    res.json({ pages, links, duration_ms: Date.now() - started, ...(reports.length > 0 ? { reconcile: reports } : {}) });
  });

  // ---- 导入 ----
  router.post('/pages/import', express.json({ limit: '2mb' }), (req, res) => {
    const body = parse(knowledgeImportSchema, req.body);
    const planned = planImport(body);
    const scope = body.scope === 'workspace' ? { scope: 'workspace' as const, workspace_id: body.workspace_id } : { scope: 'common' as const };
    const { repo } = targetFor(scope.scope, scope.scope === 'workspace' ? scope.workspace_id : null);
    const { sources, evidence } = buildSources(body.content, body.filename, body.format, Date.now());
    const actor = body.actor ?? 'importer';
    const pages: KnowledgePage[] = [];
    for (const draft of planned.drafts) {
      const slug = draft.slug ?? slugifyTitle(draft.title, `${body.format}:${draft.title}`);
      try {
        pages.push(repo.create({
          ...scope,
          slug,
          title: draft.title,
          body_md: draft.body_md,
          domain: draft.domain,
          sources,
          evidence,
          actor,
          ...(draft.category === undefined ? {} : { category: draft.category }),
          ...(draft.landed === undefined ? {} : { landed: draft.landed }),
          ...(body.change_note === undefined ? {} : { change_note: body.change_note }),
        }));
      } catch (error) {
        if (error instanceof ApiError && error.code === KnowledgeErrorCode.EXISTS) {
          const suggestion = repo.suggestSlug(slug);
          throw new ApiError(409, KnowledgeErrorCode.EXISTS,
            `范围内已存在 slug「${slug}」（${scope.scope === 'workspace' ? `工作区 ${scope.workspace_id}` : '公共库'}）`
            + (suggestion === null ? '；请换一个 slug' : `；可改用「${suggestion}」或先归档同 slug 的旧页`));
        }
        throw error;
      }
    }
    options.broadcast?.({ type: 'knowledge.changed' });
    res.json({
      pages: pages.map(page => ({ ...page, ...knowledgeLinkFields(page) })),
      warnings: planned.warnings,
      page_commit: { path: '', relative_path: '', committed: false, commit: null, reason: '文件事实源：导入落盘即提交，不再产生每页 git 快照', skipped: true },
    });
  });

  // ---- 创建 ----
  router.post('/pages', (req, res) => {
    const body = parse(knowledgeCreateSchema, req.body);
    const scope = scopeOf(body);
    const { scope: _scope, workspace_id: _workspace, ...content } = body;
    const { repo, workspacePath, docsDir } = targetFor(scope.scope, scope.workspace_id);
    const result = mutation(req, () => repo.create({ ...content, scope: scope.scope, workspace_id: scope.workspace_id }));
    options.broadcast?.({ type: 'knowledge.changed' });
    res.json({
      ...result,
      ...knowledgeLinkFields(result),
      ...(result.scope === 'workspace' ? { page_commit: fileCommitMarker(result, docsDir, workspacePath) } : { page_commit: null }),
    });
  });

  // ---- 修订（expected_revision CAS；外部编辑 → 409 FILE_CONFLICT）----
  router.put('/pages/:id', (req, res) => {
    const { expected_revision, scope: _scope, workspace_id: _workspace, ...patch } = parse(knowledgeReviseSchema, req.body);
    const scope = scopeOf(req.body);
    const { repo, workspacePath, docsDir } = targetFor(scope.scope, scope.workspace_id);
    const result = mutation(req, () => repo.revise(req.params.id!, scope, expected_revision, patch));
    options.broadcast?.({ type: 'knowledge.changed' });
    res.json({
      ...result,
      ...knowledgeLinkFields(result),
      ...(result.scope === 'workspace' ? { page_commit: fileCommitMarker(result, docsDir, workspacePath) } : { page_commit: null }),
    });
  });

  // ---- 状态操作（archive/restore 重写 front matter；delete 撤文件）----
  router.post('/pages/:id/actions', async (req, res) => {
    const body = parse(knowledgeActionSchema, req.body);
    const scope = scopeOf(body);
    const { repo, workspacePath, docsDir } = targetFor(scope.scope, scope.workspace_id);
    const result = mutation(req, () => repo.setStatus(req.params.id!, scope, body.expected_revision, body.action, body.actor));
    if (body.action === 'delete' && images !== undefined) {
      try { await images.removePageFiles(req.params.id!); } catch { /* legacy 清理失败不影响删除 */ }
    }
    options.broadcast?.({ type: 'knowledge.changed' });
    res.json({
      ...result,
      ...(result.scope === 'workspace' && body.action !== 'delete' ? { page_commit: fileCommitMarker(result, docsDir, workspacePath) } : { page_commit: null }),
    });
  });

  // ---- P2-04（M10）rename：原子换文件 + 全库扫描重写 [[old]]→[[new]]（含 alias/heading 形态；id 不变）----
  router.post('/pages/:id/rename', (req, res) => {
    const body = parse(z.object({
      scope: z.enum(['workspace', 'common']),
      workspace_id: z.string().min(1).optional(),
      expected_revision: z.number().int().positive(),
      new_slug: z.string().min(1).max(200),
      actor: z.string().trim().min(1).max(100),
    }).strict(), req.body);
    const scope = scopeOf(body);
    const { repo } = targetFor(scope.scope, scope.workspace_id);
    const result = mutation(req, () => repo.rename(req.params.id!, scope, body.expected_revision, body.new_slug, body.actor));
    // 全库重写引用：改名页所在目录 + 跨目录（M2）可能解析到本页的目录。
    // 跨目录守卫：目标目录若已有同 norm 的自有页，其 [[old]] 指向的是它自己的页，不改写。
    const rewritten: Array<{ dir: string; file_name: string; page_id: string; slug: string }> = [];
    const collect = (rewriteRepo: ReturnType<typeof knowledgeDocsStore.repoFor>, guardHasOwn: boolean): void => {
      if (guardHasOwn) return;
      for (const item of rewriteRepo.rewriteSlugTargets(result.old_slug_norm, result.page.slug)) {
        rewritten.push({ dir: rewriteRepo.docsDir.replace(/\\/g, '/'), ...item });
      }
    };
    collect(repo, false);
    if (scope.scope === 'common' && options.listWorkspaceRows !== undefined) {
      // 公共页改名：工作区文档里的 [[old]] 经 M2 解析到公共页（本区无同名页时）——逐区重写
      for (const row of options.listWorkspaceRows()) {
        try {
          const wsDir = knowledgeDocsStore.resolveDir({ scope: 'workspace', workspace_id: row.id }, row.path, options.docsPaths);
          const wsRepo = knowledgeDocsStore.repoFor(wsDir, { scope: 'workspace', workspace_id: row.id });
          collect(wsRepo, wsRepo.hasSlugNorm(result.old_slug_norm));
        } catch { /* 单区失败不阻断改名 */ }
      }
    }
    options.broadcast?.({ type: 'knowledge.changed' });
    res.json({
      ...result.page,
      ...knowledgeLinkFields(result.page),
      rewritten,
      old_slug: result.old_slug,
    });
  });

  // ---- KB-IMG-1：知识页图片（legacy 兼容存储；vault 自包含布局 <Docs>/_attachments/ 由 P2-03 接管）----
  router.post('/pages/:id/images', express.raw({ type: () => true, limit: KNOWLEDGE_IMAGE_MAX_BYTES + 7 * 1024 * 1024 }), async (req, res) => {
    if (!Buffer.isBuffer(req.body)) throw new ValidationError('图片请求体必须为 multipart/form-data');
    if (images === undefined) throw new ApiError(503, 'IMAGE_STORE_UNAVAILABLE', '图片存储未装配（文件事实源下旧图片端点仅供兼容读取）');
    const parts = parseMultipart(req.body, req.get('Content-Type'));
    const file = parts.files[0];
    if (!file) throw new ValidationError('multipart 里没有图片文件（字段名任意，需带 filename）');
    const page = requireVisiblePage(req.params.id!, parts.fields.scope, parts.fields.workspace_id);
    const originalBytes = Number(parts.fields.original_bytes ?? '');
    const saved = await images.save({
      page_id: page.id,
      bytes: file.data,
      declared_mime: file.contentType,
      original_bytes: Number.isSafeInteger(originalBytes) && originalBytes > 0 ? originalBytes : null,
      created_by: 'user',
      scope: page.scope,
      workspace_id: page.workspace_id,
    });
    res.status(201).json(saved);
  });

  router.get('/images/:attachmentId', (req, res) => {
    if (images === undefined) throw new ApiError(404, 'IMAGE_NOT_FOUND', '图片不存在');
    const found = images.locate(req.params.attachmentId!);
    if (!found) throw new ApiError(404, 'IMAGE_NOT_FOUND', '图片不存在');
    requireVisiblePage(found.row.page_id, req.query.scope, req.query.workspace_id);
    res.type(found.row.mime);
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(found.path, { dotfiles: 'allow' }, (error) => { if (error && !res.headersSent) throw new ApiError(404, 'IMAGE_NOT_FOUND', '图片文件不存在'); });
  });

  router.delete('/images/:attachmentId', async (req, res) => {
    if (images === undefined) throw new ApiError(404, 'IMAGE_NOT_FOUND', '图片不存在');
    const found = images.locate(req.params.attachmentId!);
    if (!found) throw new ApiError(404, 'IMAGE_NOT_FOUND', '图片不存在');
    requireVisiblePage(found.row.page_id, req.query.scope, req.query.workspace_id);
    await images.remove(req.params.attachmentId!);
    res.status(204).end();
  });

  return router;
}

// ---- 模块级辅助 ----

/** 附件文件名清洗：取 basename、去路径成分与非法字符（防逃逸；Windows 保留字符替换为 `-`） */
function attachmentFileNameFor(raw: string): string {
  const base = (raw.split(/[\\/]/).pop() ?? '').replace(/[\u0000-\u001f<>:"|?*]/g, '-').trim();
  if (base === '' || base === '.' || base === '..') throw new ValidationError('附件文件名不能为空');
  return base.slice(0, 120);
}

/** 附件 Content-Type（按扩展名；未知 → application/octet-stream） */
function attachmentMimeOf(fileName: string): string {
  const ext = (/\.([a-z0-9]+)$/i.exec(fileName)?.[1] ?? '').toLowerCase();
  const table: Record<string, string> = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
    svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif',
    pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', json: 'application/json',
  };
  return table[ext] ?? 'application/octet-stream';
}

function entryToRow(entry: { meta: KnowledgeFileMeta }): KnowledgePageListRow {
  const meta = entry.meta;
  return {
    id: meta.id, scope: meta.scope, workspace_id: meta.workspace_id, slug: meta.slug, title: meta.title,
    status: meta.status, revision: meta.revision, expires_at: meta.expires_at, created_by: meta.created_by,
    updated_by: meta.updated_by, created_at: meta.created_at, updated_at: meta.updated_at,
    category: meta.category, landed: meta.landed, domain: meta.domain,
  };
}

/** 项目文档对外链接字段：`knowledge:<id>` 必须能 resolve；markdown 前缀「项目文档」供 Magpie 区分来源（卡 572e632d） */
function projectDocLinkFields(page: { id: string; title: string; slug: string; scope: 'workspace'; workspace_id: string; revision: number }): { link: string; link_info: KnowledgeLinkInfo } {
  const ref = `knowledge:${page.id}`;
  return {
    link: ref,
    link_info: {
      id: page.id,
      scope: page.scope,
      workspace_id: page.workspace_id,
      slug: page.slug,
      ref,
      markdown: `[项目文档：${page.title}](${ref})`,
      text: `项目文档《${page.title}》 ${ref} · rev:${page.revision}`,
    },
  };
}

/** managed 正文（公共 + 当前工作区）；供 managed→项目文档边与反链扫描使用 */
async function managedBodiesFor(view: ReturnType<typeof knowledgeDocsStore.view>): Promise<Array<{ id: string; slug: string; title: string; body: string }>> {
  view.common.ensureFresh();
  view.workspace?.ensureFresh();
  const common = view.common.allEntries();
  const workspace = view.workspace?.allEntries() ?? [];
  return [...common, ...workspace].map(entry => ({
    id: entry.meta.id,
    slug: entry.meta.slug,
    title: entry.meta.title,
    body: entry.body,
  }));
}

type ManagedGraphLink = { source: string; target: string; weight: number; kind: 'link' | 'embed' };
type ManagedGraphUnresolved = { source: string; ref: string; raw_target: string; alias: string | null; heading: string | null; weight: number };
type BacklinkRow = { page_id: string; slug: string; title: string; alias: string | null; heading: string | null };
type LookupFn = (slugNorm: string) => Promise<string | null>;

/**
 * 星图合并：managed 出边保持；managed 正文经合并解析器重解析后改指项目文档；
 * managed unresolved 若被项目解析器命中则移除；项目文档 links/unresolved 追加（按 source+target+kind / source+raw_target 去重）。
 */
async function mergeProjectGraph(
  view: ReturnType<typeof knowledgeDocsStore.view>,
  project: ProjectDocKnowledge,
  lookup: LookupFn,
  managedGraph: { links: ManagedGraphLink[]; unresolved: ManagedGraphUnresolved[] },
  projectIds: Set<string>,
): Promise<{ links: ManagedGraphLink[]; unresolved: ManagedGraphUnresolved[] }> {
  const bodies = await managedBodiesFor(view);
  const managedToProject: ManagedGraphLink[] = [];
  for (const body of bodies) {
    if (projectIds.has(body.id)) continue;
    const refs = parseKnowledgeRefs(body.body, body.slug);
    for (const parsed of [...refs.links, ...refs.embeds]) {
      const target = await lookup(parsed.target_slug_norm);
      if (target === null || !projectIds.has(target)) continue;
      managedToProject.push({ source: body.id, target, weight: 1, kind: 'heading' in parsed ? 'link' : 'embed' });
    }
  }
  const remainingUnresolved: ManagedGraphUnresolved[] = [];
  for (const item of managedGraph.unresolved) {
    const target = await lookup(normalizeLinkTarget(item.raw_target));
    if (target !== null && projectIds.has(target)) continue;
    remainingUnresolved.push(item);
  }
  const projectRefs = await project.linksAndUnresolved(lookup);
  const links: ManagedGraphLink[] = [];
  const seenLinks = new Set<string>();
  for (const link of [...managedGraph.links, ...managedToProject, ...projectRefs.links]) {
    const key = `${link.source}\n${link.target}\n${link.kind}`;
    if (seenLinks.has(key)) continue;
    seenLinks.add(key);
    links.push(link);
  }
  const unresolved: ManagedGraphUnresolved[] = [];
  const seenUnresolved = new Set<string>();
  for (const item of [...remainingUnresolved, ...projectRefs.unresolved]) {
    const key = `${item.source}\n${item.raw_target}`;
    if (seenUnresolved.has(key)) continue;
    seenUnresolved.add(key);
    unresolved.push(item);
  }
  return { links, unresolved };
}

/** managed 页 → 项目文档目标的反链（用于项目文档详情/反链端点） */
async function managedBacklinksTo(view: ReturnType<typeof knowledgeDocsStore.view>, lookup: LookupFn, targetId: string): Promise<BacklinkRow[]> {
  const bodies = await managedBodiesFor(view);
  const rows: BacklinkRow[] = [];
  const seen = new Set<string>();
  for (const body of bodies) {
    const refs = parseKnowledgeRefs(body.body, body.slug);
    let hit: { alias: string | null; heading: string | null } | null = null;
    for (const parsed of [...refs.links, ...refs.embeds]) {
      if (await lookup(parsed.target_slug_norm) !== targetId) continue;
      hit = { alias: parsed.alias, heading: 'heading' in parsed ? (parsed.heading as string | null) : null };
      break;
    }
    if (hit === null || seen.has(body.id)) continue;
    seen.add(body.id);
    rows.push({ page_id: body.id, slug: body.slug, title: body.title, alias: hit.alias, heading: hit.heading });
  }
  return rows;
}

/** 反链合并：managed 目标 = managed 反链 + 项目文档反链；项目文档目标 = 上述 + managed→项目文档反链 */
async function mergedBacklinks(view: ReturnType<typeof knowledgeDocsStore.view>, project: ProjectDocKnowledge, id: string, lookup: LookupFn): Promise<BacklinkRow[]> {
  const managedRows = view.backlinks(id);
  const projectRows = await project.backlinks(id, lookup);
  const rows = [...managedRows, ...projectRows];
  if (await project.pageById(id) !== null) {
    const managedToProject = await managedBacklinksTo(view, lookup, id);
    const seen = new Set(rows.map(row => row.page_id));
    for (const row of managedToProject) {
      if (seen.has(row.page_id)) continue;
      seen.add(row.page_id);
      rows.push(row);
    }
  }
  return rows.sort((left, right) => (left.page_id < right.page_id ? -1 : left.page_id > right.page_id ? 1 : 0));
}

/** 文件事实源下的四态 resolve（uuid / ≥8 位短前缀 / slug；歧义不猜第一条） */
function resolveRefInFiles(
  ref: string,
  scope: ResolveScope,
  view: ReturnType<typeof knowledgeDocsStore.view>,
  legacyOwner: KnowledgeRouterOptions['legacyPageOwner'] | null,
): KnowledgeResolveResult {
  // P2-04（M5 兼容层）：`knowledge:<uuid|slug>` 输入别名照常解析——剥掉 scheme 前缀再走统一解析
  const trimmed = (ref.trim().replace(/^knowledge:/i, '')).trim();
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const indexes = scope.scope === 'common'
    ? [view.common]
    : scope.scope === 'workspace'
      ? [view.requireWorkspace()]
      : [view.requireWorkspace(), view.common];
  // K3：先差量刷新一次——外部改文件后 byId 缓存可能仍是旧的成功项，
  // 不刷新会把「已变坏」的页当成正常页返回 200（getByIdIncludeArchived 本身不做 ensureFresh）。
  for (const index of indexes) index.ensureFresh();
  const findIn = (id: string) => {
    for (const index of indexes) {
      const entry = index.getByIdIncludeArchived(id);
      if (entry !== null) return entry;
    }
    return null;
  };
  /**
   * K3：本范围内「文件存在但校验失败」的页。命中时返回 INVALID 结果，
   * 而不是落到 not_found（路由层随后会误判成「属于另一个工作区」——那是排障时把方向带偏的根因）。
   */
  const invalidIn = (predicate: (file: { fileName: string; meta?: KnowledgeFileMeta; issues: string[] }) => boolean) => {
    for (const index of indexes) {
      const hit = index.allInvalid().find(predicate);
      if (hit !== undefined) return hit;
    }
    return null;
  };
  if (UUID_RE.test(trimmed)) {
    const entry = findIn(trimmed);
    if (entry === null) {
      const invalid = invalidIn(file => file.meta?.id === trimmed);
      if (invalid !== null) return invalidResult(invalid);
      return { state: 'not_found', message: '知识页不存在' };
    }
    return resolvedFromEntry(entry);
  }
  if (/^[0-9a-f]{8,}$/i.test(trimmed)) {
    const matches: Array<{ id: string; status: string }> = [];
    for (const index of indexes) {
      for (const entry of index.allEntries()) {
        if (entry.meta.id.toLowerCase().startsWith(trimmed.toLowerCase())) matches.push({ id: entry.meta.id, status: entry.meta.status });
      }
    }
    const live = matches.filter(row => row.status !== 'deleted');
    if (live.length > 1) return { state: 'ambiguous', message: `id 前缀 ${trimmed} 命中 ${live.length} 页，请用完整 id`, candidates: live.map(row => row.id) };
    if (live.length === 1) return resolveRefInFiles(live[0]!.id, scope, view, legacyOwner);
    if (matches.length === 1) return { state: 'deleted', message: '知识页已删除（可查看历史版本）' };
    const invalid = invalidIn(file => typeof file.meta?.id === 'string' && file.meta.id.toLowerCase().startsWith(trimmed.toLowerCase()));
    if (invalid !== null) return invalidResult(invalid);
    return { state: 'not_found', message: '知识页不存在' };
  }
  // slug：范围内唯一精确命中；跨目录同名 → 歧义（C11）
  const ids: string[] = [];
  for (const index of indexes) {
    for (const entry of index.getBySlug(trimmed)) {
      if (entry.issues.length === 0 && !ids.includes(entry.meta.id)) ids.push(entry.meta.id);
    }
  }
  if (ids.length === 0) {
    // 坏页仍按 slug 可见：文件在、正文在，只是校验不过
    const invalid = invalidIn(file => file.meta !== undefined && normalizeDocSlug(file.meta.slug) === normalizeDocSlug(trimmed));
    if (invalid !== null) return invalidResult(invalid);
    return { state: 'not_found', message: '知识页不存在' };
  }
  if (ids.length > 1) return { state: 'ambiguous', message: `slug「${trimmed}」命中 ${ids.length} 页（可能有 common 与 workspace 同名），请改用完整 id`, candidates: ids };
  return resolveRefInFiles(ids[0]!, scope, view, legacyOwner);
}

/** K3：坏页的 INVALID 结果（文案指向具体文件与修法，不再误报「属于另一个工作区」） */
function invalidResult(file: { fileName: string; meta?: KnowledgeFileMeta; issues: string[] }): KnowledgeResolveResult {
  const slug = file.meta?.slug ?? null;
  const detail = file.issues.join('；');
  const slugText = slug === null ? '（front matter 不可解析，无 slug）' : `slug: ${slug}`;
  return {
    state: 'invalid',
    message: `知识页文件存在但校验失败（${detail}）；${slugText}，文件：Docs/${file.fileName}。修复：重新走 API/CLI 写入修订，或按上述问题手工修正 front matter 后重试。`,
  };
}

function resolvedFromEntry(entry: { meta: KnowledgeFileMeta }): KnowledgeResolveResult {
  const page = {
    id: entry.meta.id,
    title: entry.meta.title,
    scope: entry.meta.scope,
    workspace_id: entry.meta.workspace_id,
    slug: entry.meta.slug,
    revision: entry.meta.revision,
  };
  return {
    state: 'resolved',
    ...page,
    status: entry.meta.status === 'archived' ? 'archived' : 'active',
    ...knowledgeLinkFields(page),
    redirect_to: null,
  };
}
