import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import type { Issue, Workspace, WorkspaceStatus } from '@agentboard/shared';
import { TaskWidgetWindow } from '../components/taskWidget/TaskWidgetWindow';
import { server } from './server';

const workspaces: Workspace[] = [
  { id: 'ws-1', name: '主项目', path: 'D:/main', created_at: 1 },
  { id: 'ws-2', name: '工具项目', path: 'D:/tools', created_at: 2 },
];

const statuses: Record<string, WorkspaceStatus[]> = {
  'ws-1': [
    { id: 's-started-1', workspace_id: 'ws-1', name: '进行中', kind: 'started', sort_order: 0, is_builtin: 1 },
    { id: 's-open-1', workspace_id: 'ws-1', name: '待规划', kind: 'open', sort_order: 1, is_builtin: 1 },
  ],
  'ws-2': [
    { id: 's-started-2', workspace_id: 'ws-2', name: '进行中', kind: 'started', sort_order: 0, is_builtin: 0 },
  ],
};

function issue(input: Partial<Issue> & Pick<Issue, 'id' | 'workspace_id' | 'title' | 'status'>): Issue {
  return {
    description: '',
    priority: '中',
    labels: [],
    sort_order: 0,
    parent_issue_id: null,
    claimed_by: null,
    claimed_at: null,
    session_id: null,
    comment_count: 0,
    created_at: 1,
    updated_at: 1,
    ...input,
  };
}

let issues: Issue[];

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;

  constructor(_url: string) {
    FakeWebSocket.instances.push(this);
  }

  close(): void {}

  emit(event: unknown): void {
    this.onmessage?.({ data: JSON.stringify(event) } as MessageEvent);
  }
}

const invoke = vi.fn(async () => undefined);

function renderWidget() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const result = render(
    <QueryClientProvider client={queryClient}>
      <TaskWidgetWindow />
    </QueryClientProvider>,
  );
  return { ...result, queryClient };
}

beforeEach(() => {
  localStorage.clear();
  issues = [
    issue({ id: 'i-1', workspace_id: 'ws-1', title: '已领取任务', status: '进行中', claimed_by: 'agent-one' }),
    issue({ id: 'i-2', workspace_id: 'ws-1', title: '未领取任务', status: '进行中' }),
    issue({ id: 'i-3', workspace_id: 'ws-1', title: '已领取的待规划任务', status: '待规划', claimed_by: 'agent-two' }),
    issue({ id: 'i-4', workspace_id: 'ws-2', title: '另一个工作区任务', status: '进行中', claimed_by: 'agent-three' }),
  ];
  FakeWebSocket.instances = [];
  invoke.mockClear();
  vi.stubGlobal('WebSocket', FakeWebSocket);
  (window as unknown as { __TAURI_INTERNALS__?: { invoke: typeof invoke } }).__TAURI_INTERNALS__ = { invoke };
  server.use(
    http.get('/api/workspaces', () => HttpResponse.json(workspaces)),
    http.get('/api/workspaces/:id/statuses', ({ params }) => HttpResponse.json(statuses[String(params.id)] ?? [])),
    http.get('/api/issues', ({ request }) => {
      const workspaceId = new URL(request.url).searchParams.get('workspace');
      return HttpResponse.json(issues.filter((entry) => entry.workspace_id === workspaceId));
    }),
  );
});

afterEach(() => {
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  delete (window as unknown as { __AB_TASK_WIDGET_COMPACT__?: boolean }).__AB_TASK_WIDGET_COMPACT__;
  vi.unstubAllGlobals();
});

describe('TaskWidgetWindow', () => {
  it('shows only started, claimed issues grouped by workspace and opens original target', async () => {
    renderWidget();

    expect(await screen.findByText('已领取任务')).toBeInTheDocument();
    expect(screen.getByText('另一个工作区任务')).toBeInTheDocument();
    expect(screen.getByTestId('task-widget-count')).toHaveTextContent('2 项');
    expect(screen.getAllByTestId('task-widget-group')).toHaveLength(2);
    expect(screen.queryByText('未领取任务')).toBeNull();
    expect(screen.queryByText('已领取的待规划任务')).toBeNull();

    fireEvent.click(screen.getByTestId('task-widget-issue-i-4'));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('open_widget_issue', {
      workspaceId: 'ws-2',
      issueId: 'i-4',
    }));
  });

  it('refreshes when an issue.changed WebSocket event changes claim status', async () => {
    renderWidget();
    expect(await screen.findByText('已领取任务')).toBeInTheDocument();
    issues = issues.map((entry) => entry.id === 'i-1' ? { ...entry, claimed_by: null } : entry);
    FakeWebSocket.instances[0]?.emit({ type: 'issue.changed', issue: issues[0] });

    await waitFor(() => expect(screen.getByTestId('task-widget-count')).toHaveTextContent('1 项'));
    expect(screen.queryByText('已领取任务')).toBeNull();
    expect(invoke).toHaveBeenCalledWith('set_widget_compact', { compact: false });
  });

  it('shows zero and restores compact mode with keyboard activation', async () => {
    issues = [];
    localStorage.setItem('agentboard.task-widget.mode', 'compact');
    const user = userEvent.setup();
    renderWidget();

    const expand = await screen.findByTestId('task-widget-expand');
    expect(expand).toHaveAttribute('aria-label', '0 项已领取的进行中任务，展开浮窗');
    expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('0');
    expand.focus();
    await user.keyboard('{Enter}');

    expect(await screen.findByTestId('task-widget-minimize')).toBeInTheDocument();
    await waitFor(() => expect(localStorage.getItem('agentboard.task-widget.mode')).toBe('expanded'));
    expect(invoke).toHaveBeenCalledWith('set_widget_compact', { compact: false });
  });

  it('uses native mode before browser storage and fills compact window bounds', async () => {
    localStorage.setItem('agentboard.task-widget.mode', 'expanded');
    (window as unknown as { __AB_TASK_WIDGET_COMPACT__?: boolean }).__AB_TASK_WIDGET_COMPACT__ = true;
    issues = [];
    renderWidget();

    const expand = await screen.findByTestId('task-widget-expand');
    expect(expand).toHaveClass('h-full', 'w-full');
    expect(screen.getByTestId('task-widget')).toHaveClass('h-full', 'w-full');
    await waitFor(() => expect(localStorage.getItem('agentboard.task-widget.mode')).toBe('compact'));
    expect(invoke).toHaveBeenCalledWith('set_widget_compact', { compact: true });
  });
});
