/**
 * 491ff81d：kb list-tasks --status 被阻塞（派生状态，口径与 kb stats 的被阻塞一致）。
 *
 * 覆盖：
 * - 只返回「状态 ∈ 待规划/进行中/待验收 且 blocked_by_open_count > 0」的卡（文本与 --json）；
 * - 不读状态字典（requireKnownStatus 放行）、不走服务端 status= 过滤（避免污染回落标志）；
 * - 已关闭 / blocked_by_open_count=0 / 缺字段 / 自定义状态卡不进结果；
 * - 未知状态报错附派生状态提示；--tree 组合报错指路；--all 跨区聚合生效。
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main } from '../src/index.js';
import { resetIssueFieldsFallback } from '../src/commands/listTasks.js';

interface Recorded { method: string; url: string }
type MockReply = { status: number; body?: unknown } | undefined;
type Handler = (method: string, url: string) => MockReply;

const WS = { id: 'ws1', name: '阻塞空间', path: 'D:/ws/blocked', created_at: 1 };
const STATUSES = [
  { id: 's-open', workspace_id: 'ws1', name: '待规划', kind: 'open', sort_order: 0, is_builtin: 1 },
  { id: 's-review', workspace_id: 'ws1', name: '待验收', kind: 'review', sort_order: 20, is_builtin: 1 },
  { id: 's-custom', workspace_id: 'ws1', name: '待复测', kind: 'review', sort_order: 50, is_builtin: 0 },
];

const issue = (id: string, status: string, blockedByOpen: number | null): Record<string, unknown> => ({
  id, workspace_id: 'ws1', title: `卡-${id}`, description: `正文-${id}`, priority: '中', labels: [],
  status, sort_order: 0, parent_issue_id: null, claimed_by: null, claimed_at: null, session_id: null,
  comment_count: 0, created_at: 1, updated_at: 1,
  ...(blockedByOpen === null ? {} : { blocked_by_open_count: blockedByOpen }),
});

/** b1/b2 命中；b3 计数 0、b4 缺字段、b5 已关闭、b6 自定义状态（stats 口径不计）都不命中 */
const ISSUES = [
  issue('b1', '待规划', 2),
  issue('b2', '进行中', 1),
  issue('b3', '待验收', 0),
  issue('b4', '待规划', null),
  issue('b5', '已关闭', 3),
  issue('b6', '待复测', 5),
];

let server: Server;
let base = '';
let calls: Recorded[] = [];
let handler: Handler = () => undefined;

beforeEach(async () => {
  calls = [];
  handler = () => undefined;
  resetIssueFieldsFallback();
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c as Buffer));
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
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const singleWorkspaceHandler: Handler = (method, url) => {
  if (method === 'GET' && url.split('?')[0] === '/api/workspaces') return { status: 200, body: [WS] };
  if (method === 'GET' && url === '/api/workspaces/ws1/statuses') return { status: 200, body: STATUSES };
  if (method === 'GET' && url.startsWith('/api/issues?workspace=ws1')) return { status: 200, body: ISSUES };
  return undefined;
};

const run = async (args: string[]) => {
  const out: string[] = []; const err: string[] = [];
  const io = { write: (s: string) => { out.push(s); }, writeErr: (s: string) => { err.push(s); }, readStdin: async () => '' };
  const code = await main(['node', 'kb', '--server', base, ...args], io);
  return { code, out: out.join(''), err: err.join('') };
};

describe('kb list-tasks --status 被阻塞（派生状态）', () => {
  it('文本模式只列「未完成且 blocked_by_open_count>0」的卡，取数走 kinds 不读状态字典', async () => {
    handler = singleWorkspaceHandler;
    const { code, out, err } = await run(['list-tasks', '--workspace', 'ws1', '--status', '被阻塞']);
    expect(code).toBe(0);
    expect(out).toContain('卡-b1');
    expect(out).toContain('卡-b2');
    expect(out).not.toContain('卡-b3');
    expect(out).not.toContain('卡-b4');
    expect(out).not.toContain('卡-b5');
    expect(out).not.toContain('卡-b6');
    expect(err).not.toContain('未知状态');
    const issueCalls = calls.filter((call) => call.url.startsWith('/api/issues?'));
    expect(issueCalls).toHaveLength(1);
    expect(issueCalls[0]!.url.startsWith('/api/issues?workspace=ws1&kinds=open,started,review&fields=')).toBe(true);
    expect(calls.some((call) => call.url === '/api/workspaces/ws1/statuses')).toBe(false);
  });

  it('--json 输出 items 只含命中卡且不带正文', async () => {
    handler = singleWorkspaceHandler;
    const { code, out } = await run(['--json', 'list-tasks', '--workspace', 'ws1', '--status', '被阻塞']);
    expect(code).toBe(0);
    const envelope = JSON.parse(out) as { items: Array<{ id: string; description_omitted?: boolean }> };
    expect(envelope.items.map((item) => item.id)).toEqual(['b1', 'b2']);
    expect(envelope.items.every((item) => item.description_omitted === true)).toBe(true);
  });

  it('未知状态报错列出可用状态并附派生状态提示', async () => {
    handler = singleWorkspaceHandler;
    const { code, err } = await run(['list-tasks', '--workspace', 'ws1', '--status', '不存在的状态']);
    expect(code).not.toBe(0);
    expect(err).toContain('未知状态：不存在的状态');
    expect(err).toContain('待规划');
    expect(err).toContain('派生状态「被阻塞」');
  });

  it('--tree 与 --status 被阻塞 组合报错并指路扁平模式', async () => {
    handler = singleWorkspaceHandler;
    const { code, err } = await run(['list-tasks', '--workspace', 'ws1', '--tree', '--status', '被阻塞']);
    expect(code).not.toBe(0);
    expect(err).toContain('--tree');
    expect(err).toContain('被阻塞');
  });

  it('--all 跨区聚合同样只返回各区的命中卡', async () => {
    const ws2 = { ...WS, id: 'ws2', name: '二区', path: 'Z:/remote/blocked' };
    handler = (method, url) => {
      if (method === 'GET' && url.split('?')[0] === '/api/workspaces') return { status: 200, body: [WS, ws2] };
      if (method === 'GET' && url.startsWith('/api/issues?workspace=ws1')) return { status: 200, body: ISSUES };
      if (method === 'GET' && url.startsWith('/api/issues?workspace=ws2')) {
        return { status: 200, body: [issue('c1', '待规划', 1), issue('c2', '已废弃', 4)] };
      }
      return undefined;
    };
    const { code, out } = await run(['--json', 'list-tasks', '--all', '--status', '被阻塞']);
    expect(code).toBe(0);
    const envelope = JSON.parse(out) as { items: Array<{ id: string }> };
    expect(envelope.items.map((item) => item.id).sort()).toEqual(['b1', 'b2', 'c1']);
  });
});
