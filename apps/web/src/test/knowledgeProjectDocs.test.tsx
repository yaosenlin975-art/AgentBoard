/**
 * 97f31c82：项目文档作为一等知识卡（服务端 source_kind==='project_doc'）。
 *
 * 覆盖卡面 item 6：
 * - 列表来源徽标（knowledge-source / data-source-kind）与工作区相对路径（knowledge-path）；
 * - 搜索去重：Docs/ 文档只在知识卡出现一次，工作区根目录命中仍在「根目录文档」分组；
 * - 点击项目文档走 GET/PUT /api/knowledge/sources/detail，且不调用 managed 写接口 /api/knowledge/pages/:id；
 * - 星图节点带来源标记（data-source-kind）并能打开项目文档详情；
 * - 深链 knowledge:<id> 经 /api/knowledge/resolve 返回 project_doc 后选中并打开项目文档详情。
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { server } from './server';
import { KnowledgePanel } from '../components/knowledge/KnowledgePanel';

const WS = 'e41eb0fb-c367-43cf-a99d-6dc5239a5694';

/** 服务端 /search 的一等卡行（Docs/ 文档） */
const projectRow = {
  page_id: 'proj1',
  title: 'AgentBoard 实施计划',
  scope: 'workspace',
  workspace_id: WS,
  revision: 1,
  status: 'active',
  snippet: '阶段一：接线验证。',
  source_kind: 'project_doc',
  path: 'Docs/实施计划.md',
};

/** /sources/detail 的 source 事实（与搜索行同 id） */
const projectSource = {
  id: 'proj1',
  workspace_id: WS,
  origin: 'docs',
  rel_path: '实施计划.md',
  title: 'AgentBoard 实施计划',
  bytes: 25187,
  mtime_ms: 1793441531401,
  content_hash: 'e'.repeat(64),
};

/** 工作区根目录的普通 md（只应出现在「根目录文档」分组与「项目文档」tab） */
const rootDoc = {
  id: '247ac2d436b055bc',
  workspace_id: WS,
  origin: 'root',
  rel_path: 'AGENTS.md',
  title: 'AgentBoard 项目规则（索引）',
  bytes: 4812,
  mtime_ms: 1796361080068,
  content_hash: 'f'.repeat(64),
};

let searchRows: Array<Record<string, unknown>> = [];
let sourceItems: Array<Record<string, unknown>> = [];
let detailCalls: string[] = [];
let putBodies: Array<Record<string, unknown>> = [];
let managedPutCalls: string[] = [];
let resolveBody: Record<string, unknown> | null = null;

function mount(deepLinkPageId: string | null = null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <KnowledgePanel workspaceId={WS} deepLinkPageId={deepLinkPageId} />
    </QueryClientProvider>,
  );
}

function search(text: string) {
  const input = screen.getByLabelText('搜索知识');
  fireEvent.change(input, { target: { value: text } });
  fireEvent.submit(input.closest('form')!);
}

beforeEach(() => {
  searchRows = [];
  sourceItems = [];
  detailCalls = [];
  putBodies = [];
  managedPutCalls = [];
  resolveBody = null;
  localStorage.clear();
  // jsdom 未实现 canvas 2d：返回 null，星图组件跳过绘制，DOM 节点列表仍工作
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null as unknown as CanvasRenderingContext2D);
  server.use(
    http.get('/api/knowledge/pages', () => HttpResponse.json({ items: [], next_offset: null })),
    http.get('/api/knowledge/search', () => HttpResponse.json(searchRows)),
    http.get('/api/knowledge/sources', () => HttpResponse.json({ items: sourceItems, total: sourceItems.length })),
    http.get('/api/knowledge/sources/detail', ({ request }) => {
      const id = new URL(request.url).searchParams.get('id') ?? '';
      detailCalls.push(id);
      const source = id === rootDoc.id ? rootDoc : projectSource;
      return HttpResponse.json({ source, body_md: '# 正文\n\n阶段一：接线验证。' });
    }),
    http.put('/api/knowledge/sources/detail', async ({ request }) => {
      const body = await request.json() as Record<string, unknown>;
      putBodies.push(body);
      return HttpResponse.json({ source: { ...projectSource, ...body } });
    }),
    // managed 写接口：项目文档保存绝不能落到这里
    http.put('/api/knowledge/pages/:id', ({ params }) => {
      managedPutCalls.push(String(params.id));
      return HttpResponse.json({ ok: true });
    }),
    http.get('/api/knowledge/resolve', () => HttpResponse.json(resolveBody)),
    http.get('/api/knowledge/graph', () => HttpResponse.json(remoteGraph([], []))),
  );
});

const remoteGraph = (nodes: Array<Record<string, unknown>>, edges: Array<Record<string, unknown>>) => ({
  nodes,
  edges,
  truncated: false,
  truncated_reason: null,
  pages_truncated: false,
  node_total: nodes.length,
  edge_total: edges.length,
});

describe('知识库项目文档一等卡（97f31c82）', () => {
  it('列表：项目文档带来源徽标与工作区相对路径', async () => {
    searchRows = [projectRow];
    sourceItems = [];
    mount();
    search('实施计划');

    const item = await screen.findByTestId('knowledge-item-proj1');
    expect(item).toHaveTextContent('AgentBoard 实施计划');
    expect(within(item).getByTestId('knowledge-source')).toHaveAttribute('data-source-kind', 'project_doc');
    expect(within(item).getByTestId('knowledge-path')).toHaveTextContent('Docs/实施计划.md');
    expect(screen.queryByTestId('knowledge-empty')).toBeNull();
  });

  it('搜索去重：Docs 文档只在知识卡出现一次，根目录命中仍保留在「根目录文档」分组', async () => {
    searchRows = [projectRow];
    sourceItems = [projectSource, rootDoc];
    mount();
    search('实施计划');

    await screen.findByTestId('knowledge-item-proj1');
    const hits = await screen.findByTestId('knowledge-list-doc-hits');
    expect(hits).toHaveTextContent('根目录文档 · 1 条匹配');
    expect(hits).toHaveTextContent('AgentBoard 项目规则（索引）');
    expect(hits).toHaveTextContent('AGENTS.md');
    // 同一文档不在分组里重复出现
    expect(hits).not.toHaveTextContent('实施计划');
    expect(screen.queryByTestId('knowledge-empty')).toBeNull();
  });

  it('点击根目录命中切到「项目文档」视图并打开根文档详情', async () => {
    searchRows = [projectRow];
    sourceItems = [projectSource, rootDoc];
    mount();
    search('实施计划');

    const hit = await screen.findByTestId(`knowledge-doc-hit-${rootDoc.id}`);
    fireEvent.click(hit.querySelector('button')!);
    expect(await screen.findByTestId('knowledge-docs-detail-meta')).toHaveTextContent('AGENTS.md');
    expect(detailCalls).toContain(rootDoc.id);
    // 「项目文档」tab 仍列出 docs+root 全部来源
    expect(await screen.findByTestId(`knowledge-docs-item-${projectSource.id}`)).toBeInTheDocument();
    expect(screen.getByTestId(`knowledge-docs-item-${rootDoc.id}`)).toBeInTheDocument();
  });

  it('点击项目文档走 GET/PUT /api/knowledge/sources/detail，不调 managed 写接口', async () => {
    searchRows = [projectRow];
    sourceItems = [];
    mount();
    search('实施计划');

    const item = await screen.findByTestId('knowledge-item-proj1');
    fireEvent.click(within(item).getByText('AgentBoard 实施计划'));
    expect(await screen.findByTestId('knowledge-project-doc-detail-meta')).toHaveTextContent('Docs/实施计划.md');
    expect(detailCalls).toContain('proj1');

    fireEvent.click(screen.getByTestId('knowledge-project-doc-edit'));
    fireEvent.change(screen.getByTestId('knowledge-project-doc-editor'), { target: { value: '# 正文\n\n已更新。' } });
    fireEvent.click(screen.getByTestId('knowledge-project-doc-save'));

    await waitFor(() => expect(putBodies).toHaveLength(1));
    expect(putBodies[0]).toMatchObject({ workspace_id: WS, id: 'proj1', body_md: '# 正文\n\n已更新。', expected_mtime_ms: projectSource.mtime_ms });
    expect(managedPutCalls).toEqual([]);
  });

  it('星图：项目文档节点带来源标记，点击打开项目文档详情', async () => {
    server.use(http.get('/api/knowledge/graph', () => HttpResponse.json(remoteGraph(
      [
        { id: 'proj1', title: 'AgentBoard 实施计划', scope: 'workspace', workspace_id: WS, revision: 1, degree: 1, source_kind: 'project_doc', path: 'Docs/实施计划.md' },
        { id: 'p2', title: '缓存失效', scope: 'workspace', workspace_id: WS, revision: 1, degree: 1 },
      ],
      [{ source: 'proj1', target: 'p2', kind: 'source', weight: 3, key: 'file:x' }],
    ))));
    mount();
    fireEvent.click(screen.getByTestId('knowledge-view-graph'));

    const node = await screen.findByTestId('graph-node-proj1');
    expect(node).toHaveAttribute('data-source-kind', 'project_doc');
    expect(node).toHaveTextContent('（项目文档）');

    fireEvent.click(node);
    expect(await screen.findByTestId('knowledge-project-doc-detail')).toBeInTheDocument();
    expect(detailCalls).toContain('proj1');
  });

  it('深链：knowledge:<id> resolve 返回 project_doc 后选中并打开项目文档详情', async () => {
    resolveBody = {
      id: 'proj1',
      scope: 'workspace',
      workspace_id: WS,
      title: 'AgentBoard 实施计划',
      revision: 1,
      status: 'active',
      source_kind: 'project_doc',
      path: 'Docs/实施计划.md',
    };
    mount('knowledge:proj1');

    expect(await screen.findByTestId('knowledge-project-doc-detail-meta')).toHaveTextContent('Docs/实施计划.md');
    expect(detailCalls).toContain('proj1');
  });
});
