/**
 * OPT-10：`kb next` —— 续做优先，候选无占用且前置已解除。
 * 覆盖：过滤口径、父卡/前置字段、--limit、空结果、参数校验、--json 信封。
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../src/index.js';

interface Recorded { method: string; url: string }
type MockReply = { status: number; body?: unknown } | undefined;
type Handler = (method: string, url: string) => MockReply;

const WS = { id: 'ws1', name: '派活空间', path: 'D:/ws/next', created_at: 1 };

const issue = (id: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id, workspace_id: 'ws1', title: `标题-${id}`, description: '', priority: '中', labels: [],
  status: '待规划', sort_order: 0, parent_issue_id: null, claimed_by: null, claimed_at: null,
  session_id: null, comment_count: 0, created_at: 1, updated_at: 1, ...over,
});

const ref = (id: string, resolved: boolean, status = resolved ? '已关闭' : '进行中'): Record<string, unknown> => ({
  issue_id: id, title: `标题-${id}`, status, resolved,
});

const ISSUES = [
  issue('aaaaaaaa-0000-4000-8000-000000000001', { parent_issue_id: 'cccccccc-0000-4000-8000-000000000001' }),
  issue('aaaaaaaa-0000-4000-8000-000000000002', { claimed_by: 'trae' }), // 已占用
  issue('aaaaaaaa-0000-4000-8000-000000000003', { status: '待验收' }), // 非待规划
  issue('aaaaaaaa-0000-4000-8000-000000000004'), // 前置未解除
  issue('aaaaaaaa-0000-4000-8000-000000000005', { labels: ['cli'] }), // 与 006 同标签
  issue('aaaaaaaa-0000-4000-8000-000000000006', { labels: ['cli'] }),
  issue('aaaaaaaa-0000-4000-8000-000000000007', { status: '已关闭', labels: ['cli'] }),
  issue('aaaaaaaa-0000-4000-8000-000000000008', { status: '已废弃', labels: ['cli'] }),
];

const DEPS: Record<string, Record<string, unknown>> = {
  'aaaaaaaa-0000-4000-8000-000000000001': {
    blockers: [{ ...ref('bbbbbbbb-0000-4000-8000-000000000001', true, '待验收'), relation: 'blocks' }],
    blocked: [{ ...ref('dddddddd-0000-4000-8000-000000000001', false), relation: 'blocks' }],
  },
  'aaaaaaaa-0000-4000-8000-000000000004': {
    blockers: [{ ...ref('bbbbbbbb-0000-4000-8000-000000000002', false, '进行中'), relation: 'blocks' }],
    blocked: [],
  },
};

let server: Server;
let base = '';
let calls: Recorded[] = [];
let handler: Handler = () => undefined;

beforeEach(async () => {
  calls = [];
  handler = (method, url) => {
    if (method === 'GET' && url.split('?')[0] === '/api/workspaces') return { status: 200, body: [WS] };
    if (method === 'GET' && url.startsWith('/api/issues?workspace=ws1')) return { status: 200, body: ISSUES };
    const dep = /^\/api\/issues\/([^/]+)\/dependencies\?workspace_id=ws1$/.exec(url);
    if (method === 'GET' && dep) return { status: 200, body: DEPS[dep[1]!] ?? { blockers: [], blocked: [] } };
    return undefined;
  };
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk as Buffer));
    req.on('end', () => {
      calls.push({ method: req.method ?? '', url: req.url ?? '' });
      const reply = handler(req.method ?? '', req.url ?? '');
      if (!reply) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'mock 未匹配' } }));
        return;
      }
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.end(reply.body === undefined ? '' : JSON.stringify(reply.body));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  vi.unstubAllEnvs();
});

function makeIo(): { io: Parameters<typeof main>[1]; out: () => string; err: () => string } {
  let out = '';
  let err = '';
  return {
    io: { write: (text: string) => { out += text; }, writeErr: (text: string) => { err += text; }, readStdin: async () => '' },
    out: () => out,
    err: () => err,
  };
}

const run = (args: string[]) => {
  const t = makeIo();
  return main(['node', 'kb', '--server', base, 'next', '--workspace', 'ws1', ...args], t.io)
    .then(code => ({ code, ...t }));
};

describe('kb next 可派卡组合视图（OPT-10）', () => {
  it('排除已占用及前置未解除的待规划卡', async () => {
    const result = await run([]);
    expect(result.code).toBe(0);
    // 1/5/6 可派；2 已占用、3 非待规划、4 前置未解除、7 已关闭都被排除
    expect(result.out()).toBe([
      'READY 3',
      'aaaaaaaa | 标题-aaaaaaaa-0000-4000-8000-000000000001 | 待规划 | 中 | cccccccc | -',
      'aaaaaaaa | 标题-aaaaaaaa-0000-4000-8000-000000000005 | 待规划 | 中 | - | cli',
      'aaaaaaaa | 标题-aaaaaaaa-0000-4000-8000-000000000006 | 待规划 | 中 | - | cli',
      'BLOCKED 1',
      'aaaaaaaa | 标题-aaaaaaaa-0000-4000-8000-000000000004 | 待规划 | bbbbbbbb:进行中',
      '',
    ].join('\n'));
    // READY 段只含 001/005/006；被占用卡 002 与被阻塞卡 004 由上面的逐字输出断言排除

  });

  it('先列可续做的进行中无主卡，再列待规划无主卡', async () => {
    const planned = issue('planned');
    const resumable = issue('resumable', { status: '进行中' });
    const owned = issue('owned', { status: '进行中', claimed_by: 'other-agent' });
    const blocked = issue('blocked', { status: '进行中' });
    const original = handler;
    handler = (method, url) => {
      if (url.startsWith('/api/issues?')) return { status: 200, body: [planned, resumable, owned, blocked] };
      if (url.includes('/blocked/dependencies')) {
        return { status: 200, body: { blockers: [ref('unfinished', false)], blocked: [] } };
      }
      return original(method, url);
    };
    const json = await run(['--json']);
    expect(json.code).toBe(0);
    expect(JSON.parse(json.out()).items.map((item: { id: string }) => item.id)).toEqual(['resumable', 'planned']);
    expect(calls.some(call => call.url.includes('/owned/dependencies'))).toBe(false);
    const text = await run([]);
    expect(text.code).toBe(0);
    expect(text.out()).toBe('READY 2\nresumabl | 标题-resumable | 进行中 | 中 | - | -\nplanned | 标题-planned | 待规划 | 中 | - | -\nBLOCKED 1\nblocked | 标题-blocked | 进行中 | unfinish:进行中\n');
  });

  it('默认输出含父卡并省略依赖细节，raw-json 保留 blockers/blocks/siblings', async () => {
    const result = await run([]);
    expect(result.out()).toContain(' | cccccccc | ');
    expect(result.out()).not.toContain('bbbbbbbb-0000-4000-8000-000000000001');
    const raw = await run(['--raw-json']);
    expect(raw.code).toBe(0);
    expect((JSON.parse(raw.out()) as { items: Array<Record<string, unknown>> }).items[0]).toMatchObject({
      blockers: [{ issue_id: 'bbbbbbbb-0000-4000-8000-000000000001', resolved: true }],
      blocks: [{ issue_id: 'dddddddd-0000-4000-8000-000000000001' }],
    });
    // 只为候选卡取依赖：已占用/非待规划/已关闭的卡不发 dep 请求
    expect(calls.some(c => c.url.includes('000000000002/dependencies'))).toBe(false);
    expect(calls.some(c => c.url.includes('000000000003/dependencies'))).toBe(false);
    expect(calls.some(c => c.url.includes('000000000007/dependencies'))).toBe(false);
  });

  it('用最小字段保留原同标签结果，旧服务端拒绝投影时回落', async () => {
    const projected = await run(['--json']);
    expect(projected.code).toBe(0);
    expect(calls.filter(c => c.url.startsWith('/api/issues?')).map(c => c.url)).toEqual([
      '/api/issues?workspace=ws1&dispatchable=true&fields=id,title,status,priority,parent_issue_id,labels,claimed_by',
    ]);
    expect(JSON.parse(projected.out()).items[1].siblings_by_label).toEqual([
      'aaaaaaaa-0000-4000-8000-000000000006',
      'aaaaaaaa-0000-4000-8000-000000000008',
    ]);

    const original = handler;
    handler = (method, url) => url.includes('&fields=') ? { status: 400 } : original(method, url);
    const fallback = await run(['--json']);
    expect(fallback.code).toBe(0);
    expect(fallback.out()).toBe(projected.out());
  });

  it('字典只有内置已关闭属于 done 时缩小取数，关联结果保持一致', async () => {
    const expected = await run(['--json']);
    const original = handler;
    const requests = () => calls.filter(call => call.url.startsWith('/api/issues?')).map(call => call.url);
    handler = (method, url) => {
      if (url === '/api/workspaces/ws1/statuses') {
        return { status: 200, body: [{ name: '已关闭', kind: 'done' }, { name: '已废弃', kind: 'deprecated' }] };
      }
      if (url.includes('&kinds=')) return { status: 200, body: ISSUES.filter(row => row.status !== '已关闭') };
      return original(method, url);
    };

    calls = [];
    const filtered = await run(['--json']);
    expect(filtered.code).toBe(0);
    expect(filtered.out()).toBe(expected.out());
    expect(requests()).toEqual([expect.stringContaining('&kinds=open,started,review,blocked,deprecated')]);

    const filteredHandler = handler;
    handler = (method, url) => url.includes('&kinds=') ? { status: 400 } : filteredHandler(method, url);
    calls = [];
    const fallback = await run(['--json']);
    expect(fallback.code).toBe(0);
    expect(fallback.out()).toBe(expected.out());
    expect(requests()).toEqual([expect.stringContaining('&kinds='), expect.not.stringContaining('&kinds=')]);
  });

  it('保留同标签关联中的自定义 done 状态', async () => {
    const custom = issue('custom', { status: '已归档', labels: ['cli'] });
    const original = handler;
    handler = (method, url) => {
      if (url === '/api/workspaces/ws1/statuses') {
        return { status: 200, body: [{ name: '已关闭', kind: 'done' }, { name: '已归档', kind: 'done' }] };
      }
      if (url.startsWith('/api/issues?')) {
        return { status: 200, body: url.includes('&kinds=') ? ISSUES : [...ISSUES, custom] };
      }
      return original(method, url);
    };

    const result = await run(['--json']);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out()).items[1].siblings_by_label).toContain(custom.id);
    expect(calls.filter(call => call.url.startsWith('/api/issues?'))).toEqual([
      { method: 'GET', url: expect.not.stringContaining('&kinds=') },
    ]);
  });

  it('--limit 截断 agent-v1 与 --json items，agent-v1 标记下页 offset', async () => {
    const text = await run(['--limit', '1']);
    expect(text.code).toBe(0);
    expect(text.out()).toBe([
      'READY 1',
      'aaaaaaaa | 标题-aaaaaaaa-0000-4000-8000-000000000001 | 待规划 | 中 | cccccccc | -',
      'NEXT 1',
      'BLOCKED 1',
      'aaaaaaaa | 标题-aaaaaaaa-0000-4000-8000-000000000004 | 待规划 | bbbbbbbb:进行中',
      '',
    ].join('\n'));
    const json = await run(['--limit', '2', '--json']);
    const payload = JSON.parse(json.out()) as { items: Array<Record<string, unknown>>; next_offset: number | null };
    expect(payload.items).toHaveLength(2);
    expect(payload.next_offset).toBeNull();
    expect(payload.items[0]).toMatchObject({ status: '待规划', parent_issue_id: 'cccccccc-0000-4000-8000-000000000001' });
    expect((payload.items[0]!.blockers as Array<Record<string, unknown>>)[0]).toMatchObject({ issue_id: 'bbbbbbbb-0000-4000-8000-000000000001', resolved: true });
  });

  it('无可派卡：输出「（无可派卡）」且退出码 0；--json 空 items', async () => {
    handler = (method, url) => {
      if (method === 'GET' && url.split('?')[0] === '/api/workspaces') return { status: 200, body: [WS] };
      if (method === 'GET' && url === '/api/issues?workspace=ws1&dispatchable=true') return { status: 200, body: [issue('aaaaaaaa-0000-4000-8000-000000000009', { claimed_by: 'x' })] };
      return undefined;
    };
    const text = await run([]);
    expect(text.code).toBe(0);
    expect(text.out()).toBe('READY 0\n');
    const json = await run(['--json']);
    expect(JSON.parse(json.out())).toEqual({ items: [], next_offset: null });
  });

  it('--limit 非法：退出 1 且不发请求', async () => {
    const result = await run(['--limit', 'zero']);
    expect(result.code).toBe(1);
    expect(result.err()).toContain('--limit');
    expect(calls).toHaveLength(0);
  });

  it('KB_OUTPUT=legacy 保留 next 详细文本', async () => {
    vi.stubEnv('KB_OUTPUT', 'legacy');
    const result = await run([]);
    expect(result.code).toBe(0);
    expect(result.out()).toContain('可派卡 3 张');
    expect(result.out()).toContain('前置: bbbbbbbb(待验收)');
  });
});
