/**
 * 知识检索共享相关度口径：trigram 切分 + bm25 排序。
 * managed 知识页（index.ts）与普通项目文档来源索引（sourceIndex.ts）共用同一实现，
 * 算法参数保持不变（title 权重 5 / body 权重 1，k1=1.2、b=0.75，score 越小越相关）。
 */

/** bm25 候选的最小形状：标题 + 正文（DocEntry 与 DocSource 均结构兼容） */
export interface RankedDoc {
  meta: { title: string };
  body: string;
}

export function trigramsOf(text: string): string[] {
  const chars = [...text.toLowerCase()];
  const out: string[] = [];
  for (let i = 0; i + 3 <= chars.length; i += 1) out.push(chars.slice(i, i + 3).join(''));
  return out;
}

/** bm25 排序（title 权重 5 / body 权重 1；k1=1.2 b=0.75）；score 取负、越小越相关（对齐 FTS5 ASC 口径） */
export function bm25Rank<T extends RankedDoc>(candidates: T[], terms: string[], query: string): Array<{ entry: T; score: number }> {
  if (candidates.length === 0) return [];
  const k1 = 1.2;
  const b = 0.75;
  const n = candidates.length;
  const lowerQuery = query.toLowerCase();
  const df = new Map<string, number>();
  const termSet = new Set(terms);
  const counted = new Set<string>();
  for (const entry of candidates) {
    counted.clear();
    for (const t of trigramsOf(`${entry.meta.title}\n${entry.body}`)) {
      if (termSet.has(t) && !counted.has(t)) { counted.add(t); df.set(t, (df.get(t) ?? 0) + 1); }
    }
  }
  const lenTitle = (entry: T): number => [...entry.meta.title].length || 1;
  const lenBody = (entry: T): number => [...entry.body].length || 1;
  const avgTitle = candidates.reduce((sum, entry) => sum + lenTitle(entry), 0) / n;
  const avgBody = candidates.reduce((sum, entry) => sum + lenBody(entry), 0) / n;
  /**
   * OCR C2：小写缓存。原实现在 (候选页 × trigram) 的双重循环里每对都调一次
   * `text.toLowerCase()`——300 页 × 20 KB、8 字符查询 ≈ 84 MB 临时字符串分配。
   * 正文是常量，按 entry 缓存一次即可。
   */
  const lowerCache = new WeakMap<T, { title: string; body: string }>();
  const lowerOf = (entry: T): { title: string; body: string } => {
    let cached = lowerCache.get(entry);
    if (cached === undefined) {
      cached = { title: entry.meta.title.toLowerCase(), body: entry.body.toLowerCase() };
      lowerCache.set(entry, cached);
    }
    return cached;
  };
  /** 在已小写的文本里数出现次数（调用方负责先 toLowerCase） */
  const countIn = (lower: string, term: string): number => {
    let count = 0;
    let index = lower.indexOf(term);
    while (index !== -1) { count += 1; index = lower.indexOf(term, index + 1); }
    return count;
  };
  const scored = candidates.map(entry => {
    const lower = lowerOf(entry);
    let sum = 0;
    for (const t of terms) {
      const termDf = df.get(t) ?? 0;
      if (termDf === 0) continue;
      const idf = Math.log((n - termDf + 0.5) / (termDf + 0.5) + 1);
      const tfTitle = countIn(lower.title, t);
      const tfBody = countIn(lower.body, t);
      const normTitle = (tfTitle * (k1 + 1)) / (tfTitle + k1 * (1 - b + (b * lenTitle(entry)) / avgTitle));
      const normBody = (tfBody * (k1 + 1)) / (tfBody + k1 * (1 - b + (b * lenBody(entry)) / avgBody));
      sum += idf * (5 * normTitle + 1 * normBody);
    }
    // FTS5 bm25 返回负值（越小越相关）；短查询整体上加一项「完整子串加权」保持精确命中优先
    const exact = (lower.title.includes(lowerQuery) ? 5 : 0) + (lower.body.includes(lowerQuery) ? 1 : 0);
    return { entry, score: -(sum + exact * 0.001) };
  });
  return scored;
}
