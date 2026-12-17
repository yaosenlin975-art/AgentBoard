/**
 * KB-KNOWLEDGE-SERVER：工作区 `<workspacePath>/Docs` 下所有 `.md` 只读项目文档视图。
 *
 * 目标（卡 572e632d）：把普通项目文档提升为知识库一等公民，**只读**并入
 * 列表 / 检索 / 详情 / 反链 / 未解析 / 星图 / `knowledge:<id>` 引用解析，
 * 与 `.agentboard/Docs` 托管知识卡（`source_kind:'managed'`）区分开。
 *
 * 口径：
 * - 只扫 `<workspace>/Docs`（不递归工作区根，根目录其它 .md 不提升）；复用 `DocSourceIndex`
 *   的 docs 根与 id 公式（sha256(`docs\n<rel_path>`) 前 16 位），因此与 `/sources` 来源 id 一致。
 * - `slug = normalizeDocSlug(rel_path 去 .md)`（保留子目录斜杠）；`path = 'Docs/' + rel_path`。
 * - `title` 取首个 H1，缺省文件名（`DocSource.title`）；`created_at/updated_at = mtime_ms`。
 * - 检索沿用 managed 的 bm25 / 1–2 字符子串口径（title 命中 -1、body 命中 0、≥3 走负值 bm25），
 *   保证 Magpie 插件 `score <= 0` 的 rankHits 过滤不会误杀项目文档命中。
 * - 只读：本模块不写文件；项目文档的唯一写入口是 `/api/knowledge/sources/detail` PUT。
 */
import { normalizeDocSlug } from '@agentboard/shared';
import { normalizeLinkTarget, parseKnowledgeRefs } from '../services/knowledgeLinks.js';
import { bm25Rank, trigramsOf } from './search.js';
import { snippetOf } from './index.js';
import { DocSourceIndex, type DocSource } from './sourceIndex.js';

export type ProjectDocSourceKind = 'project_doc';

/** 项目文档列表行（`/pages` 合并项；字段与托管 `KnowledgePageListRow` 对齐 + source_kind/path） */
export interface ProjectDocRow {
  id: string;
  scope: 'workspace';
  workspace_id: string;
  slug: string;
  title: string;
  status: 'active';
  revision: 1;
  expires_at: null;
  created_by: '';
  updated_by: '';
  created_at: number;
  updated_at: number;
  category: null;
  landed: null;
  domain: null;
  source_kind: ProjectDocSourceKind;
  /** `Docs/<rel_path>`（POSIX），供前端/CLI 定位原始文件 */
  path: string;
}

export interface ProjectDocPage extends ProjectDocRow {
  body_md: string;
  sources: [];
  evidence: [];
}

/** 检索命中（字段与 managed `DocsIndex.search` 对齐 + source_kind/path） */
export interface ProjectDocSearchHit {
  page_id: string;
  id: string;
  updated_at: number;
  scope: 'workspace';
  workspace_id: string;
  revision: 1;
  title: string;
  slug: string;
  status: 'active';
  snippet: string;
  sources: [];
  evidence: [];
  score: number;
  source_kind: ProjectDocSourceKind;
  path: string;
}

export interface ProjectDocLink {
  source: string;
  target: string;
  weight: number;
  kind: 'link' | 'embed';
}

export interface ProjectDocUnresolved {
  source: string;
  ref: string;
  raw_target: string;
  alias: string | null;
  heading: string | null;
  weight: number;
}

export interface ProjectDocBacklink {
  page_id: string;
  slug: string;
  title: string;
  alias: string | null;
  heading: string | null;
  kind: 'link' | 'embed';
}

/** rel_path（Docs 根下的 POSIX 路径）→ slug；与 `normalizeDocSlug` 同一口径 */
export function projectDocSlug(relPath: string): string {
  return normalizeDocSlug(/\.md$/i.test(relPath) ? relPath.slice(0, -3) : relPath);
}

/** rel_path（Docs 根下的 POSIX 路径）→ 对外 `Docs/<rel_path>` */
export function projectDocPath(relPath: string): string {
  return `Docs/${relPath}`;
}

function rowOf(source: DocSource, workspaceId: string): ProjectDocRow {
  return {
    id: source.id,
    scope: 'workspace',
    workspace_id: workspaceId,
    slug: projectDocSlug(source.rel_path),
    title: source.title,
    status: 'active',
    revision: 1,
    expires_at: null,
    created_by: '',
    updated_by: '',
    created_at: source.mtime_ms,
    updated_at: source.mtime_ms,
    category: null,
    landed: null,
    domain: null,
    source_kind: 'project_doc',
    path: projectDocPath(source.rel_path),
  };
}

/**
 * 单个 `<workspace>/Docs` 目录的只读项目文档视图。
 *
 * 不缓存正文：每次读前 `DocSourceIndex.ensureFresh()` 差量刷新，正文只在内存供检索/图聚合，
 * 详情读路径直接读文件（与 managed 索引同一「索引不是事实源」口径）。
 */
export class ProjectDocKnowledge {
  private readonly index: DocSourceIndex;

  constructor(
    private readonly docsDir: string,
    private readonly workspaceId: string,
  ) {
    this.index = new DocSourceIndex(docsDir, workspaceId);
  }

  /** 全部 Docs 条目（含正文），按 rel_path 排序（`DocSourceIndex.list` 口径） */
  async entries(): Promise<Array<{ source: DocSource; body: string }>> {
    return this.index.entriesOfOrigin('docs');
  }

  async rows(): Promise<ProjectDocRow[]> {
    const entries = await this.entries();
    return entries.map(({ source }) => rowOf(source, this.workspaceId));
  }

  /** 星图节点行（与 managed `DocsIndex.graphRows` 同形状 + 来源标记；正文摘录 2000 码点） */
  async graphRows(): Promise<Array<{ id: string; scope: 'workspace'; workspace_id: string; title: string; body_md: string; body_chars: number; sources: []; category: null; landed: null; source_kind: 'project_doc'; path: string }>> {
    const entries = await this.entries();
    return entries.map(({ source, body }) => ({
      id: source.id,
      scope: 'workspace',
      workspace_id: this.workspaceId,
      title: source.title,
      body_md: [...body].slice(0, 2000).join(''),
      body_chars: [...body].length,
      sources: [],
      category: null,
      landed: null,
      source_kind: 'project_doc' as const,
      path: `Docs/${source.rel_path}`,
    }));
  }

  /** 精确 id 取详情（项目文档详情；不存在返回 null） */
  async pageById(id: string): Promise<ProjectDocPage | null> {
    const entries = await this.entries();
    const found = entries.find(({ source }) => source.id === id);
    if (found === undefined) return null;
    return { ...rowOf(found.source, this.workspaceId), body_md: found.body, sources: [], evidence: [] };
  }

  /** 归一 slug → id（目录内一跳；同名歧义取先命中，resolve 层另行判歧义） */
  async lookupTarget(slugNorm: string): Promise<string | null> {
    const entries = await this.entries();
    const found = entries.find(({ source }) => projectDocSlug(source.rel_path) === slugNorm);
    return found?.source.id ?? null;
  }

  /**
   * 检索：与 managed `DocsIndex.search` 同口径。
   * - ≥3 码点：trigram 全命中 + 标题/正文子串确认，bm25 负值排序；
   * - 1–2 码点：标题命中 score=-1、正文命中 score=0（与 managed 一致，Magpie 只保留 score<=0）。
   */
  async search(query: string, limit: number): Promise<ProjectDocSearchHit[]> {
    const entries = await this.entries();
    const chars = [...query];
    const lower = query.toLowerCase();
    const long = chars.length >= 3;
    const qTrigrams = long ? new Set(trigramsOf(query)) : null;
    type Candidate = { source: DocSource; body: string; meta: { title: string } };
    const hits: Array<{ entry: Candidate; score: number }> = [];
    if (long && qTrigrams !== null && qTrigrams.size > 0) {
      const candidates: Candidate[] = [];
      for (const { source, body } of entries) {
        const set = new Set(trigramsOf(`${source.title}\n${body}`));
        let all = true;
        for (const trigram of qTrigrams) if (!set.has(trigram)) {
          all = false;
          break;
        }
        if (!all) continue;
        if (!source.title.toLowerCase().includes(lower) && !body.toLowerCase().includes(lower)) continue;
        candidates.push({ source, body, meta: { title: source.title } });
      }
      for (const hit of bm25Rank(candidates, [...qTrigrams], query)) hits.push(hit);
    } else {
      for (const { source, body } of entries) {
        const titleHit = source.title.toLowerCase().includes(lower);
        const bodyHit = body.toLowerCase().includes(lower);
        if (titleHit || bodyHit) hits.push({ entry: { source, body, meta: { title: source.title } }, score: titleHit ? -1 : 0 });
      }
    }
    hits.sort((left, right) =>
      (left.score - right.score)
      || (right.entry.source.mtime_ms - left.entry.source.mtime_ms)
      || (left.entry.source.id < right.entry.source.id ? -1 : left.entry.source.id > right.entry.source.id ? 1 : 0));
    return hits.slice(0, limit).map(({ entry, score }) => ({
      page_id: entry.source.id,
      id: entry.source.id,
      updated_at: entry.source.mtime_ms,
      scope: 'workspace',
      workspace_id: this.workspaceId,
      revision: 1,
      title: entry.source.title,
      slug: projectDocSlug(entry.source.rel_path),
      status: 'active',
      snippet: snippetOf(entry.body, lower),
      sources: [],
      evidence: [],
      score,
      source_kind: 'project_doc',
      path: projectDocPath(entry.source.rel_path),
    }));
  }

  /**
   * 项目文档的出链/未解析（供 `/graph` 与 `/backlinks`）。
   * `resolveTarget` 由调用方给出**合并解析器**（managed 工作区/公共 + 项目文档），
   * 因此项目文档可以解析到托管页、其它项目文档，或落到 unresolved。
   */
  async linksAndUnresolved(resolveTarget: (slugNorm: string) => string | null | Promise<string | null>): Promise<{ links: ProjectDocLink[]; unresolved: ProjectDocUnresolved[] }> {
    const entries = await this.entries();
    const links = new Map<string, ProjectDocLink>();
    const unresolved: ProjectDocUnresolved[] = [];
    for (const { source, body } of entries) {
      const refs = parseKnowledgeRefs(body, projectDocSlug(source.rel_path));
      const visit = async (parsed: { target_slug_norm: string; raw_target: string; alias: string | null; heading?: string | null }, kind: 'link' | 'embed'): Promise<void> => {
        const target = await resolveTarget(parsed.target_slug_norm);
        if (target === null) {
          unresolved.push({
            source: source.id,
            ref: parsed.target_slug_norm,
            raw_target: parsed.raw_target,
            alias: parsed.alias,
            heading: parsed.heading ?? null,
            weight: 1,
          });
          return;
        }
        if (target === source.id) return;
        const key = `${source.id}\u0000${target}\u0000${kind}`;
        const existing = links.get(key);
        if (existing === undefined) links.set(key, { source: source.id, target, weight: 1, kind });
        else existing.weight += 1;
      };
      for (const parsed of refs.links) await visit(parsed, 'link');
      for (const parsed of refs.embeds) await visit(parsed, 'embed');
    }
    return { links: [...links.values()], unresolved };
  }

  /** 指向 `pageId` 的项目文档反链（`resolveTarget` 为合并解析器） */
  async backlinks(pageId: string, resolveTarget: (slugNorm: string) => string | null | Promise<string | null>): Promise<ProjectDocBacklink[]> {
    const entries = await this.entries();
    const byPage = new Map<string, ProjectDocBacklink>();
    for (const { source, body } of entries) {
      const refs = parseKnowledgeRefs(body, projectDocSlug(source.rel_path));
      const hit = async (parsed: { target_slug_norm: string; alias: string | null; heading?: string | null }, kind: 'link' | 'embed'): Promise<void> => {
        if (await resolveTarget(parsed.target_slug_norm) === pageId && !byPage.has(source.id)) {
          byPage.set(source.id, {
            page_id: source.id,
            slug: projectDocSlug(source.rel_path),
            title: source.title,
            alias: parsed.alias,
            heading: parsed.heading ?? null,
            kind,
          });
        }
      };
      for (const parsed of refs.links) await hit(parsed, 'link');
      for (const parsed of refs.embeds) await hit(parsed, 'embed');
    }
    return [...byPage.values()].sort((left, right) => (left.page_id < right.page_id ? -1 : left.page_id > right.page_id ? 1 : 0));
  }

  /** 项目文档自身未解析出链（`resolveTarget` 为合并解析器） */
  async unresolved(pageId: string, resolveTarget: (slugNorm: string) => string | null | Promise<string | null>): Promise<Array<{ raw_target: string; alias: string | null; heading: string | null }>> {
    const entries = await this.entries();
    const found = entries.find(({ source }) => source.id === pageId);
    if (found === undefined) return [];
    const refs = parseKnowledgeRefs(found.body, projectDocSlug(found.source.rel_path));
    const items: Array<{ raw_target: string; alias: string | null; heading: string | null }> = [];
    for (const link of [...refs.links, ...refs.embeds]) {
      if (await resolveTarget(link.target_slug_norm) !== null) continue;
      items.push({ raw_target: link.raw_target, alias: link.alias, heading: 'heading' in link ? (link.heading as string | null) : null });
    }
    return items.sort((left, right) => left.raw_target.localeCompare(right.raw_target));
  }

  /**
   * 项目文档引用解析（卡 572e632d）：id 精确 / ≥8 位 id 前缀 / slug。
   * slug 输入先剥 `Docs/` 前缀、去 `.md`、反斜杠转正斜杠，再走 `normalizeLinkTarget`。
   * 歧义返回候选 page id（与 managed resolve 一致，不泄漏标题）。
   */
  async resolveRef(ref: string): Promise<{ state: 'resolved'; id: string } | { state: 'ambiguous'; candidates: string[] } | { state: 'not_found' }> {
    const entries = await this.entries();
    const trimmed = ref.trim().replace(/^knowledge:/i, '').trim();
    if (trimmed === '') return { state: 'not_found' };
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)) {
      const found = entries.find(({ source }) => source.id.toLowerCase() === trimmed.toLowerCase());
      return found === undefined ? { state: 'not_found' } : { state: 'resolved', id: found.source.id };
    }
    if (/^[0-9a-f]{8,}$/i.test(trimmed)) {
      const matches = entries.filter(({ source }) => source.id.toLowerCase().startsWith(trimmed.toLowerCase()));
      if (matches.length === 1) return { state: 'resolved', id: matches[0]!.source.id };
      if (matches.length > 1) return { state: 'ambiguous', candidates: matches.map(({ source }) => source.id) };
      return { state: 'not_found' };
    }
    const slugNorm = normalizeLinkTarget(trimmed.replace(/^Docs\//i, '').replace(/\.md$/i, '').replace(/\\/g, '/'));
    const matches = entries.filter(({ source }) => projectDocSlug(source.rel_path) === slugNorm);
    if (matches.length === 1) return { state: 'resolved', id: matches[0]!.source.id };
    if (matches.length > 1) return { state: 'ambiguous', candidates: matches.map(({ source }) => source.id) };
    return { state: 'not_found' };
  }
}
