/**
 * SMART-CREATE-PANEL（73319181）：独立智能创建面板。
 * 覆盖：默认只创建草稿、取消二次确认不派发、确认后逐张派发、生成失败保留需求原文。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import { SmartCreatePanel } from '../components/topbar/SmartCreatePanel';
import { SMART_CREATE_EVENT } from '../lib/smartCreateEvents';
import { useAppStore } from '../state/appStore';
import { server } from './server';

interface DispatchCall {
  id: string;
  body: Record<string, unknown>;
}

function setup(options: { draftStatus?: number; confirm?: boolean } = {}) {
  const created: Array<Record<string, unknown>> = [];
  const dispatched: DispatchCall[] = [];
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  server.use(
    http.get('/api/clis', () => HttpResponse.json([
      { id: 'codex', displayName: 'Codex', installed: true, version: '1.0.0' },
      { id: 'dsh', displayName: 'DSH', installed: false, version: null },
    ])),
    http.post('/api/issues/draft', () => options.draftStatus === undefined
      ? HttpResponse.json({
          cards: [
            { local_id: 'c1', title: '草稿一', description: '描述一', labels: ['web'], warnings: [] },
            { local_id: 'c2', title: '草稿二', description: '描述二', labels: [], warnings: [] },
          ],
        })
      : HttpResponse.json({ error: { code: 'DRAFT_ADAPTER_FAILED', message: '模拟器失败' } }, { status: options.draftStatus })),
    http.post('/api/issues', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      created.push(body);
      return HttpResponse.json({ id: `issue-${created.length}`, ...body }, { status: 201 });
    }),
    http.post('/api/issues/:id/dispatch', async ({ request, params }) => {
      dispatched.push({ id: String(params.id), body: (await request.json()) as Record<string, unknown> });
      return HttpResponse.json({ run: { id: `run-${dispatched.length}` } }, { status: 201 });
    }),
  );
  if (options.confirm !== undefined) vi.spyOn(window, 'confirm').mockReturnValue(options.confirm);
  render(
    <QueryClientProvider client={qc}>
      <SmartCreatePanel />
    </QueryClientProvider>,
  );
  window.dispatchEvent(new CustomEvent(SMART_CREATE_EVENT));
  return { created, dispatched };
}

async function generateDraft(text = '做两件事：第一，第二'): Promise<void> {
  await userEvent.type(await screen.findByTestId('smart-create-requirement'), text);
  await userEvent.click(screen.getByTestId('smart-create-generate'));
  await screen.findByTestId('smart-create-draft');
}

beforeEach(() => {
  useAppStore.setState({ workspaceId: 'ws-1' });
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
  useAppStore.setState({ workspaceId: null });
});

describe('独立智能创建面板', () => {
  it('生成的草稿默认只创建，不派发', async () => {
    const { created, dispatched } = setup();
    await generateDraft();

    await userEvent.click(screen.getByTestId('draft-cards-create'));
    await waitFor(() => expect(created).toHaveLength(2));
    expect(dispatched).toHaveLength(0);
  });

  it('取消二次确认不创建也不派发', async () => {
    const { created, dispatched } = setup({ confirm: false });
    await generateDraft();

    await userEvent.click(screen.getByTestId('smart-create-dispatch'));
    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(created).toHaveLength(0);
    expect(dispatched).toHaveLength(0);
  });

  it('确认后逐张创建并派发，prompt 使用需求原文', async () => {
    const { created, dispatched } = setup({ confirm: true });
    await generateDraft();

    await userEvent.click(screen.getByTestId('smart-create-dispatch'));
    await waitFor(() => expect(dispatched).toHaveLength(2));
    expect(created).toHaveLength(2);
    expect(dispatched.map((call) => call.id)).toEqual(['issue-1', 'issue-2']);
    expect(dispatched[0]?.body).toMatchObject({ cli: 'codex', prompt: '做两件事：第一，第二', workspace_id: 'ws-1' });
    expect(await screen.findByTestId('smart-create-notice')).toHaveTextContent('已创建并派发 2 张任务');
  });

  it('生成失败保留需求原文并给出错误', async () => {
    setup({ draftStatus: 502 });
    await userEvent.type(await screen.findByTestId('smart-create-requirement'), '保留这段需求');
    await userEvent.click(screen.getByTestId('smart-create-generate'));

    expect(await screen.findByTestId('smart-create-error')).toHaveTextContent('模拟器失败');
    expect(screen.getByTestId('smart-create-requirement')).toHaveValue('保留这段需求');
  });
});
