// CLI-5：mock 服务不提供 /api/workspaces，关闭 cwd 闸门头以免多出一次 GET 干扰 exact-call 断言
process.env.KB_CLI_SKIP_CWD_WORKSPACE_HEADER = '1';
/** CLI-UX：--notes-stdin / agent-v1 --full 字段 / changelog 本地时区。 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main } from '../src/index.js';

interface Recorded { method: string; url: string; body: unknown }
type MockReply = { status: number; body?: unknown } | undefined;
type Handler = (method: string, url: string, body: unknown) => MockReply;

const ISSUE = { id: 'iss1', workspace_id: 'ws1', title: 't', description: '', priority: '中', labels: [], status: '待验收', sort_order: 0, parent_issue_id: null, claimed_by: null, claimed_at: null, session_id: null, comment_count: 0, created_at: 1, updated_at: 1 };
let server: Server; let base = ''; let calls: Recorded[] = []; let handler: Handler = () => undefined;

beforeEach(async () => {
  calls = []; handler = () => undefined;
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(c as Buffer));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: unknown; try { body = raw === '' ? undefined : JSON.parse(raw); } catch { body = raw; }
      calls.push({ method: req.method ?? '', url: req.url ?? '', body });
      const reply = handler(req.method ?? '', req.url ?? '', body);
      if (!reply) { res.writeHead(404, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'mock 未匹配' } })); return; }
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.end(reply.body === undefined ? '' : JSON.stringify(reply.body));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { await new Promise<void>(resolve => server.close(() => resolve())); });

function makeIo(stdin = '') {
  const out: string[] = []; const err: string[] = [];
  return { io: { write: (s: string) => { out.push(s); }, writeErr: (s: string) => { err.push(s); }, readStdin: async () => stdin }, out: () => out.join(''), err: () => err.join('') };
}
const run = async (args: string[], stdin = '') => { const t = makeIo(stdin); const code = await main(['node', 'kb', '--server', base, ...args], t.io); return { code, out: t.out(), err: t.err() }; };

describe('CLI-UX：done --notes-stdin', () => {
  it('从 stdin 读 notes（多行、含 "- " 行都安全）', async () => {
    handler = (m, u) => (m === 'POST' && u === '/api/issues/iss1/done' ? { status: 200, body: { ...ISSUE, status: '待验收' } } : undefined);
    const result = await run(['done', 'iss1', '--notes-stdin'], '- 第一行\n- 第二行\n');
    expect(result.code).toBe(0);
    expect((calls[0]!.body as Record<string, unknown>).notes).toBe('- 第一行\n- 第二行');
    expect(result.err).toBe('');
  });

  it('--notes 含 "- " 开头行时给警告（建议改用 --notes-stdin）', async () => {
    handler = (m, u) => (m === 'POST' && u === '/api/issues/iss1/done' ? { status: 200, body: { ...ISSUE, status: '待验收' } } : undefined);
    const result = await run(['done', 'iss1', '--notes', '第一行\n- 危险行']);
    expect(result.code).toBe(0);
    expect(result.err).toContain('--notes-stdin');
  });
});

describe('CLI-UX：agent-v1 --full 字段', () => {
  it('带 --full 时在 TASKS 记录增加决策字段（不提示、不忽略）', async () => {
    handler = (m, u) => (m === 'GET' && u.startsWith('/api/workspaces/ws1/statuses') ? { status: 200, body: [] }
      : m === 'GET' && u.split('?')[0] === '/api/workspaces' ? { status: 200, body: [{ id: 'ws1', name: 'ws', path: 'D:/ws', created_at: 1 }] }
        : m === 'GET' && u.startsWith('/api/issues?workspace=ws1') ? { status: 200, body: [ISSUE] } : undefined);
    const result = await run(['list-tasks', '--workspace', 'ws1', '--full']);
    expect(result.code).toBe(0);
    expect(result.err).not.toContain('只对 --json 输出生效');
    expect(result.out).toBe('TASKS 1\niss1 | t | 待验收 | 中 | - | - | - | 0 | -\n');
  });

  it('默认 TASKS 不带 --full → 省略决策字段', async () => {
    handler = (m, u) => (m === 'GET' && u.split('?')[0] === '/api/workspaces' ? { status: 200, body: [{ id: 'ws1', name: 'ws', path: 'D:/ws', created_at: 1 }] }
      : m === 'GET' && u.startsWith('/api/issues?workspace=ws1') ? { status: 200, body: [ISSUE] } : undefined);
    const result = await run(['list-tasks', '--workspace', 'ws1']);
    expect(result.code).toBe(0);
    expect(result.out).toBe('TASKS 1\niss1 | t | 待验收 | 中 | - | - | - | 0\n');
  });
});

describe('CLI-UX：全局选项位置与近似建议', () => {
  it('--server 与 --raw-json 在子命令前后及等号形式均生效', async () => {
    handler = (m, u) => (m === 'GET' && u.split('?')[0] === '/api/workspaces'
      ? { status: 200, body: [{ id: 'ws1', name: 'ws', path: process.cwd(), created_at: 1 }] }
      : undefined);
    const variants = [
      ['node', 'kb', '--server', base, '--raw-json', 'list-spaces'],
      ['node', 'kb', 'list-spaces', '--server', base, '--raw-json'],
      ['node', 'kb', 'list-spaces', `--server=${base}`, '--raw-json'],
    ];
    for (const args of variants) {
      const t = makeIo();
      expect(await main(args, t.io)).toBe(0);
      expect(JSON.parse(t.out()).items[0].id).toBe('ws1');
    }
    expect(calls).toHaveLength(3);
  });

  it('未知选项给出中文近似建议并以 1 退出', async () => {
    const t = makeIo();
    const code = await main(['node', 'kb', 'list-spaces', '--curren'], t.io);
    expect(code).toBe(1);
    expect(t.err()).toContain('未知选项 --curren');
    expect(t.err()).toContain('--current');
    expect(t.err()).toContain('你是否想用 --current？');
  });
});

describe('CLI-5：help 不出现内部变更码', () => {
  const CODE_RE = /OPT-\d|CLI-\d|BORROW-|ARCH-\d|SK-05|GIT-ON-DONE|CLOSE-RECORD|LEASE-GAP|SCOPE-GUARD|GIT-OBSERVABLE|KB-CLI-1/;
  const COMMANDS = [
    'list-spaces', 'doctor', 'list-tasks', 'next', 'stats', 'grep', 'show', 'claim', 'work', 'release',
    'comment', 'accept', 'done', 'finish', 'close', 'reopen', 'update', 'delete-issue',
    'fail', 'create-space', 'archive-space', 'restore-space', 'delete-space', 'create-issue', 'move-issue', 'dep', 'status', 'changelog',
  ];

  it('根 help 与全部子命令 help 均无内部变更码', async () => {
    const helps: Array<[string, string]> = [];
    for (const args of [[], ...COMMANDS.map(cmd => [cmd])]) {
      const t = makeIo();
      const code = await main(['node', 'kb', '--server', base, ...args, '--help'], t.io);
      expect(code).toBe(0);
      helps.push([args.length === 0 ? '<root>' : args[0]!, t.out()]);
    }
    const dirty = helps.filter(([_name, text]) => CODE_RE.test(text)).map(([name]) => name);
    expect(dirty).toEqual([]);
  });

  it('done --help 的自动提交段说明 ZERO_HIT 退出 5', async () => {
    const result = await run(['done', '--help']);
    expect(result.out).toContain('未声明 scope 时只提交看板快照路径');
    expect(result.out).toContain('有卡外脏文件时按 ZERO_HIT 不提交并退出 5');
  });

  it('dep --help 写明 DEP_INVALID / DEP_EDGE_NOT_FOUND 与退出码', async () => {
    const result = await run(['dep', '--help']);
    expect(result.out).toContain('ERROR DEP_INVALID');
    expect(result.out).toContain('ERROR DEP_EDGE_NOT_FOUND');
    expect(result.out).toContain('退出码 3');
    expect(result.out).toContain('退出码 4');
  });
});
