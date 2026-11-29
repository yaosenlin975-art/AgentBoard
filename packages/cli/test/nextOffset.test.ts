/**
 * CLI-3：kb next 的 READY / NEXT 分页游标与 BLOCKED 段。
 */
import { createServer, type Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main } from '../src/index.js';

const WS = { id: 'ws1', name: '派活空间', path: 'D:/ws/next', created_at: 1 };
const issue = (id: string): Record<string, unknown> => ({
  id, workspace_id: 'ws1', title: `标题-${id}`, description: '', priority: '中', labels: [],
  status: '待规划', sort_order: 0, parent_issue_id: null, claimed_by: null, claimed_at: null,
  session_id: null, comment_count: 0, created_at: 1, updated_at: 1,
});
const IDS = [
  'aaaaaaaa-0000-4000-8000-000000000001',
  'bbbbbbbb-0000-4000-8000-000000000002',
  'cccccccc-0000-4000-8000-000000000003',
];
const BLOCKED_ID = 'dddddddd-0000-4000-8000-000000000004';
const ISSUES = [...IDS.map(issue), issue(BLOCKED_ID)];

let server: Server;
let base = '';

beforeEach(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk as Buffer));
    req.on('end', () => {
      const url = req.url ?? '';
      let body: unknown;
      if (url.split('?')[0] === '/api/workspaces') body = [WS];
      else if (url.startsWith('/api/issues?workspace=ws1')) body = ISSUES;
      else {
        const dep = /^\/api\/issues\/([^/]+)\/dependencies\?workspace_id=ws1$/.exec(url);
        body = dep?.[1] === BLOCKED_ID
          ? { blockers: [{ issue_id: 'eeeeeeee-0000-4000-8000-000000000005', status: '进行中', resolved: false }], blocked: [] }
          : { blockers: [], blocked: [] };
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const run = async (args: string[]) => {
  let out = ''; let err = '';
  const io = { write: (s: string) => { out += s; }, writeErr: (s: string) => { err += s; }, readStdin: async () => '' };
  const code = await main(['node', 'kb', '--server', base, 'next', '--workspace', 'ws1', ...args], io);
  return { code, out, err };
};

describe('kb next READY/NEXT/BLOCKED', () => {
  it('首行 READY；NEXT 游标可消费，最后一页不再给 NEXT', async () => {
    const first = await run(['--limit', '1']);
    expect(first.code).toBe(0);
    expect(first.out.startsWith('READY 1\n')).toBe(true);
    expect(first.out).toContain(`\n${IDS[0]!.slice(0, 8)} | `);
    expect(first.out).toContain('NEXT 1\n');

    const second = await run(['--limit', '1', '--offset', '1']);
    expect(second.out.startsWith('READY 1\n')).toBe(true);
    expect(second.out).toContain(`\n${IDS[1]!.slice(0, 8)} | `);
    expect(second.out).toContain('NEXT 2\n');

    const third = await run(['--limit', '1', '--offset', '2']);
    expect(third.out).toContain(`\n${IDS[2]!.slice(0, 8)} | `);
    expect(third.out).not.toContain('NEXT ');
  });

  it('无前置未解除的候选时不输出 BLOCKED；构造的阻塞候选会输出段', async () => {
    const result = await run([]);
    expect(result.out.startsWith('READY 3\n')).toBe(true);
    expect(result.out).toContain('BLOCKED 1\n');
    expect(result.out).toContain(`${BLOCKED_ID.slice(0, 8)} | 标题-${BLOCKED_ID} | 待规划 | eeeeeeee:进行中\n`);
  });

  it('--offset 非法值退出 1', async () => {
    expect((await run(['--offset', '-1'])).code).toBe(1);
    expect((await run(['--offset', 'abc'])).code).toBe(1);
  });
});
