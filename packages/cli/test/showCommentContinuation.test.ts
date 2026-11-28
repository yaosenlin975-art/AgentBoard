/**
 * CLI-2：kb show 单条评论续读、--since 增量与时间字段。
 * 本地 mock server，覆盖 REST 窗口参数、NEXT_OFFSET、无评论请求与多 id 参数错误。
 */
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main } from '../src/index.js';

const ID = 'iss1';
const CID = 'c1';
const UPDATED = 1_767_000_000_000;
const LONG = '甲'.repeat(5000);

const ISSUE = {
  id: ID, workspace_id: 'ws1', title: 'show 卡', description: '正文', priority: '高',
  labels: [], status: '待规划', sort_order: 0, parent_issue_id: null, claimed_by: null,
  claimed_at: null, session_id: null, comment_count: 1, created_at: 1, updated_at: UPDATED,
  due_date: null, due_time: null,
};

let server: Server;
let base = '';
let calls: Array<{ method: string; url: string }> = [];
let cwd: string;
let oldCwd: string;

beforeEach(async () => {
  calls = [];
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c as Buffer));
    req.on('end', () => {
      const url = req.url ?? '';
      calls.push({ method: req.method ?? '', url });
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (url.startsWith(`/api/issues/${ID}/comments/${CID}?`)) {
        const params = new URLSearchParams(url.slice(url.indexOf('?') + 1));
        const offset = Number(params.get('content_offset_chars') ?? 0);
        const max = Number(params.get('content_max_chars') ?? 4000);
        const chars = Array.from(LONG);
        const content = chars.slice(offset, offset + max).join('');
        const next = offset + max < chars.length ? offset + max : null;
        send(200, { id: CID, author: 'agent:a', ts: 123, content, truncated: next !== null, next_content_offset_chars: next });
        return;
      }
      if (url.startsWith(`/api/issues/${ID}/comments`)) {
        send(200, [{ id: CID, author: 'agent:a', ts: 123, content: LONG, attachments: [] }]);
        return;
      }
      if (url.startsWith(`/api/issues/${ID}`)) {
        send(200, ISSUE);
        return;
      }
      send(404, { error: { code: 'NOT_FOUND', message: 'mock 未匹配' } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  oldCwd = process.cwd();
  cwd = mkdtempSync(join(tmpdir(), 'kb-show-cont-'));
  process.chdir(cwd);
});

afterEach(async () => {
  process.chdir(oldCwd);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(cwd, { recursive: true, force: true });
});

const run = async (args: string[]) => {
  const out: string[] = []; const err: string[] = [];
  const io = { write: (s: string) => { out.push(s); }, writeErr: (s: string) => { err.push(s); }, readStdin: async () => '' };
  const code = await main(['node', 'kb', '--server', base, ...args], io);
  return { code, out: out.join(''), err: err.join('') };
};

describe('kb show 续读与增量', () => {
  it('--comment 输出 COMMENT/CONTENT 段，截断给 NEXT_OFFSET', async () => {
    const result = await run(['show', ID, '--comment', CID]);
    expect(result.code).toBe(0);
    expect(result.out).toContain(`COMMENT ${CID} agent:a 123\n`);
    expect(result.out).toContain('CONTENT 4000\n');
    expect(result.out).toContain('NEXT_OFFSET 4000\n');
    const url = calls.find((c) => c.url.includes(`/comments/${CID}?`))?.url ?? '';
    expect(url).toContain('content_offset_chars=0');
    expect(url).toContain('content_max_chars=4000');
  });

  it('--offset 续读被截断的余量，读完不再给 NEXT_OFFSET', async () => {
    const result = await run(['show', ID, '--comment', CID, '--offset', '4000']);
    expect(result.code).toBe(0);
    expect(result.out).toContain('CONTENT 1000\n');
    expect(result.out).not.toContain('NEXT_OFFSET');
    expect(calls.some((c) => c.url.includes('content_offset_chars=4000'))).toBe(true);
  });

  it('--comment 的 --offset/--max-chars 非法值退出 1', async () => {
    expect((await run(['show', ID, '--comment', CID, '--offset', '-1'])).code).toBe(1);
    expect((await run(['show', ID, '--comment', CID, '--max-chars', '0'])).code).toBe(1);
  });

  it('--raw-json 的 --comment 回服务端原样', async () => {
    const result = await run(['--raw-json', 'show', ID, '--comment', CID]);
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.out) as Record<string, unknown>;
    expect(parsed.id).toBe(CID);
    expect(parsed.next_content_offset_chars).toBe(4000);
  });

  it('--since 未变化只回 UNCHANGED，且不拉评论', async () => {
    const result = await run(['show', ID, '--since', String(UPDATED)]);
    expect(result.code).toBe(0);
    expect(result.out).toBe(`UNCHANGED ${ID} updated_at=2025-12-29 17:20 updated_ms=${UPDATED}\n`);
    expect(calls.some((c) => c.url.endsWith('/comments'))).toBe(false);
  });

  it('--since 过期则正常输出，STATE 带可读时间与 updated_ms', async () => {
    const result = await run(['show', ID, '--since', String(UPDATED - 1)]);
    expect(result.code).toBe(0);
    expect(result.out).toContain(`updated_at=2025-12-29 17:20 updated_ms=${UPDATED}`);
    expect(calls.some((c) => c.url.endsWith('/comments'))).toBe(true);
  });

  it('多 id 与 --comment 同用退出 1', async () => {
    const result = await run(['show', ID, ID, '--comment', CID]);
    expect(result.code).toBe(1);
    expect(result.err).toContain('--comment 只支持单个任务');
  });
});
