/**
 * KB-PAGE-1 缺陷 1：`knowledge:<slug>` 解析**不得**取搜索第一条兜底。
 *
 * 引用由统一 resolve 接口处理。前端分别显示无命中、歧义和唯一命中状态。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import type { KnowledgePage } from '@agentboard/shared';
import MarkdownRenderer from '../lib/markdownRenderer';
import { useAppStore } from '../state/appStore';
import { server } from './server';

const wsId = 'ws-current';

function page(overrides: Partial<KnowledgePage>): KnowledgePage {
  return {
    id: 'kp-1', scope: 'common', workspace_id: null, slug: 'dup-slug', title: '页', body_md: '正文',
    status: 'active', revision: 1, created_by: 'user', updated_by: 'user', created_at: 1, updated_at: 1, expires_at: null,
    ...overrides,
  } as KnowledgePage;
}

const renderMarkdown = (text: string) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><MarkdownRenderer>{text}</MarkdownRenderer></QueryClientProvider>);
};

describe('KB-PAGE-1 缺陷 1：slug 解析不再兜底取第一条', () => {
  beforeEach(() => {
    useAppStore.setState({ workspaceId: wsId, wsStatus: 'open' });
  });

  it('两条同 slug（不同 scope）→ 显示歧义，不打开任何一张', async () => {
    server.use(
      http.get('/api/knowledge/resolve', () => HttpResponse.json({ error: { code: 'KNOWLEDGE_AMBIGUOUS', message: '引用有歧义' } }, { status: 409 })),
    );
    renderMarkdown('见 [歧义链接](knowledge:dup-slug)');
    await screen.findByTestId('md-link-knowledge-dup-slug');
    // 组件在状态切换时会换节点（span → button），必须每次重新查节点，不能抓旧引用
    await waitFor(() => expect(screen.getByTestId('md-link-knowledge-dup-slug')).toHaveAttribute('data-link-state', 'ambiguous'));
    expect(screen.getByTestId('md-link-knowledge-dup-slug').getAttribute('data-link-state')).not.toBe('ok');
  });

  it('搜索有命中但 slug 与引用不完全相等（子串误命中）→ 也降级为 denied', async () => {
    server.use(
      http.get('/api/knowledge/resolve', () => HttpResponse.json({ error: { code: 'KNOWLEDGE_NOT_FOUND', message: '不存在' } }, { status: 404 })),
    );
    renderMarkdown('见 [子串链接](knowledge:cache)');
    await screen.findByTestId('md-link-knowledge-cache');
    await waitFor(() => expect(screen.getByTestId('md-link-knowledge-cache')).toHaveAttribute('data-link-state', 'denied'));
  });

  it('搜索唯一且 slug 完全相等 → 正常打开（修复不能把正常路径也打死）', async () => {
    server.use(
      http.get('/api/knowledge/resolve', ({ request }) => {
        expect(new URL(request.url).searchParams.get('ref')).toBe('exact-slug');
        return HttpResponse.json(page({ id: 'kp-exact', slug: 'exact-slug', title: '精确页' }));
      }),
      http.get('/api/knowledge/pages/kp-exact', () => HttpResponse.json(page({ id: 'kp-exact', slug: 'exact-slug', title: '精确页' }))),
    );
    renderMarkdown('见 [精确链接](knowledge:exact-slug)');
    await screen.findByTestId('md-link-knowledge-exact-slug');
    await waitFor(() => expect(screen.getByTestId('md-link-knowledge-exact-slug')).toHaveAttribute('data-link-state', 'ok'));
  });
});
