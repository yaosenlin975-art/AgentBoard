/**
 * DOC-SOURCES-W：知识面板「项目文档」只读视图。
 * 夹具字段名取自真实服务端响应（apps/server/src/api/knowledgeRoutes.ts /sourceIndex.ts）：
 * 列表 GET /api/knowledge/sources → { items: DocSource[], total }；
 * 详情 GET /api/knowledge/sources/detail → { source, body_md }。
 * 只读断言：视图内不出现知识页的编辑/归档/星标/引用等写控件。
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { server } from './server';
import { KnowledgePanel } from '../components/knowledge/KnowledgePanel';

const doc = { id: 'a1b2c3d4e5f60718', rel_path: 'guide/setup.md', title: '部署指南', bytes: 120, mtime_ms: 1700000000000, content_hash: 'c'.repeat(64) };
const doc2 = { ...doc, id: 'a1b2c3d4e5f60719', rel_path: 'guide/api.md', title: 'API 说明', bytes: 80 };
// e8d88b68：root 来源（rel_path 相对工作区根，无 Docs/ 前缀）
const rootDoc = { id: 'a1b2c3d4e5f60720', origin: 'root' as const, rel_path: 'research/llmwiki/brief.md', title: 'LLM Wiki 摘要', bytes: 64, mtime_ms: 1700000000000, content_hash: 'd'.repeat(64) };

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><KnowledgePanel workspaceId="A" /></QueryClientProvider>);
}

function mockSources() {
  let listParams: URLSearchParams | undefined;
  let detailParams: URLSearchParams | undefined;
  let openBody: Record<string, unknown> | undefined;
  server.use(
    http.get('/api/knowledge/sources', ({ request }) => {
      listParams = new URL(request.url).searchParams;
      return HttpResponse.json({ items: [doc, doc2, rootDoc], total: 3 });
    }),
    http.get('/api/knowledge/sources/detail', ({ request }) => {
      detailParams = new URL(request.url).searchParams;
      const id = detailParams.get('id');
      // e8d88b68：root 条目回 root source，断言打开按钮不拼 Docs/ 前缀
      return id === rootDoc.id
        ? HttpResponse.json({ source: rootDoc, body_md: '# LLM Wiki 摘要\n\n根目录研究笔记' })
        : HttpResponse.json({ source: doc, body_md: '# 部署指南\n\n步骤正文' });
    }),
    http.post('/api/knowledge/files/open', async ({ request }) => {
      openBody = await request.json() as Record<string, unknown>;
      return HttpResponse.json({ ok: true, opened_with: 'shell', path: 'Docs/guide/setup.md', line: null });
    }),
    // 文档视图不消费知识页列表/最近更新，静默兜底避免 MSW unhandled 噪声
    http.get('/api/knowledge/pages', () => HttpResponse.json({ items: [], next_offset: null })),
    http.get('/api/knowledge/search', () => HttpResponse.json([])),
  );
  return {
    get listParams() { return listParams; },
    get detailParams() { return detailParams; },
    get openBody() { return openBody; },
  };
}

async function openDocsView() {
  fireEvent.click(screen.getByTestId('knowledge-view-docs'));
  return await screen.findByTestId('knowledge-docs-list');
}

describe('knowledge docs sources view', () => {
  it('lists project docs with title, rel_path and explicit workspace_id', async () => {
    const spy = mockSources(); mount();
    await openDocsView();
    expect(await screen.findByText('部署指南')).toBeInTheDocument();
    expect(screen.getByText('API 说明')).toBeInTheDocument();
    expect(screen.getByText('guide/setup.md')).toBeInTheDocument();
    expect(spy.listParams?.get('workspace_id')).toBe('A');
    expect(spy.listParams?.get('limit')).toBe('50');
  });

  // e8d88b68：root 来源带「根目录」徽标，docs 来源带「Docs」；打开按钮按 origin 拼工作区相对路径
  it('labels origin (根目录/Docs) and opens root docs with workspace-relative path', async () => {
    const spy = mockSources(); mount();
    await openDocsView();
    expect(await screen.findByText('LLM Wiki 摘要')).toBeInTheDocument();
    const origins = screen.getAllByTestId('knowledge-docs-origin').map(node => node.textContent);
    expect(origins).toEqual(['Docs', 'Docs', '根目录']);
    fireEvent.click((await screen.findByTestId(`knowledge-docs-item-${rootDoc.id}`)).querySelector('button')!);
    // 详情 meta 只在数据到位后渲染；正文断言依赖 markdown 解析时机，meta 更稳且直接验证「无 Docs/ 前缀」
    expect(await screen.findByTestId('knowledge-docs-detail-meta')).toHaveTextContent('research/llmwiki/brief.md');
    fireEvent.click(screen.getByTestId('provenance-open'));
    await waitFor(() => expect(spy.openBody).toMatchObject({ workspace_id: 'A', path: 'research/llmwiki/brief.md' }));
  });

  it('search submits q with workspace_id and clears', async () => {
    const spy = mockSources(); mount();
    await openDocsView();
    fireEvent.change(screen.getByLabelText('搜索项目文档'), { target: { value: '部署' } });
    fireEvent.click(screen.getByRole('button', { name: '搜索' }));
    await screen.findByText('部署指南');
    expect(spy.listParams?.get('q')).toBe('部署');
    expect(spy.listParams?.get('workspace_id')).toBe('A');
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
    await waitFor(() => expect(spy.listParams?.get('q')).toBeNull());
  });

  it('opens read-only detail: body rendered via MarkdownView, open button posts workspace-relative path', async () => {
    const spy = mockSources(); mount();
    await openDocsView();
    fireEvent.click((await screen.findByTestId(`knowledge-docs-item-${doc.id}`)).querySelector('button')!);
    expect(await screen.findByText('步骤正文')).toBeInTheDocument();
    expect(screen.getByText('Docs/guide/setup.md')).toBeInTheDocument();
    expect(spy.detailParams?.get('workspace_id')).toBe('A');
    expect(spy.detailParams?.get('id')).toBe(doc.id);
    fireEvent.click(screen.getByTestId('provenance-open'));
    await waitFor(() => expect(spy.openBody).toMatchObject({ workspace_id: 'A', path: 'Docs/guide/setup.md' }));
    // 只读：详情内没有知识页写控件
    expect(screen.queryByRole('button', { name: '归档' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '保存有效期' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('knowledge-history-toggle')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '添加来源' })).not.toBeInTheDocument();
  });

  it('edits source Markdown and saves with mtime CAS', async () => {
    let savedBody: Record<string, unknown> | undefined;
    const spy = mockSources();
    server.use(http.put('/api/knowledge/sources/detail', async ({ request }) => {
      savedBody = await request.json() as Record<string, unknown>;
      return HttpResponse.json({ ...doc, title: '新标题', bytes: 24, mtime_ms: doc.mtime_ms + 1, content_hash: 'b'.repeat(64) });
    }));
    mount();
    await openDocsView();
    fireEvent.click((await screen.findByTestId(`knowledge-docs-item-${doc.id}`)).querySelector('button')!);
    fireEvent.click(await screen.findByTestId('knowledge-docs-edit'));
    fireEvent.change(screen.getByTestId('knowledge-docs-editor'), { target: { value: '# 新标题\n新正文' } });
    fireEvent.click(screen.getByTestId('knowledge-docs-save'));
    await waitFor(() => expect(savedBody).toMatchObject({ workspace_id: 'A', id: doc.id, body_md: '# 新标题\n新正文', expected_mtime_ms: doc.mtime_ms }));
    expect(spy.detailParams).toBeInstanceOf(URLSearchParams);
  });

  it('shows error alert when list fails and drops the list', async () => {
    server.use(http.get('/api/knowledge/sources', () => HttpResponse.json({ error: { code: 'WORKSPACE_NOT_FOUND', message: '工作空间不存在' } }, { status: 404 })));
    mount();
    fireEvent.click(screen.getByTestId('knowledge-view-docs'));
    expect(await screen.findByTestId('knowledge-docs-error')).toHaveTextContent('工作空间不存在');
    expect(screen.queryByTestId('knowledge-docs-list')).not.toBeInTheDocument();
  });

  it('no workspace selected: empty state, no request fired', async () => {
    let calls = 0;
    server.use(
      http.get('/api/knowledge/sources', () => { calls += 1; return HttpResponse.json({ items: [], total: 0 }); }),
      http.get('/api/knowledge/pages', () => HttpResponse.json({ items: [], next_offset: null })),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><KnowledgePanel workspaceId={null} /></QueryClientProvider>);
    fireEvent.click(screen.getByTestId('knowledge-view-docs'));
    expect(await screen.findByTestId('knowledge-docs-empty')).toBeInTheDocument();
    await waitFor(() => expect(calls).toBe(0));
  });
});
