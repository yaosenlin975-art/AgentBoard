import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
let resizeContent: () => void;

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
  vi.stubGlobal('ResizeObserver', class {
    constructor(resize: () => void) { resizeContent = resize; }
    observe() {}
    disconnect() {}
  });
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
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('TaskWidgetWindow', () => {
  it('shows only started, claimed issues grouped by workspace and opens original target', async () => {
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2'));
    fireEvent.pointerEnter(screen.getByTestId('task-widget'));

    expect(await screen.findByText('已领取任务')).toBeInTheDocument();
    expect(screen.getByText('另一个工作区任务')).toBeInTheDocument();
    expect(screen.getAllByTestId('task-widget-group')).toHaveLength(2);
    expect(screen.queryByText('未领取任务')).toBeNull();
    expect(screen.queryByText('已领取的待规划任务')).toBeNull();
    expect(screen.queryByRole('button', { name: '缩小浮窗' })).toBeNull();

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

    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('1'));
    expect(screen.queryByText('已领取任务')).toBeNull();
  });

  it('shows zero in the ring and supports keyboard expansion', async () => {
    issues = [];
    const user = userEvent.setup();
    renderWidget();

    const expand = await screen.findByTestId('task-widget-expand');
    expect(expand).toHaveAttribute('aria-label', '0 项已领取的进行中任务，展开浮窗');
    expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('0');
    expand.focus();
    await user.keyboard('{Enter}');

    const panel = screen.getByRole('region', { name: '0 项已领取的进行中任务' });
    expect(panel).toHaveFocus();
    expect(invoke).toHaveBeenCalledWith('set_widget_compact', { compact: false, height: 1 });
  });

  it('keeps the panel open on re-entry, then shrinks the native window after the exit animation', async () => {
    renderWidget();
    await waitFor(() => expect(screen.getByTestId('task-widget-compact-count')).toHaveTextContent('2'));
    vi.useFakeTimers();
    const widget = screen.getByTestId('task-widget');
    const content = screen.getByTestId('task-widget-content');
    const bounds = vi.spyOn(content, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 400));
    fireEvent.pointerEnter(widget);
    expect(widget).toHaveAttribute('data-expanded', 'true');
    expect(invoke).toHaveBeenLastCalledWith('set_widget_compact', { compact: false, height: 400 });
    bounds.mockReturnValue(new DOMRect(0, 0, 400, 800));
    act(() => resizeContent());
    expect(invoke).toHaveBeenLastCalledWith('set_widget_compact', { compact: false, height: 700 });
    fireEvent.pointerLeave(widget);
    act(() => vi.advanceTimersByTime(1000));
    fireEvent.pointerEnter(widget);
    act(() => vi.advanceTimersByTime(1000));
    expect(widget).toHaveAttribute('data-expanded', 'true');

    fireEvent.pointerLeave(widget);
    act(() => vi.advanceTimersByTime(1500));
    expect(widget).toHaveAttribute('data-expanded', 'false');
    expect(invoke).toHaveBeenLastCalledWith('set_widget_compact', { compact: false, height: 700 });
    act(() => vi.advanceTimersByTime(180));
    expect(invoke).toHaveBeenLastCalledWith('set_widget_compact', { compact: true });
  });

  it('resets to the ring when the native widget is hidden', () => {
    renderWidget();
    const widget = screen.getByTestId('task-widget');
    fireEvent.pointerEnter(widget);
    expect(widget).toHaveAttribute('data-expanded', 'true');
    act(() => window.dispatchEvent(new Event('agentboard:task-widget-hidden')));
    expect(widget).toHaveAttribute('data-expanded', 'false');
    expect(invoke).toHaveBeenLastCalledWith('set_widget_compact', { compact: true });
  });
});
