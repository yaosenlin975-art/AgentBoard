/**
 * MOJI-GUARD：知识页 create / revise 的写入后回读校验。
 * 假服务端复现「中文落库成 ? 串」，断言错误文案、正常往返不误报、失败不重试。
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main } from '../src/index.js';

type Breakage = 'none' | 'mangle' | 'drop-readback';

const PAGE_ID = '11111111-2222-4333-8444-555555555555';
const SOURCES = JSON.stringify([{ source_id: 's', source_type: 'file', locator: 'README.md', captured_at: 1, content_hash: 'a'.repeat(64) }]);
const EVIDENCE = JSON.stringify([{ source_id: 's', locator: 'README.md:1' }]);

let server: Server;
let base = '';
let breakage: Breakage = 'none';
let calls: Array<{ method: string; url: string }> = [];
let storedBody = '';

function corrupt(text: string): string {
  return breakage === 'mangle' ? text.replace(/[^\x00-\x7F]/g, '?') : text;
}

function mockPage(bodyMd: string, revision: number) {
  return { id: PAGE_ID, scope: 'common', workspace_id: null, slug: 's', title: '标题', body_md: bodyMd, revision, status: 'active' };
}

beforeEach(async () => {
  breakage = 'none';
  calls = [];
  storedBody = '';
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c as Buffer));
    req.on('end', () => {
      const method = req.method ?? '';
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const raw = Buffer.concat(chunks).toString('utf8');
      const payload = (raw === '' ? {} : JSON.parse(raw)) as Record<string, unknown>;
      calls.push({ method, url: req.url ?? '' });
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      const fail = (status: number, message: string) => send(status, { error: { code: 'MOCK', message } });

      if (method === 'GET' && url.pathname === '/api/workspaces') {
        return send(200, [{ id: 'ws1', name: '前端', path: 'D:/ws/frontend', created_at: 1 }]);
      }
      if (method === 'POST' && url.pathname === '/api/knowledge/pages') {
        storedBody = corrupt(String(payload.body_md ?? ''));
        return send(200, mockPage(storedBody, 1));
      }
      if (method === 'PUT' && url.pathname === `/api/knowledge/pages/${PAGE_ID}`) {
        storedBody = corrupt(String(payload.body_md ?? ''));
        return send(200, mockPage(storedBody, 2));
      }
      if (method === 'GET' && url.pathname === `/api/knowledge/pages/${PAGE_ID}`) {
        if (breakage === 'drop-readback') return fail(404, '接口不存在: GET /api/knowledge/pages/:id');
        return send(200, mockPage(storedBody, 1));
      }
      return fail(404, 'mock 未匹配');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function makeIo(stdinText: string) {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: { write: (s: string) => { out.push(s); }, writeErr: (s: string) => { err.push(s); }, readStdin: async () => stdinText },
    out: () => out.join(''),
    err: () => err.join(''),
  };
}

const run = async (args: string[], stdinText = '') => {
  const t = makeIo(stdinText);
  const code = await main(['node', 'kb', '--server', base, ...args], t.io);
  return { code, out: t.out(), err: t.err() };
};

const createArgs = ['knowledge', 'create', '--scope', 'common', '--title', '标题', '--slug', 's', '--stdin', '--sources', SOURCES, '--evidence', EVIDENCE];
const reviseArgs = ['knowledge', 'revise', PAGE_ID, '--scope', 'common', '--expected-revision', '1', '--stdin'];
const writeCalls = () => calls.filter((c) => c.method === 'POST' || c.method === 'PUT').length;

describe('MOJI-GUARD 知识页 create / revise 回读校验', () => {
  it('中文落库成 ? 串：create 和 revise 都 exit 1，报出连续问号、位置与已写入 page id', async () => {
    breakage = 'mangle';

    const created = await run(createArgs, '设计说明：中文正文第一行\n验收标准：逐字一致');
    expect(created.code).toBe(1);
    expect(created.err).toContain('写入校验失败');
    expect(created.err).toContain('正文');
    expect(created.err).toMatch(/连续 \d+ 个 \?/);
    expect(created.err).toContain('第 1 字符起');
    expect(created.err).toContain(PAGE_ID);

    const revised = await run(reviseArgs, '修订说明：中文正文第二行');
    expect(revised.code).toBe(1);
    expect(revised.err).toContain('写入校验失败');
    expect(revised.err).toMatch(/连续 \d+ 个 \?/);
    expect(revised.err).toContain(PAGE_ID);
  });

  it('正常中文往返（单个/两个问号、原文自带三个问号、多行）不误报', async () => {
    const body = '问题？单个\n两个?? 合法\n原文已有 ??? 也合法';
    const created = await run(createArgs, body);
    expect(created.code).toBe(0);
    expect(created.err).not.toContain('写入校验失败');

    const revised = await run(reviseArgs, '改后正文：中文含 ??? 问号串\n第二行');
    expect(revised.code).toBe(0);
    expect(revised.err).not.toContain('写入校验失败');
  });

  it('校验失败只写一次，回读一次，不重试不自删', async () => {
    breakage = 'mangle';
    const before = calls.length;
    const created = await run(createArgs, '中文正文一次写入');
    expect(created.code).toBe(1);
    expect(writeCalls()).toBe(1);
    expect(calls.length - before).toBe(2);

    const beforeRevise = calls.length;
    const revised = await run(reviseArgs, '中文正文二次写入');
    expect(revised.code).toBe(1);
    expect(writeCalls()).toBe(2);
    expect(calls.length - beforeRevise).toBe(2);
  });

  it('回读路由失败时报「未确认」并保留已写入 page id', async () => {
    breakage = 'drop-readback';
    const created = await run(createArgs, '中文正文');
    expect(created.code).toBe(1);
    expect(created.err).toContain('写入校验失败');
    expect(created.err).toContain('回读');
    expect(created.err).toContain(PAGE_ID);

    const revised = await run(reviseArgs, '中文正文');
    expect(revised.code).toBe(1);
    expect(revised.err).toContain('回读');
    expect(revised.err).toContain(PAGE_ID);
  });
});
