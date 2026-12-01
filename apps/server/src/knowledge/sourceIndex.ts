/**
 * KB-DOC-SOURCES-S：普通项目文档只读来源索引。
 *
 * - 递归扫描 `<workspacePath>/Docs` 下所有 `*.md`（`node:fs/promises.readdir(path,{withFileTypes:true})`
 *   手工递归，不引入 glob 依赖）；跳过隐藏项、symlink 与非普通文件。
 * - 只读：不写任何 Docs 文件、不生成索引/锁文件；首次全量扫描后按 mtime_ms+size 差量刷新。
 * - 来源 id 取 rel_path 哈希前 16 位，内容变化不换 id；正文仅在内存缓存供检索，
 *   详情读路径直接读文件。
 */
import { createHash } from 'node:crypto';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { ApiError } from '../errors.js';
import { bm25Rank, trigramsOf, type RankedDoc } from './search.js';

export interface DocSource {
  /** rel_path 的 sha256 前 16 位（hex）；内容变化不换 id */
  id: string;
  workspace_id: string;
  /** POSIX 相对路径（相对 `<workspacePath>/Docs`） */
  rel_path: string;
  /** 首个 H1 文本；缺省用文件名去 .md */
  title: string;
  bytes: number;
  mtime_ms: number;
  content_hash: string;
}

interface SourceEntry extends RankedDoc {
  source: DocSource;
  /** 内存缓存正文，仅供检索；不是事实源 */
  body: string;
}

function titleOf(content: string, fileName: string): string {
  for (const line of content.split(/\r?\n/)) {
    const match = /^#\s+(.+?)\s*#*\s*$/.exec(line);
    if (match !== null) return match[1]!;
  }
  return fileName.replace(/\.md$/i, '');
}

function idOf(relPath: string): string {
  return createHash('sha256').update(relPath).digest('hex').slice(0, 16);
}

export class DocSourceIndex {
  private readonly entries = new Map<string, SourceEntry>();
  private scanned = false;

  constructor(private readonly docsDir: string, private readonly workspaceId: string) {}

  private async scanDir(dir: string, prefix: string, found: Map<string, { mtimeMs: number; bytes: number }>): Promise<void> {
    let dirents;
    try {
      dirents = await readdir(dir, { withFileTypes: true });
    } catch {
      return; // Docs 目录不存在视为空集
    }
    for (const dirent of dirents) {
      if (dirent.name.startsWith('.')) continue; // 隐藏项
      const relPath = prefix === '' ? dirent.name : `${prefix}/${dirent.name}`;
      if (dirent.isDirectory()) {
        await this.scanDir(join(dir, dirent.name), relPath, found);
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
      found.set(relPath, { mtimeMs: stats.mtimeMs, bytes: stats.size });
      const cached = this.entries.get(relPath);
      if (cached !== undefined && cached.source.mtime_ms === stats.mtimeMs && cached.source.bytes === stats.size) continue;
      const content = await readFile(filePath, 'utf8');
      this.entries.set(relPath, {
        source: {
          id: idOf(relPath),
          workspace_id: this.workspaceId,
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
    await this.scanDir(this.docsDir, '', found);
    for (const relPath of [...this.entries.keys()]) {
      if (!found.has(relPath)) this.entries.delete(relPath);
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

  /** 详情读取时按真实路径重新校验（索引与读取之间文件可能变化） */
  async readBody(source: DocSource): Promise<string> {
    try {
      const root = await realpath(this.docsDir);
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

  get initialized(): boolean {
    return this.scanned;
  }
}
