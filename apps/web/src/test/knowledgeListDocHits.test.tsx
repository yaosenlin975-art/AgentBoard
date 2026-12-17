/**
 * 48c1f2e9 + 97f31c82：知识库「列表」搜索合并命中项目文档（Docs/ 与工作区根 md）。
 * 用户截图场景复刻：Docs/实施计划.md 明明存在，列表搜「实施计划」却「没有匹配的知识」。
 * 97f31c82 后：Docs/ 文档由服务端作为一等卡（source_kind=project_doc）返回在 /api/knowledge/search，
 * 列表直接显示知识卡；「根目录文档」分组只保留工作区根目录的普通 md 命中，避免同一文档重复出现。
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, beforeEach } from 'vitest';
import { server } from './server';
import { KnowledgePanel } from '../components/knowledge/KnowledgePanel';

const WS = 'e41eb0fb-c367-43cf-a99d-6dc5239a5694';
// 与本机 GET /api/knowledge/search?q=实施计划 的一等卡行同形（97f31c82 契约）
const planDoc = {
  page_id: '6ec1ba3c3fc47ea4',
  scope: 'workspace' as const,
  workspace_id: WS,
  revision: 1,
  status: 'active' as const,
  snippet: '阶段一：接线验证。',
  source_kind: 'project_doc' as const,
  path: 'Docs/实施计划.md',
  title: 'AgentBoard 实施计划',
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
      return HttpResponse.json({ items: [], total: 0 });
    }),
    http.get('/api/knowledge/sources/detail', ({ request }) => {
      const params = new URL(request.url).searchParams;
      detailCalls.push(params);
      return HttpResponse.json({ source: { id: planDoc.page_id, workspace_id: WS, origin: 'docs', rel_path: '实施计划.md', title: planDoc.title, bytes: 25187, mtime_ms: 1793441531401, content_hash: 'e'.repeat(64) }, body_md: '# AgentBoard 实施计划\n\n阶段一：接线验证。' });
    }),
  );
});

function search(text: string) {
  fireEvent.change(screen.getByLabelText('搜索知识'), { target: { value: text } });
  fireEvent.submit(screen.getByLabelText('搜索知识').closest('form')!);
}

describe('列表搜索合并项目文档命中（48c1f2e9 / 97f31c82）', () => {
  it('截图场景：Docs/实施计划.md 作为一等卡命中 → 不再「没有匹配的知识」，可点开项目文档详情', async () => {
    server.use(
      http.get('/api/knowledge/search', () => HttpResponse.json([planDoc])),
    );
    mount();
    search('实施计划');
    const item = await screen.findByTestId(`knowledge-item-${planDoc.page_id}`);
    expect(item).toHaveTextContent('AgentBoard 实施计划');
    expect(within(item).getByTestId('knowledge-path')).toHaveTextContent('Docs/实施计划.md');
    expect(within(item).getByTestId('knowledge-source')).toHaveAttribute('data-source-kind', 'project_doc');
    expect(screen.queryByTestId('knowledge-empty')).toBeNull();
    // Docs/ 文档已由一等卡承载，不再出现在「根目录文档」分组
    expect(screen.queryByTestId('knowledge-list-doc-hits')).toBeNull();
    // 仍会查根目录来源索引（供「根目录文档」分组），但 Docs 文档不重复出现
    expect(sourcesCalls.some(p => p.get('q') === '实施计划' && p.get('workspace_id') === WS)).toBe(true);

    fireEvent.click(within(item).getByText('AgentBoard 实施计划'));
    expect(await screen.findByTestId('knowledge-project-doc-detail-meta')).toHaveTextContent('Docs/实施计划.md');
    expect(await screen.findByText('阶段一：接线验证。')).toBeInTheDocument();
    expect(detailCalls.some(p => p.get('id') === planDoc.page_id && p.get('workspace_id') === WS)).toBe(true);
  });

  it('知识页与项目文档同时命中 → 两个来源都在；root 来源路径不带 Docs/ 前缀', async () => {
    server.use(
      http.get('/api/knowledge/search', () => HttpResponse.json([
        { page_id: 'p-1', scope: 'workspace', workspace_id: WS, title: '规则沉淀页', revision: 1, status: 'active', snippet: '…规则…' },
        planDoc,
      ])),
      http.get('/api/knowledge/sources', () => HttpResponse.json({ items: [rootDoc], total: 1 })),
    );
    mount();
    search('规则');
    expect(await screen.findByText('规则沉淀页')).toBeInTheDocument();
    expect(screen.getByTestId(`knowledge-item-${planDoc.page_id}`)).toHaveTextContent('AgentBoard 实施计划');
    const hits = await screen.findByTestId('knowledge-list-doc-hits');
    expect(hits).toHaveTextContent('根目录文档 · 1 条匹配');
    expect(hits).toHaveTextContent('AgentBoard 项目规则（索引）');
    expect(hits).toHaveTextContent('AGENTS.md');
    expect(hits).not.toHaveTextContent('Docs/AGENTS.md');
    // Docs 文档不重复出现在根目录分组
    expect(hits).not.toHaveTextContent('实施计划');
  });

  it('两边都无命中 → 仍显示「没有匹配的知识」空态，不出现文档分组', async () => {
    server.use(http.get('/api/knowledge/sources', () => HttpResponse.json({ items: [], total: 0 })));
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
