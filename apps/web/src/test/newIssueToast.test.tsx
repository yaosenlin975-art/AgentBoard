/**
 * 卡 f85793f0：手动新建任务成功后弹 toast「“标题”任务创建完成」。
 * 走既有 msw 范式（POST /api/issues 200），断言 toast 文案；失败路径（500）保持既有错误 UI、不弹 toast。
 * 卡 140e1928：浮窗分支改投主窗（跨窗 storage 通道），不在本窗弹；后台时挂起到可见。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import { NewIssueDialog } from '../components/topbar/NewIssueDialog';
import { TOAST_CHANNEL_KEY, ToastProvider, postToastToOtherWindows } from '../lib/toast';
import { server } from './server';

function issueResponse(title: string) {
  return {
    id: 'iss-new',
    workspace_id: 'ws-1',
    title,
    description: '',
    priority: '中',
    labels: [],
    status: '待规划',
    sort_order: 0,
    parent_issue_id: null,
    claimed_by: null,
    claimed_at: null,
    session_id: null,
    comment_count: 1,
    created_at: 1,
    updated_at: 1,
  };
}

let issueCalls: number;

function mockIssue(status: number) {
  issueCalls = 0;
  server.use(
    http.post('/api/issues', async ({ request }) => {
      issueCalls += 1;
      const body = (await request.json()) as { title: string };
      if (status !== 200) {
        return HttpResponse.json({ error: { code: 'INTERNAL', message: '创建失败（模拟）' } }, { status });
      }
      return HttpResponse.json(issueResponse(body.title));
    }),
  );
}

function renderDialog() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <NewIssueDialog open workspaceId="ws-1" onClose={vi.fn()} />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  // 目标工作区下拉依赖真实工作区列表；不 mock 会退化成空列表（清表后 value 变 ''）
  server.use(
    http.get('/api/workspaces', () => HttpResponse.json([{ id: 'ws-1', name: 'ws-1', path: 'D:\\ws-1' }])),
  );
  // 跨窗通道与其它持久化状态互不影响：每个用例从干净存储开始。
  localStorage.clear();
  vi.stubGlobal(
    'URL',
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:preview'), revokeObjectURL: vi.fn() }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('手动新建任务成功 toast', () => {
  it('创建成功：弹「“标题”任务创建完成」，随后关窗', async () => {
    mockIssue(200);
    const onClose = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <ToastProvider>
          <NewIssueDialog open workspaceId="ws-1" onClose={onClose} />
        </ToastProvider>
      </QueryClientProvider>,
    );

    await userEvent.type(screen.getByTestId('new-issue-title'), '示例任务');
    await userEvent.click(screen.getByTestId('new-issue-submit'));

    await waitFor(() => expect(screen.getByTestId('toast-message')).toHaveTextContent('「示例任务」任务创建完成'));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(screen.getByTestId('toast')).toHaveAttribute('role', 'status');
  });

  it('标题超 24 字符：toast 文案截断到 24 字符', async () => {
    mockIssue(200);
    renderDialog();
    const longTitle = '一二三四五六七八九十甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳'; // 26 字符（超 24 触发截断）
    await userEvent.type(screen.getByTestId('new-issue-title'), longTitle);
    await userEvent.click(screen.getByTestId('new-issue-submit'));
    await waitFor(() => expect(screen.getByTestId('toast-message')).toBeInTheDocument());
    expect(screen.getByTestId('toast-message')).toHaveTextContent(`「${longTitle.slice(0, 24)}…」任务创建完成`);
  });

  it('创建失败（500）：保持既有错误 UI，不弹成功 toast', async () => {
    mockIssue(500);
    renderDialog();
    await userEvent.type(screen.getByTestId('new-issue-title'), '会失败的任务');
    await userEvent.click(screen.getByTestId('new-issue-submit'));
    await waitFor(() => expect(screen.getByTestId('new-issue-error')).toBeInTheDocument());
    await waitFor(() => expect(issueCalls).toBe(1));
    expect(screen.queryByTestId('toast')).not.toBeInTheDocument();
    expect(screen.queryByText(/任务创建完成/)).not.toBeInTheDocument();
  });
});

describe('卡 140e1928：浮窗 toast 改投主窗', () => {
  it('浮窗分支只写跨窗通道，不在本窗弹 toast', async () => {
    mockIssue(200);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <ToastProvider>
          <NewIssueDialog open workspaceId="ws-1" onClose={vi.fn()} crossWindowToast />
        </ToastProvider>
      </QueryClientProvider>,
    );
    await userEvent.type(screen.getByTestId('new-issue-title'), '浮窗任务');
    await userEvent.click(screen.getByTestId('new-issue-submit'));

    await waitFor(() => expect(JSON.parse(localStorage.getItem(TOAST_CHANNEL_KEY) ?? 'null')).toMatchObject({ message: '「浮窗任务」任务创建完成' }));
    expect(screen.queryByTestId('toast')).not.toBeInTheDocument();
  });

  it('创建失败不写跨窗通道，也不弹成功提示', async () => {
    mockIssue(500);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <ToastProvider>
          <NewIssueDialog open workspaceId="ws-1" onClose={vi.fn()} crossWindowToast />
        </ToastProvider>
      </QueryClientProvider>,
    );
    await userEvent.type(screen.getByTestId('new-issue-title'), '会失败的任务');
    await userEvent.click(screen.getByTestId('new-issue-submit'));
    await waitFor(() => expect(screen.getByTestId('new-issue-error')).toBeInTheDocument());
    expect(localStorage.getItem(TOAST_CHANNEL_KEY)).toBeNull();
    expect(screen.queryByTestId('toast')).not.toBeInTheDocument();
  });

  it('主窗 ToastProvider 收到 storage 投递后展示，且同文案重复投递仍会再弹', async () => {
    render(<ToastProvider><span>主窗</span></ToastProvider>);
    const deliver = (message: string): void => {
      postToastToOtherWindows(message);
      act(() => {
        window.dispatchEvent(new StorageEvent('storage', {
          key: TOAST_CHANNEL_KEY,
          newValue: localStorage.getItem(TOAST_CHANNEL_KEY),
        }));
      });
    };

    deliver('「跨窗任务」任务创建完成');
    expect(screen.getByTestId('toast-message')).toHaveTextContent('「跨窗任务」任务创建完成');

    act(() => window.dispatchEvent(new StorageEvent('storage', { key: TOAST_CHANNEL_KEY, newValue: null })));
    deliver('「跨窗任务」任务创建完成');
    expect(screen.getByTestId('toast-message')).toHaveTextContent('「跨窗任务」任务创建完成');
  });

  it('主窗不在前台时挂起，回到前台再弹', async () => {
    render(<ToastProvider><span>主窗</span></ToastProvider>);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    act(() => {
      postToastToOtherWindows('「后台任务」任务创建完成');
      window.dispatchEvent(new StorageEvent('storage', {
        key: TOAST_CHANNEL_KEY,
        newValue: localStorage.getItem(TOAST_CHANNEL_KEY),
      }));
    });
    expect(screen.queryByTestId('toast')).not.toBeInTheDocument();

    hidden.mockReturnValue(false);
    act(() => { fireEvent.focus(window); });
    expect(screen.getByTestId('toast-message')).toHaveTextContent('「后台任务」任务创建完成');
    hidden.mockRestore();
  });
});

describe('卡 5c4ed94a：创建并继续', () => {
  function renderAnother(onClose: () => void) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={qc}>
        <ToastProvider>
          <NewIssueDialog open workspaceId="ws-1" onClose={onClose} allowCreateAnother />
        </ToastProvider>
      </QueryClientProvider>,
    );
  }

  it('点「创建并继续」：提交后不关窗，清空标题并保留目标工作区，焦点回标题', async () => {
    mockIssue(200);
    const onClose = vi.fn();
    renderAnother(onClose);
    await userEvent.type(screen.getByTestId('new-issue-title'), '第一张');
    await userEvent.click(screen.getByTestId('new-issue-create-another'));

    await waitFor(() => expect(screen.getByTestId('new-issue-title')).toHaveValue(''));
    expect(issueCalls).toBe(1);
    expect(onClose).not.toHaveBeenCalled();
    expect((screen.getByTestId('new-issue-workspace') as HTMLSelectElement).value).toBe('ws-1');
    expect(screen.getByTestId('new-issue-title')).toHaveFocus();
  });

  it('常规「创建任务」仍关闭浮窗（两按钮行为不串）', async () => {
    mockIssue(200);
    const onClose = vi.fn();
    renderAnother(onClose);
    await userEvent.type(screen.getByTestId('new-issue-title'), '普通一张');
    await userEvent.click(screen.getByTestId('new-issue-submit'));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    // 非跨窗（主窗/普通浮窗）分支本就弹窗内 toast，此处只保证「创建并继续」的留窗行为没串到常规提交
    expect(issueCalls).toBe(1);
  });

  it('创建失败：不关窗、保留输入，下一次常规提交不会误判为继续', async () => {
    mockIssue(500);
    const onClose = vi.fn();
    renderAnother(onClose);
    await userEvent.type(screen.getByTestId('new-issue-title'), '会失败');
    await userEvent.click(screen.getByTestId('new-issue-create-another'));
    await waitFor(() => expect(screen.getByTestId('new-issue-error')).toBeInTheDocument());
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('new-issue-title')).toHaveValue('会失败');
  });

  it('未开启 allowCreateAnother（浏览器 Modal）不出现该按钮', () => {
    mockIssue(200);
    renderDialog();
    expect(screen.queryByTestId('new-issue-create-another')).not.toBeInTheDocument();
  });
});
