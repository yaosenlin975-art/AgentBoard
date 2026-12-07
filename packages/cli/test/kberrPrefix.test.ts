/**
 * fd927877：错误 stderr 统一机器可匹配标记。
 *
 * 口径：agent-v1（默认）保持协议行 `ERROR <code> <message>`（该前缀即机器可匹配标记，协议被
 * KB-CLI-2 与 golden 钉死）；legacy 错误行统一加 `KBERR: ` 前缀；raw-json 错误体仍在 stdout 且
 * stderr 保持空（CLI-04 契约，机器计数走 JSON error.code）；用法错误在 legacy 带 KBERR: 前缀。
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../src/index.js';

let server: Server;
let base = '';

beforeEach(async () => {
  vi.stubEnv('KB_AGENT', 'kberr-test');
  server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.setHeader('x-agentboard-version', '0.1.0');
    res.writeHead(404);
    res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'mock 未匹配' } }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  vi.unstubAllEnvs();
});

const run = async (args: string[]) => {
  const out: string[] = []; const err: string[] = [];
  const io = { write: (s: string) => { out.push(s); }, writeErr: (s: string) => { err.push(s); }, readStdin: async () => '' };
  const code = await main(['node', 'kb', '--server', base, ...args], io);
  return { code, out: out.join(''), err: err.join('') };
};

describe('KBERR：错误 stderr 机器可匹配标记', () => {
  it('legacy 运行期错误带 KBERR: 前缀，可 grep 精确计数', async () => {
    vi.stubEnv('KB_OUTPUT', 'legacy');
    const { code, err } = await run(['show', 'nosuchissue']);
    expect(code).toBe(1);
    expect(err).toContain('KBERR:');
    expect(err.split('KBERR:').length - 1).toBe(1);
  });

  it('raw-json 运行期错误：stdout JSON 体，stderr 保持空（CLI-04）', async () => {
    const { code, out, err } = await run(['--raw-json', 'show', 'nosuchissue']);
    expect(code).toBe(1);
    expect(out).toContain('"error"');
    expect(err).toBe('');
  });

  it('agent-v1（默认）错误保持协议行 ERROR <code> <message>', async () => {
    const { code, err } = await run(['show', 'nosuchissue']);
    expect(code).toBe(1);
    expect(err).toContain('ERROR NOT_FOUND ');
  });

  it('legacy 用法错误带 KBERR: 前缀', async () => {
    vi.stubEnv('KB_OUTPUT', 'legacy');
    const { code, err } = await run(['show']);
    expect(code).not.toBe(0);
    expect(err).toContain('KBERR:');
    expect(err).toContain('错误：');
  });
});
