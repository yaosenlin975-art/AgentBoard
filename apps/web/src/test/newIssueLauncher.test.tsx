import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NewIssueLauncher } from '../components/newIssue/NewIssueLauncher';
import { NewIssueWindow } from '../components/newIssue/NewIssueWindow';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { http, HttpResponse } from 'msw';
import { server } from './server';

function native(invoke: ReturnType<typeof vi.fn>) {
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = { invoke };
}
function wrapper({ children }: { children: React.ReactNode }) {
  return <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>;
}
afterEach(() => {
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  history.replaceState(null, '', '/');
});

describe('070c09b0 单一入口不变量', () => {
  for (const mode of ['manual', 'smart'] as const) {
    for (const parent of [null, '父任务 + 中文/?&']) {
      it(`${mode} / parent=${parent}: native only, context lossless, never embeds form or reveals main`, async () => {
        const invoke = vi.fn().mockResolvedValue(undefined);
        native(invoke);
        const onClose = vi.fn();
        render(<NewIssueLauncher open workspaceId="workspace-2" parentIssueId={parent} parentIssueTitle="父标题" initialMode={mode} allowDispatch={mode === 'smart'} onClose={onClose} />, { wrapper });
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
        expect(invoke).toHaveBeenCalledExactlyOnceWith('open_new_issue_window', { request: {
          workspaceId: 'workspace-2', parentIssueId: parent, parentIssueTitle: '父标题', mode, allowDispatch: mode === 'smart',
        } });
        expect(screen.queryByTestId('new-issue-form')).toBeNull();
      });
    }
  }
  it('native rejected: visible retry, no embedded fallback or silent loss', async () => {
    const invoke = vi.fn().mockRejectedValueOnce(new Error('建窗失败')).mockResolvedValue(undefined);
    native(invoke);
    const onClose = vi.fn();
    render(<NewIssueLauncher open workspaceId="ws-1" onClose={onClose} />, { wrapper });
    expect(await screen.findByRole('alert')).toHaveTextContent('建窗失败');
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByTestId('new-issue-form')).toBeNull();
    fireEvent.click(screen.getByText('重试'));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(invoke).toHaveBeenCalledTimes(2);
  });
  it('browser opens the same form, native route has no modal overlay', async () => {
    const { unmount } = render(<NewIssueLauncher open workspaceId="ws-1" onClose={vi.fn()} />, { wrapper });
    expect(screen.getByTestId('new-issue-form')).toBeInTheDocument();
    expect(screen.getByTestId('modal-overlay')).toBeInTheDocument();
    unmount();
    server.use(http.get('/api/workspaces', () => HttpResponse.json([{ id: 'ws-1', name: '项目一', path: 'D:/ws' }])));
    history.replaceState(null, '', '/new-issue?workspace=ws-1&parent=parent-1&parentTitle=Parent');
    render(<NewIssueWindow />, { wrapper });
    expect(await screen.findByTestId('new-issue-form')).toBeInTheDocument();
    expect(screen.queryByTestId('modal-overlay')).toBeNull();
    expect(screen.getByTestId('new-issue-parent')).toHaveTextContent('Parent');
    expect(screen.getByTestId('new-issue-workspace')).toBeDisabled();
  });
  it('native command is registered and least-privilege ACL reaches it', () => {
    const rust = readFileSync(join(__dirname, '../../../../desktop/src-tauri/src/main.rs'), 'utf8');
    expect(rust).toMatch(/generate_handler!\[[\s\S]*open_new_issue_window,/);
    const permission = readFileSync(join(__dirname, '../../../../desktop/src-tauri/permissions/new-issue.toml'), 'utf8');
    expect(permission).toContain('commands.allow = ["open_new_issue_window"]');
    const acl = JSON.parse(readFileSync(join(__dirname, '../../../../desktop/src-tauri/capabilities/new-issue-launcher.json'), 'utf8'));
    expect(acl.windows).toEqual(['main']);
    expect(acl.permissions).toEqual(['allow-open-new-issue-window']);
  });
});
