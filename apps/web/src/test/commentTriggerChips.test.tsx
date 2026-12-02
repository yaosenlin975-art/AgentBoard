/**
 * P1-6（卡 4b436266）：发送前 trigger preview 收件人 chips 验收（CommentThread 接线）。
 * 1) 输入 @ 出候选弹层；点候选回填 @cli；
 * 2) chip 动作菜单随 run 状态变化：start → [start, skip]；after_run → [after_run, skip]；
 *    改选 skip 后提交带 suppress_agent_ids；
 * 3) /note 无 chip（不查询 preview）；blocked 目标显名警告且无动作菜单；
 * 4) 多收件人折叠 MAX_STACK_HEADS=4。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import type { Issue, TriggerPreviewRecipient } from '@agentboard/shared';
import { CommentThread } from '../components/detail/CommentThread';
import { server } from './server';

const issue: Issue = {
  id: 'iss-1', workspace_id: 'ws-1', title: 'Task', description: '', priority: '中', labels: [],
  status: '待规划', sort_order: 0, parent_issue_id: null, claimed_by: null, claimed_at: null,
  session_id: null, comment_count: 0, created_at: 1, updated_at: 1,
};

function renderThread() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={queryClient}><CommentThread issue={issue} /></QueryClientProvider>);
}

let previewRecipients: TriggerPreviewRecipient[] = [];
let posted: unknown;

beforeEach(() => {
  previewRecipients = [];
  posted = undefined;
  server.use(
    http.get('/api/issues/iss-1/comments', () => HttpResponse.json([])),
    http.post('/api/issues/iss-1/comments/trigger-preview', async () =>
      HttpResponse.json({ recipients: previewRecipients })),
    http.post('/api/issues/iss-1/comments', async ({ request }) => {
      posted = await request.json();
      return HttpResponse.json({
        comment: { id: 'c-1', issue_id: 'iss-1', author: 'user', content: '', ts: 1 },
        woke: false,
      });
    }),
  );
});

describe('发送前 trigger preview 收件人 chips（卡 4b436266）', () => {
  it('验收1：输入 @ 出候选弹层，点候选回填 @cli', async () => {
    const user = userEvent.setup();
    renderThread();
    const input = screen.getByTestId('comment-input');
    await user.type(input, '帮忙修一下 @co');

    const popup = await screen.findByTestId('mention-candidates');
    expect(popup).toBeInTheDocument();
    expect(screen.getByTestId('mention-candidate-codebuddy')).toBeInTheDocument();
    expect(screen.queryByTestId('mention-candidate-dsh')).not.toBeInTheDocument(); // 词根过滤

    await user.click(screen.getByTestId('mention-candidate-codebuddy'));
    expect(input).toHaveValue('帮忙修一下 @codebuddy ');
    expect(screen.queryByTestId('mention-candidates')).not.toBeInTheDocument();
  });

  it('验收2a：无活跃 run（start）→ 菜单 [start, skip]；改选 skip 后提交带 suppress_agent_ids', async () => {
    const user = userEvent.setup({ delay: null });
    previewRecipients = [{ agent: 'codebuddy', action: 'start' }];
    renderThread();
    await user.type(screen.getByTestId('comment-input'), '@codebuddy 修一下');

    expect(await screen.findByTestId('trigger-chip-stack')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('trigger-chip-stack'));
    expect(await screen.findByTestId('trigger-action-codebuddy-start')).toBeInTheDocument();
    expect(screen.getByTestId('trigger-action-codebuddy-skip')).toBeInTheDocument();
    expect(screen.queryByTestId('trigger-action-codebuddy-after_run')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('trigger-action-codebuddy-skip'));
    await user.click(screen.getByTestId('comment-send'));
    await waitFor(() => expect(posted).toMatchObject({ content: '@codebuddy 修一下', suppress_agent_ids: ['codebuddy'] }));
  });

  it('验收2b：活跃 run（after_run）→ 菜单 [after_run, skip]，无 start', async () => {
    const user = userEvent.setup({ delay: null });
    previewRecipients = [{ agent: 'codebuddy', action: 'after_run' }];
    renderThread();
    await user.type(screen.getByTestId('comment-input'), '@codebuddy 补充测试结果');

    expect(await screen.findByTestId('trigger-chip-codebuddy')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('trigger-chip-stack'));
    expect(await screen.findByTestId('trigger-action-codebuddy-after_run')).toBeInTheDocument();
    expect(screen.getByTestId('trigger-action-codebuddy-skip')).toBeInTheDocument();
    expect(screen.queryByTestId('trigger-action-codebuddy-start')).not.toBeInTheDocument();
  });

  it('验收3a：/note 无 chip（不查询 preview）', async () => {
    const user = userEvent.setup({ delay: null });
    previewRecipients = [{ agent: 'codebuddy', action: 'start' }];
    renderThread();
    await user.type(screen.getByTestId('comment-input'), '/note 纯记录');
    await new Promise((r) => setTimeout(r, 400)); // 越过 300ms debounce 窗口
    expect(screen.queryByTestId('trigger-chip-stack')).not.toBeInTheDocument();
  });

  it('验收3b：blocked 目标显名警告，无动作菜单', async () => {
    const user = userEvent.setup({ delay: null });
    previewRecipients = [{ agent: 'codebuddy', action: 'start', blocked_reason: 'WORKSPACE_PATH_MISSING' }];
    renderThread();
    await user.type(screen.getByTestId('comment-input'), '看一下进展');

    expect(await screen.findByTestId('trigger-blocked-codebuddy')).toHaveTextContent('WORKSPACE_PATH_MISSING');
    fireEvent.click(screen.getByTestId('trigger-chip-stack'));
    expect(await screen.findByTestId('trigger-chip-row-codebuddy')).toHaveTextContent('不触发');
    expect(screen.queryByTestId('trigger-action-codebuddy-skip')).not.toBeInTheDocument();
  });

  it('验收4：多收件人折叠 MAX_STACK_HEADS=4，第 5 个进 +N', async () => {
    const user = userEvent.setup({ delay: null });
    previewRecipients = [
      { agent: 'dsh', action: 'start' },
      { agent: 'codex', action: 'start' },
      { agent: 'opencode', action: 'start' },
      { agent: 'codebuddy', action: 'start' },
      { agent: 'gemini', action: 'start' },
    ];
    renderThread();
    await user.type(screen.getByTestId('comment-input'), '一起看');
    expect(await screen.findByTestId('trigger-chip-overflow')).toHaveTextContent('+1');
    for (const agent of ['dsh', 'codex', 'opencode', 'codebuddy']) {
      expect(screen.getByTestId(`trigger-chip-${agent}`)).toBeInTheDocument();
    }
    expect(screen.queryByTestId('trigger-chip-gemini')).not.toBeInTheDocument();
  });
});
