/**
 * C5 全局快捷键：默认键生效 / 输入焦点豁免 / 自定义持久化 / 冲突拒绝 / 恢复默认。
 *
 * 分层覆盖：
 * - 纯函数层（matchBinding / findConflicts / loadBindings / saveBindings）不依赖 React；
 * - 集成层用 App 壳（AppNav.test.tsx 同款 stub WS + MSW 空数据）验证 App.tsx 挂载的 useShortcuts
 *   真正接管 keydown（n 打开新建弹窗、4 切知识库、输入框聚焦不触发）；
 * - SettingsDialog 快捷键段单独渲染验证录制 / 冲突 / 恢复默认。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import App from '../App';
import { SettingsDialog } from '../components/topbar/SettingsDialog';
import { server } from './server';
import { resetOverlays } from '../state/overlayStore';
import { useNavStore } from '../state/navStore';
import { useAppStore } from '../state/appStore';
import { usePanelStore } from '../state/panelStore';
import {
  DEFAULT_BINDINGS,
  SHORTCUTS_STORAGE_KEY,
  findConflicts,
  formatBinding,
  loadBindings,
  matchBinding,
  saveBindings,
  type ShortcutAction,
} from '../lib/shortcuts';

class InertWebSocket {
  close(): void {}
}

const workspaces = [{ id: 'ws-1', name: '主项目', path: 'D:\\demo', created_at: 1 }];

function renderApp() {
  vi.stubGlobal('WebSocket', InertWebSocket);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <App />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  resetOverlays();
  useNavStore.setState({ view: 'board', drawer: null });
  useAppStore.setState({ workspaceId: 'ws-1', wsStatus: 'open' });
  usePanelStore.setState({ view: null, issueId: null, refPanel: null, rightOpen: false });
  server.use(
    http.get('/api/workspaces', () => HttpResponse.json(workspaces)),
    http.get('/api/issues', () => HttpResponse.json([])),
    http.get('/api/sessions', () => HttpResponse.json([])),
    http.get('/api/clis', () => HttpResponse.json([])),
    http.get('/api/workspaces/:id/statuses', () => HttpResponse.json([])),
    http.get('/api/workspaces/:id/changelog', () => HttpResponse.json({ items: [], next_offset: null })),
    http.get('/api/knowledge/pages', () => HttpResponse.json({ items: [], next_offset: null })),
    http.get('/api/knowledge/search', () => HttpResponse.json([])),
  );
});

describe('shortcuts 纯函数', () => {
  it('matchBinding：键与四个修饰键全等命中，大小写不敏感', () => {
    const b = { key: 'n', ctrl: false, alt: false, shift: false, meta: false };
    expect(matchBinding({ key: 'n', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }, b)).toBe(true);
    expect(matchBinding({ key: 'N', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }, b)).toBe(true);
    expect(matchBinding({ key: 'n', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }, b)).toBe(false);
    const withMod = { key: 'j', ctrl: true, alt: false, shift: false, meta: false };
    expect(matchBinding({ key: 'j', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }, withMod)).toBe(true);
    expect(matchBinding({ key: 'j', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }, withMod)).toBe(false);
  });

  it('findConflicts：同键两动作报冲突，互异键不报', () => {
    const bindings = {
      ...DEFAULT_BINDINGS,
      'new-issue': { key: 'x', ctrl: true, alt: false, shift: false, meta: false },
      'focus-search': { key: 'x', ctrl: true, alt: false, shift: false, meta: false },
    } as Record<ShortcutAction, (typeof DEFAULT_BINDINGS)[ShortcutAction]>;
    expect(findConflicts(bindings)).toEqual([
      ['new-issue', 'focus-search'],
    ]);
    expect(findConflicts(DEFAULT_BINDINGS)).toEqual([]);
  });

  it('loadBindings/saveBindings：持久化自定义绑定；坏 JSON 回落默认表', () => {
    expect(loadBindings()).toEqual(DEFAULT_BINDINGS);
    saveBindings({ ...DEFAULT_BINDINGS, 'view:knowledge': { key: 'k', ctrl: true, alt: false, shift: false, meta: false } });
    expect(loadBindings()['view:knowledge']).toEqual({ key: 'k', ctrl: true, alt: false, shift: false, meta: false });
    expect(loadBindings()['view:board']).toEqual(DEFAULT_BINDINGS['view:board']);
    localStorage.setItem(SHORTCUTS_STORAGE_KEY, '{broken');
    expect(loadBindings()).toEqual(DEFAULT_BINDINGS);
  });

  it('formatBinding：单键大写、修饰键按 Ctrl+Alt+Shift+Cmd 顺序', () => {
    expect(formatBinding({ key: 'n', ctrl: false, alt: false, shift: false, meta: false })).toBe('N');
    expect(formatBinding({ key: 'j', ctrl: true, alt: true, shift: false, meta: false })).toBe('Ctrl+Alt+J');
  });
});

describe('全局快捷键（App 壳集成）', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('按 n：打开新建任务弹窗', async () => {
    renderApp();
    await waitFor(() => expect(screen.getByTestId('sidebar-workspace')).toHaveTextContent('主项目'));
    fireEvent.keyDown(window, { key: 'n' });
    expect(await screen.findByTestId('new-issue-form')).toBeInTheDocument();
  });

  it('按 4：切到知识库视图', async () => {
    renderApp();
    await waitFor(() => expect(screen.getByTestId('sidebar-workspace')).toHaveTextContent('主项目'));
    fireEvent.keyDown(window, { key: '4' });
    expect(useNavStore.getState().view).toBe('knowledge');
    expect(screen.getByTestId('sidebar-entry-knowledge')).toHaveAttribute('aria-current', 'page');
  });

  it('输入框聚焦时按 n：不触发（输入豁免）', async () => {
    renderApp();
    await waitFor(() => expect(screen.getByTestId('sidebar-workspace')).toHaveTextContent('主项目'));
    const search = screen.getByTestId('board-search');
    fireEvent.focus(search);
    fireEvent.keyDown(search, { key: 'n' });
    expect(screen.queryByTestId('new-issue-form')).not.toBeInTheDocument();
    expect(useNavStore.getState().view).toBe('board');
  });

  it('自定义绑定持久化后按新键生效（Ctrl+J 新建）', async () => {
    saveBindings({ ...DEFAULT_BINDINGS, 'new-issue': { key: 'j', ctrl: true, alt: false, shift: false, meta: false } });
    renderApp();
    await waitFor(() => expect(screen.getByTestId('sidebar-workspace')).toHaveTextContent('主项目'));
    // 旧键不再触发
    fireEvent.keyDown(window, { key: 'n' });
    expect(screen.queryByTestId('new-issue-form')).not.toBeInTheDocument();
    // 新键生效
    fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
    expect(await screen.findByTestId('new-issue-form')).toBeInTheDocument();
  });

  it('Alt+N 绑定生效：按 Alt+N 唤起新建任务弹窗（卡 911e51f8）', async () => {
    saveBindings({ ...DEFAULT_BINDINGS, 'new-issue': { key: 'n', alt: true, ctrl: false, shift: false, meta: false } });
    renderApp();
    await waitFor(() => expect(screen.getByTestId('sidebar-workspace')).toHaveTextContent('主项目'));
    // 旧裸键不再触发
    fireEvent.keyDown(window, { key: 'n' });
    expect(screen.queryByTestId('new-issue-form')).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'n', altKey: true });
    expect(await screen.findByTestId('new-issue-form')).toBeInTheDocument();
  });

  // P3-16：命令面板（Ctrl+K）与快捷键表（?）
  it('Ctrl+K：打开命令面板，Esc 关闭', async () => {
    renderApp();
    await waitFor(() => expect(screen.getByTestId('sidebar-workspace')).toHaveTextContent('主项目'));
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(screen.getByTestId('command-palette')).toBeInTheDocument();
    fireEvent.keyDown(screen.getByTestId('palette-input'), { key: 'Escape' });
    expect(screen.queryByTestId('command-palette')).not.toBeInTheDocument();
  });

  it('面板输入过滤 + Enter 执行（待决策跳转）', async () => {
    renderApp();
    await waitFor(() => expect(screen.getByTestId('sidebar-workspace')).toHaveTextContent('主项目'));
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const input = screen.getByTestId('palette-input');
    fireEvent.change(input, { target: { value: '待决策' } });
    expect(screen.getByTestId('palette-item-view-decisions')).toBeInTheDocument();
    expect(screen.queryByTestId('palette-item-view-board')).not.toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(useNavStore.getState().view).toBe('decisions'));
    expect(screen.queryByTestId('command-palette')).not.toBeInTheDocument();
  });

  it('G 序列：G then D 切待决策；G then X 不动；输入框内不误触', async () => {
    renderApp();
    await waitFor(() => expect(screen.getByTestId('sidebar-workspace')).toHaveTextContent('主项目'));
    fireEvent.keyDown(window, { key: 'd' });
    expect(useNavStore.getState().view).toBe('board'); // 裸 d 无绑定
    fireEvent.keyDown(window, { key: 'g' });
    fireEvent.keyDown(window, { key: 'd' });
    expect(useNavStore.getState().view).toBe('decisions');
    // G then 未映射键：不切
    fireEvent.keyDown(window, { key: 'g' });
    fireEvent.keyDown(window, { key: 'x' });
    expect(useNavStore.getState().view).toBe('decisions');
    // 回到看板再验证输入框豁免：g 后在输入框内按 d，不切视图（武装态也被清）
    fireEvent.keyDown(window, { key: 'g' });
    fireEvent.keyDown(window, { key: 'b' });
    expect(useNavStore.getState().view).toBe('board');
    fireEvent.keyDown(window, { key: 'g' });
    const search = screen.getByTestId('board-search');
    fireEvent.focus(search);
    fireEvent.keyDown(search, { key: 'd' });
    expect(useNavStore.getState().view).toBe('board');
  });

  it('?：打开快捷键表，含可改键行与 G 序列；Esc 关闭', async () => {
    renderApp();
    await waitFor(() => expect(screen.getByTestId('sidebar-workspace')).toHaveTextContent('主项目'));
    fireEvent.keyDown(window, { key: '?' });
    expect(screen.getByTestId('shortcuts-help')).toBeInTheDocument();
    expect(screen.getByTestId('shortcuts-help-row-palette')).toHaveTextContent('命令面板');
    expect(screen.getByTestId('shortcuts-help-row-new-issue')).toHaveTextContent('新建任务');
    expect(screen.getByTestId('shortcuts-help-gseq')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('shortcuts-help')).not.toBeInTheDocument();
  });

  it('输入框聚焦时 Ctrl+K 触发（修饰键豁免，3699c9e5）；裸 ? 不触发', async () => {
    renderApp();
    await waitFor(() => expect(screen.getByTestId('sidebar-workspace')).toHaveTextContent('主项目'));
    const search = screen.getByTestId('board-search');
    fireEvent.focus(search);
    fireEvent.keyDown(search, { key: 'k', ctrlKey: true });
    expect(await screen.findByTestId('command-palette')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.keyDown(search, { key: '?' });
    expect(screen.queryByTestId('shortcuts-help')).not.toBeInTheDocument();
  });
});

describe('设置页快捷键段（录制 / 冲突 / 恢复默认）', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function renderSettings() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.stubGlobal('WebSocket', InertWebSocket);
    return render(
      <QueryClientProvider client={qc}>
        <SettingsDialog open onClose={() => {}} />
      </QueryClientProvider>,
    );
  }

  it('列出全部动作与默认绑定；点改键进入录制', () => {
    renderSettings();
    expect(screen.getByTestId('settings-section-shortcuts')).toBeInTheDocument();
    for (const action of Object.keys(DEFAULT_BINDINGS) as ShortcutAction[]) {
      expect(screen.getByTestId(`shortcut-edit-${action}`)).toHaveTextContent(formatBinding(DEFAULT_BINDINGS[action]));
    }
    fireEvent.click(screen.getByTestId('shortcut-edit-new-issue'));
    expect(screen.getByTestId('shortcut-recording-new-issue')).toBeInTheDocument();
  });

  it('录制裸键被拒绝（提示需修饰键）；录制 Ctrl+U 成功保存并即时生效', () => {
    renderSettings();
    fireEvent.click(screen.getByTestId('shortcut-edit-new-issue'));
    const recorder = screen.getByTestId('shortcut-recording-new-issue');
    fireEvent.keyDown(recorder, { key: 'u' });
    expect(screen.getByTestId('settings-shortcut-error')).toHaveTextContent('修饰键');
    // 拒绝后仍在录制态，继续按 Ctrl+U → 保存（Ctrl+J 已被 chat 占用，3699c9e5）
    fireEvent.keyDown(screen.getByTestId('shortcut-recording-new-issue'), { key: 'u', ctrlKey: true });
    expect(screen.queryByTestId('shortcut-recording-new-issue')).not.toBeInTheDocument();
    expect(screen.getByTestId('shortcut-edit-new-issue')).toHaveTextContent('Ctrl+U');
    expect(loadBindings()['new-issue']).toEqual({ key: 'u', ctrl: true, alt: false, shift: false, meta: false });
    expect(localStorage.getItem(SHORTCUTS_STORAGE_KEY)).toContain('"new-issue"');
  });

  it('录制冲突键被拒绝并提示占用者；Esc 取消不落盘', () => {
    renderSettings();
    // 先把 focus-search 改成 Ctrl+/，再让 new-issue 抢同一组合键
    fireEvent.click(screen.getByTestId('shortcut-edit-focus-search'));
    fireEvent.keyDown(screen.getByTestId('shortcut-recording-focus-search'), { key: '/', ctrlKey: true });
    expect(loadBindings()['focus-search']).toEqual({ key: '/', ctrl: true, alt: false, shift: false, meta: false });

    fireEvent.click(screen.getByTestId('shortcut-edit-new-issue'));
    fireEvent.keyDown(screen.getByTestId('shortcut-recording-new-issue'), { key: '/', ctrlKey: true });
    expect(screen.getByTestId('settings-shortcut-error')).toHaveTextContent('聚焦搜索');
    expect(loadBindings()['new-issue']).toEqual(DEFAULT_BINDINGS['new-issue']);

    // Esc 取消：退出录制态且不落盘（view 动作的 action 名带冒号）
    fireEvent.click(screen.getByTestId('shortcut-edit-view:board'));
    fireEvent.keyDown(screen.getByTestId('shortcut-recording-view:board'), { key: 'Escape' });
    expect(screen.queryByTestId('shortcut-recording-view:board')).not.toBeInTheDocument();
    expect(loadBindings()['view:board']).toEqual(DEFAULT_BINDINGS['view:board']);
  });

  it('纯修饰键不落库：单按 Alt 保持录制态，再按 N 存成 Alt+N（卡 911e51f8）', () => {
    renderSettings();
    fireEvent.click(screen.getByTestId('shortcut-edit-new-issue'));
    // 单独按下 Alt：event.key==='Alt' 且 altKey=true，旧实现会存成 Alt+Alt
    fireEvent.keyDown(screen.getByTestId('shortcut-recording-new-issue'), { key: 'Alt', altKey: true });
    expect(screen.getByTestId('shortcut-recording-new-issue')).toBeInTheDocument();
    expect(screen.queryByTestId('settings-shortcut-error')).not.toBeInTheDocument();
    expect(loadBindings()['new-issue']).toEqual(DEFAULT_BINDINGS['new-issue']);
    // 修饰键不中断录制，按住 Alt 再按 N → 保存 Alt+N
    fireEvent.keyDown(screen.getByTestId('shortcut-recording-new-issue'), { key: 'n', altKey: true });
    expect(screen.queryByTestId('shortcut-recording-new-issue')).not.toBeInTheDocument();
    expect(screen.getByTestId('shortcut-edit-new-issue')).toHaveTextContent('Alt+N');
    expect(loadBindings()['new-issue']).toEqual({ key: 'n', alt: true, ctrl: false, shift: false, meta: false });
  });

  it('恢复默认：自定义绑定被清空回到默认表', () => {
    saveBindings({ ...DEFAULT_BINDINGS, 'new-issue': { key: 'j', ctrl: true, alt: false, shift: false, meta: false } });
    renderSettings();
    expect(screen.getByTestId('shortcut-edit-new-issue')).toHaveTextContent('Ctrl+J');
    fireEvent.click(screen.getByTestId('settings-shortcut-restore'));
    expect(screen.getByTestId('shortcut-edit-new-issue')).toHaveTextContent('N');
    expect(loadBindings()).toEqual(DEFAULT_BINDINGS);
  });

  it('改键后立刻同步壳侧全局注册，被拒的组合键在设置页点名（卡 3cbba66f）', async () => {
    const invoke = vi.fn(async (command: string) =>
      command === 'app_shortcuts_sync'
        ? {
            registered: ['ctrl+u'],
            failed: [{ action: 'chat', accelerator: 'ctrl+j', reason: '系统拒绝注册：hotkey in use' }],
          }
        : undefined,
    );
    (window as unknown as { __TAURI_INTERNALS__?: { invoke: typeof invoke } }).__TAURI_INTERNALS__ = { invoke };
    try {
      renderSettings();
      fireEvent.click(screen.getByTestId('shortcut-edit-new-issue'));
      fireEvent.keyDown(screen.getByTestId('shortcut-recording-new-issue'), { key: 'u', ctrlKey: true });

      await waitFor(() =>
        expect(invoke).toHaveBeenCalledWith('app_shortcuts_sync', {
          entries: expect.arrayContaining([{ action: 'new-issue', accelerator: 'ctrl+u' }]),
        }),
      );
      const failed = await screen.findByTestId('settings-shortcut-shell-failed');
      expect(failed).toHaveTextContent('会话浮窗');
      expect(failed).toHaveTextContent('hotkey in use');
    } finally {
      delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    }
  });
});
