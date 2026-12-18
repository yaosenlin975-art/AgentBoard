// CLI-5：mock 服务不提供 /api/workspaces，关闭 cwd 闸门头以免多出一次 GET 干扰 exact-call 断言
process.env.KB_CLI_SKIP_CWD_WORKSPACE_HEADER = '1';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_BASE, normalizeBase, resetVersionWarned, SERVER_VERSION_HEADER } from '../src/api.js';
import { CLI_VERSION } from '../src/version.js';
import { main } from '../src/index.js';

interface Recorded {
  method: string;
  url: string;
  body: unknown;
  headers?: { contentType?: string; fileName?: string; requestId?: string };
}

type MockReply = { status: number; body?: unknown; headers?: Record<string, string> } | undefined;
type Handler = (method: string, url: string, body: unknown) => MockReply;

const WS = { id: 'ws1', name: '前端', path: 'D:/ws/frontend', created_at: 1 };
const ISSUE = {
  id: 'iss1',
  workspace_id: 'ws1',
  title: '实现登录',
  description: '描述\n多行',
  priority: '高',
  labels: ['p1'],
  status: '待规划',
  sort_order: 0,
  claimed_by: null,
  claimed_at: null,
  session_id: null,
  comment_count: 2,
  created_at: 2,
  updated_at: 3,
};
const COMMENTS = [
  { id: 'c1', issue_id: 'iss1', author: 'user', content: '开工前注意兼容旧数据', ts: 5 },
  { id: 'c2', issue_id: 'iss1', author: 'agent:codebuddy', content: '已完成解析层', ts: 6 },
];

let server: Server;
let base = '';
let calls: Recorded[] = [];
/** 每次请求的 Idempotency-Key（'' 表示未带），与 calls 同序；不改 calls 形状以免影响既有断言 */
let keyLog: string[] = [];
let handler: Handler = () => undefined;

beforeEach(async () => {
  calls = [];
  keyLog = [];
  handler = () => undefined;
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c as Buffer));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: unknown;
      try {
        body = raw === '' ? undefined : JSON.parse(raw);
      } catch {
        body = raw;
      }
      const contentType = String(req.headers['content-type'] ?? '');
      const fileName = String(req.headers['x-file-name'] ?? '');
      const requestId = String(req.headers['idempotency-key'] ?? '');
      const isCommentRequest = (req.url ?? '').includes('/comments');
      keyLog.push(requestId);
      calls.push({
        method: req.method ?? '',
        url: req.url ?? '',
        body,
        ...((contentType.startsWith('image/') || (isCommentRequest && requestId !== '')) ? {
          headers: {
            ...(contentType.startsWith('image/') ? { contentType } : {}),
            ...(fileName !== '' ? { fileName } : {}),
            ...(isCommentRequest && requestId !== '' ? { requestId } : {}),
          },
        } : {}),
      });
      const reply = handler(req.method ?? '', req.url ?? '', body);
      if (!reply) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'mock 未匹配' } }));
        return;
      }
      res.writeHead(reply.status, { 'content-type': 'application/json', ...reply.headers });
      res.end(reply.body === undefined ? '' : JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  vi.unstubAllEnvs();
});

function makeIo(stdin = '') {
  const outChunks: string[] = [];
  const errChunks: string[] = [];
  const io = {
    write: (s: string) => {
      outChunks.push(s);
    },
    writeErr: (s: string) => {
      errChunks.push(s);
    },
    readStdin: async () => stdin,
  };
  return { io, out: () => outChunks.join(''), err: () => errChunks.join('') };
}

describe('api', () => {
  it('normalizeBase：缺省回默认基址、去尾部斜杠', () => {
    expect(normalizeBase(undefined)).toBe(DEFAULT_BASE);
    expect(normalizeBase('http://x:1/')).toBe('http://x:1');
    expect(normalizeBase('  http://y:2//  ')).toBe('http://y:2');
  });
});

describe('版本', () => {
  beforeEach(() => resetVersionWarned());

  function spacesHandler(headers: Record<string, string> | undefined): void {
    handler = (m, u) => (m === 'GET' && u.split('?')[0] === '/api/workspaces' ? { status: 200, body: [WS], headers } : undefined);
  }

  function warnCount(err: string): number {
    return err.split('版本不匹配').length - 1;
  }

  /** 捕获真实 stderr（版本警告走 process.stderr，不经注入 Io） */
  function captureStderr(): { text: () => string; stop: () => void } {
    const chunks: string[] = [];
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      chunks.push(String(chunk));
      return true;
    });
    return {
      text: () => chunks.join(''),
      stop: () => spy.mockRestore(),
    };
  }

  it('--version 输出与 package.json 一致', async () => {
    const chunks: string[] = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      chunks.push(String(chunk));
      return true;
    });
    try {
      const code = await main(['node', 'kb', '--version']);
      expect(code).toBe(0);
      expect(chunks.join('')).toContain(CLI_VERSION);
    } finally {
      spy.mockRestore();
    }
  });

  it('响应缺失 x-agentboard-version（旧服务端）→ stderr 警告一次，stdout 不受污染', async () => {
    spacesHandler(undefined);
    const t = makeIo();
    const cap = captureStderr();
    let code = 1;
    try {
      code = await main(['node', 'kb', '--server', base, '--json', 'list-spaces'], t.io);
    } finally {
      cap.stop();
    }
    expect(code).toBe(0);
    expect(warnCount(cap.text())).toBe(1);
    expect(cap.text()).toContain('服务端未上报版本');
    expect(cap.text()).toContain(CLI_VERSION);
    expect(JSON.parse(t.out())).toEqual({ items: [WS], next_offset: null });
  });

  it('list-spaces --current 只输出 cwd 命中的工作区，JSON 仍为单元素数组', async () => {
    // A：--current 复用 matchCurrentWorkspace；这里让 WS.path 等于 process.cwd()，等值优先命中
    const cwdWs = { ...WS, path: process.cwd() };
    const other = { ...WS, id: 'ws-other', name: '别处', path: 'Z:/not-here' };
    handler = (method, url) => {
      if (method === 'GET' && url.split('?')[0] === '/api/workspaces') return { status: 200, body: [cwdWs, other] };
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, '--json', 'list-spaces', '--current'], t.io);
    expect(code).toBe(0);
    const parsed = (JSON.parse(t.out()) as { items: Array<{ id: string }> }).items;
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]!.id).toBe(WS.id);
  });

  it('list-spaces --current 在无匹配时报可读错误（不静默空列表、不回退全量）', async () => {
    handler = (method, url) => {
      if (method === 'GET' && url.split('?')[0] === '/api/workspaces') return { status: 200, body: [{ ...WS, path: 'Z:/nowhere' }] };
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, '--json', 'list-spaces', '--current'], t.io);
    expect(code).toBe(1);
    // CLI-04：--json 时错误写 stdout 的 {error:{code,message}}，stderr 保持空
    const errBody = JSON.parse(t.out()) as { error: { code: string; message: string } };
    expect(errBody.error.message).toContain('--workspace');
    expect(t.err()).toBe('');
  });

  it('0.x minor 不同 → 警告；major 不同 → 警告', async () => {
    spacesHandler({ [SERVER_VERSION_HEADER]: '0.2.0' });
    const t1 = makeIo();
    const cap1 = captureStderr();
    try {
      await main(['node', 'kb', '--server', base, 'list-spaces'], t1.io);
    } finally {
      cap1.stop();
    }
    expect(warnCount(cap1.text())).toBe(1);
    expect(cap1.text()).toContain('服务端 0.2.0');

    resetVersionWarned();
    spacesHandler({ [SERVER_VERSION_HEADER]: '1.0.0' });
    const t2 = makeIo();
    const cap2 = captureStderr();
    try {
      await main(['node', 'kb', '--server', base, 'list-spaces'], t2.io);
    } finally {
      cap2.stop();
    }
    expect(warnCount(cap2.text())).toBe(1);
    expect(cap2.text()).toContain('服务端 1.0.0');
  });

  it('版本一致或仅 patch 不同 → 不警告', async () => {
    spacesHandler({ [SERVER_VERSION_HEADER]: CLI_VERSION });
    const cap1 = captureStderr();
    try {
      await main(['node', 'kb', '--server', base, 'list-spaces'], makeIo().io);
    } finally {
      cap1.stop();
    }
    expect(cap1.text()).toBe('');

    resetVersionWarned();
    spacesHandler({ [SERVER_VERSION_HEADER]: '0.1.999' });
    const cap2 = captureStderr();
    try {
      await main(['node', 'kb', '--server', base, 'list-spaces'], makeIo().io);
    } finally {
      cap2.stop();
    }
    expect(cap2.text()).toBe('');
  });

  it('每进程最多警告一次（多次请求仅一行）', async () => {
    spacesHandler({ [SERVER_VERSION_HEADER]: '0.2.0' });
    const cap = captureStderr();
    try {
      await main(['node', 'kb', '--server', base, 'list-spaces'], makeIo().io);
      await main(['node', 'kb', '--server', base, 'list-spaces'], makeIo().io);
    } finally {
      cap.stop();
    }
    expect(warnCount(cap.text())).toBe(1);
  });
});

describe('list-spaces', () => {
  it('GET /api/workspaces，默认输出稳定的 SPACES 记录', async () => {
    const workspace = { ...WS, id: '11111111-1111-4111-8111-111111111111' };
    handler = (m, u) => (m === 'GET' && u.split('?')[0] === '/api/workspaces' ? { status: 200, body: [workspace] } : undefined);
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'list-spaces'], t.io);
    expect(code).toBe(0);
    expect(calls).toEqual([{ method: 'GET', url: '/api/workspaces', body: undefined }]);
    expect(t.out()).toBe('SPACES 1\n11111111-1111-4111-8111-111111111111 | 前端 | D:/ws/frontend\n');
  });

  it('KB_OUTPUT=legacy 保留 list-spaces 表格输出', async () => {
    vi.stubEnv('KB_OUTPUT', 'legacy');
    handler = (m, u) => (m === 'GET' && u.split('?')[0] === '/api/workspaces' ? { status: 200, body: [WS] } : undefined);
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'list-spaces'], t.io);
    expect(code).toBe(0);
    expect(t.out()).toContain('id');
    expect(t.out()).toContain('D:/ws/frontend');
  });

  it('--json 输出原始 JSON 响应', async () => {
    handler = (m, u) => (m === 'GET' && u.split('?')[0] === '/api/workspaces' ? { status: 200, body: [WS] } : undefined);
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, '--json', 'list-spaces'], t.io);
    expect(code).toBe(0);
    expect(JSON.parse(t.out())).toEqual({ items: [WS], next_offset: null });
  });

  it('--include-archived 请求全部工作区并在 agent-v1 输出标记 archived_at', async () => {
    const archived = { ...WS, id: 'ws2', name: '旧区', path: 'D:/ws/old', archived_at: 123 };
    handler = (m, u) => (m === 'GET' && u === '/api/workspaces?include_archived=true' ? { status: 200, body: [WS, archived] } : undefined);
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'list-spaces', '--include-archived'], t.io);
    expect(code).toBe(0);
    expect(calls).toEqual([{ method: 'GET', url: '/api/workspaces?include_archived=true', body: undefined }]);
    expect(t.out()).toBe('SPACES 2\nws1 | 前端 | D:/ws/frontend | -\nws2 | 旧区 | D:/ws/old | 123\n');
  });

  it('--current 命中归档目录时给出 --include-archived 诊断', async () => {
    const archived = { ...WS, path: process.cwd(), archived_at: 123 };
    handler = (m, u) => {
      if (m !== 'GET' || u.split('?')[0] !== '/api/workspaces') return undefined;
      return { status: 200, body: u.includes('include_archived=true') ? [archived] : [] };
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, '--json', 'list-spaces', '--current'], t.io);
    expect(code).toBe(1);
    const error = JSON.parse(t.out()) as { error: { message: string } };
    expect(error.error.message).toContain('已归档');
    expect(error.error.message).toContain('--include-archived');
    expect(calls.map(call => call.url)).toEqual(['/api/workspaces', '/api/workspaces?include_archived=true']);
  });

  it('--current --include-archived 可回显归档工作区', async () => {
    const archived = { ...WS, path: process.cwd(), archived_at: 123 };
    handler = (m, u) => (m === 'GET' && u === '/api/workspaces?include_archived=true' ? { status: 200, body: [archived] } : undefined);
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, '--json', 'list-spaces', '--current', '--include-archived'], t.io);
    expect(code).toBe(0);
    expect(JSON.parse(t.out())).toEqual({ items: [archived], next_offset: null });
  });
});

describe('list-tasks', () => {
  const issues = [
    { ...ISSUE, labels: ['p1', 'bug'] },
    { ...ISSUE, id: 'iss2', title: '已占用任务', status: '进行中', claimed_by: 'agent:codebuddy', labels: [], comment_count: 0 },
  ];

  it('--workspace 按名称解析后查任务，输出 TASKS 的稳定字段', async () => {
    handler = (m, u) => {
      if (m === 'GET' && u.split('?')[0] === '/api/workspaces') return { status: 200, body: [WS] };
      if (m === 'GET' && u.startsWith('/api/issues?workspace=ws1')) return { status: 200, body: issues };
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'list-tasks', '--workspace', '前端'], t.io);
    expect(code).toBe(0);
    // PERF-4c：默认带 fields= 裁剪，且白名单不含 description（--json 由 projectForJson 摘正文）
    // OPT-01：缺省收敛参数（kinds/unclaimed）在 fields= 之前下发
    const issuesUrl = calls[1]?.url ?? '';
    expect(issuesUrl.startsWith('/api/issues?workspace=ws1&kinds=open,started,review,blocked&unclaimed=1&fields=')).toBe(true);
    const fields = new URL(issuesUrl, 'http://x').searchParams.get('fields')!.split(',');
    expect(fields).not.toContain('description');
    expect(fields).toContain('decision_grace_until');
    expect(fields).toContain('children_total');
    expect(t.out()).toBe([
      'TASKS 2',
      'iss1 | 实现登录 | 待规划 | 高 | - | - | p1,bug | 2',
      'iss2 | 已占用任务 | 进行中 | 高 | - | agent:codebuddy | - | 0',
      '',
    ].join('\n'));
  });

  it('默认 TASKS 输出使用完整字段顺序与 - 空值', async () => {
    handler = (m, u) => {
      if (m === 'GET' && u.split('?')[0] === '/api/workspaces') return { status: 200, body: [WS] };
      if (m === 'GET' && u.startsWith('/api/issues?workspace=ws1')) return { status: 200, body: issues };
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'list-tasks', '--workspace', '前端'], t.io);
    expect(code).toBe(0);
    expect(t.out()).toContain('TASKS 2\n');
    expect(t.out()).toContain('iss1 | 实现登录 | 待规划 | 高 | - | - | p1,bug | 2\n');
  });

  it('--full 在 TASKS 记录末尾增加决策标记', async () => {
    handler = (m, u) => {
      if (m === 'GET' && u.split('?')[0] === '/api/workspaces') return { status: 200, body: [WS] };
      if (m === 'GET' && u.startsWith('/api/issues?workspace=ws1')) return { status: 200, body: issues };
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'list-tasks', '--workspace', '前端', '--full'], t.io);
    expect(code).toBe(0);
    // OPT-07：表格模式传 --full 不再被忽略，也不打提示
    expect(t.err()).not.toContain('只对 --json 输出生效');
    expect(t.out()).toContain('iss1 | 实现登录 | 待规划 | 高 | - | - | p1,bug | 2 | -\n');
    expect(t.out()).toContain('iss2 | 已占用任务 | 进行中 | 高 | - | agent:codebuddy | - | 0 | -\n');
  });

  it('--workspace 传 id 同样可用', async () => {
    handler = (m, u) => {
      if (m === 'GET' && u.split('?')[0] === '/api/workspaces') return { status: 200, body: [WS] };
      if (m === 'GET' && u.startsWith('/api/issues?workspace=ws1')) return { status: 200, body: [] };
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'list-tasks', '--workspace', 'ws1'], t.io);
    expect(code).toBe(0);
    expect(t.out()).toBe('TASKS 0\n');
  });

  // 3de60a24：--limit 本地截断，降低只读盘点输出量（取数口径不变）
  it('--limit 3 只显示前 3 行且退出码 0', async () => {
    const many = [1, 2, 3, 4, 5].map(n => ({ ...ISSUE, id: `iss${n}`, title: `任务${n}`, labels: [], comment_count: 0 }));
    handler = (m, u) => {
      if (m === 'GET' && u.split('?')[0] === '/api/workspaces') return { status: 200, body: [WS] };
      if (m === 'GET' && u.startsWith('/api/issues?workspace=ws1')) return { status: 200, body: many };
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'list-tasks', '--workspace', '前端', '--limit', '3'], t.io);
    expect(code).toBe(0);
    expect(t.out()).toContain('TASKS 3\n');
    expect(t.out()).toContain('任务1');
    expect(t.out()).toContain('任务3');
    expect(t.out()).not.toContain('任务4');
    expect(t.out()).not.toContain('任务5');
  });

  it('--limit 与 --raw-json / --all-status 组合同样生效', async () => {
    const many = [1, 2, 3, 4].map(n => ({ ...ISSUE, id: `iss${n}`, title: `任务${n}`, labels: [], comment_count: 0 }));
    handler = (m, u) => {
      if (m === 'GET' && u.split('?')[0] === '/api/workspaces') return { status: 200, body: [WS] };
      if (m === 'GET' && u.startsWith('/api/issues?workspace=ws1')) return { status: 200, body: many };
      return undefined;
    };
    const raw = makeIo();
    expect(await main(['node', 'kb', '--server', base, '--raw-json', 'list-tasks', '--workspace', '前端', '--all-status', '--limit', '2'], raw.io)).toBe(0);
    const envelope = JSON.parse(raw.out()) as { items: unknown[] };
    expect(envelope.items).toHaveLength(2);

    const legacy = makeIo();
    vi.stubEnv('KB_OUTPUT', 'legacy');
    expect(await main(['node', 'kb', '--server', base, 'list-tasks', '--workspace', '前端', '--limit', '1'], legacy.io)).toBe(0);
    expect(legacy.out()).toContain('任务1');
    expect(legacy.out()).not.toContain('任务2');
  });

  it('--limit 非法值报错（0 / 负数 / 超 500 / 非整数）', async () => {
    handler = (m, u) => {
      if (m === 'GET' && u.split('?')[0] === '/api/workspaces') return { status: 200, body: [WS] };
      return undefined;
    };
    for (const bad of ['0', '-1', '501', '2.5', 'abc']) {
      const t = makeIo();
      const code = await main(['node', 'kb', '--server', base, 'list-tasks', '--workspace', '前端', '--limit', bad], t.io);
      expect(code, `--limit ${bad}`).toBe(1);
      expect(t.err()).toContain('--limit 必须是 1–500 的整数');
    }
  });

  it('--limit 与 --tree 组合被拒绝', async () => {
    handler = (m, u) => {
      if (m === 'GET' && u.split('?')[0] === '/api/workspaces') return { status: 200, body: [WS] };
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'list-tasks', '--workspace', '前端', '--limit', '5', '--tree'], t.io);
    expect(code).toBe(1);
    expect(t.err()).toContain('--limit 不支持与 --tree 组合');
  });

  it('TASKS uses complete issue UUID; raw-json and legacy remain available', async () => {
    const workspaceId = '11111111-1111-4111-8111-111111111111';
    const issueId = '22222222-2222-4222-8222-222222222222';
    const workspace = { ...WS, id: workspaceId };
    const issue = { ...ISSUE, id: issueId, workspace_id: workspaceId, title: 'UUID task', priority: '中', labels: [], comment_count: 0 };
    handler = (m, u) => {
      if (m === 'GET' && u.split('?')[0] === '/api/workspaces') return { status: 200, body: [workspace] };
      if (m === 'GET' && u.startsWith(`/api/issues?workspace=${workspaceId}`)) return { status: 200, body: [issue] };
      return undefined;
    };

    const agent = makeIo();
    expect(await main(['node', 'kb', '--server', base, 'list-tasks', '--workspace', workspaceId], agent.io)).toBe(0);
    expect(agent.out()).toBe(`TASKS 1\n${issueId.slice(0, 8)} | UUID task | 待规划 | 中 | - | - | - | 0\n`);

    const raw = makeIo();
    expect(await main(['node', 'kb', '--server', base, '--raw-json', 'list-tasks', '--workspace', workspaceId], raw.io)).toBe(0);
    expect((JSON.parse(raw.out()) as { items: Array<{ id: string }> }).items[0]!.id).toBe(issueId);

    vi.stubEnv('KB_OUTPUT', 'legacy');
    const legacy = makeIo();
    expect(await main(['node', 'kb', '--server', base, 'list-tasks', '--workspace', workspaceId], legacy.io)).toBe(0);
    expect(legacy.out()).toContain(issueId.slice(0, 8));
  });

  it('未知工作空间名 → 退出码 1 + stderr', async () => {
    handler = (m, u) => (m === 'GET' && u.split('?')[0] === '/api/workspaces' ? { status: 200, body: [WS] } : undefined);
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'list-tasks', '--workspace', '不存在'], t.io);
    expect(code).toBe(1);
    expect(t.err()).toContain('工作空间不存在: 不存在');
  });

  it('--status 客户端过滤（--json 下同样生效）', async () => {
    handler = (m, u) => {
      if (m === 'GET' && u.split('?')[0] === '/api/workspaces') return { status: 200, body: [WS] };
      // CLI-LIST-GUARD：--status 先按工作区状态字典校验
      if (m === 'GET' && u === '/api/workspaces/ws1/statuses') return { status: 200, body: [
        { id: 's1', workspace_id: 'ws1', name: '待规划', kind: 'open', sort_order: 0, is_builtin: 1 },
        { id: 's2', workspace_id: 'ws1', name: '进行中', kind: 'started', sort_order: 10, is_builtin: 1 },
      ] };
      if (m === 'GET' && u.startsWith('/api/issues?workspace=ws1')) return { status: 200, body: issues };
      return undefined;
    };
    const t = makeIo();
    const code = await main(
      ['node', 'kb', '--server', base, '--json', 'list-tasks', '--workspace', '前端', '--status', '待规划'],
      t.io,
    );
    expect(code).toBe(0);
    const parsed = (JSON.parse(t.out()) as { items: Array<{ id: string }> }).items;
    expect(parsed.map((i) => i.id)).toEqual(['iss1']);
  });

  it('--all 时显式聚合全部工作空间', async () => {
    const ws2 = { ...WS, id: 'ws2', name: '后端' };
    handler = (m, u) => {
      if (m === 'GET' && u.split('?')[0] === '/api/workspaces') return { status: 200, body: [WS, ws2] };
      if (m === 'GET' && u.startsWith('/api/issues?workspace=ws1')) return { status: 200, body: [ISSUE] };
      if (m === 'GET' && u.startsWith('/api/issues?workspace=ws2'))
        return { status: 200, body: [{ ...ISSUE, id: 'iss9', workspace_id: 'ws2' }] };
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, '--json', 'list-tasks', '--all'], t.io);
    expect(code).toBe(0);
    const parsed = (JSON.parse(t.out()) as { items: Array<{ id: string }> }).items;
    expect(parsed.map((i) => i.id)).toEqual(['iss1', 'iss9']);
  });
});

describe('show', () => {
  /** show 的 handler：默认 GET comments；--mark-read 才 POST consume（c2 为新评论）；degrade 时 consume 404 → GET 降级 */
  function mockShow(opts: { degrade?: boolean } = {}): void {
    handler = (m, u) => {
      // OPT-05：show 文本模式会带描述窗口查询参数，按路径匹配
      if (m === 'GET' && u.split('?')[0] === '/api/issues/iss1') return { status: 200, body: ISSUE };
      if (m === 'POST' && u === '/api/issues/iss1/comments/consume') {
        return opts.degrade
          ? { status: 404, body: { error: { code: 'NOT_FOUND', message: '接口不存在' } } }
          : { status: 200, body: { comments: COMMENTS, new_comment_ids: ['c2'] } };
      }
      if (m === 'GET' && u === '/api/issues/iss1/comments') return { status: 200, body: COMMENTS };
      return undefined;
    };
  }

  it('默认纯读：GET issue + GET comments，不推进已读游标、无 [新] 前缀', async () => {
    mockShow();
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'show', 'iss1'], t.io);
    expect(code).toBe(0);
    expect(calls).toEqual([
      { method: 'GET', url: '/api/issues/iss1?description_offset_chars=0&description_max_chars=12000', body: undefined },
      { method: 'GET', url: '/api/issues/iss1/comments', body: undefined },
    ]);
    const out = t.out();
    expect(out).toContain('TITLE 实现登录');
    expect(out).toContain('META priority=高 labels=p1 parent=-');
    expect(out).toContain('STATE status=待规划 owner=- comments=2 updated_at=1970-01-01 08:00 updated_ms=3');
    expect(out).toContain('评论（2）:');
    expect(out).toContain('COMMENT c1 user 5 new=false 10\n开工前注意兼容旧数据');
    expect(out).toContain('COMMENT c2 agent:codebuddy 6 new=false 6\n已完成解析层');
    expect(out).not.toContain('[新]');
  });

  it('--mark-read：POST consume 标注新评论，agent-v1 COMMENT 标记 new=true', async () => {
    mockShow();
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'show', 'iss1', '--mark-read'], t.io);
    expect(code).toBe(0);
    expect(calls).toEqual([
      { method: 'GET', url: '/api/issues/iss1?description_offset_chars=0&description_max_chars=12000', body: undefined },
      { method: 'POST', url: '/api/issues/iss1/comments/consume', body: undefined },
    ]);
    const out = t.out();
    expect(out).toContain('COMMENT c2 agent:codebuddy 6 new=true 6\n已完成解析层');
    expect(out).not.toContain('COMMENT c1 user 5 new=true');
  });

  it('show 展示附件名、MIME、大小与服务器URL元数据', async () => {
    const withImage = {
      ...COMMENTS[0]!,
      attachments: [{ id: 'a1', file_name: 'screen.png', mime_type: 'image/png', size_bytes: 123, url: '/api/issues/iss1/attachments/a1' }],
    };
    handler = (m, u) => {
      if (m === 'GET' && u.split('?')[0] === '/api/issues/iss1') return { status: 200, body: ISSUE };
      if (m === 'GET' && u === '/api/issues/iss1/comments') return { status: 200, body: [withImage] };
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'show', 'iss1'], t.io);
    expect(code).toBe(0);
    expect(t.out()).toContain('ATTACHMENT | comment=c1 | file=screen.png | mime=image/png | bytes=123 | url=/api/issues/iss1/attachments/a1 | delivery=unverified');
  });

  it('--json 默认纯读：issue 响应 + comments 内嵌，不带 is_new', async () => {
    mockShow();
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, '--json', 'show', 'iss1'], t.io);
    expect(code).toBe(0);
    const parsed = JSON.parse(t.out()) as {
      id: string;
      comments: Array<{ id: string; is_new?: boolean }>;
    };
    expect(parsed.id).toBe('iss1');
    expect(parsed.comments).toEqual(COMMENTS);
  });

  it('--json --mark-read：每条评论带 is_new 布尔', async () => {
    mockShow();
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, '--json', 'show', 'iss1', '--mark-read'], t.io);
    expect(code).toBe(0);
    const parsed = JSON.parse(t.out()) as {
      id: string;
      comments: Array<{ id: string; is_new?: boolean }>;
    };
    expect(parsed.id).toBe('iss1');
    expect(parsed.comments).toEqual([
      { ...COMMENTS[0], is_new: false },
      { ...COMMENTS[1], is_new: true },
    ]);
  });

  it('--mark-read + consume 端点不可用（旧服务端 404）→ 降级 GET comments，不标注 is_new', async () => {
    mockShow({ degrade: true });
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, '--json', 'show', 'iss1', '--mark-read'], t.io);
    expect(code).toBe(0);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET /api/issues/iss1',
      'POST /api/issues/iss1/comments/consume',
      'GET /api/issues/iss1/comments',
    ]);
    const parsed = JSON.parse(t.out()) as { comments: Array<{ is_new?: boolean }> };
    expect(parsed.comments).toEqual(COMMENTS);
  });

  it('未知 id → 404 → 退出码 1 + 服务端 message', async () => {
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'show', 'nope'], t.io);
    expect(code).toBe(1);
    expect(t.err()).toContain('mock 未匹配');
  });
});

describe('claim', () => {
  const claimed = { ...ISSUE, status: '进行中', claimed_by: 'kb-cli', claimed_at: 9 };

  it('POST claim 体 {agent_id}（默认 kb-cli）+ agent-v1 短回执', async () => {
    handler = (m, u) => {
      if (m === 'POST' && u === '/api/issues/iss1/claim') return { status: 200, body: claimed };
      if (m === 'GET' && u === '/api/issues/iss1/comments') return { status: 200, body: COMMENTS };
      if (m === 'GET' && u.split('?')[0] === '/api/workspaces') return { status: 200, body: [WS] };
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'claim', 'iss1'], t.io);
    expect(code).toBe(0);
    expect(calls[0]).toEqual({ method: 'POST', url: '/api/issues/iss1/claim', body: { agent_id: 'kb-cli' } });
    expect(t.out()).toBe('OK claim id=iss1 | status=进行中 | owner=kb-cli | decision_id=- | fence=- | workspace=ws1 | path=D:/ws/frontend\nNEXT kb work iss1\n');
    expect(t.out()).not.toContain('描述');
    expect(t.out()).not.toContain('开工前注意兼容旧数据');
  });

  it('KB_OUTPUT=legacy claim 保留旧详情、工作空间路径和评论', async () => {
    vi.stubEnv('KB_OUTPUT', 'legacy');
    handler = (m, u) => {
      if (m === 'POST' && u === '/api/issues/iss1/claim') return { status: 200, body: claimed };
      if (m === 'GET' && u === '/api/issues/iss1/comments') return { status: 200, body: COMMENTS };
      if (m === 'GET' && u.split('?')[0] === '/api/workspaces') return { status: 200, body: [WS] };
      return undefined;
    };
    const t = makeIo();
    expect(await main(['node', 'kb', '--server', base, 'claim', 'iss1'], t.io)).toBe(0);
    expect(t.out()).toContain('领取成功（agent: kb-cli）');
    expect(t.out()).toContain('工作空间路径: D:/ws/frontend');
    expect(t.out()).toContain('开工前注意兼容旧数据');
  });

  it('KB_AGENT 环境变量覆盖 agent_id', async () => {
    handler = (m, u) =>
      m === 'POST' && u === '/api/issues/iss1/claim' ? { status: 200, body: claimed } : undefined;
    const t = makeIo();
    process.env.KB_AGENT = 'coder-bot';
    try {
      const code = await main(['node', 'kb', '--server', base, '--raw-json', 'claim', 'iss1'], t.io);
      expect(code).toBe(0);
      expect(calls[0]?.body).toEqual({ agent_id: 'coder-bot' });
      expect(JSON.parse(t.out())).toEqual(claimed);
    } finally {
      delete process.env.KB_AGENT;
    }
  });

  it('OPT-08 领取后状态不符：报错退出 1，不打印领取成功', async () => {
    handler = (m, u) =>
      m === 'POST' && u === '/api/issues/iss1/claim' ? { status: 200, body: { ...ISSUE, status: '待规划' } } : undefined;
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'claim', 'iss1'], t.io);
    expect(code).toBe(1);
    expect(t.err()).toContain('领取后状态异常');
    expect(t.out()).not.toContain('领取成功');
  });

  it('409 → 退出码 2 + stderr 已被占用', async () => {
    handler = (m, u) =>
      m === 'POST' && u === '/api/issues/iss1/claim'
        ? { status: 409, body: { error: { code: 'CONFLICT', message: '已被占用' } } }
        : undefined;
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'claim', 'iss1'], t.io);
    expect(code).toBe(2);
    expect(t.err()).toContain('已被占用');
  });

  it('CLAIM-MSG 占用冲突：原样输出「已被 <agent> 占用」，不再包一层「已被占用（…）」', async () => {
    handler = (m, u) =>
      m === 'POST' && u === '/api/issues/iss1/claim'
        ? { status: 409, body: { error: { code: 'ISSUE_CLAIMED', message: '已被 board-web-accounts 占用；先 release 或换卡，勿重复 claim' } } }
        : undefined;
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'claim', 'iss1'], t.io);
    expect(code).toBe(2);
    expect(t.err()).toContain('ERROR ISSUE_CLAIMED 已被 board-web-accounts 占用；先 kb release <issue-id> 或换卡，勿重复 claim\n');
  });

  it('CLAIM-MSG 状态不可领取：点明无人占用与当前状态，退出码 2', async () => {
    handler = (m, u) =>
      m === 'POST' && u === '/api/issues/iss1/claim'
        ? { status: 409, body: { error: { code: 'ISSUE_STATUS_NOT_CLAIMABLE', message: '状态不可领取（当前=待验收，需=待规划 或 进行中）；无人占用，待验收卡由 owner 验收或由父代理退回待规划' } } }
        : undefined;
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'claim', 'iss1'], t.io);
    expect(code).toBe(2);
    expect(t.err()).toContain('状态不可领取（当前=待验收');
    expect(t.err()).not.toContain('已被占用（');
  });
});

describe('work / finish', () => {
  const claimed = { ...ISSUE, status: '进行中', claimed_by: 'kb-cli', claimed_at: 9, claim_fence: 4 };
  it('work claims and returns only an agent-v1 lifecycle receipt', async () => {
    handler = (m, u) => {
      if (m === 'POST' && u === '/api/issues/iss1/claim') return { status: 200, body: claimed };
      if (m === 'GET' && u === '/api/issues/iss1?description_offset_chars=0&description_max_chars=12000') return { status: 200, body: claimed };
      if (m === 'GET' && u === '/api/issues/iss1') return { status: 200, body: claimed };
      if (m === 'GET' && u === '/api/issues/iss1/dependencies?workspace_id=ws1') return { status: 200, body: { blockers: [{ issue_id: 'iss0', title: '前置', status: '已关闭', resolved: true }], blocked: [] } };
      if (m === 'GET' && u === '/api/issues/iss1/comments') return { status: 200, body: COMMENTS };
      if (m === 'GET' && u.split('?')[0] === '/api/workspaces') return { status: 200, body: [WS] };
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'work', 'iss1', '--no-knowledge'], t.io);
    expect(code).toBe(0);
    expect(t.out()).toContain('OK work id=iss1 | resumed=1\n');
    expect(t.out()).toContain('STATE status=进行中 | owner=kb-cli | fence=- | workspace=ws1 | path=D:/ws/frontend');
    expect(t.out()).toContain('DESC 5');
    expect(t.out()).toContain('DEPS blockers=iss0:已关闭 | blocked=-');
    expect(t.out()).toContain('COMMENTS 2/2');
    expect(calls.some(call => call.url.endsWith('/comments'))).toBe(true);
  });

  it('KB_OUTPUT=legacy work 保留卡片正文和依赖视图', async () => {
    vi.stubEnv('KB_OUTPUT', 'legacy');
    handler = (m, u) => {
      if (m === 'POST' && u === '/api/issues/iss1/claim') return { status: 200, body: claimed };
      if (m === 'GET' && u === '/api/issues/iss1?description_offset_chars=0&description_max_chars=12000') return { status: 200, body: claimed };
      if (m === 'GET' && u === '/api/issues/iss1') return { status: 200, body: claimed };
      if (m === 'GET' && u === '/api/issues/iss1/dependencies?workspace_id=ws1') return { status: 200, body: { blockers: [{ issue_id: 'iss0', title: '前置', status: '已关闭', resolved: true }], blocked: [] } };
      if (m === 'GET' && u === '/api/issues/iss1/comments') return { status: 200, body: COMMENTS };
      if (m === 'GET' && u.split('?')[0] === '/api/workspaces') return { status: 200, body: [WS] };
      return undefined;
    };
    const t = makeIo();
    expect(await main(['node', 'kb', '--server', base, 'work', 'iss1', '--no-knowledge'], t.io)).toBe(0);
    expect(t.out()).toContain('工作包: iss1');
    expect(t.out()).toContain('描述\n多行');
    expect(t.out()).toContain('前置（1）');
  });

  it('work --json emits one JSON document', async () => {
    handler = (m, u) => {
      if (m === 'POST' && u === '/api/issues/iss1/claim') return { status: 200, body: claimed };
      if (m === 'GET' && u === '/api/issues/iss1?description_offset_chars=0&description_max_chars=12000') return { status: 200, body: claimed };
      if (m === 'GET' && u === '/api/issues/iss1') return { status: 200, body: claimed };
      if (m === 'GET' && u === '/api/issues/iss1/dependencies?workspace_id=ws1') return { status: 200, body: { blockers: [], blocked: [] } };
      if (m === 'GET' && u === '/api/issues/iss1/comments') return { status: 200, body: COMMENTS };
      if (m === 'GET' && u.split('?')[0] === '/api/workspaces') return { status: 200, body: [WS] };
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, '--json', 'work', 'iss1', '--no-knowledge'], t.io);
    expect(code).toBe(0);
    const parsed = JSON.parse(t.out());
    expect(parsed.issue.id).toBe('iss1');
    expect(parsed.blockers).toEqual([]);
  });

  it('finish defaults to close-record and reuses done', async () => {
    handler = (m, u) => {
      if (m === 'GET' && u === '/api/issues/iss1') return { status: 200, body: claimed };
      if (m === 'GET' && u === '/api/knowledge/resolve?scope=both&workspace_id=ws1&ref=page-1') return { status: 200, body: { id: 'page-1' } };
      if (m === 'POST' && u === '/api/workspaces/ws1/changelog') return { status: 200, body: { id: 'log-1' } };
      if (m === 'POST' && u === '/api/issues/iss1/done') return { status: 200, body: { ...ISSUE, status: '待验收', claimed_by: null } };
      if (m === 'GET' && u.startsWith('/api/knowledge/pages?')) return { status: 200, body: { items: [], next_offset: null } };
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'finish', 'iss1', '--notes', 'ok', '--title', '标题', '--type', '调整', '--knowledge-page', 'page-1'], t.io);
    expect(code).toBe(0);
    expect(t.out()).toBe('OK finish id=iss1 | status=待验收 | owner=- | commit=- | changelog_id=log-1 | decision_id=- | pending=-\n');
    expect(calls.some(c => c.method === 'POST' && c.url === '/api/workspaces/ws1/changelog')).toBe(true);
    expect(calls.some(c => c.method === 'POST' && c.url === '/api/issues/iss1/done')).toBe(true);
  });

  it('finish --preview only requests the server candidate list', async () => {
    handler = (method, url) => {
      if (method === 'POST' && url === '/api/issues/iss1/finish-preview') {
        return { status: 200, body: { paths: ['src/a.ts'], pending: ['other.md'], reason: null } };
      }
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'finish', 'iss1', '--preview', '--scope', 'src', '--scope', 'docs'], t.io);
    expect(code).toBe(0);
    expect(t.out()).toBe('PREVIEW | reason=-\nCANDIDATES 1\nsrc/a.ts\nPENDING 1\nother.md\n');
    expect(calls.filter(call => call.method === 'POST')).toMatchObject([
      { url: '/api/issues/iss1/finish-preview', body: { scope_paths: ['src', 'docs'] } },
    ]);
  });

  it('finish raw-json and legacy keep their full and human-readable outputs', async () => {
    handler = (m, u) => {
      if (m === 'GET' && u === '/api/issues/iss1') return { status: 200, body: claimed };
      if (m === 'GET' && u === '/api/knowledge/resolve?scope=both&workspace_id=ws1&ref=page-1') return { status: 200, body: { id: 'page-1' } };
      if (m === 'POST' && u === '/api/workspaces/ws1/changelog') return { status: 200, body: { id: 'log-1' } };
      if (m === 'POST' && u === '/api/issues/iss1/done') return { status: 200, body: { ...ISSUE, status: '待验收', claimed_by: null } };
      if (m === 'GET' && u.startsWith('/api/knowledge/pages?')) return { status: 200, body: { items: [], next_offset: null } };
      return undefined;
    };
    const args = ['finish', 'iss1', '--notes', 'ok', '--title', '标题', '--type', '调整', '--knowledge-page', 'page-1'];
    const raw = makeIo();
    expect(await main(['node', 'kb', '--server', base, '--raw-json', ...args], raw.io)).toBe(0);
    expect(JSON.parse(raw.out())).toMatchObject({ id: 'iss1', description: '描述\n多行', close_record: { changelog_id: 'log-1', knowledge_id: 'page-1' } });

    vi.stubEnv('KB_OUTPUT', 'legacy');
    const legacy = makeIo();
    expect(await main(['node', 'kb', '--server', base, ...args], legacy.io)).toBe(0);
    expect(legacy.out()).toContain('已完成: iss1');
    expect(legacy.out()).toContain('收尾记录: changelog=log-1 knowledge=page-1');
  });
});

describe('comment', () => {
  it('未设 KB_AGENT → POST 体 {content, agent_id: "kb-cli"}；输出短回执', async () => {
    handler = (m, u, body) => {
      if (m === 'POST' && u === '/api/issues/iss1/comments')
        return {
          status: 200,
          body: { comment: { id: 'c9', issue_id: 'iss1', author: 'user', content: (body as { content: string }).content, ts: 7 }, woke: true },
        };
      // MOJI-GUARD 回读：真实服务端会把落库正文按原样读回
      if (m === 'GET' && u === '/api/issues/iss1/comments/c9') return { status: 200, body: { content: '你好 世界' } };
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'comment', 'iss1', '你好 世界'], t.io);
    expect(code).toBe(0);
    expect(calls[0]).toEqual({ method: 'POST', url: '/api/issues/iss1/comments', body: { content: '你好 世界', agent_id: 'kb-cli' } });
    expect(t.out()).toBe('OK comment | issue_id=iss1 | comment_id=c9 | woke=true\n');
  });

  it('KB_AGENT 置位 → POST 体带 agent_id（服务端作者记为 agent:<KB_AGENT>）', async () => {
    handler = (m, u, body) => {
      if (m === 'POST' && u === '/api/issues/iss1/comments')
        return { status: 200, body: { comment: { ...COMMENTS[0]!, author: 'agent:coder-bot', content: (body as { content: string }).content }, woke: false } };
      if (m === 'GET' && u === '/api/issues/iss1/comments/c1') return { status: 200, body: { content: '进展' } };
      return undefined;
    };
    const t = makeIo();
    process.env.KB_AGENT = 'coder-bot';
    try {
      const code = await main(['node', 'kb', '--server', base, 'comment', 'iss1', '进展'], t.io);
      expect(code).toBe(0);
      expect(calls[0]?.body).toEqual({ content: '进展', agent_id: 'coder-bot' });
      expect(t.out()).toBe('OK comment | issue_id=iss1 | comment_id=c1 | woke=false\n');
    } finally {
      delete process.env.KB_AGENT;
    }
  });

  it('woke=false 提示已写入下次读取可见（KB-SRVMSG N-05）', async () => {
    handler = (m, u) => {
      if (m === 'POST' && u === '/api/issues/iss1/comments') return { status: 200, body: { comment: { ...COMMENTS[0]!, id: 'c8', content: '进展' }, woke: false } };
      if (m === 'GET' && u === '/api/issues/iss1/comments/c8') return { status: 200, body: { content: '进展' } };
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'comment', 'iss1', '进展'], t.io);
    expect(code).toBe(0);
    expect(t.out()).toBe('OK comment | issue_id=iss1 | comment_id=c8 | woke=false\n');
  });

  it('图片评论先上传原始字节，再以幂等键绑定附件；短回执保留未验证提示', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agentboard-cli-image-'));
    const imagePath = join(dir, 'screen.png');
    writeFileSync(imagePath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    handler = (m, u) => {
      if (m === 'GET' && u === '/api/issues/iss1') return { status: 200, body: { workspace_id: 'ws1' } };
      if (m === 'POST' && u === '/api/workspaces/ws1/attachments') return { status: 201, body: { id: 'attachment-1' } };
      if (m === 'POST' && u === '/api/issues/iss1/comments') return {
        status: 200,
        body: { comment: { ...COMMENTS[0]!, id: 'c-image' }, woke: false, warning: 'IMAGE_DELIVERY_UNVERIFIED' },
      };
      return undefined;
    };
    const t = makeIo();
    try {
      const code = await main([
        'node', 'kb', '--server', base, 'comment', 'iss1', '--image', imagePath, '--request-id', '44444444-4444-4444-8444-444444444444',
      ], t.io);
      expect(code).toBe(0);
      expect(calls.map(({ method, url }) => [method, url])).toEqual([
        ['GET', '/api/issues/iss1'],
        ['POST', '/api/workspaces/ws1/attachments'],
        ['POST', '/api/issues/iss1/comments'],
      ]);
      expect(calls[1]?.headers).toMatchObject({ contentType: 'image/png', fileName: 'screen.png' });
      expect(calls[2]?.body).toEqual({ content: '', agent_id: 'kb-cli', attachment_ids: ['attachment-1'], workspace_id: 'ws1' });
      expect(calls[2]?.headers?.requestId).toBe('44444444-4444-4444-8444-444444444444');
      expect(t.out()).toBe('OK comment | issue_id=iss1 | comment_id=c-image | woke=false\n');
      expect(t.err()).toContain('WARNING IMAGE_DELIVERY_UNVERIFIED 图片已保存；图片交付能力未验证');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('--stdin 中文/多行不损坏（体 content 精确往返）', async () => {
    const stdinText = '第一行：开工\n第二行：中文与空格保持 🙂\n第三行\n';
    handler = (m, u) => {
      if (m === 'POST' && u === '/api/issues/iss1/comments')
        return { status: 200, body: { comment: { id: 'c10', issue_id: 'iss1', author: 'user', content: 'echo', ts: 7 }, woke: true } };
      if (m === 'GET' && u === '/api/issues/iss1/comments/c10') return { status: 200, body: { content: stdinText } };
      return undefined;
    };
    const t = makeIo(stdinText);
    const code = await main(['node', 'kb', '--server', base, 'comment', 'iss1', '--stdin'], t.io);
    expect(code).toBe(0);
    expect(calls[0]).toEqual({ method: 'POST', url: '/api/issues/iss1/comments', body: { content: stdinText, agent_id: 'kb-cli' } });
    expect(t.out()).toBe('OK comment | issue_id=iss1 | comment_id=c10 | woke=true\n');
  });

  it('comment raw-json and legacy keep their previous output shapes', async () => {
    const result = { comment: { id: 'c-mode', issue_id: 'iss1', author: 'user', content: 'body', ts: 7 }, woke: false };
    handler = (m, u) => {
      if (m === 'POST' && u === '/api/issues/iss1/comments') return { status: 200, body: result };
      if (m === 'GET' && u === '/api/issues/iss1/comments/c-mode') return { status: 200, body: { content: 'body' } };
      return undefined;
    };
    const raw = makeIo();
    expect(await main(['node', 'kb', '--server', base, '--raw-json', 'comment', 'iss1', 'body'], raw.io)).toBe(0);
    expect(JSON.parse(raw.out())).toEqual(result);

    vi.stubEnv('KB_OUTPUT', 'legacy');
    const legacy = makeIo();
    expect(await main(['node', 'kb', '--server', base, 'comment', 'iss1', 'body'], legacy.io)).toBe(0);
    expect(legacy.out()).toBe('评论已写入: c-mode\n评论已写入，对方下次读取时可见\n');
  });

  it('text 与 --stdin 同时给 → 退出码 1；两者都缺 → 退出码 1', async () => {
    const both = makeIo('stdin 内容');
    const code1 = await main(['node', 'kb', '--server', base, 'comment', 'iss1', '文字', '--stdin'], both.io);
    expect(code1).toBe(1);
    expect(calls).toHaveLength(0);
    expect(both.err()).toContain('二选一');

    const none = makeIo();
    const code2 = await main(['node', 'kb', '--server', base, 'comment', 'iss1'], none.io);
    expect(code2).toBe(1);
    expect(none.err()).toContain('缺少评论内容');
  });
});

describe('done / fail', () => {
  it('done：POST 体 {agent_id, notes}，输出待验收', async () => {
    handler = (m, u) =>
      m === 'POST' && u === '/api/issues/iss1/done'
        ? { status: 200, body: { ...ISSUE, status: '待验收', claimed_by: null } }
        : undefined;
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'done', 'iss1', '--notes', '已完成并自测'], t.io);
    expect(code).toBe(0);
    expect(calls[0]).toEqual({
      method: 'POST',
      url: '/api/issues/iss1/done',
      body: {
        agent_id: 'kb-cli',
        notes: '已完成并自测',
        scope_paths: ['.agentboard/snapshot', '.agentboard/.gitignore', '.agentboard/README.md'],
        client: 'cli',
        changelog_ack: false,
      },
    });
    expect(t.out()).toContain('status=待验收');
  });

  it('OPT-08 done 输出自带 status/占用者，与回读一致', async () => {
    handler = (m, u) =>
      m === 'POST' && u === '/api/issues/iss1/done'
        ? { status: 200, body: { ...ISSUE, status: '待验收', claimed_by: null } }
        : undefined;
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'done', 'iss1', '--notes', 'ok'], t.io);
    expect(code).toBe(0);
    expect(t.out()).toBe('OK done id=iss1 | status=待验收 | owner=- | commit=- | changelog_id=- | decision_id=- | pending=-\n');
  });

  it('done raw-json 与 legacy 保持完整对象和原文本', async () => {
    const completed = { ...ISSUE, status: '待验收', claimed_by: null };
    handler = (m, u) => m === 'POST' && u === '/api/issues/iss1/done' ? { status: 200, body: completed } : undefined;
    const raw = makeIo();
    expect(await main(['node', 'kb', '--server', base, '--raw-json', 'done', 'iss1'], raw.io)).toBe(0);
    expect(JSON.parse(raw.out())).toEqual(completed);

    vi.stubEnv('KB_OUTPUT', 'legacy');
    const legacy = makeIo();
    expect(await main(['node', 'kb', '--server', base, 'done', 'iss1'], legacy.io)).toBe(0);
    expect(legacy.out()).toBe('已完成: iss1\n状态: 待验收（占用已释放，notes 落评论流）\n占用者: （未占用）\n');
  });

  it('OPT-08 完成后状态不符：报错退出 1，不打印已完成', async () => {
    handler = (m, u) =>
      m === 'POST' && u === '/api/issues/iss1/done' ? { status: 200, body: { ...ISSUE, status: '进行中' } } : undefined;
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'done', 'iss1'], t.io);
    expect(code).toBe(1);
    expect(t.err()).toContain('完成后状态异常');
    expect(t.out()).not.toContain('已完成');
  });

  it('OPT-09 close-record：先写 changelog 再 done，notes 与输出带两 id', async () => {
    handler = (m, u) => {
      if (m === 'GET' && u === '/api/issues/iss1') return { status: 200, body: { ...ISSUE, status: '进行中' } };
      if (m === 'GET' && u.startsWith('/api/knowledge/resolve')) return { status: 200, body: { id: 'page-1' } };
      if (m === 'POST' && u === '/api/workspaces/ws1/changelog') return { status: 201, body: { id: 'log-1' } };
      if (m === 'POST' && u === '/api/issues/iss1/done') return { status: 200, body: { ...ISSUE, status: '待验收', claimed_by: null } };
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'done', 'iss1', '--notes', '改完', '--close-record', '--changelog-title', '日志标题', '--type', '调整', '--knowledge-page', 'page-1'], t.io);
    expect(code).toBe(0);
    expect(calls.map(c => `${c.method} ${c.url}`)).toEqual([
      'GET /api/issues/iss1',
      'GET /api/knowledge/resolve?scope=both&workspace_id=ws1&ref=page-1',
      'POST /api/workspaces/ws1/changelog',
      'POST /api/issues/iss1/done',
    ]);
    expect(calls[2]!.body as Record<string, unknown>).toMatchObject({ title: '日志标题', change_type: '调整', body_md: '改完' });
    expect((calls[3]!.body as { notes: string }).notes).toContain('close-record: changelog=log-1 knowledge=page-1');
    expect(t.out()).toContain('changelog_id=log-1');
  });

  it('OPT-09 close-record：changelog 失败 → done 不执行、退出 1', async () => {
    handler = (m, u) => {
      if (m === 'GET' && u === '/api/issues/iss1') return { status: 200, body: { ...ISSUE, status: '进行中' } };
      if (m === 'POST' && u === '/api/workspaces/ws1/changelog') return { status: 500, body: { error: { code: 'INTERNAL', message: '日志写失败' } } };
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'done', 'iss1', '--close-record', '--changelog-title', 't', '--type', '修复'], t.io);
    expect(code).toBe(1);
    expect(calls.some(c => c.url.endsWith('/done'))).toBe(false);
    expect(t.err()).toContain('changelog 未创建，done 未执行');
  });

  it('OPT-09 close-record：done 失败 → 报部分完成（changelog 已建）', async () => {
    handler = (m, u) => {
      if (m === 'GET' && u === '/api/issues/iss1') return { status: 200, body: { ...ISSUE, status: '进行中' } };
      if (m === 'POST' && u === '/api/workspaces/ws1/changelog') return { status: 201, body: { id: 'log-2' } };
      if (m === 'POST' && u === '/api/issues/iss1/done') return { status: 409, body: { error: { code: 'CONFLICT', message: '未被占用' } } };
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'done', 'iss1', '--close-record', '--changelog-title', 't', '--type', '修复'], t.io);
    expect(code).toBe(2);
    expect(t.err()).toContain('changelog log-2 已保留：done 未确认成功');
  });

  it('OPT-09 close-record：缺 --changelog-title / --type → 退出 1 且零请求', async () => {
    const t = makeIo();
    expect(await main(['node', 'kb', '--server', base, 'done', 'iss1', '--close-record'], t.io)).toBe(1);
    expect(t.err()).toContain('--changelog-title');
    const t2 = makeIo();
    expect(await main(['node', 'kb', '--server', base, 'done', 'iss1', '--close-record', '--changelog-title', 't'], t2.io)).toBe(1);
    expect(t2.err()).toContain('--type');
    expect(calls).toHaveLength(0);
  });

  it('OPT-09 close-record：同一 --request-id 重试时 changelog 幂等键稳定且不与 done 键相同', async () => {
    handler = (m, u) => {
      if (m === 'GET' && u === '/api/issues/iss1') return { status: 200, body: { ...ISSUE, status: '进行中' } };
      if (m === 'POST' && u === '/api/workspaces/ws1/changelog') return { status: 201, body: { id: 'log-3' } };
      if (m === 'POST' && u === '/api/issues/iss1/done') return { status: 200, body: { ...ISSUE, status: '待验收', claimed_by: null } };
      return undefined;
    };
    const rid = '11111111-2222-4333-8444-555555555555';
    const runOnce = async (): Promise<string[]> => {
      const before = keyLog.length;
      const t = makeIo();
      expect(await main(['node', 'kb', '--server', base, 'done', 'iss1', '--close-record', '--changelog-title', 't', '--type', '修复', '--request-id', rid], t.io)).toBe(0);
      return keyLog.slice(before).filter(Boolean);
    };
    const first = await runOnce();
    const second = await runOnce();
    expect(first).toHaveLength(2);
    expect(first[0]).not.toBe(rid);
    expect(first[1]).toBe(rid);
    expect(second[0]).toBe(first[0]);
  });

  it('done 无业务 scope：只声明看板快照路径', async () => {
    handler = (m, u) =>
      m === 'POST' && u === '/api/issues/iss1/done'
        ? { status: 200, body: { ...ISSUE, status: '待验收' } }
        : undefined;
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'done', 'iss1'], t.io);
    expect(code).toBe(0);
    expect(calls[0]?.body).toEqual({
      agent_id: 'kb-cli',
      scope_paths: ['.agentboard/snapshot', '.agentboard/.gitignore', '.agentboard/README.md'],
      client: 'cli',
      changelog_ack: false,
    });
    // 服务端没给 hint 时不打印提示行
    expect(t.out()).not.toContain('提示:');
  });

  it('done --scope：多次与逗号分隔都并入 scope_paths（提交范围声明）', async () => {
    handler = (m, u) =>
      m === 'POST' && u === '/api/issues/iss1/done'
        ? { status: 200, body: { ...ISSUE, status: '待验收' } }
        : undefined;
    const t = makeIo();
    const code = await main(
      ['node', 'kb', '--server', base, 'done', 'iss1', '--scope', 'apps/server/src', '--scope', 'packages/cli/a.ts,packages/cli/b.ts'],
      t.io,
    );
    expect(code).toBe(0);
    expect(calls[0]?.body).toEqual({ agent_id: 'kb-cli', scope_paths: ['apps/server/src', 'packages/cli/a.ts', 'packages/cli/b.ts'], client: 'cli', changelog_ack: false });
    expect((calls[0]?.body as { scope_paths: string[] }).scope_paths).not.toContain('.agentboard/snapshot');
  });

  it('done --scope 值含空格：stderr 警告提示改重复传参（PowerShell 逗号串陷阱）', async () => {
    handler = (m, u) => (m === 'POST' && u === '/api/issues/iss1/done' ? { status: 200, body: { ...ISSUE, status: '待验收' } } : undefined);
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'done', 'iss1', '--scope', 'a.txt b.txt'], t.io);
    expect(code).toBe(0);
    expect(t.err()).toContain('--scope 值含空格');
    expect(t.err()).toContain('重复传参');
    expect(calls[0]?.body).toEqual({ agent_id: 'kb-cli', scope_paths: ['a.txt b.txt'], client: 'cli', changelog_ack: false });
  });

  it('done --all：显式声明工作区根并入 scope_paths（默认不纳入卡外改动）', async () => {
    handler = (m, u) => (m === 'POST' && u === '/api/issues/iss1/done' ? { status: 200, body: { ...ISSUE, status: '待验收' } } : undefined);
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'done', 'iss1', '--all'], t.io);
    expect(code).toBe(0);
    expect(calls[0]?.body).toEqual({
      agent_id: 'kb-cli',
      scope_paths: ['.agentboard/snapshot', '.agentboard/.gitignore', '.agentboard/README.md', '.'],
      client: 'cli',
      changelog_ack: false,
    });
  });

  it('done agent-v1 不带知识建议正文，只输出状态回执', async () => {
    handler = (m, u) =>
      m === 'POST' && u === '/api/issues/iss1/done'
        ? {
          status: 200,
          body: {
            ...ISSUE, status: '待验收',
            knowledge_hint: { suggested_slug: 'handoff-iss1', scope: 'workspace', message: '本任务还没有写知识页。建议：kb knowledge create …' },
          },
        }
        : undefined;
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'done', 'iss1'], t.io);
    expect(code).toBe(0);
    expect(t.out()).toBe('OK done id=iss1 | status=待验收 | owner=- | commit=- | changelog_id=- | decision_id=- | pending=-\n');
  });

  it('fail：POST 体 {agent_id, reason}，输出待规划；缺 --reason → 退出码 1', async () => {
    handler = (m, u) =>
      m === 'POST' && u === '/api/issues/iss1/fail'
        ? { status: 200, body: { ...ISSUE, status: '待规划' } }
        : undefined;
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'fail', 'iss1', '--reason', '依赖缺失'], t.io);
    expect(code).toBe(0);
    expect(calls[0]).toEqual({
      method: 'POST',
      url: '/api/issues/iss1/fail',
      body: { agent_id: 'kb-cli', reason: '依赖缺失' },
    });
    expect(t.out()).toBe('OK fail id=iss1 | status=待规划 | owner=- | decision_id=-\n');

    const missing = makeIo();
    const code2 = await main(['node', 'kb', '--server', base, 'fail', 'iss1'], missing.io);
    expect(code2).toBe(1);
    expect(calls).toHaveLength(1);
  });

  it('fail raw-json 与 legacy 保持完整对象和原文本', async () => {
    const failed = { ...ISSUE, status: '待规划', claimed_by: null };
    handler = (m, u) => m === 'POST' && u === '/api/issues/iss1/fail' ? { status: 200, body: failed } : undefined;
    const raw = makeIo();
    expect(await main(['node', 'kb', '--server', base, '--raw-json', 'fail', 'iss1', '--reason', '依赖缺失'], raw.io)).toBe(0);
    expect(JSON.parse(raw.out())).toEqual(failed);

    vi.stubEnv('KB_OUTPUT', 'legacy');
    const legacy = makeIo();
    expect(await main(['node', 'kb', '--server', base, 'fail', 'iss1', '--reason', '依赖缺失'], legacy.io)).toBe(0);
    expect(legacy.out()).toBe('已标记失败: iss1\n状态: 待规划（占用已释放，reason 落评论流）\n');
  });
});

describe('create-space / create-issue', () => {
  it('create-space：POST 体 {name, path}，只输出短回执', async () => {
    handler = (m, u, body) =>
      m === 'POST' && u.split('?')[0] === '/api/workspaces'
        ? {
            status: 200,
            body: {
              id: 'ws2',
              name: (body as { name: string }).name,
              path: (body as { path: string }).path,
              created_at: 9,
            },
          }
        : undefined;
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'create-space', '新空间', 'D:/ws/new'], t.io);
    expect(code).toBe(0);
    expect(calls[0]).toEqual({ method: 'POST', url: '/api/workspaces', body: { name: '新空间', path: 'D:/ws/new' } });
    expect(t.out()).toBe('OK create-space | id=ws2\n');
  });

  it('create-space --raw-json 输出原始 Workspace', async () => {
    const created = { id: 'ws2', name: '新空间', path: 'D:/ws/new', created_at: 9 };
    handler = (m, u) => (m === 'POST' && u.split('?')[0] === '/api/workspaces' ? { status: 200, body: created } : undefined);
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, '--raw-json', 'create-space', '新空间', 'D:/ws/new'], t.io);
    expect(code).toBe(0);
    expect(JSON.parse(t.out())).toEqual(created);
  });

  it('create-issue 按名称解析（GET workspaces 命中）→ POST 体 workspace_id 为 id + 短回执', async () => {
    handler = (m, u, body) => {
      if (m === 'GET' && u.split('?')[0] === '/api/workspaces') return { status: 200, body: [WS] };
      if (m === 'POST' && u === '/api/issues')
        return { status: 200, body: { ...ISSUE, title: (body as { title: string }).title } };
      // MOJI-GUARD 回读：落库文本按提交原文应答
      if (m === 'GET' && u === '/api/issues/iss1') return { status: 200, body: { ...ISSUE, title: '实现导出', description: '正文与验收' } };
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'create-issue', '前端', '实现导出', '-d', '正文与验收'], t.io);
    expect(code).toBe(0);
    expect(calls[0]).toEqual({ method: 'GET', url: '/api/workspaces?include_archived=true', body: undefined });
    expect(calls[1]).toEqual({ method: 'POST', url: '/api/issues', body: { workspace_id: 'ws1', title: '实现导出', description: '正文与验收' } });
    expect(t.out()).toBe('OK create | id=iss1 | status=待规划 | replayed=false\n');
  });

  it('create-issue 传 id 同样可用；--raw-json 输出原始 Issue', async () => {
    handler = (m, u) => {
      if (m === 'GET' && u.split('?')[0] === '/api/workspaces') return { status: 200, body: [WS] };
      if (m === 'POST' && u === '/api/issues') return { status: 200, body: ISSUE };
      if (m === 'GET' && u === '/api/issues/iss1') return { status: 200, body: { ...ISSUE, title: '实现导出', description: '正文与验收' } };
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, '--raw-json', 'create-issue', 'ws1', '实现导出', '-d', '正文与验收'], t.io);
    expect(code).toBe(0);
    expect(calls[1]?.body).toEqual({ workspace_id: 'ws1', title: '实现导出', description: '正文与验收' });
    // KB-CLI-1：JSON 模式输出带 replayed 字段（非重放 = false）
    expect(JSON.parse(t.out())).toEqual({ ...ISSUE, replayed: false });
  });

  it('create-space and create-issue legacy keep the previous human-readable output', async () => {
    handler = (m, u, body) => {
      if (m === 'POST' && u.split('?')[0] === '/api/workspaces') return { status: 201, body: { id: 'ws2', name: (body as { name: string }).name, path: (body as { path: string }).path, created_at: 9 } };
      if (m === 'GET' && u.split('?')[0] === '/api/workspaces') return { status: 200, body: [WS] };
      if (m === 'POST' && u === '/api/issues') return { status: 201, body: { ...ISSUE, title: (body as { title: string }).title } };
      if (m === 'GET' && u === '/api/issues/iss1') return { status: 200, body: { ...ISSUE, title: '实现导出', description: '正文与验收' } };
      return undefined;
    };
    vi.stubEnv('KB_OUTPUT', 'legacy');
    const space = makeIo();
    expect(await main(['node', 'kb', '--server', base, 'create-space', '新空间', 'D:/ws/new'], space.io)).toBe(0);
    expect(space.out()).toBe('已创建工作空间: ws2 新空间（D:/ws/new）\n');

    const issue = makeIo();
    expect(await main(['node', 'kb', '--server', base, 'create-issue', '前端', '实现导出', '-d', '正文与验收'], issue.io)).toBe(0);
    expect(issue.out()).toBe('已创建任务: iss1 实现导出\n状态: 待规划\n优先级: 高\n标签: p1\n父卡: （根任务）\n截止: （未设置）\n');
  });

  it('move returns only target and parent ids by default; raw-json and legacy keep prior output', async () => {
    const moved = { ...ISSUE, parent_issue_id: null };
    handler = (m, u) => {
      if (m === 'GET' && u === '/api/issues/iss1') return { status: 200, body: ISSUE };
      if (m === 'PATCH' && u === '/api/issues/iss1') return { status: 200, body: moved };
      return undefined;
    };
    const args = ['move-issue', 'iss1', '--root'];
    const agent = makeIo();
    expect(await main(['node', 'kb', '--server', base, ...args], agent.io)).toBe(0);
    expect(agent.out()).toBe('OK move | id=iss1 | parent_id=-\n');

    const raw = makeIo();
    expect(await main(['node', 'kb', '--server', base, '--raw-json', ...args], raw.io)).toBe(0);
    expect(JSON.parse(raw.out())).toEqual(moved);

    vi.stubEnv('KB_OUTPUT', 'legacy');
    const legacy = makeIo();
    expect(await main(['node', 'kb', '--server', base, ...args], legacy.io)).toBe(0);
    expect(legacy.out()).toBe('已移动任务: iss1 实现登录\n父任务: （根任务）\n');
  });

  it('create-issue 未命中 → 退出码 1 + stderr 工作空间不存在，不发 POST', async () => {
    handler = (m, u) => (m === 'GET' && u.split('?')[0] === '/api/workspaces' ? { status: 200, body: [WS] } : undefined);
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'create-issue', '不存在', '实现导出', '-d', '正文与验收'], t.io);
    expect(code).toBe(1);
    expect(t.err()).toContain('工作空间不存在: 不存在');
    expect(calls.map((c) => c.method)).toEqual(['GET']);
  });

  it('create-issue 选项透传：description / priority / labels 逗号拆分（去空格）', async () => {
    handler = (m, u) => {
      if (m === 'GET' && u.split('?')[0] === '/api/workspaces') return { status: 200, body: [WS] };
      if (m === 'POST' && u === '/api/issues') return { status: 200, body: ISSUE };
      if (m === 'GET' && u === '/api/issues/iss1') return { status: 200, body: { ...ISSUE, title: '实现导出', description: '含 空格描述' } };
      return undefined;
    };
    const t = makeIo();
    const code = await main(
      ['node', 'kb', '--server', base, 'create-issue', '前端', '实现导出', '-d', '含 空格描述', '-p', '高', '-l', 'a, b,c'],
      t.io,
    );
    expect(code).toBe(0);
    expect(calls[1]?.body).toEqual({
      workspace_id: 'ws1',
      title: '实现导出',
      description: '含 空格描述',
      priority: '高',
      labels: ['a', 'b', 'c'],
    });
  });

  // CARD-FACE：空描述硬拒（本地先挡，不发 POST）；--allow-empty 是唯一逃生口
  it('create-issue 空描述 / 纯空白描述被拒，不发 POST', async () => {
    handler = (m, u) => (m === 'GET' && u.split('?')[0] === '/api/workspaces' ? { status: 200, body: [WS] } : undefined);
    for (const args of [[], ['-d', ''], ['-d', '   '], ['-d', '验收标准：']]) {
      const t = makeIo();
      const code = await main(['node', 'kb', '--server', base, 'create-issue', '前端', '实现导出', ...args], t.io);
      expect(code).toBe(1);
      expect(t.err()).toContain('描述不能为空');
      expect(t.err()).toContain('验收');
    }
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });

  // CREATE-STATUS：--status 仅「待规划」「待验收」；待验收必须同时填验收标准
  it('create-issue --status 待验收 + -d 透传初始状态；缺失验收标准或非法状态本地拒绝且不发 POST', async () => {
    handler = (m, u, body) => {
      if (m === 'GET' && u.split('?')[0] === '/api/workspaces') return { status: 200, body: [WS] };
      if (m === 'POST' && u === '/api/issues') return { status: 200, body: { ...ISSUE, status: (body as { status?: string }).status ?? ISSUE.status } };
      if (m === 'GET' && u === '/api/issues/iss1') return { status: 200, body: { ...ISSUE, title: '记录型卡', description: '验收标准：可查' } };
      return undefined;
    };
    const ok = makeIo();
    expect(await main(['node', 'kb', '--server', base, 'create-issue', '前端', '记录型卡', '-d', '验收标准：可查', '--status', '待验收'], ok.io)).toBe(0);
    expect(calls[1]?.body).toEqual({ workspace_id: 'ws1', title: '记录型卡', description: '验收标准：可查', status: '待验收' });
    expect(ok.out()).toContain('status=待验收');

    for (const args of [['--status', '待验收'], ['--allow-empty', '--status', '待验收'], ['--status', '进行中', '-d', '正文'], ['--status', '已关闭', '-d', '正文']]) {
      const t = makeIo();
      expect(await main(['node', 'kb', '--server', base, 'create-issue', '前端', '非法状态卡', ...args], t.io)).toBe(1);
      expect(t.err()).toMatch(/验收标准|仅支持「待规划」和「待验收」/);
    }
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });

  it('create-issue --allow-empty 跳过空面校验并在回执提示', async () => {
    handler = (m, u) => {
      if (m === 'GET' && u.split('?')[0] === '/api/workspaces') return { status: 200, body: [WS] };
      if (m === 'POST' && u === '/api/issues') return { status: 200, body: ISSUE };
      if (m === 'GET' && u === '/api/issues/iss1') return { status: 200, body: { ...ISSUE, title: '纯父卡' } };
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'create-issue', '前端', '纯父卡', '--allow-empty'], t.io);
    expect(code).toBe(0);
    expect(calls[1]?.body).toEqual({ workspace_id: 'ws1', title: '纯父卡', allow_empty: true });
    expect(t.out()).toContain('OK create | id=iss1 | status=待规划 | replayed=false');
  });
});

describe('服务不可达', () => {
  it('ECONNREFUSED → 退出码 1 + stderr 看板服务未启动', async () => {
    // 先占用再关闭，拿到一个确定无监听的端口
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const port = (probe.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));

    const t = makeIo();
    const code = await main(
      ['node', 'kb', '--server', `http://127.0.0.1:${port}`, 'list-spaces'],
      t.io,
    );
    expect(code).toBe(1);
    expect(t.err()).toContain('看板服务未启动');
    expect(t.err()).toContain(`http://127.0.0.1:${port}`);
    expect(t.err()).toContain('--server');
    expect(t.err()).toContain('启动：');
    expect(t.err()).toContain('pnpm --filter @agentboard/server start');
  });

  it('非连接拒绝的网络层失败（非法端口）→ 退出码 1 + 看板服务不可达（含地址与原始 message）', async () => {
    const t = makeIo();
    const code = await main(
      ['node', 'kb', '--server', 'http://127.0.0.1:99999', 'list-spaces'],
      t.io,
    );
    expect(code).toBe(1);
    expect(t.err()).toContain('看板服务不可达');
    expect(t.err()).toContain('http://127.0.0.1:99999');
    expect(t.err()).toContain('--server 指定');
    expect(t.err()).toContain('Failed to parse URL');
  });

  it('其他非 2xx（500）→ 退出码 1 + code/message', async () => {
    handler = (m, u) =>
      m === 'GET' && u.split('?')[0] === '/api/workspaces'
        ? { status: 500, body: { error: { code: 'INTERNAL', message: '内部错误' } } }
        : undefined;
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'list-spaces'], t.io);
    expect(code).toBe(1);
    expect(t.err()).toContain('内部错误');
  });

  it('401 + 非默认 base → 退出码 1 + stderr 附 DSH web server 提示', async () => {
    handler = (m, u) =>
      m === 'GET' && u.split('?')[0] === '/api/workspaces'
        ? { status: 401, body: { error: { code: 'UNAUTHORIZED', message: 'unauthorized' } } }
        : undefined;
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'list-spaces'], t.io);
    expect(code).toBe(1);
    expect(t.err()).toContain('unauthorized');
    expect(t.err()).toContain('DSH web server');
    expect(t.err()).toContain('DSH_TASK_BOARD_PROXY_TOKEN');
    expect(t.err()).toContain('http://127.0.0.1:8787');
  });

  it('401 + 默认 base → 退出码 1 + stderr 不含 DSH 提示（真鉴权问题）', async () => {
    delete process.env.KB_SERVER;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'unauthorized' } }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch;
    try {
      const t = makeIo();
      const code = await main(['node', 'kb', 'list-spaces'], t.io);
      expect(code).toBe(1);
      expect(t.err()).toContain('unauthorized');
      expect(t.err()).not.toContain('DSH');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

// ---- kb autostart / kb shortcut（Windows 自启与桌面快捷方式） ----

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  LAUNCH_LABEL,
  SYSTEMD_UNIT_NAME,
  applyVbsConstants,
  buildBootoutArgs,
  buildBootstrapArgs,
  buildLaunchAgentPlist,
  buildRegAddArgs,
  buildRegDeleteArgs,
  buildRunValue,
  buildSystemctlDaemonReloadArgs,
  buildSystemctlDisableArgs,
  buildSystemctlEnableArgs,
  buildSystemctlIsActiveArgs,
  buildSystemctlIsEnabledArgs,
  buildSystemdUnit,
  createAutostartBackend,
  installAutostart,
  isVbsConfigured,
  ownsAutostartValue,
  parsePort,
  parseRegQueryValue,
  readVbsText,
  resolveAutostartPaths,
  resolveLaunchAgentPaths,
  resolveSystemdPaths,
  statusAutostart,
  uninstallAutostart,
  writeVbsText,
  type AutostartPaths,
  type LaunchAgentPaths,
  type Runner,
  type SystemdPaths,
} from '../src/commands/autostart.js';
import {
  buildShortcutScript,
  createShortcut,
  DESKTOP_PS,
  psQuote,
  removeShortcut,
  SHORTCUT_NAME,
} from '../src/commands/shortcut.js';

/**
 * vbs 模板：readVbsText 兼容模板（utf8）与 install 写回的已配置状态（UTF-16LE+BOM）；
 * 四常量归一化回占位符，使本文件在工作区已装/未装两种状态下都能取到占位符模板。
 */
const TEMPLATE_VBS = readVbsText(fileURLToPath(new URL('../../../scripts/agentboard.vbs', import.meta.url))).replace(
  /^Const (NODE_PATH|REPO_ROOT|LOG_DIR|PORT) = ".*"$/gm,
  'Const $1 = "%$1%"',
);

/** 临时仓库脚手架：vbs 模板 + 服务端产物 + 图标 + 独立 APPDATA（config.json） */
function scaffold(overrides: { port?: number } = {}): { paths: AutostartPaths; cleanup: () => void; repoRoot: string } {
  const root = mkdtempSync(join(tmpdir(), 'kb-autostart-'));
  const repoRoot = join(root, 'repo');
  const appData = join(root, 'appdata');
  mkdirSync(join(repoRoot, 'scripts'), { recursive: true });
  mkdirSync(join(repoRoot, 'apps', 'server', 'dist'), { recursive: true });
  mkdirSync(join(repoRoot, 'apps', 'web', 'public'), { recursive: true });
  mkdirSync(join(appData, 'AgentBoard'), { recursive: true });
  writeFileSync(join(repoRoot, 'scripts', 'agentboard.vbs'), TEMPLATE_VBS, 'utf8');
  writeFileSync(join(repoRoot, 'apps', 'server', 'dist', 'index.js'), '// built\n', 'utf8');
  writeFileSync(join(repoRoot, 'apps', 'web', 'public', 'agentboard.ico'), '// icon\n', 'utf8');
  writeFileSync(join(appData, 'AgentBoard', 'config.json'), JSON.stringify({ port: overrides.port ?? 8787 }), 'utf8');
  return {
    paths: resolveAutostartPaths(repoRoot, appData),
    repoRoot,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

interface RecordedCall { cmd: string; args: string[] }

/** 假 Runner：reg query 按预设应答，reg add/delete/其余按序回 canned；记录全部调用 */
function fakeRunner(opts: { regQueryReply?: { code: number; stdout: string; stderr?: string } } = {}): {
  runner: Runner;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const runner: Runner = async (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === 'reg.exe' && args[0] === 'query') {
      return opts.regQueryReply ? { stderr: '', ...opts.regQueryReply } : { code: 1, stdout: '', stderr: '找不到' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  return { runner, calls };
}

/** powershell 假 Runner：桌面查询回 desktop 目录，创建脚本回 lnk 路径 */
function psRunner(desktop: string): { runner: Runner; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const runner: Runner = async (cmd, args) => {
    calls.push({ cmd, args });
    const script = args[args.length - 1] ?? '';
    if (script === DESKTOP_PS) return { code: 0, stdout: `${desktop}\r\n`, stderr: '' };
    if (script.includes('WScript.Shell')) return { code: 0, stdout: join(desktop, SHORTCUT_NAME), stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  return { runner, calls };
}

describe('autostart 纯逻辑', () => {
  it('模板 vbs：四个占位符常量、未配置状态、ASCII 内容', () => {
    expect(TEMPLATE_VBS).toContain('Const NODE_PATH = "%NODE_PATH%"');
    expect(TEMPLATE_VBS).toContain('Const REPO_ROOT = "%REPO_ROOT%"');
    expect(TEMPLATE_VBS).toContain('Const LOG_DIR = "%LOG_DIR%"');
    expect(TEMPLATE_VBS).toContain('Const PORT = "%PORT%"');
    expect(isVbsConfigured(TEMPLATE_VBS)).toBe(false);
    expect(/^[\x00-\x7F]*$/.test(TEMPLATE_VBS)).toBe(true);
  });

  it('applyVbsConstants：占位符替换为已配置；重复应用（改端口 reinstall）可更新常量', () => {
    const first = applyVbsConstants(TEMPLATE_VBS, { nodePath: 'C:\\n\\node.exe', repoRoot: 'D:\\r', logDir: 'C:\\l', port: 8787 });
    expect(first).toContain('Const NODE_PATH = "C:\\n\\node.exe"');
    expect(first).toContain('Const REPO_ROOT = "D:\\r"');
    expect(first).toContain('Const LOG_DIR = "C:\\l"');
    expect(first).toContain('Const PORT = "8787"');
    expect(isVbsConfigured(first)).toBe(true);
    // 未配置守卫的哨兵串保留（检测逻辑依赖的字面量）
    expect(first).toContain('Not (NODE_PATH = "%NODE_PATH%"');
    const second = applyVbsConstants(first, { nodePath: 'C:\\n\\node.exe', repoRoot: 'D:\\r', logDir: 'C:\\l', port: 9000 });
    expect(second).toContain('Const PORT = "9000"');
    expect(isVbsConfigured(second)).toBe(true);
  });

  it('buildRunValue / reg 参数构造', () => {
    expect(buildRunValue('D:\\r\\scripts\\agentboard.vbs')).toBe('wscript.exe "D:\\r\\scripts\\agentboard.vbs" autostart');
    expect(buildRegAddArgs('V')).toEqual(['add', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', 'AgentBoard', '/t', 'REG_SZ', '/d', 'V', '/f']);
    expect(buildRegDeleteArgs()).toEqual(['delete', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', 'AgentBoard', '/f']);
  });

  it('parseRegQueryValue：REG_SZ 行取值（含中文路径）、找不到/空输出 → null', () => {
    const out = [
      '',
      'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
      '    AgentBoard    REG_SZ    wscript.exe "D:\\WorkSpaces\\任务看板\\scripts\\agentboard.vbs" autostart',
      '',
    ].join('\r\n');
    expect(parseRegQueryValue(out)).toBe('wscript.exe "D:\\WorkSpaces\\任务看板\\scripts\\agentboard.vbs" autostart');
    expect(parseRegQueryValue('ERROR: 系统找不到指定的注册表项或值。')).toBeNull();
    expect(parseRegQueryValue('')).toBeNull();
    // reg query /v 只输出目标值，取首个 REG_SZ 行即可
    const two = ['    AgentBoard    REG_SZ    wscript.exe "a\\agentboard.vbs" autostart', '    Other    REG_SZ    x'].join('\r\n');
    expect(parseRegQueryValue(two)).toBe('wscript.exe "a\\agentboard.vbs" autostart');
  });

  it('ownsAutostartValue：含 agentboard.vbs（大小写不敏感）才算自家', () => {
    expect(ownsAutostartValue('wscript.exe "D:\\x\\agentboard.vbs" autostart')).toBe(true);
    expect(ownsAutostartValue('wscript.exe "D:\\X\\AGENTBOARD.VBS" autostart')).toBe(true);
    expect(ownsAutostartValue('C:\\tools\\something.exe /run')).toBe(false);
    expect(ownsAutostartValue('')).toBe(false);
  });

  it('parsePort：合法端口、缺失/损坏/非法回缺省 8787', () => {
    expect(parsePort('{"port":9000}')).toBe(9000);
    expect(parsePort('{"dbPath":"x"}')).toBe(8787);
    expect(parsePort('not json')).toBe(8787);
    expect(parsePort('{"port":"8787"}')).toBe(8787);
    expect(parsePort('{"port":0}')).toBe(8787);
    expect(parsePort('{"port":70000}')).toBe(8787);
    expect(parsePort('{"port":8787}', 9000)).toBe(8787);
  });

  it('模板 vbs：autostart.log 引导日志（未配置回退 %APPDATA%、占位符退出、步骤错误、拉起记录）', () => {
    // 占位符未替换时日志路径仍可用（APPDATA 推导），写入 autostart.log 后退出
    expect(TEMPLATE_VBS).toContain('shell.ExpandEnvironmentStrings("%APPDATA%") & "\\AgentBoard\\logs"');
    expect(TEMPLATE_VBS).toContain('"\\autostart.log"');
    expect(TEMPLATE_VBS).toContain('Sub FailUnconfigured');
    expect(TEMPLATE_VBS).toContain('FATAL not configured (placeholders), run: kb autostart install');
    // 任何启动步骤失败记录 时间戳+mode+Err.Number+Err.Description
    expect(TEMPLATE_VBS).toContain('Sub LogErrStep');
    expect(TEMPLATE_VBS).toContain('" ERROR step=[" & stepName & "] Err=" & Err.Number & " Desc=" & Err.Description');
    // 成功拉起写 launched pid/time 行
    expect(TEMPLATE_VBS).toContain('" launched pid=" & FindServerPid() & " time=" & NowStamp()');
  });

  it('readVbsText/writeVbsText：UTF-16LE BOM 写读回环（中文路径）；无 BOM 回 utf8', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kb-vbs-'));
    const p = join(dir, 'agentboard.vbs');
    try {
      writeVbsText(p, 'Const REPO_ROOT = "D:\\WorkSpaces\\任务看板"\r\n');
      const raw = readFileSync(p);
      expect(raw[0]).toBe(0xff);
      expect(raw[1]).toBe(0xfe);
      expect(readVbsText(p)).toBe('Const REPO_ROOT = "D:\\WorkSpaces\\任务看板"\r\n');
      writeFileSync(p, 'plain utf8 中文模板', 'utf8');
      expect(readVbsText(p)).toBe('plain utf8 中文模板');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('autostart install / uninstall（假 Runner + 临时仓库）', () => {
  it('install：写 vbs 常量（含 config 端口）+ reg add 一次；输出含日志与端口提示', async () => {
    const env = scaffold({ port: 9123 });
    const { runner, calls } = fakeRunner();
    const t = makeIo();
    try {
      await installAutostart(t.io, { runner, paths: env.paths, nodePath: 'C:\\n\\node.exe', platform: 'win32' });
      const add = calls.filter((c) => c.cmd === 'reg.exe' && c.args[0] === 'add');
      expect(add).toHaveLength(1);
      const dIdx = add[0]!.args.indexOf('/d');
      expect(add[0]!.args[dIdx + 1]).toBe(`wscript.exe "${join(env.repoRoot, 'scripts', 'agentboard.vbs')}" autostart`);
      const vbs = readVbsText(env.paths.vbsPath);
      expect(vbs).toContain('Const NODE_PATH = "C:\\n\\node.exe"');
      expect(vbs).toContain(`Const REPO_ROOT = "${env.repoRoot}"`);
      expect(vbs).toContain('Const PORT = "9123"');
      expect(isVbsConfigured(vbs)).toBe(true);
      // install 写回固定 UTF-16LE + BOM（wscript 无 BOM 按 ANSI 码页解码，中文路径会乱码）
      const raw = readFileSync(env.paths.vbsPath);
      expect(raw[0]).toBe(0xff);
      expect(raw[1]).toBe(0xfe);
      expect(t.out()).toContain('已安装开机自启');
      expect(t.out()).toContain(`log=${env.paths.logFile.split('\\').join('\\\\')}`);
      expect(t.out()).toContain('改端口');
    } finally {
      env.cleanup();
    }
  });

  it('install 幂等：Run 键同值 → 不再 reg add，但 vbs 常量仍刷新（改端口 reinstall 生效）', async () => {
    const env = scaffold({ port: 9000 });
    const desired = `wscript.exe "${join(env.repoRoot, 'scripts', 'agentboard.vbs')}" autostart`;
    const stdout = `HKEY_CURRENT_USER\\...\\Run\r\n    AgentBoard    REG_SZ    ${desired}\r\n`;
    const { runner, calls } = fakeRunner({ regQueryReply: { code: 0, stdout } });
    const t = makeIo();
    try {
      await installAutostart(t.io, { runner, paths: env.paths, nodePath: 'C:\\n\\node.exe', platform: 'win32' });
      expect(calls.filter((c) => c.cmd === 'reg.exe' && c.args[0] === 'add')).toHaveLength(0);
      expect(t.out()).toContain('已安装');
      expect(readVbsText(env.paths.vbsPath)).toContain('Const PORT = "9000"');
    } finally {
      env.cleanup();
    }
  });

  it('install 前置：服务未构建报错并提示 corepack pnpm -r build', async () => {
    const env = scaffold();
    const { runner } = fakeRunner();
    const t = makeIo();
    try {
      rmSync(env.paths.serverEntry, { force: true });
      await expect(installAutostart(t.io, { runner, paths: env.paths, platform: 'win32' })).rejects.toThrow('corepack pnpm -r build');
    } finally {
      env.cleanup();
    }
  });

  it('uninstall：自家值 → reg delete；异值不动并报错；未装提示', async () => {
    const env = scaffold();
    const own = `wscript.exe "${join(env.repoRoot, 'scripts', 'agentboard.vbs')}" autostart`;
    const t1 = makeIo();
    const r1 = fakeRunner({ regQueryReply: { code: 0, stdout: `    AgentBoard    REG_SZ    ${own}\r\n` } });
    await uninstallAutostart(t1.io, { runner: r1.runner, paths: env.paths, platform: 'win32' });
    expect(r1.calls.filter((c) => c.cmd === 'reg.exe' && c.args[0] === 'delete')).toHaveLength(1);
    expect(t1.out()).toContain('已移除');

    const t2 = makeIo();
    const r2 = fakeRunner({ regQueryReply: { code: 0, stdout: '    AgentBoard    REG_SZ    C:\\other\\tool.exe /run\r\n' } });
    await expect(uninstallAutostart(t2.io, { runner: r2.runner, paths: env.paths, platform: 'win32' })).rejects.toThrow('未删除');
    expect(r2.calls.filter((c) => c.cmd === 'reg.exe' && c.args[0] === 'delete')).toHaveLength(0);

    const t3 = makeIo();
    const r3 = fakeRunner();
    await uninstallAutostart(t3.io, { runner: r3.runner, paths: env.paths, platform: 'win32' });
    expect(t3.out()).toContain('未安装');
    env.cleanup();
  });
});

describe('autostart status（mock HTTP + 假 Runner）', () => {
  function ctx(io: ReturnType<typeof makeIo>['io'], json = false) {
    return { base: '', outputMode: json ? ('raw-json' as const) : ('legacy' as const), json, agentId: 't', allowCrossWorkspace: false, io };
  }

  it('已装 + 服务可达：值、可达与版本、日志路径', async () => {
    const env = scaffold({ port: Number(base.split(':').pop()) });
    handler = (m, u) =>
      m === 'GET' && u === '/api/version'
        ? { status: 200, body: { name: 'agentboard-server', version: '0.1.0' }, headers: { [SERVER_VERSION_HEADER]: CLI_VERSION } }
        : undefined;
    const { runner } = fakeRunner({ regQueryReply: { code: 0, stdout: '    AgentBoard    REG_SZ    wscript.exe "D:\\x\\agentboard.vbs" autostart\r\n' } });
    const t = makeIo();
    try {
      await statusAutostart(ctx(t.io), { runner, paths: env.paths, platform: 'win32' });
      expect(t.out()).toContain('自启: 已安装');
      expect(t.out()).toContain('agentboard.vbs');
      expect(t.out()).toContain('服务: 可达');
      expect(t.out()).toContain('0.1.0');
      expect(t.out()).toContain(env.paths.logFile);
    } finally {
      env.cleanup();
    }
  });

  it('未装 + 服务不可达（端口无监听）', async () => {
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const deadPort = (probe.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    const env = scaffold({ port: deadPort });
    const { runner } = fakeRunner();
    const t = makeIo();
    try {
      await statusAutostart(ctx(t.io), { runner, paths: env.paths, platform: 'win32' });
      expect(t.out()).toContain('自启: 未安装');
      expect(t.out()).toContain('服务: 不可达');
      expect(t.out()).toContain(`http://127.0.0.1:${deadPort}`);
    } finally {
      env.cleanup();
    }
  });

  it('--json：结构化输出 installed/value/reachable/log', async () => {
    const env = scaffold({ port: Number(base.split(':').pop()) });
    handler = (m, u) =>
      m === 'GET' && u === '/api/version'
        ? { status: 200, body: { name: 'agentboard-server', version: '0.1.0' }, headers: { [SERVER_VERSION_HEADER]: CLI_VERSION } }
        : undefined;
    const { runner } = fakeRunner({ regQueryReply: { code: 0, stdout: '    AgentBoard    REG_SZ    V1\r\n' } });
    const t = makeIo();
    try {
      await statusAutostart(ctx(t.io, true), { runner, paths: env.paths, platform: 'win32' });
      const data = JSON.parse(t.out()) as { autostart: { installed: boolean; value: string }; service: { reachable: boolean; version: string }; log: string };
      expect(data.autostart.installed).toBe(true);
      expect(data.autostart.value).toBe('V1');
      expect(data.service.reachable).toBe(true);
      expect(data.service.version).toBe('0.1.0');
      expect(data.log).toBe(env.paths.logFile);
    } finally {
      env.cleanup();
    }
  });
});

/** 临时 mac 仓库脚手架：home + 服务端产物 + ~/.config/AgentBoard/config.json */
function scaffoldLaunch(overrides: { port?: number } = {}): { paths: LaunchAgentPaths; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'kb-launchd-'));
  const home = join(root, 'home');
  const repoRoot = join(root, 'repo');
  mkdirSync(join(repoRoot, 'apps', 'server', 'dist'), { recursive: true });
  mkdirSync(join(home, '.config', 'AgentBoard'), { recursive: true });
  writeFileSync(join(repoRoot, 'apps', 'server', 'dist', 'index.js'), '// built\n', 'utf8');
  writeFileSync(join(home, '.config', 'AgentBoard', 'config.json'), JSON.stringify({ port: overrides.port ?? 8787 }), 'utf8');
  return { paths: resolveLaunchAgentPaths(repoRoot, home), cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/** 假 launchctl：list 按 loaded 应答，bootstrap/bootout 按预设退出码应答 */
function fakeLaunchRunner(opts: { loaded?: boolean; bootstrapCode?: number; bootoutCode?: number } = {}): {
  runner: Runner;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const runner: Runner = async (cmd, args) => {
    calls.push({ cmd, args });
    const sub = args[0];
    if (sub === 'list') {
      return opts.loaded ? { code: 0, stdout: '', stderr: '' } : { code: 1, stdout: '', stderr: 'Could not find service' };
    }
    if (sub === 'bootstrap') {
      return opts.bootstrapCode === undefined
        ? { code: 0, stdout: '', stderr: '' }
        : { code: opts.bootstrapCode, stdout: '', stderr: 'Bootstrap failed: 5: Input/output error' };
    }
    if (sub === 'bootout') {
      return opts.bootoutCode === undefined
        ? { code: 0, stdout: '', stderr: '' }
        : { code: opts.bootoutCode, stdout: '', stderr: 'Boot-out failed: 3: No such process' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  return { runner, calls };
}

describe('autostart launchd（mac 分支纯逻辑 + 假 Runner）', () => {
  it('buildLaunchAgentPlist：Label/ProgramArguments/WorkingDirectory/RunAtLoad/日志路径', () => {
    const plist = buildLaunchAgentPlist({
      nodePath: '/opt/homebrew/bin/node',
      serverEntry: '/r/apps/server/dist/index.js',
      repoRoot: '/r',
      logFile: '/h/.config/AgentBoard/logs/server.log',
    });
    expect(plist.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(plist).toContain('<key>Label</key>\n  <string>com.agentboard.server</string>');
    expect(plist).toContain('<key>ProgramArguments</key>\n  <array>\n    <string>/opt/homebrew/bin/node</string>\n    <string>/r/apps/server/dist/index.js</string>\n  </array>');
    expect(plist).toContain('<key>WorkingDirectory</key>\n  <string>/r</string>');
    expect(plist).toContain('<key>RunAtLoad</key>\n  <true/>');
    expect(plist).toContain('<key>StandardOutPath</key>\n  <string>/h/.config/AgentBoard/logs/server.log</string>');
    expect(plist).toContain('<key>StandardErrorPath</key>\n  <string>/h/.config/AgentBoard/logs/server.log</string>');
    // 路径含 XML 元字符时转义，避免 plist 解析失败
    expect(buildLaunchAgentPlist({ nodePath: '/a&b/node', serverEntry: '/r/s.js', repoRoot: '/r', logFile: '/l.log' })).toContain('<string>/a&amp;b/node</string>');
  });

  it('resolveLaunchAgentPaths：plist 在 ~/Library/LaunchAgents，config 走 ~/.config/AgentBoard（非 APPDATA）', () => {
    const p = resolveLaunchAgentPaths('/repo', '/Users/alice');
    expect(p.plistPath).toBe(join('/Users/alice', 'Library', 'LaunchAgents', 'com.agentboard.server.plist'));
    expect(p.configPath).toBe(join('/Users/alice', '.config', 'AgentBoard', 'config.json'));
    expect(p.logFile).toBe(join('/Users/alice', '.config', 'AgentBoard', 'logs', 'server.log'));
    expect(p.serverEntry).toBe(join('/repo', 'apps', 'server', 'dist', 'index.js'));
    expect(() => resolveLaunchAgentPaths('/repo', undefined)).toThrow('HOME');
  });

  it('launchctl 参数：bootstrap gui/<uid> <plist> / bootout gui/<uid>/<label>', () => {
    expect(buildBootstrapArgs(501, '/p.plist')).toEqual(['bootstrap', 'gui/501', '/p.plist']);
    expect(buildBootoutArgs(501)).toEqual(['bootout', `gui/501/${LAUNCH_LABEL}`]);
  });

  it('install（darwin 分派）：写 plist + bootstrap；重复 install 先 bootout 再 bootstrap', async () => {
    const env = scaffoldLaunch({ port: 9123 });
    try {
      const r1 = fakeLaunchRunner();
      const t1 = makeIo();
      await installAutostart(t1.io, { platform: 'darwin', runner: r1.runner, launchPaths: env.paths, nodePath: '/usr/local/bin/node', uid: 501 });
      expect(existsSync(env.paths.plistPath)).toBe(true);
      const plist = readFileSync(env.paths.plistPath, 'utf8');
      expect(plist).toContain('<string>/usr/local/bin/node</string>');
      expect(plist).toContain(env.paths.serverEntry);
      expect(r1.calls.find((c) => c.cmd === 'launchctl' && c.args[0] === 'bootstrap')!.args).toEqual(['bootstrap', 'gui/501', env.paths.plistPath]);
      expect(t1.out()).toContain('已安装开机自启');
      expect(t1.out()).toContain(`log=${env.paths.logFile.split('\\').join('\\\\')}`);
      expect(t1.out()).toContain(LAUNCH_LABEL);

      // 已加载：先 bootout 再 bootstrap（否则 bootstrap 会因重复失败）
      const r2 = fakeLaunchRunner({ loaded: true });
      const t2 = makeIo();
      await installAutostart(t2.io, { platform: 'darwin', runner: r2.runner, launchPaths: env.paths, uid: 501 });
      const subs = r2.calls.filter((c) => c.cmd === 'launchctl' && c.args[0] !== 'list').map((c) => c.args[0]);
      expect(subs).toEqual(['bootout', 'bootstrap']);
      expect(t2.out()).toContain('覆盖已有 plist');
    } finally {
      env.cleanup();
    }
  });

  it('install 前置：服务未构建报错并提示 corepack pnpm -r build', async () => {
    const env = scaffoldLaunch();
    try {
      rmSync(env.paths.serverEntry, { force: true });
      const { runner } = fakeLaunchRunner();
      const t = makeIo();
      await expect(installAutostart(t.io, { platform: 'darwin', runner, launchPaths: env.paths, uid: 501 })).rejects.toThrow('corepack pnpm -r build');
    } finally {
      env.cleanup();
    }
  });

  it('uninstall：bootout + 删 plist；未装提示；bootout 非「未加载」失败报错且不删', async () => {
    const env = scaffoldLaunch();
    try {
      const t0 = makeIo();
      await uninstallAutostart(t0.io, { platform: 'darwin', runner: fakeLaunchRunner().runner, launchPaths: env.paths, uid: 501 });
      expect(t0.out()).toContain('未安装');

      const { runner, calls } = fakeLaunchRunner();
      const t1 = makeIo();
      await installAutostart(t1.io, { platform: 'darwin', runner, launchPaths: env.paths, uid: 501 });
      calls.length = 0;
      await uninstallAutostart(t1.io, { platform: 'darwin', runner, launchPaths: env.paths, uid: 501 });
      expect(calls.find((c) => c.args[0] === 'bootout')!.args).toEqual(['bootout', `gui/501/${LAUNCH_LABEL}`]);
      expect(existsSync(env.paths.plistPath)).toBe(false);
      expect(t1.out()).toContain('已移除开机自启');

      // 非「未加载」类失败：报错且 plist 保留（避免卸载失败却以为成功）
      const env2 = scaffoldLaunch();
      try {
        await installAutostart(makeIo().io, { platform: 'darwin', runner: fakeLaunchRunner().runner, launchPaths: env2.paths, uid: 501 });
        const runnerBad: Runner = async (cmd, args) => {
          if (args[0] === 'bootout') return { code: 1, stdout: '', stderr: 'Boot-out failed: 1: Operation not permitted' };
          return { code: 0, stdout: '', stderr: '' };
        };
        await expect(uninstallAutostart(makeIo().io, { platform: 'darwin', runner: runnerBad, launchPaths: env2.paths, uid: 501 })).rejects.toThrow('bootout 失败');
        expect(existsSync(env2.paths.plistPath)).toBe(true);
      } finally {
        env2.cleanup();
      }
    } finally {
      env.cleanup();
    }
  });

  it('status：plist + 已加载 + 服务可达；--json 结构化', async () => {
    const port = Number(base.split(':').pop());
    const env = scaffoldLaunch({ port });
    handler = (m, u) =>
      m === 'GET' && u === '/api/version'
        ? { status: 200, body: { name: 'agentboard-server', version: '0.1.0' }, headers: { [SERVER_VERSION_HEADER]: CLI_VERSION } }
        : undefined;
    try {
      const t = makeIo();
      const ctx = { base: '', outputMode: 'legacy' as const, json: false, agentId: 't', allowCrossWorkspace: false, io: t.io };
      await installAutostart(t.io, { platform: 'darwin', runner: fakeLaunchRunner().runner, launchPaths: env.paths, uid: 501 });
      const t2 = makeIo();
      await statusAutostart({ ...ctx, io: t2.io }, { platform: 'darwin', runner: fakeLaunchRunner({ loaded: true }).runner, launchPaths: env.paths });
      expect(t2.out()).toContain('LaunchAgent');
      expect(t2.out()).toContain('已加载');
      expect(t2.out()).toContain('服务: 可达');
      expect(t2.out()).toContain(env.paths.plistPath);

      const t3 = makeIo();
      await statusAutostart({ base: '', outputMode: 'raw-json' as const, json: true, agentId: 't', allowCrossWorkspace: false, io: t3.io }, { platform: 'darwin', runner: fakeLaunchRunner({ loaded: true }).runner, launchPaths: env.paths });
      const data = JSON.parse(t3.out()) as { autostart: { installed: boolean; provider: string; label: string; plist: string; loaded: boolean }; service: { reachable: boolean }; log: string };
      expect(data.autostart).toMatchObject({ installed: true, provider: 'launchagent', label: LAUNCH_LABEL, plist: env.paths.plistPath, loaded: true });
      expect(data.service.reachable).toBe(true);
      expect(data.log).toBe(env.paths.logFile);
    } finally {
      env.cleanup();
    }
  });
});

/** 临时 linux home 脚手架：~/.config/AgentBoard + 服务端产物 */
function scaffoldSystemd(overrides: { port?: number } = {}): { paths: SystemdPaths; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'kb-systemd-'));
  const home = join(root, 'home');
  const repoRoot = join(root, 'repo');
  mkdirSync(join(repoRoot, 'apps', 'server', 'dist'), { recursive: true });
  mkdirSync(join(home, '.config', 'AgentBoard'), { recursive: true });
  writeFileSync(join(repoRoot, 'apps', 'server', 'dist', 'index.js'), '// built\n', 'utf8');
  writeFileSync(join(home, '.config', 'AgentBoard', 'config.json'), JSON.stringify({ port: overrides.port ?? 8787 }), 'utf8');
  return { paths: resolveSystemdPaths(repoRoot, home), cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/** 假 systemctl：按子命令与预设状态应答 */
function fakeSystemctl(opts: { enabled?: boolean; active?: boolean; disableCode?: number; enableCode?: number } = {}): {
  runner: Runner;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const runner: Runner = async (cmd, args) => {
    calls.push({ cmd, args });
    const sub = args[1];
    if (sub === 'is-enabled') return { code: opts.enabled === false ? 1 : 0, stdout: '', stderr: '' };
    if (sub === 'is-active') return { code: opts.active === false ? 1 : 0, stdout: '', stderr: '' };
    if (sub === 'disable') {
      return opts.disableCode === undefined
        ? { code: 0, stdout: '', stderr: '' }
        : { code: opts.disableCode, stdout: '', stderr: 'Failed to disable unit: Operation not permitted' };
    }
    if (sub === 'enable') {
      return opts.enableCode === undefined
        ? { code: 0, stdout: '', stderr: '' }
        : { code: opts.enableCode, stdout: '', stderr: 'Failed to connect to bus: No medium found' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  return { runner, calls };
}

describe('autostart systemd（Linux user unit，单元级）', () => {
  it('buildSystemdUnit：Unit/Service/Install 结构与 ExecStart/WorkingDirectory 引号', () => {
    const unit = buildSystemdUnit({
      nodePath: '/usr/local/bin/node',
      serverEntry: '/r/apps/server/dist/index.js',
      repoRoot: '/r',
      logFile: '/h/.config/AgentBoard/logs/server.log',
    });
    expect(unit).toContain('[Unit]\nDescription=AgentBoard server\nAfter=network.target');
    expect(unit).toContain('[Service]\nType=simple');
    expect(unit).toContain('WorkingDirectory="/r"');
    expect(unit).toContain('ExecStart="/usr/local/bin/node" "/r/apps/server/dist/index.js"');
    expect(unit).toContain('Restart=no');
    expect(unit).toContain('StandardOutput=append:/h/.config/AgentBoard/logs/server.log');
    expect(unit).toContain('[Install]\nWantedBy=default.target');
    // 空格路径必须引号化，否则 systemd 会拆成多个参数
    expect(buildSystemdUnit({ nodePath: '/a b/node', serverEntry: '/r/s.js', repoRoot: '/r', logFile: '/l.log' })).toContain('ExecStart="/a b/node" "/r/s.js"');
  });

  it('resolveSystemdPaths：unit 在 ~/.config/systemd/user，config 在 ~/.config/AgentBoard', () => {
    const p = resolveSystemdPaths('/repo', '/home/alice');
    expect(p.unitPath).toBe(join('/home/alice', '.config', 'systemd', 'user', SYSTEMD_UNIT_NAME));
    expect(p.configPath).toBe(join('/home/alice', '.config', 'AgentBoard', 'config.json'));
    expect(p.logFile).toBe(join('/home/alice', '.config', 'AgentBoard', 'logs', 'server.log'));
    expect(() => resolveSystemdPaths('/repo', undefined)).toThrow('HOME');
  });

  it('systemctl 参数统一带 --user', () => {
    expect(buildSystemctlDaemonReloadArgs()).toEqual(['--user', 'daemon-reload']);
    expect(buildSystemctlEnableArgs()).toEqual(['--user', 'enable', '--now', SYSTEMD_UNIT_NAME]);
    expect(buildSystemctlDisableArgs()).toEqual(['--user', 'disable', '--now', SYSTEMD_UNIT_NAME]);
    expect(buildSystemctlIsEnabledArgs()).toEqual(['--user', 'is-enabled', SYSTEMD_UNIT_NAME]);
    expect(buildSystemctlIsActiveArgs()).toEqual(['--user', 'is-active', SYSTEMD_UNIT_NAME]);
  });

  it('install（linux 分派）：写 unit → daemon-reload → enable --now', async () => {
    const env = scaffoldSystemd();
    try {
      const { runner, calls } = fakeSystemctl();
      const t = makeIo();
      await installAutostart(t.io, { platform: 'linux', runner, systemdPaths: env.paths, nodePath: '/usr/local/bin/node' });
      expect(existsSync(env.paths.unitPath)).toBe(true);
      expect(readFileSync(env.paths.unitPath, 'utf8')).toContain('ExecStart="/usr/local/bin/node"');
      expect(calls.map((c) => c.args[1])).toEqual(['daemon-reload', 'enable']);
      expect(t.out()).toContain('已安装开机自启');
      expect(t.out()).toContain(`path=${env.paths.unitPath.split('\\').join('\\\\')}`);

      // enable 失败必须报错（无用户 systemd 会话的容器/WSL 常见）
      const bad = fakeSystemctl({ enableCode: 1 });
      await expect(installAutostart(makeIo().io, { platform: 'linux', runner: bad.runner, systemdPaths: env.paths })).rejects.toThrow('enable --now 失败');
    } finally {
      env.cleanup();
    }
  });

  it('uninstall：disable --now → 删 unit → daemon-reload；未装提示；非「未加载」失败报错且不删', async () => {
    const env = scaffoldSystemd();
    try {
      const t0 = makeIo();
      await uninstallAutostart(t0.io, { platform: 'linux', runner: fakeSystemctl().runner, systemdPaths: env.paths });
      expect(t0.out()).toContain('未安装');

      const ok = fakeSystemctl();
      await installAutostart(makeIo().io, { platform: 'linux', runner: ok.runner, systemdPaths: env.paths });
      ok.calls.length = 0;
      const t1 = makeIo();
      await uninstallAutostart(t1.io, { platform: 'linux', runner: ok.runner, systemdPaths: env.paths });
      expect(ok.calls.map((c) => c.args[1])).toEqual(['disable', 'daemon-reload']);
      expect(existsSync(env.paths.unitPath)).toBe(false);
      expect(t1.out()).toContain('已移除开机自启');

      const env2 = scaffoldSystemd();
      try {
        await installAutostart(makeIo().io, { platform: 'linux', runner: fakeSystemctl().runner, systemdPaths: env2.paths });
        const runnerBad: Runner = async (cmd, args) => {
          if (args[1] === 'disable') return { code: 1, stdout: '', stderr: 'Failed to disable unit: Operation not permitted' };
          return { code: 0, stdout: '', stderr: '' };
        };
        await expect(uninstallAutostart(makeIo().io, { platform: 'linux', runner: runnerBad, systemdPaths: env2.paths })).rejects.toThrow('disable 失败');
        expect(existsSync(env2.paths.unitPath)).toBe(true);
      } finally {
        env2.cleanup();
      }
    } finally {
      env.cleanup();
    }
  });

  it('status：unit + enabled/active + 服务可达；--json 结构化', async () => {
    const port = Number(base.split(':').pop());
    const env = scaffoldSystemd({ port });
    handler = (m, u) =>
      m === 'GET' && u === '/api/version'
        ? { status: 200, body: { name: 'agentboard-server', version: '0.1.0' }, headers: { [SERVER_VERSION_HEADER]: CLI_VERSION } }
        : undefined;
    try {
      await installAutostart(makeIo().io, { platform: 'linux', runner: fakeSystemctl().runner, systemdPaths: env.paths });
      const t = makeIo();
      await statusAutostart({ base: '', outputMode: 'legacy' as const, json: false, agentId: 't', allowCrossWorkspace: false, io: t.io }, { platform: 'linux', runner: fakeSystemctl().runner, systemdPaths: env.paths });
      expect(t.out()).toContain('systemd');
      expect(t.out()).toContain('已启用');
      expect(t.out()).toContain('运行中');
      expect(t.out()).toContain('服务: 可达');

      const t2 = makeIo();
      await statusAutostart({ base: '', outputMode: 'raw-json' as const, json: true, agentId: 't', allowCrossWorkspace: false, io: t2.io }, { platform: 'linux', runner: fakeSystemctl().runner, systemdPaths: env.paths });
      const data = JSON.parse(t2.out()) as {
        autostart: { installed: boolean; provider: string; unit: string; unit_path: string; enabled: boolean; active: boolean };
        service: { reachable: boolean };
      };
      expect(data.autostart).toMatchObject({ installed: true, provider: 'systemd-user', unit: SYSTEMD_UNIT_NAME, unit_path: env.paths.unitPath, enabled: true, active: true });
      expect(data.service.reachable).toBe(true);
    } finally {
      env.cleanup();
    }
  });
});

describe('autostart 统一抽象（平台 → 后端）', () => {
  it('createAutostartBackend：三平台映射与不支持平台报错', () => {
    expect(createAutostartBackend('win32').provider).toBe('hkcu-run');
    expect(createAutostartBackend('darwin').provider).toBe('launchagent');
    expect(createAutostartBackend('linux').provider).toBe('systemd-user');
    expect(() => createAutostartBackend('freebsd' as NodeJS.Platform)).toThrow('不支持的开机自启平台');
  });
});

describe('shortcut（纯构造 + 假 Runner）', () => {
  it('psQuote：单引号双写转义', () => {
    expect(psQuote('abc')).toBe("'abc'");
    expect(psQuote("a'b")).toBe("'a''b'");
    expect(psQuote('D:\\x\\y')).toBe("'D:\\x\\y'");
  });

  it('buildShortcutScript：含 wscript 目标、vbs open 参数、图标、工作目录、描述与 Save', () => {
    const script = buildShortcutScript('D:\\r\\scripts\\agentboard.vbs', 'D:\\r', 'D:\\r\\apps\\web\\public\\agentboard.ico');
    expect(script).toContain("$lnk.TargetPath='wscript.exe'");
    expect(script).toContain(`$lnk.Arguments='"D:\\r\\scripts\\agentboard.vbs" open'`);
    expect(script).toContain(`$lnk.WorkingDirectory='D:\\r'`);
    expect(script).toContain(`$lnk.IconLocation='D:\\r\\apps\\web\\public\\agentboard.ico'`);
    expect(script).toContain(`$lnk.Description='AgentBoard 任务看板'`);
    expect(script).toContain('$lnk.Save()');
    expect(script).toContain("[Environment]::GetFolderPath('Desktop')");
    expect(script.startsWith("$ErrorActionPreference='Stop'")).toBe(true);
  });

  it('create：ico 缺失报错；vbs 未配置报错；install 后经 powershell 创建', async () => {
    const env = scaffold();
    const t = makeIo();
    const ctxObj = { base: '', outputMode: 'legacy' as const, json: false, agentId: 't', allowCrossWorkspace: false, io: t.io };
    const desktop = mkdtempSync(join(tmpdir(), 'kb-desktop-'));
    const ps = psRunner(desktop);
    try {
      rmSync(env.paths.iconPath, { force: true });
      await expect(createShortcut(ctxObj, { runner: ps.runner, paths: env.paths })).rejects.toThrow('图标缺失');
      writeFileSync(env.paths.iconPath, '// icon\n', 'utf8');
      await expect(createShortcut(ctxObj, { runner: ps.runner, paths: env.paths })).rejects.toThrow('kb autostart install');
      const reg = fakeRunner();
      await installAutostart(t.io, { runner: reg.runner, paths: env.paths, nodePath: 'C:\\n\\node.exe', platform: 'win32' });
      const t2 = makeIo();
      await createShortcut({ base: '', outputMode: 'legacy' as const, json: false, agentId: 't', allowCrossWorkspace: false, io: t2.io }, { runner: ps.runner, paths: env.paths });
      expect(t2.out()).toContain('已创建桌面快捷方式');
      const createCall = ps.calls.find((c) => (c.args[c.args.length - 1] ?? '').includes('WScript.Shell'));
      expect(createCall).toBeDefined();
      expect(createCall!.cmd).toBe('powershell.exe');
      expect(createCall!.args).toContain('-NoProfile');
    } finally {
      env.cleanup();
      rmSync(desktop, { recursive: true, force: true });
    }
  });

  it('remove：存在则删（真文件）、不存在提示无需移除', async () => {
    const desktop = mkdtempSync(join(tmpdir(), 'kb-desktop-'));
    const ps = psRunner(desktop);
    try {
      const lnk = join(desktop, SHORTCUT_NAME);
      const t1 = makeIo();
      await removeShortcut({ base: '', outputMode: 'legacy' as const, json: false, agentId: 't', allowCrossWorkspace: false, io: t1.io }, { runner: ps.runner });
      expect(t1.out()).toContain('无需移除');
      expect(existsSync(lnk)).toBe(false);
      writeFileSync(lnk, 'fake', 'utf8');
      const t2 = makeIo();
      await removeShortcut({ base: '', outputMode: 'legacy' as const, json: false, agentId: 't', allowCrossWorkspace: false, io: t2.io }, { runner: ps.runner });
      expect(t2.out()).toContain('已移除');
      expect(existsSync(lnk)).toBe(false);
    } finally {
      rmSync(desktop, { recursive: true, force: true });
    }
  });
});

describe('delete-issue', () => {
  it('缺 --yes（stdin 非 TTY）：打印标题与状态、非 0 退出、不发 DELETE', async () => {
    handler = (m, u) => (m === 'GET' && u === '/api/issues/iss1' ? { status: 200, body: ISSUE } : undefined);
    const originalTty = process.stdin.isTTY;
    Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });
    try {
      const t = makeIo();
      const code = await main(['node', 'kb', '--server', base, 'delete-issue', 'iss1'], t.io);
      expect(code).not.toBe(0);
      expect(t.err()).toContain('实现登录');
      expect(t.err()).toContain('待规划');
      expect(t.err()).toContain('--yes');
      expect(calls.filter(call => call.method === 'DELETE')).toHaveLength(0);
    } finally {
      Object.defineProperty(process.stdin, 'isTTY', { value: originalTty, configurable: true });
    }
  });

  it('--yes：发 DELETE、仅输出短回执、退出码 0', async () => {
    handler = (m, u) => (m === 'DELETE' && u === '/api/issues/iss1' ? { status: 204, body: undefined } : undefined);
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'delete-issue', 'iss1', '--yes'], t.io);
    expect(code).toBe(0);
    expect(calls[0]).toMatchObject({ method: 'DELETE', url: '/api/issues/iss1' });
    expect(t.out()).toBe('OK delete | id=iss1\n');
  });

  it('--yes --raw-json：输出 {deleted,id}', async () => {
    handler = (m, u) => (m === 'DELETE' && u === '/api/issues/iss1' ? { status: 204, body: undefined } : undefined);
    const t = makeIo();
    const code = await main(['node', 'kb', '--raw-json', '--server', base, 'delete-issue', 'iss1', '--yes'], t.io);
    expect(code).toBe(0);
    expect(JSON.parse(t.out())).toEqual({ deleted: true, id: 'iss1' });
  });

  it('delete-issue legacy preserves the previous text', async () => {
    handler = (m, u) => (m === 'DELETE' && u === '/api/issues/iss1' ? { status: 204 } : undefined);
    vi.stubEnv('KB_OUTPUT', 'legacy');
    const t = makeIo();
    expect(await main(['node', 'kb', '--server', base, 'delete-issue', 'iss1', '--yes'], t.io)).toBe(0);
    expect(t.out()).toBe('已删除任务: iss1（不可恢复）\n');
  });

  it('409 文案原样透传、退出码 2', async () => {
    handler = (m, u) => (m === 'DELETE' && u === '/api/issues/iss1'
      ? { status: 409, body: { error: { code: 'CONFLICT', message: '占用中禁止删除' } } }
      : undefined);
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'delete-issue', 'iss1', '--yes'], t.io);
    expect(code).toBe(2);
    expect(t.err()).toBe('ERROR CONFLICT 占用中禁止删除\n');
    expect(t.err()).not.toContain('已被占用');
  });
});

describe('delete-space', () => {
  const SPACES = [{ id: 'ws1', name: 'kb-docs-sandbox', path: 'D:\\tmp\\kb-docs-sandbox', created_at: 1, sort_order: 0 }];

  it('缺 --yes：回显名称/路径、退出码 1、不发 DELETE', async () => {
    handler = (m, u) => (m === 'GET' && u.split('?')[0] === '/api/workspaces' ? { status: 200, body: SPACES } : undefined);
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'delete-space', 'ws1'], t.io);
    expect(code).toBe(1);
    expect(t.err()).toContain('kb-docs-sandbox');
    expect(t.err()).toContain('--yes');
    expect(calls.filter(call => call.method === 'DELETE')).toHaveLength(0);
  });

  it('--yes：按名称解析 id 后发 DELETE，退出码 0', async () => {
    handler = (m, u) => {
      if (m === 'GET' && u.split('?')[0] === '/api/workspaces') return { status: 200, body: SPACES };
      if (m === 'DELETE' && u === '/api/workspaces/ws1') return { status: 204, body: undefined };
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'delete-space', 'kb-docs-sandbox', '--yes'], t.io);
    expect(code).toBe(0);
    expect(calls.filter(call => call.method === 'DELETE')[0]).toMatchObject({ url: '/api/workspaces/ws1' });
    expect(t.out()).toBe('OK delete-space | id=ws1\n');
  });

  it('delete-space reports the removed workspace in JSON and legacy modes', async () => {
    handler = (m, u) => {
      if (m === 'GET' && u.split('?')[0] === '/api/workspaces') return { status: 200, body: SPACES };
      if (m === 'DELETE' && u === '/api/workspaces/ws1') return { status: 204 };
      return undefined;
    };
    const raw = makeIo();
    expect(await main(['node', 'kb', '--server', base, '--raw-json', 'delete-space', 'ws1', '--yes'], raw.io)).toBe(0);
    expect(JSON.parse(raw.out())).toEqual({ deleted: true, id: 'ws1', name: SPACES[0]!.name, path: SPACES[0]!.path });

    vi.stubEnv('KB_OUTPUT', 'legacy');
    const legacy = makeIo();
    expect(await main(['node', 'kb', '--server', base, 'delete-space', 'ws1', '--yes'], legacy.io)).toBe(0);
    expect(legacy.out()).toBe('已删除工作空间: ws1 kb-docs-sandbox（项目路径 D:\\tmp\\kb-docs-sandbox）\n');
  });

  it('被阻塞 409：服务端原因原样透传（非空可读），退出码 2', async () => {
    handler = (m, u) => {
      if (m === 'GET' && u.split('?')[0] === '/api/workspaces') return { status: 200, body: SPACES };
      if (m === 'DELETE' && u === '/api/workspaces/ws1')
        return { status: 409, body: { error: { code: 'WORKSPACE_DB_MIGRATING', message: '工作区数据库操作正在写入，完成后可移除' } } };
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'delete-space', 'ws1', '--yes'], t.io);
    expect(code).toBe(2);
    expect(t.err()).toBe('ERROR WORKSPACE_DB_MIGRATING 工作区数据库操作正在写入，完成后可移除\n');
  });
});

describe('退出码表（help）', () => {
  /** KBGUIDE：`main` 里 configureOutput 已把 help 接到注入的 io 上，直接读 io 输出（不再拦 process.stdout） */
  const help = async (argv: string[]): Promise<{ code: number; text: string }> => {
    const stream = makeIo();
    const code = await main(argv, stream.io);
    return { code, text: stream.out() };
  };

  it('kb --help 带退出码表：0/1/2 与 dep/决策族 3、dep 边不存在 4', async () => {
    const { code, text } = await help(['node', 'kb', '--help']);
    expect(code).toBe(0);
    expect(text).toContain('退出码：');
    expect(text).toContain('2  冲突：占用');
    expect(text).toContain('3  kb dep 与待决策族');
    expect(text).toContain('4  kb dep 专用');
  });

  it('done / delete-issue / delete-space 各自 --help 写明退出码', async () => {
    for (const cmd of ['done', 'delete-issue', 'delete-space']) {
      const { code, text } = await help(['node', 'kb', cmd, '--help']);
      expect(code).toBe(0);
      expect(text).toContain('退出码：');
    }
  });
});

describe('用法文本只写用法（RULE-4）', () => {
  const help = async (argv: string[]): Promise<{ code: number; text: string }> => {
    const stream = makeIo();
    const code = await main(argv, stream.io);
    return { code, text: stream.out() };
  };

  it('CLI help 不写设计编号 / 变更历史 / 实测记录 / 为什么括注', async () => {
    const cmds: Array<Array<string>> = [
      ['list-tasks', '--help'],
      ['done', '--help'],
      ['knowledge', 'list', '--help'],
      ['knowledge', 'create', '--help'],
      ['knowledge', 'revise', '--help'],
      ['knowledge', 'resolve', '--help'],
      ['knowledge', 'link', '--help'],
      ['knowledge', 'find-source', '--help'],
      ['knowledge', 'reconcile', '--help'],
      ['knowledge', 'import', '--help'],
      ['knowledge', 'export-legacy', '--help'],
      ['knowledge', 'rename', '--help'],
      ['knowledge', 'action', '--help'],
    ];
    const parts: Array<{ code: number; text: string }> = [];
    for (const argv of cmds) parts.push(await help(['node', 'kb', ...argv]));
    for (const { code } of parts) expect(code).toBe(0);
    const joined = parts.map(({ text }) => text).join('\n');
    const banned = ['实测量级', '已兼容吞下', '避免未提交的卡', 'K3：', 'KB-CR-1', 'KB-PAGE-2', 'P2-04', 'A8 / M5', '实测可直接复制', '避免转义'];
    for (const pattern of banned) expect(joined).not.toContain(pattern);
  });
});

describe('幂等键透传（CLI-IDEM）', () => {
  const KEY = '7f1d2c3b-4a5e-4f60-8b71-9c2d3e4f5a60';

  it('done --request-id：透出 Idempotency-Key，并带 workspace_id（服务端幂等 owner 操作要求）', async () => {
    handler = (m, u) => {
      if (m === 'GET' && u === '/api/issues/iss1') return { status: 200, body: ISSUE };
      if (m === 'POST' && u === '/api/issues/iss1/done') return { status: 200, body: { ...ISSUE, status: '待验收', knowledge_hint: null } };
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'done', 'iss1', '--request-id', KEY], t.io);
    expect(code).toBe(0);
    expect(keyLog).toEqual(['', KEY]);
    expect(calls[1]).toMatchObject({ method: 'POST', url: '/api/issues/iss1/done', body: { workspace_id: 'ws1', agent_id: 'kb-cli' } });
  });

  it('done 不带 --request-id：无 Key、无额外 GET；默认只提交看板快照', async () => {
    handler = (m, u) => (m === 'POST' && u === '/api/issues/iss1/done' ? { status: 200, body: { ...ISSUE, status: '待验收' } } : undefined);
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'done', 'iss1'], t.io);
    expect(code).toBe(0);
    expect(keyLog).toEqual(['']);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      method: 'POST',
      url: '/api/issues/iss1/done',
      body: {
        agent_id: 'kb-cli',
        scope_paths: ['.agentboard/snapshot', '.agentboard/.gitignore', '.agentboard/README.md'],
        client: 'cli',
        changelog_ack: false,
      },
    });
  });

  it('SK-05：--no-changelog 置 changelog_ack=true，且与 --close-record 互斥', async () => {
    handler = (m, u) => (m === 'POST' && u === '/api/issues/iss1/done' ? { status: 200, body: { ...ISSUE, status: '待验收' } } : undefined);
    const ok = makeIo();
    expect(await main(['node', 'kb', '--server', base, 'done', 'iss1', '--no-changelog'], ok.io)).toBe(0);
    expect(calls[0]!.body).toMatchObject({ client: 'cli', changelog_ack: true });

    calls.length = 0;
    const bad = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'done', 'iss1', '--no-changelog', '--close-record', '--changelog-title', 'x', '--type', '修复'], bad.io);
    expect(code).toBe(1);
    expect(bad.err()).toContain('不能同时使用');
    expect(calls).toHaveLength(0);
  });

  it('--board-only 只提交看板快照；与 --scope / --all 互斥', async () => {
    handler = (m, u) => (m === 'POST' && u === '/api/issues/iss1/done' ? { status: 200, body: { ...ISSUE, status: '待验收' } } : undefined);
    const ok = makeIo();
    expect(await main(['node', 'kb', '--server', base, 'done', 'iss1', '--board-only', '--no-changelog'], ok.io)).toBe(0);
    expect(calls[0]!.body).toEqual({
      agent_id: 'kb-cli',
      scope_paths: ['.agentboard/snapshot', '.agentboard/.gitignore', '.agentboard/README.md'],
      client: 'cli',
      changelog_ack: true,
    });

    calls.length = 0;
    const bad = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'done', 'iss1', '--board-only', '--scope', 'a.ts'], bad.io);
    expect(code).toBe(1);
    expect(bad.err()).toContain('不能同时使用');
    expect(calls).toHaveLength(0);
  });

  it('claim / fail --request-id：同样带 Key 与 workspace_id', async () => {
    handler = (m, u) => {
      if (m === 'GET' && u === '/api/issues/iss1') return { status: 200, body: ISSUE };
      if (m === 'GET' && u === '/api/issues/iss1/comments') return { status: 200, body: [] };
      if (m === 'GET' && u.split('?')[0] === '/api/workspaces') return { status: 200, body: [WS] };
      if (m === 'POST' && u === '/api/issues/iss1/claim') return { status: 200, body: { ...ISSUE, status: '进行中', claimed_by: 'kb-cli' } };
      if (m === 'POST' && u === '/api/issues/iss1/fail') return { status: 200, body: { ...ISSUE, status: '待规划' } };
      return undefined;
    };
    const claimCode = await main(['node', 'kb', '--server', base, 'claim', 'iss1', '--request-id', KEY], makeIo().io);
    expect(claimCode).toBe(0);
    expect(keyLog[0]).toBe('');
    expect(keyLog[1]).toBe(KEY);
    expect(calls[1]).toMatchObject({ method: 'POST', url: '/api/issues/iss1/claim', body: { workspace_id: 'ws1', agent_id: 'kb-cli' } });

    calls = [];
    keyLog = [];
    const failCode = await main(['node', 'kb', '--server', base, 'fail', 'iss1', '--reason', '做不了', '--request-id', KEY], makeIo().io);
    expect(failCode).toBe(0);
    expect(keyLog).toEqual(['', KEY]);
    expect(calls[1]).toMatchObject({ method: 'POST', url: '/api/issues/iss1/fail', body: { workspace_id: 'ws1', agent_id: 'kb-cli', reason: '做不了' } });
  });

  it('--json 两次同 key 输出一致（服务端原样重放时）', async () => {
    const payload = { ...ISSUE, status: '待验收', knowledge_hint: null, comment: { id: 'c9', issue_id: 'iss1', author: 'agent:kb-cli', content: '完成', ts: 9 } };
    handler = (m, u) => {
      if (m === 'GET' && u === '/api/issues/iss1') return { status: 200, body: ISSUE };
      if (m === 'POST' && u === '/api/issues/iss1/done') return { status: 200, body: payload };
      return undefined;
    };
    const first = makeIo();
    const second = makeIo();
    await main(['node', 'kb', '--json', '--server', base, 'done', 'iss1', '--request-id', KEY], first.io);
    await main(['node', 'kb', '--json', '--server', base, 'done', 'iss1', '--request-id', KEY], second.io);
    expect(first.out()).toBe(second.out());
    expect(keyLog.filter(key => key === KEY)).toHaveLength(2);
  });

  it('409 IDEMPOTENCY_KEY_REUSED：原样透传、退出码 2', async () => {
    handler = (m, u) => {
      if (m === 'GET' && u === '/api/issues/iss1') return { status: 200, body: ISSUE };
      if (m === 'POST' && u === '/api/issues/iss1/done') return { status: 409, body: { error: { code: 'IDEMPOTENCY_KEY_REUSED', message: '该幂等键已用于不同请求' } } };
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'done', 'iss1', '--request-id', KEY], t.io);
    expect(code).toBe(2);
    expect(t.err()).toBe('ERROR IDEMPOTENCY_KEY_REUSED 该幂等键已用于不同请求\n');
  });
});

describe('knowledge resolve/link（BORROW-3.1 D10 + CLI-07）', () => {
  const PAGE_200 = {
    id: 'p1', title: '标题页', scope: 'common', revision: 3, status: 'active', redirect_to: null,
    link: 'knowledge:p1',
    link_info: { id: 'p1', scope: 'common', workspace_id: null, slug: 't', ref: 'knowledge:p1', markdown: '[知识卡：标题页](knowledge:p1)', text: '知识卡《标题页》 knowledge:p1 · rev:3' },
  };

  it('resolve 200：link 行输出引用串（字符串字段）', async () => {
    handler = (m, u) => (m === 'GET' && u.startsWith('/api/knowledge/resolve?') ? { status: 200, body: PAGE_200 } : undefined);
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'knowledge', 'resolve', 'p1', '--scope', 'common'], t.io);
    expect(code).toBe(0);
    expect(t.out()).toBe('PAGE | p1 | - | 标题页 | rev=3 | scope=common | link=knowledge:p1\n');
  });

  it('resolve 409 歧义：退出码 2 且错误流打印候选 id 列表（CLI-07）', async () => {
    handler = (m, u) => (m === 'GET' && u.startsWith('/api/knowledge/resolve?')
      ? { status: 409, body: { error: { code: 'KNOWLEDGE_REF_AMBIGUOUS', message: 'id 前缀 deadbeef 命中 2 页，请用完整 id', details: { candidates: ['deadbeef-0000-4000-8000-000000000001', 'deadbeef-0000-4000-8000-000000000002'] } } } }
      : undefined);
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'knowledge', 'resolve', 'deadbeef', '--scope', 'common'], t.io);
    expect(code).toBe(2);
    expect(t.err()).toContain('命中 2 页');
    expect(t.err()).toContain('候选（2 个）：');
    expect(t.err()).toContain('deadbeef-0000-4000-8000-000000000001');
    expect(t.err()).toContain('deadbeef-0000-4000-8000-000000000002');
  });

  it('link --format plain：输出服务端「知识卡《》」纯文本（D9）；markdown/token 同源', async () => {
    handler = (m, u) => (m === 'GET' && u.startsWith('/api/knowledge/resolve?') ? { status: 200, body: PAGE_200 } : undefined);
    const plain = makeIo();
    const codePlain = await main(['node', 'kb', '--server', base, 'knowledge', 'link', 'p1', '--scope', 'common', '--format', 'plain'], plain.io);
    expect(codePlain).toBe(0);
    expect(plain.out()).toBe('知识卡《标题页》 knowledge:p1 · rev:3\n');

    const md = makeIo();
    const codeMd = await main(['node', 'kb', '--server', base, 'knowledge', 'link', 'p1', '--scope', 'common', '--format', 'markdown'], md.io);
    expect(codeMd).toBe(0);
    expect(md.out()).toBe('[知识卡：标题页](knowledge:p1)\n');

    const token = makeIo();
    const codeToken = await main(['node', 'kb', '--server', base, 'knowledge', 'link', 'p1', '--scope', 'common', '--format', 'token'], token.io);
    expect(codeToken).toBe(0);
    expect(token.out()).toBe('knowledge:p1\n');
  });
});

describe('CLI-RECEIPT：comment/update 回执回显卡标题 + id 写错给候选', () => {
  const FULL = '11111111-2222-4333-8444-555555555555';
  const fullIssue = { ...ISSUE, id: FULL, title: '实现导出', status: '待验收' };

  it('comment 默认回执仅保留 issue_id 与 comment_id', async () => {
    handler = (m, u) => {
      if (m === 'POST' && u === `/api/issues/${FULL}/comments`) {
        return { status: 200, body: { comment: { id: 'c20', issue_id: FULL, author: 'user', content: '进展', ts: 9 }, woke: false } };
      }
      if (m === 'GET' && u === `/api/issues/${FULL}/comments/c20`) return { status: 200, body: { content: '进展' } };
      if (m === 'GET' && u === `/api/issues/${FULL}`) return { status: 200, body: fullIssue };
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'comment', FULL, '进展'], t.io);
    expect(code).toBe(0);
    expect(t.out()).toBe(`OK comment | issue_id=${FULL} | comment_id=c20 | woke=false\n`);
    expect(t.out()).not.toContain('实现导出');
  });

  it('comment --json 带 issue 摘要字段', async () => {
    handler = (m, u) => {
      if (m === 'POST' && u === `/api/issues/${FULL}/comments`) {
        return { status: 200, body: { comment: { id: 'c21', issue_id: FULL, author: 'user', content: '进展', ts: 9 }, woke: true } };
      }
      if (m === 'GET' && u === `/api/issues/${FULL}/comments/c21`) return { status: 200, body: { content: '进展' } };
      if (m === 'GET' && u === `/api/issues/${FULL}`) return { status: 200, body: fullIssue };
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, '--raw-json', 'comment', FULL, '进展'], t.io);
    expect(code).toBe(0);
    const parsed = JSON.parse(t.out()) as { issue?: { id: string; title: string; status: string }; woke: boolean };
    expect(parsed.issue).toEqual({ id: FULL, title: '实现导出', status: '待验收' });
    expect(parsed.woke).toBe(true);
  });

  it('update 回执含卡标题与状态', async () => {
    handler = (m, u) => {
      if (m === 'PATCH' && u === '/api/issues/iss1') return { status: 200, body: { ...ISSUE, title: '实现导出', status: '进行中' } };
      if (m === 'GET' && u === '/api/issues/iss1') return { status: 200, body: { ...ISSUE, title: '实现导出', status: '进行中' } };
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'update', 'iss1', '--title', '实现导出'], t.io);
    expect(code).toBe(0);
    expect(t.out()).toContain('卡：iss1 实现导出（进行中）');
  });

  it('id 前缀写错一位：exit 1 并提示唯一候选', async () => {
    const near = { ...ISSUE, id: '02fa8b9d-0000-4000-8000-000000000000', title: '回执增强', status: '待规划' };
    handler = (m, u) => {
      if (m === 'GET' && u.split('?')[0] === '/api/workspaces') return { status: 200, body: [WS] };
      if (m === 'GET' && u.startsWith('/api/issues?workspace=ws1')) return { status: 200, body: [near] };
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'comment', '02fa8b9e', '进展'], t.io);
    expect(code).toBe(1);
    expect(t.err()).toContain('任务不存在；你是不是想写 02fa8b9d 回执增强');
    expect(calls.some(c => c.url.endsWith('/comments'))).toBe(false);
  });

  it('完整 UUID 写错一位：编辑距离 ≤2 给出候选', async () => {
    const near = { ...ISSUE, id: '02fa8b9d-0000-4000-8000-000000000000', title: '回执增强', status: '待规划' };
    handler = (m, u) => {
      if (m === 'GET' && u.split('?')[0] === '/api/workspaces') return { status: 200, body: [WS] };
      if (m === 'GET' && u.startsWith('/api/issues?workspace=ws1')) return { status: 200, body: [near] };
      return undefined;
    };
    const t = makeIo();
    const typo = '02fa8b9e-0000-4000-8000-000000000000';
    const code = await main(['node', 'kb', '--server', base, 'update', typo, '--title', '新标题'], t.io);
    expect(code).toBe(1);
    expect(t.err()).toContain('你是不是想写 02fa8b9d 回执增强');
    // 完整 UUID 只能由服务端 404 判定：PATCH 打过一次（失败），不做写重试
    expect(calls.filter(c => c.method === 'PATCH')).toHaveLength(1);
  });

  it('随机 id 无候选：保持原文案，不猜', async () => {
    handler = (m, u) => {
      if (m === 'GET' && u.split('?')[0] === '/api/workspaces') return { status: 200, body: [WS] };
      if (m === 'GET' && u.startsWith('/api/issues?workspace=ws1')) return { status: 200, body: [ISSUE] };
      return undefined;
    };
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'comment', 'ffffffffffff', '进展'], t.io);
    expect(code).toBe(1);
    expect(t.err()).toContain('任务不存在');
    expect(t.err()).not.toContain('你是不是想写');
  });
});

describe('CLI-UX 缺参提示命令名（N-04）', () => {
  it('--server 的取值不会被当成命令名：提示 kb knowledge --help，不含 URL', async () => {
    const t = makeIo();
    const code = await main(['node', 'kb', '--server', base, 'knowledge', 'list'], t.io);
    expect(code).toBe(1);
    expect(t.err()).toContain('kb knowledge --help');
    expect(t.err()).not.toContain(base);
    expect(t.err()).not.toContain('127.0.0.1');
  });

  it('--server=<url> 等号写法同样跳过', async () => {
    const t = makeIo();
    const code = await main(['node', 'kb', `--server=${base}`, 'knowledge', 'list'], t.io);
    expect(code).toBe(1);
    expect(t.err()).toContain('kb knowledge --help');
    expect(t.err()).not.toContain(base);
  });
});
