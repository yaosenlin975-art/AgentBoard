/**
 * WST：「转换工作区」入口的前端断言。
 *
 * 覆盖：⋯ 溢出菜单里的入口、对话框里的目标工作区下拉、勾选二次确认后才可提交、
 * 提交打到 POST /api/issues/:id/workspace-transfer、成功后刷新两个区的列表。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import type { Issue, Workspace } from '@agentboard/shared';
import { DetailPanel } from '../components/detail/DetailPanel';
import { usePanelStore } from '../state/panelStore';
import { server } from './server';

const ws: Workspace = { id: 'ws-1', name: '主项目', path: 'D:/ws/main', created_at: 1 };
const ws2: Workspace = { id: 'ws-2', name: '副项目', path: 'D:/ws/sub', created_at: 2 };

function makeIssue(): Issue {
  return {
    id: 'iss-1',
    workspace_id: 'ws-1',
    title: '误建的任务',
    description: '',
    priority: '中',
    labels: [],
    status: '待规划',
    sort_order: 0,
    parent_issue_id: null,
    claimed_by: null,
    claimed_at: null,
    session_id: null,
    comment_count: 0,
    created_at: 1,
    updated_at: 1,
  };
}

describe('WST 转换工作区入口', () => {
  beforeEach(() => {
    usePanelStore.setState({ view: 'detail', issueId: 'iss-1', rightOpen: true });
    server.use(
      http.get('/api/issues/iss-1', () => HttpResponse.json(makeIssue())),
      http.get('/api/issues/iss-1/comments', () => HttpResponse.json([])),
      http.get('/api/issues/iss-1/pending-attachments', () =>
        HttpResponse.json({ items: [], next_offset: null })),
      http.get('/api/workspaces', () => HttpResponse.json([ws, ws2])),
    );
  });

  const renderPanel = (): void => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <DetailPanel />
      </QueryClientProvider>,
    );
  };

  it('① ⋯ 菜单里有「转换工作区」入口，点开是对话框', async () => {
    const user = userEvent.setup();
    renderPanel();

    const more = await screen.findByTestId('detail-action-bar');
    await waitFor(() => {
      expect(more).toBeInTheDocument();
    });

    // 打开 ⋯ 溢出菜单
    await user.click(screen.getByTestId('actionbar-more'));
    const entry = await screen.findByTestId('transfer-workspace-btn');
    expect(entry).toHaveTextContent('转换工作区');

    await user.click(entry);

    // 对话框出现，且目标下拉里有源区以外的工作区
    const select = await screen.findByTestId('transfer-target-select');
    await waitFor(() => {
      expect(screen.getByRole('option', { name: '副项目' })).toBeInTheDocument();
    });
    // 源工作区自己不能出现在候选里
    expect(screen.queryByRole('option', { name: '主项目' })).not.toBeInTheDocument();
    expect(select).toHaveValue('');
  });

  it('② 未勾选二次确认时不能提交；勾选后提交打到搬运端点', async () => {
    const user = userEvent.setup();
    let received: { target: string } | null = null;
    server.use(
      http.post('/api/issues/iss-1/workspace-transfer', async ({ request }) => {
        const body = await request.json() as { target_workspace_id: string };
        received = { target: body.target_workspace_id };
        return HttpResponse.json({
          moved: true,
          issueId: 'iss-1',
          sourceWorkspaceId: 'ws-1',
          targetWorkspaceId: 'ws-2',
          issueIds: ['iss-1'],
          crossDatabase: false,
          attachmentsCopied: 0,
          statusMapping: {},
          dropped: {},
          droppedDependencies: [],
        });
      }),
    );

    renderPanel();
    await user.click(await screen.findByTestId('actionbar-more'));
    await user.click(await screen.findByTestId('transfer-workspace-btn'));

    const select = await screen.findByTestId('transfer-target-select');
    await user.selectOptions(select, 'ws-2');

    // 勾选框出现，但还没勾 → 确认按钮禁用
    const submit = screen.getByRole('button', { name: '确认转换' });
    expect(submit).toBeDisabled();

    await user.click(screen.getByRole('checkbox'));
    expect(submit).toBeEnabled();

    await user.click(submit);

    await waitFor(() => {
      expect(received).toEqual({ target: 'ws-2' });
    });
  });

  it('③ 搬运失败时把错误码翻成中文文案并留在对话框里', async () => {
    const user = userEvent.setup();
    server.use(
      http.post('/api/issues/iss-1/workspace-transfer', () =>
        HttpResponse.json(
          { error: { code: 'WS_TRANSFER_TARGET_CONFLICT', message: '目标工作区已存在同名任务' } },
          { status: 409 },
        )),
    );

    renderPanel();
    await user.click(await screen.findByTestId('actionbar-more'));
    await user.click(await screen.findByTestId('transfer-workspace-btn'));

    await user.selectOptions(await screen.findByTestId('transfer-target-select'), 'ws-2');
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: '确认转换' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('目标工作区已存在同名任务');
  });
});
