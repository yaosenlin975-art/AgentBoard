/**
 * MCP 简化 C：前缀解析服务端化。
 * 新服务端一次 id_prefix 查询即可定位；旧服务端 400/404 时回落整区扫描，输出不变。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHarness } from './helpers.js';

const baseConfig = { baseUrl: 'http://127.0.0.1:8787', workspaceId: 'workspace-a', agentId: 'codex' };
const FULL_ID = '5f1b2c34-0000-4000-8000-000000000001';
const PREFIX_FIELDS = { id: FULL_ID, title: '卡', status: '进行中', workspace_id: 'workspace-a' };

const fetchFor = (mode: 'filtered' | 'legacy'): ReturnType<typeof vi.fn> => vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input);
  if (url.includes('/issues?')) {
    if (url.includes('id_prefix=')) {
      if (mode === 'legacy') return Response.json({ error: { code: 'VALIDATION_ERROR', message: 'unknown query' } }, { status: 400 });
      return Response.json({ items: url.includes('id_prefix=5f1b2c34') ? [PREFIX_FIELDS] : [], next_offset: null });
    }
    const offset = Number(new URL(url).searchParams.get('offset') ?? '0');
    return Response.json({ items: offset === 0 ? [PREFIX_FIELDS] : [], next_offset: null });
  }
  return Response.json({ id: FULL_ID, title: '卡', status: '进行中', workspace_id: 'workspace-a', description: '' });
});

describe('MCP 简化 C：服务端 id_prefix 与旧服务端回落', () => {
  const harnesses: Array<ReturnType<typeof createHarness>> = [];
  afterEach(async () => {
    await Promise.all(harnesses.splice(0).map(harness => harness.close()));
  });
  const start = async (fetchMock: ReturnType<typeof vi.fn>) => {
    const harness = createHarness(baseConfig, fetchMock as unknown as typeof fetch);
    harnesses.push(harness);
    await harness.start();
    return harness;
  };
  const listCalls = (fetchMock: ReturnType<typeof vi.fn>) =>
    fetchMock.mock.calls.filter(call => String(call[0]).includes('/issues?'));

  it('唯一前缀：仅 1 次列表请求且带 id_prefix，详情用真实 id', async () => {
    const fetchMock = fetchFor('filtered');
    const harness = await start(fetchMock);
    const response = await harness.request('tools/call', { name: 'get_task', arguments: { task_id: '5f1b2c34' } });
    expect(response.result?.structuredContent).toMatchObject({ ok: true });
    const lists = listCalls(fetchMock);
    expect(lists).toHaveLength(1);
    expect(String(lists[0]![0])).toContain('id_prefix=5f1b2c34');
    expect(String(lists[0]![0])).not.toContain('offset=');
    expect(fetchMock.mock.calls.some(call => String(call[0]).includes(`/issues/${FULL_ID}`))).toBe(true);
  });

  it('旧服务端返回 400：回落到整区扫描，输出不变', async () => {
    const fetchMock = fetchFor('legacy');
    const harness = await start(fetchMock);
    const response = await harness.request('tools/call', { name: 'get_task', arguments: { task_id: '5f1b2c34' } });
    expect(response.result?.structuredContent).toMatchObject({ ok: true });
    const lists = listCalls(fetchMock);
    expect(lists).toHaveLength(2);
    expect(String(lists[1]![0])).not.toContain('id_prefix=');
    expect(fetchMock.mock.calls.some(call => String(call[0]).includes(`/issues/${FULL_ID}`))).toBe(true);
  });
});
