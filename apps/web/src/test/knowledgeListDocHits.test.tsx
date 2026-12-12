/**
 * 48c1f2e9：知识库「列表」搜索合并命中项目文档（Docs/ 与工作区根 md）。
 * 用户截图场景复刻：Docs/实施计划.md 明明存在，列表搜「实施计划」却「没有匹配的知识」。
 * 修复后：搜索同时查 /api/knowledge/sources（只读来源索引），命中以「项目文档」分组呈现，
 * 点击带同一搜索词切到项目文档视图并打开详情。
 * 夹具字段取自真实服务端响应（sourceIndex.ts / 本机 8787 实测）。
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, beforeEach } from 'vitest';
import { server } from './server';
import { KnowledgePanel } from '../components/knowledge/KnowledgePanel';

const WS = 'e41eb0fb-c367-43cf-a99d-6dc5239a5694';
// 与本机 GET /api/knowledge/sources?q=实施计划 的首条命中同形
const planDoc = {
  id: '6ec1ba3c3fc47ea4', workspace_id: WS, origin: 'docs' as const,
  rel_path: '实施计划.md', title: 'AgentBoard 实施计划',
  bytes: 25187, mtime_ms: 1793441531401, content_hash: 'e'.repeat(64),
};
const rootDoc = {
  id: '247ac2d436b055bc', workspace_id: WS, origin: 'root' as const,
  rel_path: 'AGENTS.md', title: 'AgentBoard 项目规则（索引）',
  bytes: 4812, mtime_ms: 1796361080068, content_hash: 'f'.repeat(64),
};

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><KnowledgePanel workspaceId={WS} /></QueryClientProvider>);
}

let sourcesCalls: URLSearchParams[];
let detailCalls: URLSearchParams[];

beforeEach(() => {
  sourcesCalls = [];
  detailCalls = [];
  localStorage.clear();
  server.use(
    http.get('/api/knowledge/pages', () => HttpResponse.json({ items: [], next_offset: null })),
    http.get('/api/knowledge/search', () => HttpResponse.json([])),
    http.get('/api/knowledge/sources', ({ request }) => {
      const params = new URL(request.url).searchParams;
      sourcesCalls.push(params);
      const q = params.get('q') ?? '';
      const items = q === '实施计划' ? [planDoc] : q === '规则' ? [rootDoc] : [];
      return HttpResponse.json({ items, total: items.length });
    }),
    http.get('/api/knowledge/sources/detail', ({ request }) => {
      const params = new URL(request.url).searchParams;
      detailCalls.push(params);
      return HttpResponse.json({ source: planDoc, body_md: '# AgentBoard 实施计划\n\n阶段一：接线验证。' });
    }),
  );
});

function search(text: string) {
  fireEvent.change(screen.getByLabelText('搜索知识'), { target: { value: text } });
  fireEvent.submit(screen.getByLabelText('搜索知识').closest('form')!);
}

describe('列表搜索合并项目文档命中（48c1f2e9）', () => {
  it('截图场景：知识页无命中但 Docs/实施计划.md 命中 → 不再「没有匹配的知识」，列出文档并可点开详情', async () => {
    mount();
    search('实施计划');
    const hits = await screen.findByTestId('knowledge-list-doc-hits');
    expect(hits).toHaveTextContent('AgentBoard 实施计划');
    expect(hits).toHaveTextContent('Docs/实施计划.md');
    expect(screen.queryByTestId('knowledge-empty')).toBeNull();
    // 搜索词与显式 workspace_id 都传给了来源索引
    expect(sourcesCalls.some(p => p.get('q') === '实施计划' && p.get('workspace_id') === WS)).toBe(true);

    fireEvent.click(screen.getByTestId(`knowledge-doc-hit-${planDoc.id}`).querySelector('button')!);
    // 带同一搜索词切到项目文档视图并选中详情
    await waitFor(() => expect(screen.getByTestId('knowledge-docs-detail')).toHaveTextContent('阶段一：接线验证。'));
    expect(screen.getByLabelText('搜索项目文档')).toHaveValue('实施计划');
    expect(detailCalls.some(p => p.get('id') === planDoc.id && p.get('workspace_id') === WS)).toBe(true);
  });

  it('知识页与项目文档同时命中 → 两个分组都在；root 来源路径不带 Docs/ 前缀', async () => {
    server.use(
      http.get('/api/knowledge/search', () => HttpResponse.json([
        { page_id: 'p-1', id: 'p-1', scope: 'workspace', workspace_id: WS, title: '规则沉淀页', revision: 1, status: 'active', expires_at: null, snippet: '…规则…' },
      ])),
    );
    mount();
    search('规则');
    expect(await screen.findByText('规则沉淀页')).toBeInTheDocument();
    const hits = await screen.findByTestId('knowledge-list-doc-hits');
    expect(hits).toHaveTextContent('AgentBoard 项目规则（索引）');
    expect(hits).toHaveTextContent('AGENTS.md');
    expect(hits).not.toHaveTextContent('Docs/AGENTS.md');
  });

  it('两边都无命中 → 仍显示「没有匹配的知识」空态，不出现文档分组', async () => {
    mount();
    search('不存在的词');
    await waitFor(() => expect(screen.getByTestId('knowledge-empty')).toHaveTextContent('没有匹配的知识'));
    expect(screen.queryByTestId('knowledge-list-doc-hits')).toBeNull();
  });

  it('未搜索（浏览态）不发来源搜索请求，列表保持知识页原样', async () => {
    mount();
    await waitFor(() => expect(screen.getByTestId('knowledge-empty')).toHaveTextContent('暂无知识'));
    expect(sourcesCalls).toHaveLength(0);
    expect(screen.queryByTestId('knowledge-list-doc-hits')).toBeNull();
  });
});