/**
 * KB-DOC-SOURCES-S：普通项目文档只读来源索引。
 *
 * - 扫描 `<workspacePath>/Docs` 与 `<workspacePath>`（工作区根，e8d88b68）下所有 `*.md`
 *   （`node:fs/promises.readdir(path,{withFileTypes:true})` 手工递归，不引入 glob 依赖）；
 *   跳过隐藏项、symlink 与非普通文件。
 * - 根扫描按目录名排除依赖/构建/虚拟环境目录（ROOT_EXCLUDED_DIRS），并跳过 Docs 目录本身
 *   （Docs 交给 docs 根扫，避免重复入索引）。
 * - 索引与检索只读；PUT 详情写回原始 .md，先按 mtime CAS 再写。
 * - 来源 id = sha256(origin + '\n' + rel_path) 前 16 位：同名的 root/Docs 文件是不同条目；
 *   内容变化不换 id。正文仅在内存缓存供检索，详情读路径直接读文件。
 */
import { createHash } from 'node:crypto';
import { readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { ApiError } from '../errors.js';
import { bm25Rank, trigramsOf, type RankedDoc } from './search.js';

export type DocSourceOrigin = 'docs' | 'root';

export interface DocSource {
  /** sha256(origin + rel_path) 前 16 位（hex）；内容变化不换 id */
  id: string;
  workspace_id: string;
  /** 来源根：docs = `<workspace>/Docs`（rel_path 相对该根）；root = 工作区根（rel_path 相对工作区根） */
  origin: DocSourceOrigin;
  /** POSIX 相对路径（docs 根或工作区根） */
  rel_path: string;
  /** 首个 H1 文本；缺省用文件名去 .md */
  title: string;
  bytes: number;
  mtime_ms: number;
  content_hash: string;
}

/** e8d88b68：根目录扫描跳过的目录名（依赖/构建/虚拟环境——非隐藏但永不属于知识文档） */
const ROOT_EXCLUDED_DIRS = new Set([
  'node_modules', 'dist', 'build', 'out', 'coverage', 'target',
  'Library', '.venv', 'venv', '__pycache__',
]);

interface SourceEntry extends RankedDoc {
  source: DocSource;
  /** 内存缓存正文，仅供检索；不是事实源 */
  body: string;
}

interface ScanRoot {
  origin: DocSourceOrigin;
  dir: string;
}

function titleOf(content: string, fileName: string): string {
  for (const line of content.split(/\r?\n/)) {
    const match = /^#\s+(.+?)\s*#*\s*$/.exec(line);
    if (match !== null) return match[1]!;
  }
  return fileName.replace(/\.md$/i, '');
}

function idOf(origin: DocSourceOrigin, relPath: string): string {
  return createHash('sha256').update(`${origin}\n${relPath}`).digest('hex').slice(0, 16);
}

export class DocSourceIndex {
  private readonly entries = new Map<string, SourceEntry>();
  private readonly roots: ScanRoot[];
  private scanned = false;

  constructor(docsDir: string, private readonly workspaceId: string, rootDir?: string) {
    this.roots = rootDir === undefined
      ? [{ origin: 'docs', dir: docsDir }]
      : [{ origin: 'root', dir: rootDir }, { origin: 'docs', dir: docsDir }];
  }

  private async scanDir(root: ScanRoot, dir: string, prefix: string, found: Map<string, { mtimeMs: number; bytes: number }>, isRootBase: boolean): Promise<void> {
    let dirents;
    try {
      dirents = await readdir(dir, { withFileTypes: true });
    } catch {
      return; // 根目录不存在视为空集
    }
    for (const dirent of dirents) {
      if (dirent.name.startsWith('.')) continue; // 隐藏项
      const relPath = prefix === '' ? dirent.name : `${prefix}/${dirent.name}`;
      if (dirent.isDirectory()) {
        // root 基座：排除依赖/构建目录；两个根都跳过对方的目录（docs 根不进 root 扫描，反之亦然）
        if (isRootBase && (ROOT_EXCLUDED_DIRS.has(dirent.name) || (root.origin === 'root' && dirent.name === 'Docs'))) continue;
        await this.scanDir(root, join(dir, dirent.name), relPath, found, isRootBase);
        continue;
      }
      // 只收普通 *.md：symlink（isFile()=false）与非 .md 一律跳过
      if (!dirent.isFile() || !dirent.name.toLowerCase().endsWith('.md')) continue;
      const filePath = join(dir, dirent.name);
      let stats;
      try {
        stats = await stat(filePath);
      } catch {
        continue; // 扫描间隙被删除
      }
      if (!stats.isFile()) continue;
      const key = `${root.origin}\n${relPath}`;
      found.set(key, { mtimeMs: stats.mtimeMs, bytes: stats.size });
      const cached = this.entries.get(key);
      if (cached !== undefined && cached.source.mtime_ms === stats.mtimeMs && cached.source.bytes === stats.size) continue;
      const content = await readFile(filePath, 'utf8');
      this.entries.set(key, {
        source: {
          id: idOf(root.origin, relPath),
          workspace_id: this.workspaceId,
          origin: root.origin,
          rel_path: relPath,
          title: titleOf(content, dirent.name),
          bytes: stats.size,
          mtime_ms: stats.mtimeMs,
          content_hash: createHash('sha256').update(content).digest('hex'),
        },
        meta: { title: titleOf(content, dirent.name) },
        body: content,
      });
    }
  }

  /** 差量刷新：mtime+size 未变的条目不重读；消失的文件移除 */
  private async ensureFresh(): Promise<void> {
    const found = new Map<string, { mtimeMs: number; bytes: number }>();
    for (const root of this.roots) {
      await this.scanDir(root, root.dir, '', found, root.origin === 'root');
    }
    for (const key of [...this.entries.keys()]) {
      if (!found.has(key)) this.entries.delete(key);
    }
    this.scanned = true;
  }

  async list(): Promise<DocSource[]> {
    await this.ensureFresh();
    return [...this.entries.values()].map(entry => entry.source).sort((left, right) => (left.rel_path < right.rel_path ? -1 : left.rel_path > right.rel_path ? 1 : 0));
  }

  async get(id: string): Promise<DocSource | undefined> {
    await this.ensureFresh();
    return [...this.entries.values()].find(entry => entry.source.id === id)?.source;
  }

  /** 与 managed 知识页同一相关度口径：≥3 码点走 trigram+bm25，1–2 码点子串过滤后 bm25 保序 */
  async search(query: string): Promise<DocSource[]> {
    await this.ensureFresh();
    const lowerQuery = query.toLowerCase();
    const candidates = [...this.entries.values()].filter(entry => entry.meta.title.toLowerCase().includes(lowerQuery) || entry.body.toLowerCase().includes(lowerQuery));
    const terms = [...query].length >= 3 ? trigramsOf(query) : [lowerQuery];
    return bm25Rank(candidates, terms, query)
      .sort((left, right) => left.score - right.score || (left.entry.source.rel_path < right.entry.source.rel_path ? -1 : 1))
      .map(hit => hit.entry.source);
  }

  /** 详情读取时按真实路径重新校验（索引与读取之间文件可能变化）；root 条目以工作区根为界，docs 条目以 Docs 为界 */
  async readBody(source: DocSource): Promise<string> {
    const baseDir = this.roots.find(root => root.origin === source.origin)?.dir ?? this.roots[0]!.dir;
    try {
      const root = await realpath(baseDir);
      const candidate = resolve(root, source.rel_path);
      const candidateRelative = relative(root, candidate);
      if (candidateRelative === '' || candidateRelative === '..' || candidateRelative.startsWith(`..${sep}`) || isAbsolute(candidateRelative) || extname(candidate).toLowerCase() !== '.md') {
        throw new Error();
      }
      const target = await realpath(candidate);
      const targetRelative = relative(root, target);
      if (targetRelative === '' || targetRelative === '..' || targetRelative.startsWith(`..${sep}`) || isAbsolute(targetRelative) || extname(target).toLowerCase() !== '.md' || !(await stat(target)).isFile()) {
        throw new Error();
      }
      return await readFile(target, 'utf8');
    } catch {
      throw new ApiError(404, 'KNOWLEDGE_SOURCE_NOT_FOUND', '知识来源不存在');
    }
  }

  async entriesOfOrigin(origin: DocSourceOrigin): Promise<Array<{ source: DocSource; body: string }>> {
    await this.ensureFresh();
    const index = [...this.entries.values()];
    const entries: Array<{ source: DocSource; body: string }> = [];
    for (const entry of index) {
      if (entry.source.origin === origin) entries.push({ source: entry.source, body: entry.body });
    }
    return entries;
  }

  /** 校验路径仍在本根内后写回原始 Markdown；保存前核对 mtime，返回新索引条目。 */
  async writeBody(source: DocSource, body: string): Promise<DocSource> {
    const baseDir = this.roots.find(root => root.origin === source.origin)?.dir ?? this.roots[0]!.dir;
    try {
      const root = await realpath(baseDir);
      const candidate = resolve(root, source.rel_path);
      const candidateRelative = relative(root, candidate);
      if (candidateRelative === '' || candidateRelative === '..' || candidateRelative.startsWith(`..${sep}`) || isAbsolute(candidateRelative) || extname(candidate).toLowerCase() !== '.md') {
        throw new Error();
      }
      const target = await realpath(candidate);
      const targetRelative = relative(root, target);
      if (targetRelative === '' || targetRelative === '..' || targetRelative.startsWith(`..${sep}`) || isAbsolute(targetRelative) || extname(target).toLowerCase() !== '.md' || !(await stat(target)).isFile()) {
        throw new Error();
      }
      const stats = await stat(target);
      if (stats.mtimeMs !== source.mtime_ms) throw new ApiError(409, 'KNOWLEDGE_SOURCE_CONFLICT', '文档已更新，请重新读取');
      await writeFile(target, body, 'utf8');
      const next = await stat(target);
      const contentHash = createHash('sha256').update(body).digest('hex');
      const entry = this.entries.get(`${source.origin}\n${source.rel_path}`);
      const nextSource: DocSource = {
        ...source,
        bytes: body.length,
        mtime_ms: next.mtimeMs,
        content_hash: contentHash,
        title: titleOf(body, target.split(sep).at(-1) ?? source.rel_path),
      };
      if (entry !== undefined) {
        entry.source = nextSource;
        entry.body = body;
      }
      return nextSource;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(404, 'KNOWLEDGE_SOURCE_NOT_FOUND', '知识来源不存在');
    }
  }

  get initialized(): boolean {
    return this.scanned;
  }
}
