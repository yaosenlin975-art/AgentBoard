/** MCP 简化 C：page_id 短前缀四态（完整 UUID / 唯一 / 歧义 / <8 位）。 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHarness } from './helpers.js';

const config = { baseUrl: 'http://127.0.0.1:8787', workspaceId: 'workspace-a', agentId: 'codex' };
const FULL_ID = '5f1b2c34-0000-4000-8000-000000000001';
const OTHER_ID = '5f1b2c34-0000-4000-8000-000000000002';
const page = {
  id: FULL_ID, scope: 'workspace', workspace_id: 'workspace-a', slug: 'guide', title: 'Guide',
  body_md: 'body', status: 'active', revision: 2, expires_at: null,
  created_by: 'codex', updated_by: 'codex', created_at: 1, updated_at: 2, sources: [], evidence: [],
};

describe('MCP page_id 短前缀四态', () => {
  const harnesses: Array<ReturnType<typeof createHarness>> = [];
  afterEach(async () => Promise.all(harnesses.splice(0).map(harness => harness.close())));
  const run = async (fetcher: ReturnType<typeof vi.fn>, pageId: string) => {
    const harness = createHarness(config, fetcher as unknown as typeof fetch);
    harnesses.push(harness);
    await harness.start();
    return harness.request('tools/call', { name: 'read_knowledge', arguments: { page_id: pageId, scope: 'workspace' } });
  };
  const callsTo = (fetcher: ReturnType<typeof vi.fn>, path: string) =>
    fetcher.mock.calls.filter(call => String(call[0]).includes(path));

  it('完整 UUID 直接透传，不请求 resolve', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toContain(`/knowledge/pages/${FULL_ID}`);
      return Response.json(page);
    });
    const response = await run(fetcher, FULL_ID);
    expect(response.result?.structuredContent?.data?.page?.id).toBe(FULL_ID);
    expect(callsTo(fetcher, '/knowledge/resolve')).toHaveLength(0);
  });

  it('唯一前缀：resolve 后详情用完整 id', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/knowledge/resolve')) {
        expect(url).toContain('ref=5f1b2c34');
        return Response.json({ state: 'resolved', id: FULL_ID });
      }
      expect(url).toContain(`/knowledge/pages/${FULL_ID}`);
      return Response.json(page);
    });
    const response = await run(fetcher, '5f1b2c34');
    expect(response.result?.structuredContent?.data?.page?.id).toBe(FULL_ID);
    expect(callsTo(fetcher, '/knowledge/resolve')).toHaveLength(1);
  });

  it('歧义：KNOWLEDGE_REF_AMBIGUOUS 映射 INVALID_ARGUMENT 并逐字列候选', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/knowledge/resolve')) {
        return Response.json({ error: { code: 'KNOWLEDGE_REF_AMBIGUOUS', details: { candidates: [FULL_ID, OTHER_ID] } } }, { status: 409 });
      }
      throw new Error('详情不应被调用');
    });
    const response = await run(fetcher, '5f1b2c34');
    const error = response.result?.structuredContent?.error;
    expect(error?.code).toBe('INVALID_ARGUMENT');
    expect(error?.message).toContain('ambiguous: 2 matches');
    expect(error?.message).toContain(FULL_ID);
    expect(error?.message).toContain(OTHER_ID);
    expect(callsTo(fetcher, '/knowledge/resolve')).toHaveLength(1);
    expect(callsTo(fetcher, '/knowledge/pages/')).toHaveLength(0);
  });

  it('<8 位：本地拒绝，零请求', async () => {
    const fetcher = vi.fn(async () => { throw new Error('不应发请求'); });
    const response = await run(fetcher, 'abc');
    expect(response.result?.structuredContent?.error?.code).toBe('INVALID_ARGUMENT');
    expect(fetcher).not.toHaveBeenCalled();
  });
});
