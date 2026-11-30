// CLI-5：create-issue --description-stdin 的行话验收（多行、引号、BOM、CRLF、互斥、空描述）。
process.env.KB_CLI_SKIP_CWD_WORKSPACE_HEADER = '1';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../src/index.js';

interface Recorded { method: string; url: string; body: unknown }
type Handler = (method: string, url: string, body: unknown) => { status: number; body?: unknown } | undefined;

const WS = { id: 'ws1', name: '前端', path: 'D:/ws/frontend', created_at: 1 };

let server: Server;
let base = '';
let calls: Recorded[] = [];
let handler: Handler = () => undefined;
let tmp = '';

const issue = (description: string) => ({
  id: 'iss1', workspace_id: 'ws1', title: '标题', description, priority: '中', labels: [],
  status: '待规划', sort_order: 0, claimed_by: null, claimed_at: null, session_id: null,
  comment_count: 0, created_at: 1, updated_at: 1,
});

beforeEach(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'kb-cli5-stdin-'));
  calls = [];
  handler = () => undefined;
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(c as Buffer));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: unknown;
      try { body = raw === '' ? undefined : JSON.parse(raw); } catch { body = raw; }
      calls.push({ method: req.method ?? '', url: req.url ?? '', body });
      const reply = handler(req.method ?? '', req.url ?? '', body);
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
  rmSync(tmp, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

function makeIo(stdin: string) {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: { write: (s: string) => { out.push(s); }, writeErr: (s: string) => { err.push(s); }, readStdin: async () => stdin },
    out: () => out.join(''),
    err: () => err.join(''),
  };
}

/** GET workspaces + POST issues + MOJI-GUARD 回读，回读按 POST 的 description 原样应答 */
function withCreate(expectedDescription: string): void {
  handler = (method, url, body) => {
    if (method === 'GET' && url.split('?')[0] === '/api/workspaces') return { status: 200, body: [WS] };
    if (method === 'POST' && url === '/api/issues') {
      const description = (body as { description?: string }).description ?? '';
      return { status: 200, body: issue(description) };
    }
    if (method === 'GET' && url.startsWith('/api/issues/iss1')) return { status: 200, body: issue(expectedDescription) };
    return undefined;
  };
}

const postBody = () => calls.find(c => c.method === 'POST' && c.url === '/api/issues')?.body as { description?: string; allow_empty?: boolean } | undefined;

describe('CLI-5 create-issue --description-stdin', () => {
  it('Get-Content -Raw 逐字一致：多行、含引号与反斜杠', async () => {
    const file = join(tmp, 'desc.md');
    const text = '第一行：目标\r\n第二行含 "双引号" 与 \\ 反斜杠\r\n第三行：验收\r\n';
    writeFileSync(file, text, 'utf8');
    const stdin = readFileSync(file, 'utf8'); // 等价于 Get-Content -Raw
    const expected = '第一行：目标\n第二行含 "双引号" 与 \\ 反斜杠\n第三行：验收';
    withCreate(expected);
    const t = makeIo(stdin);
    const code = await main(['node', 'kb', '--server', base, 'create-issue', 'ws1', '标题', '--description-stdin'], t.io);
    expect(code).toBe(0);
    expect(postBody()!.description).toBe(expected);
  });

  it('剥 BOM、CRLF→LF、只去末尾一个换行', async () => {
    withCreate('A\nB\n');
    const t = makeIo('\uFEFFA\r\nB\r\n\r\n');
    const code = await main(['node', 'kb', '--server', base, 'create-issue', 'ws1', '标题', '--description-stdin'], t.io);
    expect(code).toBe(0);
    expect(postBody()!.description).toBe('A\nB\n');
  });

  it('回读 kb show iss1 --raw-json 与落库描述相等', async () => {
    const expected = '第一行\n第二行 "引号"';
    withCreate(expected);
    const createIo = makeIo(`${expected}\n`);
    expect(await main(['node', 'kb', '--server', base, 'create-issue', 'ws1', '标题', '--description-stdin'], createIo.io)).toBe(0);
    const showIo = makeIo('');
    expect(await main(['node', 'kb', '--server', base, '--raw-json', 'show', 'iss1'], showIo.io)).toBe(0);
    expect((JSON.parse(showIo.out()) as { description: string }).description).toBe(expected);
  });

  it('-d 与 --description-stdin 同给 → 参数错误退出 1、无 POST', async () => {
    withCreate('x');
    const t = makeIo('来自 stdin');
    const code = await main(['node', 'kb', '--server', base, 'create-issue', 'ws1', '标题', '-d', '来自参数', '--description-stdin'], t.io);
    expect(code).toBe(1);
    expect(t.err()).toContain('--description-stdin 与 -d/--description 互斥');
    expect(calls.filter(c => c.method === 'POST')).toHaveLength(0);
  });

  it('读到空内容 → 报错；--allow-empty 可豁免', async () => {
    withCreate('');
    const t1 = makeIo('');
    const code1 = await main(['node', 'kb', '--server', base, 'create-issue', 'ws1', '标题', '--description-stdin'], t1.io);
    expect(code1).toBe(1);
    expect(t1.err()).toContain('描述不能为空');
    expect(calls.filter(c => c.method === 'POST')).toHaveLength(0);

    const t2 = makeIo('');
    const code2 = await main(['node', 'kb', '--server', base, 'create-issue', 'ws1', '标题', '--description-stdin', '--allow-empty'], t2.io);
    expect(code2).toBe(0);
    expect(postBody()!.allow_empty).toBe(true);
  });

  it('--file 与 stdin 等效：剥 BOM、CRLF→LF、去末尾一个换行', async () => {
    const file = join(tmp, 'desc.md');
    writeFileSync(file, '\uFEFF第一行\r\n第二行 "引号"\r\n', 'utf8');
    withCreate('第一行\n第二行 "引号"');
    const t = makeIo('不应读取 stdin');
    const code = await main(['node', 'kb', '--server', base, 'create-issue', 'ws1', '标题', '--file', file], t.io);
    expect(code).toBe(0);
    expect(postBody()!.description).toBe('第一行\n第二行 "引号"');
  });

  it('--file 与 -d/--description-stdin 互斥且不发请求', async () => {
    const file = join(tmp, 'desc.md');
    writeFileSync(file, '文件描述', 'utf8');
    for (const extra of [['-d', '行内描述'], ['--description-stdin']]) {
      const t = makeIo('stdin 描述');
      const code = await main(['node', 'kb', '--server', base, 'create-issue', 'ws1', '标题', '--file', file, ...extra], t.io);
      expect(code).toBe(1);
      expect(t.err()).toContain('--file 与 -d/--description、--description-stdin 互斥');
    }
    expect(calls).toHaveLength(0);
  });

  it('--file 不存在或为空时退出 1 且不发请求', async () => {
    const missing = join(tmp, 'missing.md');
    const t1 = makeIo('');
    expect(await main(['node', 'kb', '--server', base, 'create-issue', 'ws1', '标题', '--file', missing], t1.io)).toBe(1);
    expect(t1.err()).toContain('--file 读取失败');

    const empty = join(tmp, 'empty.md');
    writeFileSync(empty, '', 'utf8');
    const t2 = makeIo('');
    expect(await main(['node', 'kb', '--server', base, 'create-issue', 'ws1', '标题', '--file', empty], t2.io)).toBe(1);
    expect(t2.err()).toContain('描述不能为空');
    expect(calls).toHaveLength(0);
  });
});
