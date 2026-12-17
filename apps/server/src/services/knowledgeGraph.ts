/**
 * KB-GRAPH 图聚合（只读）：把知识页按「来源共现」(E1) 与「关键词共现」(E2) 连边。
 *
 * E1（主边）：共享 `locator` 每条权重 3；共享 `content_hash` 每个权重 4 → 边权 = 3×共享locator数 + 4×共享hash数。
 * E2（弱边，默认开）：标题+正文分词后去停用词/单字/纯标点；共享实体词 ≥2 或 trigram 重叠 ≥3 才建边，权重 1。
 * 同一对节点同时命中 E1/E2 → 只保留一条 `kind:"source"`，权重取 E1（较高），E2 不叠加。
 *
 * 截断：按 degree 从高到低（同 degree 按 id 升序，保证稳定）取前 `limitNodes`；边取两端都保留的、按
 * weight 降序（同权重按 source,target 升序）取前 `limitEdges`。`node_total`/`edge_total` 是**截断前**的
 * 真实数量（已按 include_isolated 过滤），用于前端提示「还有多少没显示」。
 */
import type { KnowledgeSource } from '@agentboard/shared';
import type { KnowledgeGraphRow } from '../db/repos/knowledge.js';

/** 单次图聚合最多加载的知识页数；超限时响应 pages_truncated:true 并在日志 warn（不静默） */
export const GRAPH_MAX_PAGES = 5000;
export const GRAPH_MAX_NODES = 150;
export const GRAPH_MAX_EDGES = 500;
export const GRAPH_SOURCE_LOCATOR_WEIGHT = 3;
export const GRAPH_SOURCE_HASH_WEIGHT = 4;
export const GRAPH_KEYWORD_WEIGHT = 1;
/**
 * GRAPH-EDGE-BUG：关键词共现的成边门槛。旧值 2 词 / 3 trigram 会让「通用词」把整张图连成完全图
 * （实测 6 页无关知识 → 15 条 keyword 边 = K6），因此：
 * - 阈值提高到 3 词 / 6 trigram；
 * - 并且只统计「稀有项」：出现在 >40% 页面（且 ≥3 页）的词/trigram 视为通用词，不参与成边。
 */
// 取值与 `packages/shared/src/graphRules.ts` 的 GRAPH_KEYWORD_RULES 保持一致（前端直接 import 那份）
export const GRAPH_KEYWORD_MIN_TERMS = 4;
export const GRAPH_KEYWORD_MIN_TRIGRAMS = 6;
/** 通用词判定比例：df > max(2, ceil(页数 × 0.4)) 视为区分度不足 */
export const GRAPH_KEYWORD_DF_RATIO = 0.4;
/**
 * 相对重叠率门槛（GRAPH-EDGE-BUG）：长文档（handoff/状态页）即使只共享几个通用词，绝对数也能过阈值，
 * 所以还要求「共享稀有项 / 较小文档的稀有项数」达到比例，才算同一主题。
 */
export const GRAPH_KEYWORD_MIN_TERM_RATIO = 0.3;
export const GRAPH_KEYWORD_MIN_TRIGRAM_RATIO = 0.35;

export interface KnowledgeGraphNode {
  id: string; title: string; scope: 'workspace' | 'common'; workspace_id: string | null;
  /** KB-MODEL：前端按 category 着色（缺省 legacy） */
  category?: string | null;
  landed?: string | null;
  /** P2-03：节点类型（缺省 page；tag/attachment/unresolved 为合成节点） */
  node_type?: 'page' | 'tag' | 'attachment' | 'unresolved';
  /** KB-DOCS-MERGE：来源标记，前端星图据此画来源环；合成节点缺省 */
  source_kind?: 'managed' | 'project_doc';
  /** KB-DOCS-MERGE：项目文档相对路径（如 `Docs/sub/a.md`） */
  path?: string;
  source_count: number; degree: number;
}
export interface KnowledgeGraphEdge { source: string; target: string; kind: 'link' | 'source' | 'keyword' | 'embed'; weight: number }
export interface KnowledgeGraph {
  nodes: KnowledgeGraphNode[];
  edges: KnowledgeGraphEdge[];
  truncated: boolean;
  /** 'pages' 优先（页面集合本身不全），其次 'nodes'，再次 'edges'；未截断为 null */
  truncated_reason: 'pages' | 'nodes' | 'edges' | null;
  /** 单次加载上限被命中：图只覆盖已加载的页面集合 */
  pages_truncated: boolean;
  /** 该 scope/workspace 下活跃页总数（与加载过滤条件一致，不受加载上限影响）：唯一诚实的“全量”信息 */
  page_total: number;
  /** 本次实际加载的页数；`pages_truncated` 为 true 时必然小于 `page_total` */
  pages_loaded: number;
  node_total: number;
  edge_total: number;
  /**
   * S3：E1 来源共现里因「单键共现页数超上限」被整键跳过的键数（locator + content_hash 合计）。
   * 0 = 无跳过。上限见 `GRAPH_SOURCE_LOCATOR_MAX_COOCCURRENCE` / `GRAPH_SOURCE_HASH_MAX_COOCCURRENCE`。
   * **不参与 `truncated` / `truncated_reason` 判定**（那是页面/节点/边截断语义，
   * 本字段是数据质量诊断），故不会让前端走到「已显示前 N」文案。
   */
  source_skipped_keys: number;
  /** S3：E1 里单个 locator/hash 的最大共现页数（无 sources 时为 0），用于识别「同 hash 泛滥」 */
  source_max_cooccurrence: number;
}

const STOPWORDS = new Set([
  'the', 'a', 'an', 'of', 'and', 'or', 'to', 'in', 'on', 'for', 'with', 'is', 'are', 'was', 'were', 'be', 'by',
  'as', 'at', 'it', 'this', 'that', 'from', 'not', 'but', 'if', 'then', 'than', 'so', 'we', 'you', 'they',
  '一个', '我们', '他们', '以及', '并且', '但是', '因为', '所以', '如果', '可以', '需要', '使用', '进行', '通过',
  '对于', '其中', '没有', '已经', '之后', '之前', '这个', '那个', '这些', '那些', '啥', '怎么办',
]);

const WORD_PATTERN = /[a-z0-9][a-z0-9_-]+/g;
const HAN_PATTERN = /\p{Script=Han}+/gu;

/** 实体词：拉丁/数字词（长度 ≥2）+ 汉字段的 2-gram（单字丢弃），去停用词 */
export function entityTerms(text: string): Set<string> {
  const lowered = text.toLowerCase();
  const terms = new Set<string>();
  for (const match of lowered.matchAll(WORD_PATTERN)) {
    if (!STOPWORDS.has(match[0])) terms.add(match[0]);
  }
  for (const run of lowered.match(HAN_PATTERN) ?? []) {
    if (run.length === 2) {
      if (!STOPWORDS.has(run)) terms.add(run);
      continue;
    }
    for (let index = 0; index + 2 <= run.length; index += 1) {
      const bigram = run.slice(index, index + 2);
      if (!STOPWORDS.has(bigram)) terms.add(bigram);
    }
  }
  return terms;
}

/** trigram：去掉空白与标点后按 3 字符滑窗 */
export function trigrams(text: string): Set<string> {
  const compact = text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
  const grams = new Set<string>();
  for (let index = 0; index + 3 <= compact.length; index += 1) grams.add(compact.slice(index, index + 3));
  return grams;
}

const pairKey = (left: string, right: string): string => (left < right ? `${left}\u0000${right}` : `${right}\u0000${left}`);
const TERM_DF_LIMIT = 64; // 词出现在过多页时跳过，避免 O(n²) 爆炸（这些词区分度也低）
/**
 * S3：E1 来源共现的单键上限，**两类索引分开定**。
 *
 * 原实现对来源索引完全不设上限（注释理由「一个源连接多页是正常语义」），
 * 但共现页数超大时会连出 O(n²) 条边：`GRAPH_MAX_PAGES=5000` 全共用 1 个键
 * → C(5000,2) ≈ 1250 万条。
 *
 * 为什么分开：locator 与 content_hash 的语义不同。
 * - `locator`（源文件路径）：**一个文件被很多页引用是正常的**。既有用例
 *   `knowledgeGraph.test.ts:truncatesLargeGraphToHardCapsWithRealTotals` 就是
 *   200 页共用 `file:shared-big.ts`，要 19900 条边来验证 GRAPH_MAX_NODES/EDGES 截断。
 *   若按 64 拦掉，会把「合法的 hub 源」误判为数据质量问题。
 * - `content_hash`（内容摘要）：**相同 hash 意味着相同内容**。大批页共用同一 hash
 *   不是正常引用，而是数据质量缺陷（批量导入填同一合法 hash、历史 hash 被简化）。
 *   这类键没有任何图语义价值，边全是噪声。
 *
 * 取值依据（本机 8 个工作区 20 个知识目录实测）：
 *   最大 locator 共现 = 4 页，最大 content_hash 共现 = 2 页。
 * - locator 取 512：是实测最大值的 128 倍，同时保住既有 200 页合法 hub 契约；
 *   最坏 C(512,2)=130,816 条边，可控。
 * - hash 取 64：实测最大值的 32 倍，最坏 C(64,2)=2016 条边。
 *   不取 16：真实工作区里同一份文件被 20~30 页引用并共享 hash 仍属正常。
 */
export const GRAPH_SOURCE_LOCATOR_MAX_COOCCURRENCE = 512;
export const GRAPH_SOURCE_HASH_MAX_COOCCURRENCE = 64;

type PairState = {
  sourceWeight: number;
  termHits: number;
  trigramHits: number;
  /** 两端「稀有项」总数中较小者，用于算相对重叠率 */
  termFloor: number;
  gramFloor: number;
};

function addPair(map: Map<string, PairState>, left: string, right: string, apply: (state: PairState) => void): void {
  const key = pairKey(left, right);
  const state = map.get(key) ?? { sourceWeight: 0, termHits: 0, trigramHits: 0, termFloor: 0, gramFloor: 0 };
  apply(state);
  map.set(key, state);
}

/**
 * `sharedPairs` 的产出统计（S3：超限不可静默丢弃）。
 * - `skipped`：因共现页数超 `maxDf` 被整键跳过的键数
 * - `maxCooccurrence`：单个键的最大共现页数（数据质量诊断）
 * - `skippedKeys`：被跳过的键样本（最多 5 个，供日志定位）
 */
interface SharedPairsStats {
  skipped: number;
  maxCooccurrence: number;
  skippedKeys: string[];
}

/**
 * maxDf：命中页数上限。E2 关键词用它做区分度限流；
 * E1 来源共现（S3）用它兜底「同 hash 连成完全图」——见 `GRAPH_SOURCE_MAX_COOCCURRENCE`。
 */
function sharedPairs(
  index: Map<string, string[]>,
  visit: (left: string, right: string) => void,
  maxDf = Number.MAX_SAFE_INTEGER,
): SharedPairsStats {
  const stats: SharedPairsStats = { skipped: 0, maxCooccurrence: 0, skippedKeys: [] };
  for (const [key, pages] of index) {
    if (pages.length > stats.maxCooccurrence) stats.maxCooccurrence = pages.length;
    if (pages.length < 2) continue;
    if (pages.length > maxDf) {
      stats.skipped += 1;
      if (stats.skippedKeys.length < 5) stats.skippedKeys.push(key);
      continue;
    }
    for (let i = 0; i < pages.length; i += 1) {
      for (let j = i + 1; j < pages.length; j += 1) visit(pages[i]!, pages[j]!);
    }
  }
  return stats;
}

function indexBy(rows: KnowledgeGraphRow[], keysOf: (row: KnowledgeGraphRow) => Iterable<string>): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const row of rows) {
    for (const key of keysOf(row)) {
      const list = index.get(key);
      if (list) list.push(row.id);
      else index.set(key, [row.id]);
    }
  }
  return index;
}

export interface BuildGraphOptions {
  edgeKinds: Array<'link' | 'source' | 'keyword' | 'embed'>;
  /**
   * 显式 `[[双链]]` / `![[嵌入]]` 边（P2-03：由调用方从扫描索引读出；kind 缺省 'link'）。
   * target 可以是页 id，也可以是合成节点 id（`tag:` / `att:` / `unresolved:` 前缀——对应
   * 合成 row 已并入 rows）。缺省视为无。
   */
  links?: Array<{ source: string; target: string; weight: number; kind?: 'link' | 'embed' }>;
  includeIsolated: boolean;
  limitNodes: number;
  limitEdges: number;
  /** 页面集合本身是否被 GRAPH_MAX_PAGES 截断 */
  pagesTruncated?: boolean;
  /** 该 scope 下活跃页总数（调用方用与加载完全相同的过滤条件统计）；缺省按已加载行数处理 */
  pageTotal?: number;
}

 /** 合成节点 row 允许携带 node_type（页 row 无此字段，按 'page' 处理）；source_kind/path 为来源透传 */
 export type GraphInputRow = KnowledgeGraphRow & { node_type?: KnowledgeGraphNode['node_type']; source_kind?: KnowledgeGraphNode['source_kind']; path?: string };

export function buildKnowledgeGraph(rows: GraphInputRow[], options: BuildGraphOptions): KnowledgeGraph {
  const byId = new Map(rows.map(row => [row.id, row]));
  const pairs = new Map<string, PairState>();
  /**
   * P2-03：显式 link/embed 边**有向**（source=出链页），不再并入无向 pairs——
   * 旧 knowledge_link 链路边方向 = 引用页 → 被引页（S-8 契约），无序 pairKey 会丢方向。
   */
  const linkPairs = new Map<string, number>();
  const embedPairs = new Map<string, number>();
  /** 有 link 边的无向对（E1/E2 不再为该对生成第二条边，保持旧「同一对只一条边、link 优先」契约） */
  const undirectedLinkKeys = new Set<string>();
  const wantLink = options.edgeKinds.includes('link');
  const wantEmbed = options.edgeKinds.includes('embed');
  const wantSource = options.edgeKinds.includes('source');
  const wantKeyword = options.edgeKinds.includes('keyword');

  for (const link of options.links ?? []) {
    if (!byId.has(link.source) || !byId.has(link.target)) continue;
    if (link.kind === 'embed') {
      if (!wantEmbed) continue;
      const key = `${link.source}\u0000${link.target}`;
      embedPairs.set(key, (embedPairs.get(key) ?? 0) + link.weight);
    } else {
      if (!wantLink) continue;
      const key = `${link.source}\u0000${link.target}`;
      linkPairs.set(key, (linkPairs.get(key) ?? 0) + link.weight);
      undirectedLinkKeys.add(pairKey(link.source, link.target));
    }
  }

  // S3：E1 来源共现的单键上限（locator 与 hash 分开，见常量注释）；统计供诊断，不静默丢弃
  let sourceSkippedKeys = 0;
  let sourceMaxCooccurrence = 0;
  const sourceSkippedSamples: string[] = [];
  if (wantSource) {
    const locatorIndex = indexBy(rows, row => row.sources.map((source: KnowledgeSource) => `l:${source.locator}`));
    const locatorStats = sharedPairs(locatorIndex, (left, right) => addPair(pairs, left, right, state => { state.sourceWeight += GRAPH_SOURCE_LOCATOR_WEIGHT; }), GRAPH_SOURCE_LOCATOR_MAX_COOCCURRENCE);
    const hashIndex = indexBy(rows, row => row.sources.map((source: KnowledgeSource) => `h:${source.content_hash}`));
    const hashStats = sharedPairs(hashIndex, (left, right) => addPair(pairs, left, right, state => { state.sourceWeight += GRAPH_SOURCE_HASH_WEIGHT; }), GRAPH_SOURCE_HASH_MAX_COOCCURRENCE);
    sourceSkippedKeys = locatorStats.skipped + hashStats.skipped;
    sourceMaxCooccurrence = Math.max(locatorStats.maxCooccurrence, hashStats.maxCooccurrence);
    sourceSkippedSamples.push(...locatorStats.skippedKeys, ...hashStats.skippedKeys);
  }

  if (wantKeyword && rows.length > 1) {
    const texts = new Map(rows.map(row => [row.id, `${row.title}\n${row.body_md}`]));
    // GRAPH-EDGE-BUG：只让「稀有项」参与共现计数（通用词跳过），否则无关页会被连成完全图
    const relativeDfLimit = Math.max(2, Math.ceil(rows.length * GRAPH_KEYWORD_DF_RATIO));
    const dfLimit = Math.min(TERM_DF_LIMIT, relativeDfLimit);
    const termsOf = new Map(rows.map(row => [row.id, [...entityTerms(`${row.title}\n${row.body_md}`)]]));
    const gramsOf = new Map(rows.map(row => [row.id, [...trigrams(texts.get(row.id)!)]]));
    const termIndex = indexBy(rows, row => termsOf.get(row.id)!);
    const gramIndex = indexBy(rows, row => gramsOf.get(row.id)!);
    // 稀有项数量按页预计算一次：放在成对回调里会对每个共享项重扫两端全量词表（O(pairs × terms)）。
    const rareTotal = (values: Iterable<string>, index: Map<string, string[]>): number => {
      let count = 0;
      for (const value of values) if ((index.get(value)?.length ?? 0) <= dfLimit) count += 1;
      return count;
    };
    const termFloor = new Map(rows.map(row => [row.id, rareTotal(termsOf.get(row.id)!, termIndex)]));
    const gramFloor = new Map(rows.map(row => [row.id, rareTotal(gramsOf.get(row.id)!, gramIndex)]));
    sharedPairs(termIndex, (left, right) => addPair(pairs, left, right, state => {
      state.termHits += 1;
      state.termFloor = Math.max(state.termFloor, Math.min(termFloor.get(left)!, termFloor.get(right)!));
    }), dfLimit);
    sharedPairs(gramIndex, (left, right) => addPair(pairs, left, right, state => {
      state.trigramHits += 1;
      state.gramFloor = Math.max(state.gramFloor, Math.min(gramFloor.get(left)!, gramFloor.get(right)!));
    }), dfLimit);
  }

  const edges: KnowledgeGraphEdge[] = [];
  for (const [key, state] of pairs) {
    const [left, right] = key.split('\u0000') as [string, string];
    if (!byId.has(left) || !byId.has(right)) continue;
    // 该对已有显式双链 → link 边已在下方按引用方向独立输出（保持旧「同一对只一条边、link 优先」契约）
    if (undirectedLinkKeys.has(key)) continue;
    if (state.sourceWeight > 0) {
      edges.push({ source: left, target: right, kind: 'source', weight: state.sourceWeight });
      continue;
    }
    const termRatioOk = state.termFloor > 0 && state.termHits / state.termFloor >= GRAPH_KEYWORD_MIN_TERM_RATIO;
    const gramRatioOk = state.gramFloor > 0 && state.trigramHits / state.gramFloor >= GRAPH_KEYWORD_MIN_TRIGRAM_RATIO;
    const termOk = state.termHits >= GRAPH_KEYWORD_MIN_TERMS && termRatioOk;
    const gramOk = state.trigramHits >= GRAPH_KEYWORD_MIN_TRIGRAMS && gramRatioOk;
    if (wantKeyword && (termOk || gramOk)) {
      edges.push({ source: left, target: right, kind: 'keyword', weight: GRAPH_KEYWORD_WEIGHT });
    }
  }

  // P2-03：显式双链边（对齐旧 knowledge_link 语义：单向边保留引用方向 source=引用页 → target=被引页；
  // A↔B 互链双向合并成一条、weight 累加——GRAPH-EDGE-BUG 既有契约）
  const consumedLinks = new Set<string>();
  for (const [key, weight] of linkPairs) {
    if (consumedLinks.has(key)) continue;
    const [source, target] = key.split('\u0000') as [string, string];
    const reverseKey = `${target}\u0000${source}`;
    const reverseWeight = linkPairs.get(reverseKey);
    if (reverseWeight !== undefined) {
      consumedLinks.add(reverseKey);
      const [left, right] = pairKey(source, target).split('\u0000') as [string, string];
      edges.push({ source: left, target: right, kind: 'link', weight: weight + reverseWeight });
    } else {
      edges.push({ source, target, kind: 'link', weight });
    }
  }
  // P2-03：embed 边独立追加（同一对节点已有 link/source/keyword 边时也保留，S-7「独立边」；互嵌双向合并）
  const consumedEmbeds = new Set<string>();
  for (const [key, weight] of embedPairs) {
    if (consumedEmbeds.has(key)) continue;
    const [source, target] = key.split('\u0000') as [string, string];
    const reverseKey = `${target}\u0000${source}`;
    const reverseWeight = embedPairs.get(reverseKey);
    if (reverseWeight !== undefined) {
      consumedEmbeds.add(reverseKey);
      const [left, right] = pairKey(source, target).split('\u0000') as [string, string];
      edges.push({ source: left, target: right, kind: 'embed', weight: weight + reverseWeight });
    } else {
      edges.push({ source, target, kind: 'embed', weight });
    }
  }

  const degree = new Map<string, number>();
  for (const edge of edges) {
    degree.set(edge.source, (degree.get(edge.source) ?? 0) + 1);
    degree.set(edge.target, (degree.get(edge.target) ?? 0) + 1);
  }
  const universe = rows
    .map(row => ({
      id: row.id,
      title: row.title,
      scope: row.scope,
      category: row.category ?? 'legacy',
      landed: row.landed ?? null,
      workspace_id: row.workspace_id,
      node_type: row.node_type ?? ('page' as const),
      source_kind: row.source_kind,
      path: row.path,
      source_count: new Set(row.sources.map((source: KnowledgeSource) => source.locator)).size,
      degree: degree.get(row.id) ?? 0,
    }))
    .filter(node => options.includeIsolated || node.degree > 0);

  const nodeTotal = universe.length;
  const edgeTotal = edges.length;
  const keptNodes = [...universe]
    .sort((left, right) => (right.degree - left.degree) || left.id.localeCompare(right.id))
    .slice(0, options.limitNodes);
  const keptIds = new Set(keptNodes.map(node => node.id));
  const keptEdges = edges
    .filter(edge => keptIds.has(edge.source) && keptIds.has(edge.target))
    .sort((left, right) => (right.weight - left.weight) || left.source.localeCompare(right.source) || left.target.localeCompare(right.target))
    .slice(0, options.limitEdges);

  const nodesCut = keptNodes.length < nodeTotal;
  const edgesCut = keptEdges.length < edgeTotal;
  const pagesTruncated = options.pagesTruncated === true;
  const pagesLoaded = rows.length;
  return {
    nodes: keptNodes.sort((left, right) => left.id.localeCompare(right.id)),
    edges: keptEdges,
    truncated: pagesTruncated || nodesCut || edgesCut,
    truncated_reason: pagesTruncated ? 'pages' : nodesCut ? 'nodes' : edgesCut ? 'edges' : null,
    pages_truncated: pagesTruncated,
    page_total: options.pageTotal ?? pagesLoaded,
    pages_loaded: pagesLoaded,
    node_total: nodeTotal,
    edge_total: edgeTotal,
    source_skipped_keys: sourceSkippedKeys,
    source_max_cooccurrence: sourceMaxCooccurrence,
  };
}
