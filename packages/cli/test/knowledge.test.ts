// CLI-5：mock 服务不提供 /api/workspaces，关闭 cwd 闸门头以免多出一次 GET 干扰 exact-call 断言
process.env.KB_CLI_SKIP_CWD_WORKSPACE_HEADER = '1';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../src/index.js';
const page = { id: 'p', scope: 'common', revision: 1, title: '缓存', body_md: '正文', sources: [{ source_id: 's' }], evidence: [{ locator: 'issue:1' }] };
function io(stdin = '正文') { const out: string[] = []; const err: string[] = []; return { out, err, write: (s: string) => out.push(s), writeErr: (s: string) => err.push(s), readStdin: async () => stdin }; }
/** MOJI-GUARD：每次请求给新的 Response（避免同一个 Response 被 POST/GET 各读一次时 Body unusable），写回执回显提交的 body_md */
function echoFetch(pageLike: Record<string, unknown>, workspaces?: unknown) {
  let lastBody = pageLike.body_md;
  return vi.fn(async (url: unknown, init?: RequestInit) => {
    if (String(url).includes('/api/workspaces')) return new Response(JSON.stringify(workspaces ?? []));
    if (init?.body !== undefined) {
      const sent = JSON.parse(String(init.body)) as Record<string, unknown>;
      if (typeof sent.body_md === 'string') lastBody = sent.body_md;
    }
    return new Response(JSON.stringify({ ...pageLike, body_md: lastBody }));
  });
}
beforeEach(() => vi.stubEnv('KB_OUTPUT', 'legacy'));
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

/**
 * KBGUIDE：--help 的内容口径必须存在（多数人只看 --help；只有技能文档写口径会写出状态页）。
 */
describe('knowledge CLI：help 内容口径（KBGUIDE）', () => {
  const helpOf = async (...args: string[]): Promise<{ code: number; text: string }> => {
    const stream = io();
    const code = await main(['node', 'kb', 'knowledge', ...args, '--help'], stream);
    return { code, text: stream.out.join('') };
  };

  it('create --help：内容口径（写什么 / 不写什么 / 按领域分页 / slug 语义化 / 禁用 handoff-<uuid> / 用 revise）', async () => {
    const { code, text } = await helpOf('create');
    expect(code).toBe(0);
    expect(text).toContain('内容口径（写什么 / 不写什么）');
    expect(text).toContain('设计点、技术点、注意点');
    expect(text).toContain('不写：完成情况、剩余待办、个人进度');
    expect(text).toContain('按领域分页');
    expect(text).toContain('slug 语义化');
    expect(text).toContain('禁用 handoff-<uuid>');
    expect(text).toContain('用 revise 演进');
  });

  it('revise --help：同主题演进 + CAS 旧值提示 + 指回技能', async () => {
    const { code, text } = await helpOf('revise');
    expect(code).toBe(0);
    expect(text).toContain('同主题内容演进用 revise');
    expect(text).toContain('--expected-revision 是 CAS');
    expect(text).toContain('知识页已更新，请重新读取');
  });

  it('list --help：--status all --include-expired 找同主题页 + 指回技能', async () => {
    const { code, text } = await helpOf('list');
    expect(code).toBe(0);
    expect(text).toContain('--status all --include-expired');
    expect(text).toContain('找同主题的既有页');
  });

  it('三处 help 末尾统一指回 skills/using-agentboard 的内容口径', async () => {
    const pointer = '详见 skills/using-agentboard 的「知识页写什么（内容口径）」';
    for (const command of ['create', 'revise', 'list']) {
      const { text } = await helpOf(command);
      expect(text, `${command} --help 缺少指回`).toContain(pointer);
    }
  });
});
describe('knowledge CLI', () => {
  it('knowledgeCliJsonIncludesEvidence', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify([page]))); vi.stubGlobal('fetch', fetch); const stream = io();
    expect(await main(['node', 'kb', '--json', 'knowledge', 'search', '缓存', '--scope', 'common'], stream)).toBe(0);
    expect(JSON.parse(stream.out.join('')).items[0]).toMatchObject({ scope: 'common', revision: 1, sources: page.sources, evidence: page.evidence });
  });
  it('create reads UTF8 stdin with explicit scope', async () => {
    const fetch = echoFetch(page); vi.stubGlobal('fetch', fetch); const stream = io('中文\n多行');
    const code = await main(['node', 'kb', 'knowledge', 'create', '--scope', 'common', '--slug', 'cache', '--title', '缓存', '--stdin', '--sources', JSON.stringify([{ source_id: 'file:README.md', source_type: 'file', locator: 'README.md', captured_at: 1763000000000, content_hash: 'a'.repeat(64) }]), '--evidence', JSON.stringify([{ source_id: 'file:README.md', locator: 'issue:1' }])], stream);
    expect(code).toBe(0);
    expect(JSON.parse(fetch.mock.calls[0]![1].body)).toMatchObject({ scope: 'common', body_md: '中文\n多行' });
    expect(stream.out.join('')).toContain('缓存');
  });
  it('network errors return failure and show requires scope', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline'))); const stream = io();
    expect(await main(['node', 'kb', 'knowledge', 'show', 'p', '--scope', 'common'], stream)).toBe(1);
    expect(stream.err.join('')).toContain('offline');
  });
  it('knowledge revision conflict is not reported as a claimed task', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { code: 'KNOWLEDGE_REVISION_CONFLICT', message: '当前 revision=2' } }), { status: 409 })));
    const stream = io();
    expect(await main(['node', 'kb', 'knowledge', 'action', 'p', 'archive', '--scope', 'common', '--expected-revision', '1'], stream)).toBe(2);
    expect(stream.err.join('')).toContain('当前 revision=2');
    expect(stream.err.join('')).not.toContain('已被占用');
  });
  it('claim JSON includes server knowledge and --no-knowledge explicitly disables it', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: 'task', status: '进行中', knowledge: { enabled: true, query: '缓存', items: [page] } })));
    vi.stubGlobal('fetch', fetch); const stream = io();
    expect(await main(['node', 'kb', '--json', 'claim', 'task', '--no-knowledge'], stream)).toBe(0);
    expect(JSON.parse(fetch.mock.calls[0]![1].body)).toMatchObject({ knowledge_enabled: false });
  });
  it('sources 缺字段：字段级中文提示指明字段名与期望格式', async () => {
    vi.stubGlobal('fetch', vi.fn()); const stream = io();
    const code = await main(['node', 'kb', 'knowledge', 'create', '--scope', 'common', '--slug', 's', '--title', 't', '--stdin', '--sources', JSON.stringify([{ source_id: 'x' }]), '--evidence', JSON.stringify([{ source_id: 'x', locator: 'issue:1' }])], stream);
    expect(code).toBe(1);
    const err = stream.err.join('');
    expect(err).toContain('--sources[0].source_type');
    // 断言不是 zod 英文串（报错必须是中文 + 字段名）
    expect(err).toContain('file | url | agent');
  });

  it('sources 的 content_hash 非法：提示期望 64 位十六进制', async () => {
    vi.stubGlobal('fetch', vi.fn()); const stream = io();
    const code = await main(['node', 'kb', 'knowledge', 'create', '--scope', 'common', '--slug', 's', '--title', 't', '--stdin', '--sources', JSON.stringify([{ source_id: 'a', source_type: 'file', locator: 'l', captured_at: 1, content_hash: 'abc' }]), '--evidence', JSON.stringify([{ source_id: 'a', locator: 'issue:1' }])], stream);
    expect(code).toBe(1);
    expect(stream.err.join('')).toContain('--sources[0].content_hash');
    expect(stream.err.join('')).toContain('64 位十六进制');
  });

  it('KB-FIX-CLI-6：file 来源只写三字段，CLI 自动补 sha256 与 captured_at', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kb-cli6-'));
    const file = join(dir, 'src.md');
    writeFileSync(file, '来源正文', 'utf8');
    const fetch = echoFetch(page); vi.stubGlobal('fetch', fetch); const stream = io();
    const code = await main(['node', 'kb', 'knowledge', 'create', '--scope', 'common', '--slug', 's', '--title', 't', '--stdin', '--sources', JSON.stringify([{ source_id: 'file:src.md', source_type: 'file', locator: file }]), '--evidence', JSON.stringify([{ source_id: 'file:src.md', locator: 'src.md:1-1' }])], stream);
    expect(code).toBe(0);
    const body = JSON.parse(fetch.mock.calls[0]![1].body);
    const src = body.sources[0];
    expect(src.content_hash).toBe(createHash('sha256').update('来源正文').digest('hex'));
    expect(typeof src.captured_at).toBe('number');
    expect(src.captured_at).toBeGreaterThan(0);
    rmSync(dir, { recursive: true, force: true });
  });

  it('KB-FIX-CLI-6：显式 captured_at / content_hash 不被自动值覆盖', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kb-cli6-'));
    const file = join(dir, 'src.md');
    writeFileSync(file, '来源正文', 'utf8');
    const fetch = echoFetch(page); vi.stubGlobal('fetch', fetch); const stream = io();
    const code = await main(['node', 'kb', 'knowledge', 'create', '--scope', 'common', '--slug', 's', '--title', 't', '--stdin', '--sources', JSON.stringify([{ source_id: 'file:src.md', source_type: 'file', locator: file, captured_at: 123, content_hash: 'f'.repeat(64) }]), '--evidence', JSON.stringify([{ source_id: 'file:src.md', locator: 'src.md:1-1' }])], stream);
    expect(code).toBe(0);
    expect(JSON.parse(fetch.mock.calls[0]![1].body).sources[0]).toMatchObject({ captured_at: 123, content_hash: 'f'.repeat(64) });
    rmSync(dir, { recursive: true, force: true });
  });

  it('KB-FIX-CLI-6：locator 文件不存在且缺 hash → 退出 1 且提示可自动计算', async () => {
    vi.stubGlobal('fetch', vi.fn()); const stream = io();
    const code = await main(['node', 'kb', 'knowledge', 'create', '--scope', 'common', '--slug', 's', '--title', 't', '--stdin', '--sources', JSON.stringify([{ source_id: 'a', source_type: 'file', locator: 'no-such-file-9f3a.md' }]), '--evidence', JSON.stringify([{ source_id: 'a', locator: 'issue:1' }])], stream);
    expect(code).toBe(1);
    expect(stream.err.join('')).toContain('或去掉 content_hash 让 CLI 按 locator 自动计算');
  });

  it('sources 不是合法 JSON：给出中文提示并推荐 --sources-file', async () => {
    vi.stubGlobal('fetch', vi.fn()); const stream = io();
    const code = await main(['node', 'kb', 'knowledge', 'create', '--scope', 'common', '--slug', 's', '--title', 't', '--stdin', '--sources', '[{"source_id":', '--evidence', '[]'], stream);
    expect(code).toBe(1);
    expect(stream.err.join('')).toContain('--sources 不是合法 JSON');
    expect(stream.err.join('')).toContain('--sources-file');
  });

  it('create 缺 --stdin/--sources/--evidence：逐项列出必填', async () => {
    vi.stubGlobal('fetch', vi.fn()); const stream = io();
    const code = await main(['node', 'kb', 'knowledge', 'create', '--scope', 'common', '--slug', 's', '--title', 't'], stream);
    expect(code).toBe(1);
    const err = stream.err.join('');
    expect(err).toContain('create 缺少必填项');
    expect(err).toContain('--stdin');
    expect(err).toContain('--sources');
    expect(err).toContain('--evidence');
    expect(err).toContain('kb knowledge create --help');
  });

  it('--sources-file / --evidence-file 读文件成功（避开引号转义）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kb-knowledge-'));
    const sources = join(dir, 'sources.json');
    const evidence = join(dir, 'evidence.json');
    writeFileSync(sources, JSON.stringify([{ source_id: 'file:README.md', source_type: 'file', locator: 'README.md', captured_at: 1, content_hash: 'b'.repeat(64) }]), 'utf8');
    writeFileSync(evidence, JSON.stringify([{ source_id: 'file:README.md', locator: 'file:1-20' }]), 'utf8');
    const fetch = echoFetch(page); vi.stubGlobal('fetch', fetch); const stream = io('正文');
    const code = await main(['node', 'kb', 'knowledge', 'create', '--scope', 'common', '--slug', 's', '--title', 't', '--stdin', '--sources-file', sources, '--evidence-file', evidence], stream);
    expect(code).toBe(0);
    const body = JSON.parse(fetch.mock.calls[0]![1].body);
    expect(body.sources[0].source_type).toBe('file');
    expect(body.evidence[0].locator).toBe('file:1-20');
    rmSync(dir, { recursive: true, force: true });
  });

  it('--sources 与 --sources-file 同时给：明确报错不静默取一个', async () => {
    vi.stubGlobal('fetch', vi.fn()); const stream = io();
    const code = await main(['node', 'kb', 'knowledge', 'create', '--scope', 'common', '--slug', 's', '--title', 't', '--stdin', '--sources', '[]', '--sources-file', 'x.json', '--evidence', '[]'], stream);
    expect(code).toBe(1);
    expect(stream.err.join('')).toContain('只能给一个');
  });

  it('action 非法值：列出合法动作而不是只报错', async () => {
    vi.stubGlobal('fetch', vi.fn()); const stream = io();
    const code = await main(['node', 'kb', 'knowledge', 'action', 'p', 'archive2', '--scope', 'common', '--expected-revision', '1'], stream);
    expect(code).toBe(1);
    expect(stream.err.join('')).toContain('archive | restore | delete');
  });

  it('list 非 --json：每页一行，有 next_offset 时提示下一页', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ items: [{ id: 'p1', scope: 'common', revision: 2, title: '缓存' }], next_offset: 20 })));
    vi.stubGlobal('fetch', fetch); const stream = io();
    expect(await main(['node', 'kb', 'knowledge', 'list', '--scope', 'common'], stream)).toBe(0);
    expect(stream.out.join('')).toBe('p1 [common] rev:2 缓存\n下一页：--offset 20\n');
  });

  // 向后兼容护栏：新增查询参数只在用户显式要求时才发。
  // 旧服务端的 query schema 是 strict，无条件带新键会让整个命令被 Unrecognized key 拒绝（连普通 list 都挂）。
  it('list 不带 --invalid 时不得发送 invalid_only（旧服务兼容）', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ items: [], next_offset: null })));
    vi.stubGlobal('fetch', fetch);
    expect(await main(['node', 'kb', 'knowledge', 'list', '--scope', 'common'], io())).toBe(0);
    const url = fetch.mock.calls.map(call => String(call[0])).find(candidate => candidate.includes('/api/knowledge/pages'));
    expect(url).toBeDefined();
    expect(url).not.toContain('invalid_only');
  });

  it('list --invalid 时才发送 invalid_only=true', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ items: [], next_offset: null, invalid_count: 1, invalid: [{ slug: 'bad', file_name: 'bad.md', issues: ['content_hash: 不符'] }] })));
    vi.stubGlobal('fetch', fetch); const stream = io();
    expect(await main(['node', 'kb', 'knowledge', 'list', '--scope', 'common', '--invalid'], stream)).toBe(0);
    const url = fetch.mock.calls.map(call => String(call[0])).find(candidate => candidate.includes('/api/knowledge/pages'));
    expect(url).toContain('invalid_only=true');
    expect(stream.out.join('')).toContain('bad.md');
  });

  it('list 发现坏页时追加提示行（退出码仍 0）', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ items: [{ id: 'p1', scope: 'common', revision: 1, title: '缓存' }], next_offset: null, invalid_count: 2, invalid: [] })));
    vi.stubGlobal('fetch', fetch); const stream = io();
    expect(await main(['node', 'kb', 'knowledge', 'list', '--scope', 'common'], stream)).toBe(0);
    expect(stream.out.join('')).toContain('另有 2 个知识页损坏');
  });

  // P2：reconcile 只读报告（此前只有文档、没有命令）
  it('reconcile 无冲突 → 「N 页检查完成，0 处冲突」+（无冲突），exit 0', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ scope: 'common', workspace_id: null, checked: 3, valid: 3, issues: [], stale_tmp: [], stale_locks: [], docs_dirs: ['/d'], duration_ms: 5 })));
    vi.stubGlobal('fetch', fetch); const stream = io();
    expect(await main(['node', 'kb', 'knowledge', 'reconcile', '--scope', 'common'], stream)).toBe(0);
    const text = stream.out.join('');
    expect(text).toContain('3 页检查完成，0 处冲突');
    expect(text).toContain('（无冲突）');
  });

  it('reconcile 有冲突 → 逐条列 kind / slug / 文件 / 详情 / 建议', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      scope: 'common', workspace_id: null, checked: 2, valid: 1,
      issues: [{ fileName: 'bad-hash.md', kind: 'content_hash', detail: 'content_hash 与文档不符（外部编辑）', suggestion: '走 API/CLI 重新写入修订', docs_dir: '/d' }],
      stale_tmp: [], stale_locks: [], docs_dirs: ['/d'], duration_ms: 7,
    })));
    vi.stubGlobal('fetch', fetch); const stream = io();
    expect(await main(['node', 'kb', 'knowledge', 'reconcile', '--scope', 'common'], stream)).toBe(0);
    const text = stream.out.join('');
    expect(text).toContain('2 页检查完成，1 处冲突');
    expect(text).toContain('slug: bad-hash');
    expect(text).toContain('文件: bad-hash.md');
    expect(text).toContain('content_hash 与文档不符');
    expect(text).toContain('建议: 走 API/CLI 重新写入修订');
  });

  it('reconcile --json → 输出原始响应对象', async () => {
    const payload = { scope: 'common', workspace_id: null, checked: 1, valid: 1, issues: [], stale_tmp: [], stale_locks: [], docs_dirs: ['/d'], duration_ms: 3 };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(payload))));
    const stream = io();
    expect(await main(['node', 'kb', '--json', 'knowledge', 'reconcile', '--scope', 'common'], stream)).toBe(0);
    expect(JSON.parse(stream.out.join(''))).toEqual(payload);
  });

  it('stdin 带 UTF-8 BOM（PowerShell 5.1 管道）时剥离，正文首字符不被污染', async () => {
    const { Readable } = await import('node:stream');
    const { readAllStdin } = await import('../src/io.js');
    expect(await readAllStdin(Readable.from([Buffer.from('\uFEFF# 标题', 'utf8')]))).toBe('# 标题');
    expect(await readAllStdin(Readable.from(['# 标题']))).toBe('# 标题');
  });
});

describe('knowledge CLI：B 缺省 cwd 解析', () => {
  it('workspace 范围缺省按 cwd 解析当前工作区', async () => {
    const ws = { id: 'w1', name: '项目', path: process.cwd(), created_at: 1 };
    // 按 URL 回包（不依赖调用次数）：/api/workspaces → [ws]，其余（知识页列表）→ []
    const fetch = vi.fn(async (url: string) => new Response(JSON.stringify(String(url).includes('/api/workspaces') ? [ws] : [])));
    vi.stubGlobal('fetch', fetch);
    const stream = io();
    expect(await main(['node', 'kb', 'knowledge', 'list', '--scope', 'workspace'], stream)).toBe(0);
    const urls = fetch.mock.calls.map(call => String(call[0]));
    expect(urls[0]).toContain('/api/workspaces');
    const pagesUrl = urls.find(url => url.includes('/api/knowledge/pages'));
    expect(pagesUrl).toBeDefined();
    expect(pagesUrl).toContain('workspace_id=w1');
  });

  it('cwd 解析不到工作区时报可读错误（不静默空列表）', async () => {
    const ws = { id: 'w1', name: '项目', path: 'Z:/not-here', created_at: 1 };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify([ws]))));
    const stream = io();
    expect(await main(['node', 'kb', 'knowledge', 'list', '--scope', 'workspace'], stream)).toBe(1);
    expect(stream.err.join('')).toContain('--workspace');
  });

  // 3de60a24：knowledge list 缺省 --scope 时按 cwd 解析当前工作区（对齐 show/resolve）
  it('list 省略 --scope 时缺省 workspace 并按 cwd 解析', async () => {
    const ws = { id: 'w1', name: '项目', path: process.cwd(), created_at: 1 };
    const fetch = vi.fn(async (url: string) => new Response(JSON.stringify(String(url).includes('/api/workspaces') ? [ws] : { items: [], next_offset: null })));
    vi.stubGlobal('fetch', fetch);
    const stream = io();
    expect(await main(['node', 'kb', 'knowledge', 'list'], stream)).toBe(0);
    const pagesUrl = fetch.mock.calls.map(call => String(call[0])).find(url => url.includes('/api/knowledge/pages'));
    expect(pagesUrl).toBeDefined();
    expect(pagesUrl).toContain('scope=workspace');
    expect(pagesUrl).toContain('workspace_id=w1');
  });

  it('list --scope common 省略 workspace_id（公共知识不绑定工作区）', async () => {
    const ws = { id: 'w1', name: '项目', path: process.cwd(), created_at: 1 };
    const fetch = vi.fn(async (url: string) => new Response(JSON.stringify(String(url).includes('/api/workspaces') ? [ws] : { items: [], next_offset: null })));
    vi.stubGlobal('fetch', fetch);
    const stream = io();
    expect(await main(['node', 'kb', 'knowledge', 'list', '--scope', 'common'], stream)).toBe(0);
    const pagesUrl = fetch.mock.calls.map(call => String(call[0])).find(url => url.includes('/api/knowledge/pages'));
    expect(pagesUrl).toBeDefined();
    expect(pagesUrl).toContain('scope=common');
    expect(pagesUrl).not.toContain('workspace_id=');
  });

  it('list --scope 传非法值时报错并提示可省略', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify([]))));
    const stream = io();
    expect(await main(['node', 'kb', 'knowledge', 'list', '--scope', 'both'], stream)).toBe(1);
    expect(stream.err.join('')).toContain('workspace 或 common');
    expect(stream.err.join('')).toContain('可省略');
  });
});

describe('knowledge CLI：C category/landed', () => {
  const page = { id: 'p1', scope: 'workspace', revision: 1, title: 't', body_md: 'b', category: 'design', landed: 'proposed' };
  const ws = { id: 'w1', name: '项目', path: 'D:/project', created_at: 1 };

  it('create 传 --category/--landed 时进请求体', async () => {
    const fetch = echoFetch(page, [ws]);
    vi.stubGlobal('fetch', fetch);
    const stream = io('正文');
    const code = await main(['node', 'kb', 'knowledge', 'create', '--scope', 'workspace', '--workspace', 'w1', '--slug', 's', '--title', 't', '--stdin', '--sources', JSON.stringify([{ source_id: 'a', source_type: 'file', locator: 'x', captured_at: 1, content_hash: 'a'.repeat(64) }]), '--evidence', JSON.stringify([{ source_id: 'a', locator: 'x' }]), '--category', 'design', '--landed', 'partial'], stream);
    expect(code).toBe(0);
    const writeCall = fetch.mock.calls.find(([, init]) => init?.body !== undefined)!;
    const body = JSON.parse(String(writeCall[1]?.body)) as Record<string, unknown>;
    expect(body.category).toBe('design');
    expect(body.landed).toBe('partial');
  });

  it('KB-LANDED：open 分类也接受 --landed（不再被客户端拦截）', async () => {
    const openPage = { ...page, category: 'open', landed: 'partial' };
    const fetch = echoFetch(openPage, [ws]);
    vi.stubGlobal('fetch', fetch);
    const stream = io('正文');
    const code = await main(['node', 'kb', 'knowledge', 'create', '--scope', 'workspace', '--workspace', 'w1', '--slug', 's', '--title', 't', '--stdin', '--sources', JSON.stringify([{ source_id: 'a', source_type: 'file', locator: 'x', captured_at: 1, content_hash: 'a'.repeat(64) }]), '--evidence', JSON.stringify([{ source_id: 'a', locator: 'x' }]), '--category', 'open', '--landed', 'partial'], stream);
    expect(code).toBe(0);
    const writeCall = fetch.mock.calls.find(([, init]) => init?.body !== undefined)!;
    const body = JSON.parse(String(writeCall[1]?.body)) as Record<string, unknown>;
    expect(body.category).toBe('open');
    expect(body.landed).toBe('partial');
  });

  it('非法 --category 在客户端失败并列出可用值（不发请求）', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const stream = io('正文');
    const code = await main(['node', 'kb', 'knowledge', 'create', '--scope', 'workspace', '--workspace', 'w1', '--slug', 's', '--title', 't', '--stdin', '--sources', JSON.stringify([{ source_id: 'a', source_type: 'file', locator: 'x', captured_at: 1, content_hash: 'a'.repeat(64) }]), '--evidence', JSON.stringify([{ source_id: 'a', locator: 'x' }]), '--category', 'nope'], stream);
    expect(code).toBe(1);
    expect(stream.err.join('')).toContain('design | solved | pinned | open');
  });

  it('非法 --landed 同样客户端失败并列出可用值', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const stream = io('正文');
    const code = await main(['node', 'kb', 'knowledge', 'create', '--scope', 'workspace', '--workspace', 'w1', '--slug', 's', '--title', 't', '--stdin', '--sources', JSON.stringify([{ source_id: 'a', source_type: 'file', locator: 'x', captured_at: 1, content_hash: 'a'.repeat(64) }]), '--evidence', JSON.stringify([{ source_id: 'a', locator: 'x' }]), '--landed', 'maybe'], stream);
    expect(code).toBe(1);
    expect(stream.err.join('')).toContain('landed | partial | proposed');
  });

  it('show 带出 category 与 landed', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(page))));
    const stream = io();
    expect(await main(['node', 'kb', 'knowledge', 'show', 'p1', '--scope', 'common'], stream)).toBe(0);
    const out = stream.out.join('');
    expect(out).toContain('category: design');
    expect(out).toContain('landed: proposed');
  });
});

/**
 * KB-PAGE-2：`kb knowledge resolve <ref>` / `kb knowledge link <page-id>`。
 * 退出码沿用既有约定（dep 那套）：404 → 1；409（歧义）/403 → 2；成功 0。
 */
describe('knowledge CLI：resolve / link（KB-PAGE-2）', () => {
  const resolved = {
    state: 'resolved', id: 'p-1', title: '缓存策略', slug: 'cache-policy', scope: 'common', workspace_id: null,
    status: 'active', revision: 3, redirect_to: null,
    // BORROW-3.1（D10）：link 为引用串；旧对象字段移入 link_info（D9 知识卡前缀）
    link: 'knowledge:p-1',
    link_info: { id: 'p-1', scope: 'common', workspace_id: null, slug: 'cache-policy', ref: 'knowledge:p-1', markdown: '[知识卡：缓存策略](knowledge:p-1)', text: '知识卡《缓存策略》 knowledge:p-1 · rev:3' },
  };

  it('resolve 成功：打印 id/scope/revision/title + link', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(resolved))));
    const stream = io();
    expect(await main(['node', 'kb', 'knowledge', 'resolve', 'p-1', '--scope', 'common'], stream)).toBe(0);
    const out = stream.out.join('');
    expect(out).toContain('p-1 [common] rev:3 缓存策略');
    expect(out).toContain('link: knowledge:p-1');
  });

  it('resolve --json：原样输出服务端对象（link 为引用串 + link_info 对象）', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(resolved))));
    const stream = io();
    expect(await main(['node', 'kb', '--json', 'knowledge', 'resolve', 'p-1', '--scope', 'common'], stream)).toBe(0);
    const parsed = JSON.parse(stream.out.join(''));
    expect(parsed.link).toBe('knowledge:p-1');
    expect(parsed.link_info).toMatchObject({ ref: 'knowledge:p-1', markdown: '[知识卡：缓存策略](knowledge:p-1)' });
  });

  it('link：wikilink（默认）/ token / markdown / plain 四形态', async () => {
    // P2-04（M5）：默认产出 [[wikilink]]
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(resolved))));
    const def = io();
    expect(await main(['node', 'kb', 'knowledge', 'link', 'p-1', '--scope', 'common'], def)).toBe(0);
    expect(def.out.join('').trim()).toBe('[[cache-policy]]');
    for (const [format, expected] of [['wikilink', '[[cache-policy]]'], ['token', 'knowledge:p-1'], ['markdown', '[知识卡：缓存策略](knowledge:p-1)'], ['plain', '知识卡《缓存策略》 knowledge:p-1 · rev:3']] as const) {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(resolved))));
      const stream = io();
      expect(await main(['node', 'kb', 'knowledge', 'link', 'p-1', '--scope', 'common', '--format', format], stream)).toBe(0);
      expect(stream.out.join('').trim()).toBe(expected);
    }
  });

  it('resolve 404 → exit 1；409 歧义 → exit 2（沿用既有约定）', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { code: 'KNOWLEDGE_NOT_FOUND', message: '知识页不存在' } }), { status: 404 })));
    const notFound = io();
    expect(await main(['node', 'kb', 'knowledge', 'resolve', 'nope', '--scope', 'common'], notFound)).toBe(1);
    expect(notFound.err.join('')).toContain('知识页不存在');

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { code: 'KNOWLEDGE_REF_AMBIGUOUS', message: 'slug「dup」命中 2 页' } }), { status: 409 })));
    const ambiguous = io();
    expect(await main(['node', 'kb', 'knowledge', 'resolve', 'dup', '--scope', 'common'], ambiguous)).toBe(2);
    expect(ambiguous.err.join('')).toContain('命中 2 页');
  });
});

/**
 * P2-04（M10）：`kb knowledge rename`——POST /pages/:id/rename；文本输出改名结果与重写清单；
 * 退出码沿用 resolve 约定（409 冲突 → 2）。
 */
describe('knowledge CLI：rename（P2-04 M10）', () => {
  const renamed = {
    id: 'p-1', slug: 'cache-policy-v2', old_slug: 'cache-policy', scope: 'common', revision: 4, title: '缓存策略',
    link: 'knowledge:p-1',
    rewritten: [
      { dir: '/tmp/common-docs', file_name: 'reader.md', page_id: 'p-2', slug: 'reader' },
      { dir: '/tmp/ws-docs', file_name: 'overview.md', page_id: 'p-3', slug: 'overview' },
    ],
  };

  it('成功：打印新旧 slug、id 不变、重写文件清单', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(renamed)));
    vi.stubGlobal('fetch', fetch);
    const stream = io();
    expect(await main(['node', 'kb', 'knowledge', 'rename', 'p-1', 'cache-policy-v2', '--scope', 'common', '--expected-revision', '3'], stream)).toBe(0);
    const [, init] = (fetch.mock.calls as Array<[string, { body: string }]>)[0]!;
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body).toMatchObject({ scope: 'common', expected_revision: 3, new_slug: 'cache-policy-v2' });
    const out = stream.out.join('');
    expect(out).toContain('cache-policy-v2（原 slug：cache-policy；id 不变）');
    expect(out).toContain('已重写 2 个文件');
    expect(out).toContain('reader.md');
    expect(out).toContain('reconcile');
  });

  it('--json：整包报告直出', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(renamed))));
    const stream = io();
    expect(await main(['node', 'kb', '--json', 'knowledge', 'rename', 'p-1', 'cache-policy-v2', '--scope', 'common', '--expected-revision', '3'], stream)).toBe(0);
    const parsed = JSON.parse(stream.out.join('')) as { rewritten: unknown[]; old_slug: string };
    expect(parsed.old_slug).toBe('cache-policy');
    expect(parsed.rewritten).toHaveLength(2);
  });

  it('409 revision 冲突 → exit 2', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { code: 'KNOWLEDGE_REVISION_CONFLICT', message: '知识页已更新，请重新读取' } }), { status: 409 })));
    const stream = io();
    expect(await main(['node', 'kb', 'knowledge', 'rename', 'p-1', 'cache-policy-v2', '--scope', 'common', '--expected-revision', '3'], stream)).toBe(2);
    expect(stream.err.join('')).toContain('已更新');
  });
});

/**
 * KB-PAGE-2b：show 省略 --scope（内部 resolve）/ find-source / create-revise 文本 link。
 */
describe('knowledge CLI：show 省略 scope / find-source / create-revise link（KB-PAGE-2b）', () => {
  const ws = { id: 'w1', name: '项目', path: process.cwd(), created_at: 1 };
  const resolved = {
    state: 'resolved', id: 'p-ws', title: '工作区页', scope: 'workspace', workspace_id: 'w1', status: 'active', revision: 2,
    link: { id: 'p-ws', scope: 'workspace', workspace_id: 'w1', slug: 'ws-page', ref: 'knowledge:p-ws', markdown: '[工作区页](knowledge:p-ws)' },
  };
  const pageWs = { id: 'p-ws', scope: 'workspace', workspace_id: 'w1', revision: 2, title: '工作区页', body_md: '正文', link: { ref: 'knowledge:p-ws' } };

  it('show 省略 --scope：先 resolve（both + 当前工作区）再按解析结果取页', async () => {
    const fetch = vi.fn(async (url: string) => {
      if (String(url).includes('/api/workspaces')) return new Response(JSON.stringify([ws]));
      if (String(url).includes('/api/knowledge/resolve')) return new Response(JSON.stringify(resolved));
      return new Response(JSON.stringify(pageWs));
    });
    vi.stubGlobal('fetch', fetch); const stream = io();
    expect(await main(['node', 'kb', 'knowledge', 'show', 'p-ws'], stream)).toBe(0);
    const urls = fetch.mock.calls.map(call => String(call[0]));
    const resolveUrl = urls.find(url => url.includes('/api/knowledge/resolve'));
    expect(resolveUrl).toBeDefined();
    expect(resolveUrl).toContain('workspace_id=w1');
    expect(resolveUrl).toContain('scope=both');
    expect(urls.at(-1)).toContain('/api/knowledge/pages/p-ws');
    expect(urls.at(-1)).toContain('workspace_id=w1');
    expect(stream.out.join('')).toContain('link: knowledge:p-ws');
  });

  it('show 显式 --scope：行为与旧版一致，不发 resolve 请求', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify(pageWs)));
    vi.stubGlobal('fetch', fetch); const stream = io();
    expect(await main(['node', 'kb', 'knowledge', 'show', 'p-ws', '--scope', 'common'], stream)).toBe(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String((fetch.mock.calls[0] as [string] | undefined)![0])).toBe('http://127.0.0.1:8787/api/knowledge/pages/p-ws?scope=common');
  });

  it('show 省略 --scope 且 resolve 409：exit 2（不猜第一条）', async () => {
    const fetch = vi.fn(async (url: string) => String(url).includes('/api/workspaces')
      ? new Response(JSON.stringify([ws]))
      : new Response(JSON.stringify({ error: { code: 'KNOWLEDGE_REF_AMBIGUOUS', message: '命中 2 页' } }), { status: 409 }));
    vi.stubGlobal('fetch', fetch); const stream = io();
    expect(await main(['node', 'kb', 'knowledge', 'show', 'dup'], stream)).toBe(2);
    expect(stream.err.join('')).toContain('命中 2 页');
  });

  it('create 文本输出在标题后补 link 行', async () => {
    const created = { ...pageWs, link: { ref: 'knowledge:p-ws' } };
    vi.stubGlobal('fetch', echoFetch(created)); const stream = io('正文');
    const code = await main(['node', 'kb', 'knowledge', 'create', '--scope', 'common', '--slug', 's', '--title', '标题', '--stdin', '--sources', JSON.stringify([{ source_id: 'file:README.md', source_type: 'file', locator: 'README.md', captured_at: 1, content_hash: 'a'.repeat(64) }]), '--evidence', JSON.stringify([{ source_id: 'file:README.md', locator: 'file:1-20' }])], stream);
    expect(code).toBe(0);
    expect(stream.out.join('')).toContain('link: knowledge:p-ws');
  });

  it('find-source：每页一行 id/scope/revision/slug + link，path 走查询参数', async () => {
    const res = { path: 'Docs/api.md', items: [{ id: 'p-1', slug: 'api-doc', title: 'API 文档', scope: 'common', revision: 3, status: 'active', link: { ref: 'knowledge:p-1' } }] };
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(res))); vi.stubGlobal('fetch', fetch); const stream = io();
    expect(await main(['node', 'kb', 'knowledge', 'find-source', 'Docs/api.md', '--scope', 'common'], stream)).toBe(0);
    expect(String(fetch.mock.calls[0]![0])).toContain('/api/knowledge/find-source?');
    expect(stream.out.join('')).toContain('p-1 [common] rev:3 api-doc');
    expect(stream.out.join('')).toContain('link: knowledge:p-1');
  });

  // KB-CLI-3a（CLI-06/L-04）：--history 文本模式逐条 rev 行，不再倒整包 JSON
  it('show --history：详情后逐条 rev 行（每页 1 行），--json 仍整包', async () => {
    const detail = { id: 'p-h', scope: 'common', revision: 3, title: '历史页', body_md: '正文', category: 'design', landed: 'landed', domain: 'board', link: 'knowledge:p-h' };
    const revisions = { items: [
      { revision: 3, title_snapshot: '历史页', change_kind: 'edit', actor: 'agent:t', created_at: Date.UTC(2026, 10, 6, 1, 2, 3) },
      { revision: 2, title_snapshot: '历史页（旧）', change_kind: 'create', actor: 'agent:t', created_at: Date.UTC(2026, 10, 5, 0, 0, 0) },
    ] };
    const fetch = vi.fn(async (url: string) => String(url).includes('/revisions')
      ? new Response(JSON.stringify(revisions))
      : new Response(JSON.stringify(detail)));
    vi.stubGlobal('fetch', fetch); const stream = io();
    expect(await main(['node', 'kb', 'knowledge', 'show', 'p-h', '--scope', 'common', '--history'], stream)).toBe(0);
    const out = stream.out.join('');
    expect(out).toContain('p-h [common] rev:3 历史页');
    expect(out).toContain('rev:3  edit  agent:t  2026-11-06T01:02:03.000Z  历史页');
    expect(out).toContain('rev:2  create  agent:t  2026-11-05T00:00:00.000Z  历史页（旧）');
    expect(out).not.toContain('"history"');

    const json = io();
    expect(await main(['node', 'kb', '--json', 'knowledge', 'show', 'p-h', '--scope', 'common', '--history'], json)).toBe(0);
    const parsed = JSON.parse(json.out.join('')) as { page: { id: string }; history: { items: unknown[] } };
    expect(parsed.page.id).toBe('p-h');
    expect(parsed.history.items).toHaveLength(2);
  });

  // KB-CLI-3a（CLI-10）：snippet 截 120 字，多命中一屏可读
  it('search snippet 超 120 字截断为单行省略；5 条命中各占 2 行内', async () => {
    const longSnippet = '长'.repeat(200);
    const rows = Array.from({ length: 5 }, (_, i) => ({ page_id: `s-${i}`, scope: 'common', workspace_id: null, revision: 1, title: `命中 ${i}`, snippet: longSnippet, score: 1, link: `knowledge:s-${i}` }));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(rows)))); const stream = io();
    expect(await main(['node', 'kb', 'knowledge', 'search', '长', '--scope', 'common'], stream)).toBe(0);
    const out = stream.out.join('');
    expect(out).toContain(`${'长'.repeat(120)}…`);
    expect(out).not.toContain('长'.repeat(121));
    // 每条命中 = 标题行 + snippet 行（snippet 截断后单行）
    const lines = out.split('\n').filter(Boolean);
    expect(lines).toHaveLength(10);
  });
});

/**
 * P2-04b：show / action 省略 --scope 走自动 resolve 时，必须用 resolve 响应里的 id
 * 调后续端点（GET /pages/:id 与 actions 只认完整 uuid），不能再透传 slug / ≥8 位前缀原输入。
 */
describe('knowledge CLI：show/action 自动 resolve 用解析 id（P2-04b）', () => {
  const ws = { id: 'w1', name: '项目', path: process.cwd(), created_at: 1 };
  const resolved = {
    state: 'resolved', id: 'p-real', title: '缓存策略', slug: 'cache-policy', scope: 'common', workspace_id: null,
    status: 'active', revision: 2, redirect_to: null, link: 'knowledge:p-real',
    link_info: { ref: 'knowledge:p-real', markdown: '[缓存策略](knowledge:p-real)', text: '知识卡《缓存策略》 knowledge:p-real · rev:2' },
  };
  const pageReal = { id: 'p-real', scope: 'common', revision: 2, title: '缓存策略', body_md: '正文', link: 'knowledge:p-real' };
  /** 统一 mock：workspaces（cwd 解析）/ resolve / 其余端点（页详情、revisions、actions） */
  const mockFetch = (overrides: { revisions?: unknown } = {}) => vi.fn(async (url: string) => {
    const u = String(url);
    if (u.includes('/api/workspaces')) return new Response(JSON.stringify([ws]));
    if (u.includes('/api/knowledge/resolve')) return new Response(JSON.stringify(resolved));
    if (u.includes('/revisions') && overrides.revisions !== undefined) return new Response(JSON.stringify(overrides.revisions));
    return new Response(JSON.stringify(pageReal));
  });

  it('show <slug> 省略 --scope：resolve 后用解析出的 id 取页，不再透传 slug', async () => {
    const fetch = mockFetch(); vi.stubGlobal('fetch', fetch); const stream = io();
    expect(await main(['node', 'kb', 'knowledge', 'show', 'cache-policy'], stream)).toBe(0);
    const urls = fetch.mock.calls.map(call => String(call[0]));
    expect(urls.some(url => url.includes('/api/knowledge/resolve?') && url.includes('ref=cache-policy'))).toBe(true);
    const last = urls.at(-1)!;
    expect(last).toContain('/api/knowledge/pages/p-real?');
    expect(last).toContain('scope=common');
    expect(last).not.toContain('cache-policy');
    expect(stream.out.join('')).toContain('p-real [common] rev:2 缓存策略');
  });

  it('show <8位前缀> 省略 --scope：同样用解析 id 取页', async () => {
    const fetch = mockFetch(); vi.stubGlobal('fetch', fetch); const stream = io();
    expect(await main(['node', 'kb', 'knowledge', 'show', 'p-real12'], stream)).toBe(0);
    const urls = fetch.mock.calls.map(call => String(call[0]));
    expect(urls.at(-1)).toContain('/api/knowledge/pages/p-real?');
    expect(urls.at(-1)).not.toContain('p-real12');
  });

  it('show <slug> --history 省略 --scope：详情与 revisions 都用解析 id', async () => {
    const revisions = { items: [{ revision: 2, title_snapshot: '缓存策略', change_kind: 'edit', actor: 'agent:t', created_at: Date.UTC(2026, 10, 15, 0, 0, 0) }] };
    const fetch = mockFetch({ revisions }); vi.stubGlobal('fetch', fetch); const stream = io();
    expect(await main(['node', 'kb', 'knowledge', 'show', 'cache-policy', '--history'], stream)).toBe(0);
    const urls = fetch.mock.calls.map(call => String(call[0]));
    expect(urls.filter(url => url.includes('/api/knowledge/pages/'))).toHaveLength(2);
    for (const url of urls.filter(url => url.includes('/api/knowledge/pages/'))) {
      expect(url).toContain('/api/knowledge/pages/p-real');
      expect(url).not.toContain('cache-policy');
    }
    expect(stream.out.join('')).toContain('rev:2  edit  agent:t');
  });

  it('action <slug> 省略 --scope：resolve 后 POST /pages/<解析id>/actions，body 带解析 scope', async () => {
    const fetch = mockFetch(); vi.stubGlobal('fetch', fetch); const stream = io();
    expect(await main(['node', 'kb', 'knowledge', 'action', 'cache-policy', 'archive', '--expected-revision', '2'], stream)).toBe(0);
    const urls = fetch.mock.calls.map(call => String(call[0]));
    expect(urls.some(url => url.includes('/api/knowledge/resolve?') && url.includes('ref=cache-policy'))).toBe(true);
    const last = urls.at(-1)!;
    expect(last).toContain('/api/knowledge/pages/p-real/actions');
    expect(last).not.toContain('cache-policy');
    const [, init] = fetch.mock.calls.at(-1) as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toMatchObject({ scope: 'common', action: 'archive', expected_revision: 2 });
    expect(stream.out.join('')).toContain('缓存策略');
  });

  it('action <slug> 省略 --scope 且 resolve 409：exit 2（不猜第一条）', async () => {
    const fetch = vi.fn(async (url: string) => String(url).includes('/api/workspaces')
      ? new Response(JSON.stringify([ws]))
      : new Response(JSON.stringify({ error: { code: 'KNOWLEDGE_REF_AMBIGUOUS', message: 'slug「dup」命中 2 页' } }), { status: 409 }));
    vi.stubGlobal('fetch', fetch); const stream = io();
    expect(await main(['node', 'kb', 'knowledge', 'action', 'dup', 'archive', '--expected-revision', '1'], stream)).toBe(2);
    expect(stream.err.join('')).toContain('命中 2 页');
  });

  it('回归：action <uuid> 显式 --scope 行为与旧版一致，不发 resolve', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(pageReal)));
    vi.stubGlobal('fetch', fetch); const stream = io();
    expect(await main(['node', 'kb', 'knowledge', 'action', 'p-real', 'archive', '--scope', 'common', '--expected-revision', '2'], stream)).toBe(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(fetch.mock.calls[0]![0])).toBe('http://127.0.0.1:8787/api/knowledge/pages/p-real/actions');
    expect(JSON.parse(String(fetch.mock.calls[0]![1].body))).toMatchObject({ scope: 'common', action: 'archive', expected_revision: 2 });
  });
});

describe('KB-CREATE-ERGO：JSON 文件 BOM、--hash-from-file、domain/scope 说明', () => {
  const BOM = '\ufeff';
  const sourceRow = { source_id: 'file:README.md', source_type: 'file', locator: 'README.md', captured_at: 1763000000000, content_hash: 'b'.repeat(64) };

  it('--sources-file / --evidence-file 带 UTF-8 BOM 仍能创建，stderr 提示已剥离', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kb-ergo-'));
    const sources = join(dir, 'sources.json');
    const evidence = join(dir, 'evidence.json');
    writeFileSync(sources, `${BOM}${JSON.stringify([{ ...sourceRow, content_hash: 'a'.repeat(64) }])}`, 'utf8');
    writeFileSync(evidence, `${BOM}${JSON.stringify([{ source_id: 'file:README.md', locator: 'README.md:1-20' }])}`, 'utf8');
    const fetch = echoFetch(page); vi.stubGlobal('fetch', fetch); const stream = io('正文');
    const code = await main(['node', 'kb', 'knowledge', 'create', '--scope', 'common', '--slug', 's', '--title', 't', '--stdin', '--sources-file', sources, '--evidence-file', evidence], stream);
    expect(code).toBe(0);
    expect(stream.err.join('')).toContain('检测到 UTF-8 BOM，已剥离');
    const body = JSON.parse(fetch.mock.calls[0]![1].body);
    expect(body.sources[0].content_hash).toBe('a'.repeat(64));
    expect(body.evidence[0].locator).toBe('README.md:1-20');
    rmSync(dir, { recursive: true, force: true });
  });

  it('--hash-from-file 按 source_id 回填文件 sha256（脚本计算值比对）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kb-ergo-'));
    const target = join(dir, 'README.md');
    writeFileSync(target, 'hello 知识\n', 'utf8');
    const sources = join(dir, 'sources.json');
    // 故意不写 content_hash：回填发生在校验之前
    writeFileSync(sources, JSON.stringify([{ source_id: 'file:README.md', source_type: 'file', locator: 'README.md', captured_at: 1763000000000 }]), 'utf8');
    const evidence = join(dir, 'evidence.json');
    writeFileSync(evidence, JSON.stringify([{ source_id: 'file:README.md', locator: 'README.md:1-20' }]), 'utf8');
    const expected = createHash('sha256').update(readFileSync(target)).digest('hex');
    const fetch = echoFetch(page); vi.stubGlobal('fetch', fetch); const stream = io('正文');
    const code = await main(['node', 'kb', 'knowledge', 'create', '--scope', 'common', '--slug', 's', '--title', 't', '--stdin', '--sources-file', sources, '--evidence-file', evidence, '--hash-from-file', `file:README.md=${target}`], stream);
    expect(code).toBe(0);
    const body = JSON.parse(fetch.mock.calls[0]![1].body);
    expect(body.sources[0].content_hash).toBe(expected);
    expect(expected).toMatch(/^[0-9a-f]{64}$/);
    rmSync(dir, { recursive: true, force: true });
  });

  it('--hash-from-file 未匹配 source_id：exit 1 并点名，不发请求', async () => {
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch); const stream = io();
    const code = await main(['node', 'kb', 'knowledge', 'create', '--scope', 'common', '--slug', 's', '--title', 't', '--stdin',
      '--sources', JSON.stringify([sourceRow]),
      '--evidence', JSON.stringify([{ source_id: 'file:README.md', locator: 'README.md:1-20' }]),
      '--hash-from-file', 'file:missing.md=README.md'], stream);
    expect(code).toBe(1);
    expect(stream.err.join('')).toContain('未匹配到 source_id：「file:missing.md」');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('--hash-from-file 文件不存在：exit 1 并点名路径', async () => {
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch); const stream = io();
    const missing = join(tmpdir(), 'kb-ergo-not-exist.md');
    const code = await main(['node', 'kb', 'knowledge', 'create', '--scope', 'common', '--slug', 's', '--title', 't', '--stdin',
      '--sources', JSON.stringify([sourceRow]),
      '--evidence', JSON.stringify([{ source_id: 'file:README.md', locator: 'README.md:1-20' }]),
      '--hash-from-file', `file:README.md=${missing}`], stream);
    expect(code).toBe(1);
    expect(stream.err.join('')).toContain(missing);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('create --help 讲清 domain 与 scope 是两个维度并给示例', async () => {
    const stream = io();
    const code = await main(['node', 'kb', 'knowledge', 'create', '--help'], stream);
    expect(code).toBe(0);
    const text = stream.out.join('');
    expect(text).toContain('--domain 与 --scope 是两个正交维度');
    expect(text).toContain('知识领域：accounts | knowledge | board | chat | ui | infra');
    expect(text).toContain('页归属范围：workspace');
    expect(text).toContain('--scope common --domain infra');
    expect(text).toContain('--hash-from-file');
  });
});

/**
 * P2-04：文件事实源下「写文件成败即命令成败」——page_commit / KB-SNAP-SILENT 语义退役。
 * 服务端响应里即使残留 page_commit 字段，CLI 也不读取、不改变退出码与 stderr。
 */
describe('knowledge CLI：page_commit 字段不再被读取（P2-04 文件事实源）', () => {
  const failing = {
    ...page,
    revision: 2,
    page_commit: {
      path: 'D:/ws/.agentboard/snapshot/knowledge/p.md',
      relative_path: '.agentboard/snapshot/knowledge/p.md',
      committed: false,
      commit: null,
      reason: "git add 失败：fatal: Unable to create 'D:/ws/.git/index.lock': File exists.",
    },
  };

  it('文本模式：正文渲染、退出码 0、stderr 为空（不再有「快照未提交」失败信号）', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(failing))));
    const stream = io();
    const code = await main(['node', 'kb', 'knowledge', 'revise', 'p', '--scope', 'common', '--expected-revision', '1'], stream);
    expect(code).toBe(0);
    expect(stream.out.join('')).toContain('缓存');
    expect(stream.err.join('')).toBe('');
  });

  it('--json：stdout 仍是单个 JSON 文档，退出码 0', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(failing))));
    const stream = io();
    const code = await main(['node', 'kb', '--json', 'knowledge', 'revise', 'p', '--scope', 'common', '--expected-revision', '1'], stream);
    expect(code).toBe(0);
    const body = JSON.parse(stream.out.join('')) as Record<string, unknown>;
    expect((body.page_commit as { committed: boolean }).committed).toBe(false);
    expect(stream.err.join('')).toBe('');
  });
});

describe('knowledge CLI：agent-v1', () => {
  beforeEach(() => vi.stubEnv('KB_OUTPUT', 'agent-v1'));

  it('list 输出 PAGES 行与 NEXT；空列表保留稳定头', async () => {
    const id = '4f230d6f-409e-446e-abd7-dcea84edf5e2';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      items: [{ id, slug: 'cache-policy', title: '缓存策略', revision: 3, landed: 'partial', scope: 'common', workspace_id: 'w1', link_info: { text: 'large' }, created_by: 'agent:x', created_at: 1 }],
      next_offset: 20,
    }))));
    const stream = io();
    expect(await main(['node', 'kb', 'knowledge', 'list', '--scope', 'common'], stream)).toBe(0);
    expect(stream.out.join('')).toBe(`PAGES 1\n${id} | cache-policy | 缓存策略 | 3 | partial\nNEXT 20\n`);

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ items: [], next_offset: null }))));
    const empty = io();
    expect(await main(['node', 'kb', 'knowledge', 'list', '--scope', 'common'], empty)).toBe(0);
    expect(empty.out.join('')).toBe('PAGES 0\n');
  });

  it('show 保留完整多行正文、先输出稳定元数据，并压缩 sources/evidence/history', async () => {
    const id = '4f230d6f-409e-446e-abd7-dcea84edf5e2';
    const body = '## 中文\n\n- 第一行\n- 😀';
    const page = {
      id, scope: 'common', workspace_id: 'w1', revision: 3, title: '缓存策略', slug: 'cache-policy',
      landed: 'partial', category: 'design', domain: 'knowledge', body_md: body,
      sources: [{ source_id: 'file:README.md', source_type: 'file', locator: 'README.md', content_hash: 'a'.repeat(64), captured_at: 1, snapshot: 'omitted' }],
      evidence: [{ source_id: 'file:README.md', locator: 'README.md:1-4', snapshot: 'omitted' }],
      link_info: { text: 'omitted' }, created_by: 'agent:x', created_at: 1, updated_at: 2,
    };
    const fetch = vi.fn(async (url: string) => String(url).includes('/revisions')
      ? new Response(JSON.stringify({ items: [{ revision: 2, change_kind: 'edit', actor: 'agent:x', created_at: 1, title_snapshot: '旧标题' }] }))
      : new Response(JSON.stringify(page)));
    vi.stubGlobal('fetch', fetch);
    const stream = io();
    expect(await main(['node', 'kb', 'knowledge', 'show', id, '--scope', 'common', '--history'], stream)).toBe(0);
    const out = stream.out.join('');
    const bodyAt = out.indexOf(`BODY ${Array.from(body).length}\n`);
    expect(out).toBe(`PAGE ${id}\nTITLE 缓存策略\nSLUG cache-policy\nMETA scope=common rev=3 landed=partial category=design domain=knowledge\nBODY ${Array.from(body).length}\n${body}\nSOURCES 1\nfile:README.md | file | README.md | ${'a'.repeat(64)}\nEVIDENCE 1\nfile:README.md | README.md:1-4\nREV 2 | edit | 旧标题\n`);
    expect(bodyAt).toBeGreaterThan(out.indexOf('META'));
    expect(out).not.toContain('link_info');
    expect(out).not.toContain('captured_at');
    expect(out).not.toContain('agent:x');
  });

  it('show 缺正文或坏 source 行时维持结构，不泄露响应元数据', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
      id: 'bad-page-id', title: '坏页', slug: 'bad-page', scope: 'common', link_info: { text: 'hidden' }, created_at: 1,
      sources: [null], evidence: [null],
    }))));
    const stream = io();
    expect(await main(['node', 'kb', 'knowledge', 'show', 'bad-page-id', '--scope', 'common'], stream)).toBe(0);
    expect(stream.out.join('')).toBe('PAGE bad-page-id\nTITLE 坏页\nSLUG bad-page\nMETA scope=common rev=- landed=- category=- domain=-\nBODY 0\n\nSOURCES 1\n- | - | - | -\nEVIDENCE 1\n- | -\n');
    expect(stream.out.join('')).not.toContain('hidden');
    expect(stream.out.join('')).not.toContain('created_at');
  });

  it('resolve/link/find-source 各输出单行回执', async () => {
    const resolved = { id: 'p1', slug: 'cache-policy', title: '缓存策略', scope: 'common', revision: 3, status: 'active', link: 'knowledge:p1', link_info: { text: 'omitted' } };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(resolved))));
    const resolveOut = io();
    expect(await main(['node', 'kb', 'knowledge', 'resolve', 'cache-policy', '--scope', 'common'], resolveOut)).toBe(0);
    expect(resolveOut.out.join('')).toBe('PAGE | p1 | cache-policy | 缓存策略 | rev=3 | scope=common | link=knowledge:p1\n');

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(resolved))));
    const linkOut = io();
    expect(await main(['node', 'kb', 'knowledge', 'link', 'cache-policy', '--scope', 'common'], linkOut)).toBe(0);
    expect(linkOut.out.join('')).toBe('[[cache-policy]]\n');

    const found = { path: 'Docs/api.md', items: [{ id: 'p1', slug: 'cache-policy', title: '缓存策略', scope: 'common', revision: 3, status: 'active', link: 'knowledge:p1' }] };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(found))));
    const findOut = io();
    expect(await main(['node', 'kb', 'knowledge', 'find-source', 'Docs/api.md', '--scope', 'common'], findOut)).toBe(0);
    expect(findOut.out.join('')).toBe('SOURCE | Docs/api.md | pages=1 | p1:cache-policy\n');
  });

  it('--invalid 输出坏页紧凑行；raw-json 和 KB_OUTPUT=legacy 保持旧结构', async () => {
    const invalid = { invalid: [{ slug: 'bad-page', file_name: 'bad-page.md', issues: ['content_hash 不符', 'front matter 错误'] }] };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(invalid))));
    const bad = io();
    expect(await main(['node', 'kb', 'knowledge', 'list', '--scope', 'common', '--invalid'], bad)).toBe(0);
    expect(bad.out.join('')).toBe('INVALID_PAGES 1\nbad-page | bad-page.md | content_hash 不符; front matter 错误\n');

    const payload = { items: [{ id: 'p1', slug: 'cache', scope: 'common', revision: 2, title: '缓存', link: 'knowledge:p1' }], next_offset: null };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(payload))));
    const raw = io();
    expect(await main(['node', 'kb', '--raw-json', 'knowledge', 'list', '--scope', 'common'], raw)).toBe(0);
    expect(JSON.parse(raw.out.join(''))).toEqual(payload);

    vi.stubEnv('KB_OUTPUT', 'legacy');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(payload))));
    const legacy = io();
    expect(await main(['node', 'kb', 'knowledge', 'list', '--scope', 'common'], legacy)).toBe(0);
    expect(legacy.out.join('')).toBe('p1 [common] rev:2 缓存  link: knowledge:p1\n');
  });

  it('create/revise/action/rename/reconcile/export/import 只输出紧凑回执', async () => {
    const page = { id: 'p1', slug: 'cache', scope: 'common', revision: 4, title: '缓存', status: 'active', body_md: 'long body', link_info: { text: 'large' } };
    vi.stubGlobal('fetch', echoFetch(page));
    const created = io();
    expect(await main(['node', 'kb', 'knowledge', 'create', '--scope', 'common', '--slug', 'cache', '--title', '缓存', '--stdin', '--sources', JSON.stringify([{ source_id: 's', source_type: 'file', locator: 'README.md', captured_at: 1, content_hash: 'a'.repeat(64) }]), '--evidence', JSON.stringify([{ source_id: 's', locator: 'README.md:1' }])], created)).toBe(0);
    expect(created.out.join('')).toBe('PAGE | p1 | cache | rev=4 | status=active\n');

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(page))));
    const revised = io();
    expect(await main(['node', 'kb', 'knowledge', 'revise', 'p1', '--scope', 'common', '--expected-revision', '3'], revised)).toBe(0);
    expect(revised.out.join('')).toBe('PAGE | p1 | cache | rev=4 | status=active\n');

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(page))));
    const actioned = io();
    expect(await main(['node', 'kb', 'knowledge', 'action', 'p1', 'archive', '--scope', 'common', '--expected-revision', '3'], actioned)).toBe(0);
    expect(actioned.out.join('')).toBe('PAGE | p1 | cache | rev=4 | status=active\n');

    const renameReport = { id: 'p1', slug: 'cache-v2', old_slug: 'cache', scope: 'common', revision: 5, title: '缓存', link: 'knowledge:p1', rewritten: [{ file_name: 'reader.md' }] };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(renameReport))));
    const renamed = io();
    expect(await main(['node', 'kb', 'knowledge', 'rename', 'p1', 'cache-v2', '--scope', 'common', '--expected-revision', '4'], renamed)).toBe(0);
    expect(renamed.out.join('')).toBe('RENAMED | p1 | cache-v2 | rev=5 | rewritten=1\n');

    const reconcile = { checked: 2, valid: 1, issues: [{ fileName: 'bad.md' }], stale_tmp: [], stale_locks: [] };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(reconcile))));
    const reconciled = io();
    expect(await main(['node', 'kb', 'knowledge', 'reconcile', '--scope', 'common'], reconciled)).toBe(0);
    expect(reconciled.out.join('')).toBe('RECONCILE | checked=2 | valid=1 | issues=1 | stale_tmp=0 | stale_locks=0\n');

    const exportReport = { dry_run: true, scope: 'all', workspace_id: null, sources: [], targets: [], pages: [], conflicts: [], manifests: [], summary: { total: 0, create: 0, unchanged: 0, conflicts: 0, skipped: 0, duplicates: 0 } };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(exportReport))));
    const exported = io();
    expect(await main(['node', 'kb', 'knowledge', 'export-legacy', '--dry-run'], exported)).toBe(0);
    expect(exported.out.join('')).toBe('EXPORT | dry_run=true | scope=all | total=0 | create=0 | unchanged=0 | conflicts=0 | skipped=0 | duplicates=0\n');

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ pages: [page], warnings: [] }))));
    const imported = io();
    expect(await main(['node', 'kb', 'knowledge', 'import', '../../README.md', '--scope', 'common', '--domain', 'knowledge'], imported)).toBe(0);
    expect(imported.out.join('')).toBe('PAGES 1\np1 | cache | 缓存 | 4 | -\n');
  });
});
