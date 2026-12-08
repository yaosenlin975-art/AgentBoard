/**
 * 左栏品牌位与控件（NAV-TOPBAR-01：顶栏工作区名/路径移除，主题/设置迁入左栏）。
 *
 * 迁移自原 `TopBar.test.tsx`（断言逐条保留，只改锚点与形态）：
 * - 无 CLI 徽标 / 无「新建 issue」按钮 / 无「工作区日志」入口；
 * - 工作区名 `text-xl`、路径 `text-xs + truncate + title 全路径`（顶栏不再有路径）；
 * - WS 状态圆点反映连接状态（不再展示文字）；
 * - 聊天/账号入口已随聊天与账号管理移除（W2）删除；设置入口走 drawer，Esc 可关。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import type { CliInfo, Workspace } from '@agentboard/shared';
import { SideBar } from '../components/shell/SideBar';
import { DrawerPanel } from '../components/drawer/DrawerPanel';
import { useAppStore } from '../state/appStore';
import { useNavStore } from '../state/navStore';
import { usePanelStore } from '../state/panelStore';
import { resetOverlays } from '../state/overlayStore';
import { server } from './server';

const ws: Workspace = { id: 'ws-1', name: '主项目', path: 'D:/WorkSpaces/main', created_at: 1 };

const clisMixed: CliInfo[] = [
  { id: 'codebuddy', displayName: 'CodeBuddy', installed: true, version: '2.0.0', supportsModelSelection: true },
  { id: 'codex', displayName: 'Codex', installed: false, version: null, supportsModelSelection: true },
  { id: 'opencode', displayName: 'OpenCode', installed: false, version: null, supportsModelSelection: true },
  { id: 'dsh', displayName: 'DSH', installed: false, version: null, supportsModelSelection: false },
];

function renderSideBar(workspace: Workspace | null = ws): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <SideBar workspace={workspace} />
      {/* 设置面板由 DrawerPanel 渲染（左栏只负责触发） */}
      <DrawerPanel />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  document.documentElement.classList.remove('dark');
  useAppStore.setState({ wsStatus: 'connecting' });
  useNavStore.setState({ view: 'board', drawer: null });
  usePanelStore.setState({ view: null, issueId: null, refPanel: null, rightOpen: false });
  resetOverlays();
});

describe('SideBar 品牌位与控件（NAV-TOPBAR-01）', () => {
  it('NAV-TOPBAR-01：左栏自带工作区名与路径；顶栏路径锚点已随顶栏移除', () => {
    renderSideBar(ws);
    expect(screen.getByTestId('topbar-workspace')).toHaveTextContent('主项目');
    const path = screen.getByTestId('sidebar-workspace-path');
    expect(path).toHaveTextContent('D:/WorkSpaces/main');
    // 路径完整值进 title（窄屏截断但不丢信息）
    expect(path).toHaveAttribute('title', 'D:/WorkSpaces/main');
    expect(path.className).toContain('truncate');
    expect(path.className).toContain('text-caption12');
    // 旧的顶栏专属锚点不应再存在（不允许「锚点还在元素已删」的反向残留）
    expect(screen.queryByTestId('topbar-workspace-path')).toBeNull();
    // FIX-1：NAV-TOPBAR-01 的四宫格已删除，设置下沉到底部，主题并入状态行；账号入口已随聊天/账号移除（W2）删除
    expect(screen.queryByTestId('sidebar-controls')).toBeNull();
    expect(screen.queryByTestId('sidebar-account-settings')).toBeNull();
    expect(screen.queryByTestId('topbar-accounts')).toBeNull();
    expect(screen.getByTestId('topbar-settings')).toBeInTheDocument();
    expect(within(screen.getByTestId('sidebar-status')).getByTestId('topbar-theme')).toBeInTheDocument();
  });

  it('FIX-1 结构顺序：工作空间 → 七入口 → 设置 → 状态行', () => {
    renderSideBar(ws);
    const sidebar = screen.getByTestId('sidebar');
    const testids = [...sidebar.querySelectorAll('[data-testid]')].map((el) => el.getAttribute('data-testid'));
    const idx = (id: string): number => testids.indexOf(id);
    const workspace = idx('sidebar-workspace');
    const firstEntry = idx('sidebar-entry-home');
    const lastEntry = idx('sidebar-entry-chat');
    const settings = idx('topbar-settings');
    const status = idx('sidebar-status');
    expect(workspace).toBeGreaterThanOrEqual(0);
    expect(workspace).toBeLessThan(firstEntry);
    expect(firstEntry).toBeLessThan(lastEntry);
    expect(lastEntry).toBeLessThan(settings);
    expect(settings).toBeLessThan(status);
    // 账号入口已随 W2 删除：全树不存在账号按钮；chat 入口回归（3699c9e5），卡 77d1a6b5 起改 label「会话」
    expect(screen.queryByTestId('topbar-chat')).toBeNull();
    expect(screen.getByTestId('sidebar-entry-chat')).toBeInTheDocument();
    expect(screen.queryAllByRole('button', { name: '聊天' })).toHaveLength(0);
  });

  it('FIX-1 工作区浮窗锚定：品牌位容器 relative + 浮窗 absolute top-full', async () => {
    renderSideBar(ws);
    const brand = screen.getByTestId('sidebar-workspace');
    expect(brand.className).toContain('relative');
    fireEvent.click(screen.getByTestId('topbar-workspace'));
    const panel = await screen.findByTestId('workspace-sidebar');
    expect(panel.className).toContain('absolute');
    expect(panel.className).toContain('top-full');
    // 浮窗必须是品牌位的后代（相对自身定位，而不是按视口飞走）
    expect(brand.contains(panel)).toBe(true);
  });

  it('工作区标题 17px（原型规格）、入口标签 13px（label13 角色，94dcf400）', () => {
    renderSideBar(ws);
    const title = screen.getByTestId('topbar-workspace');
    expect(title.className).toContain('text-[17px]');
    expect(title.className).not.toContain('text-xl');
    // 路径副标题不跟着放大
    expect(screen.getByTestId('sidebar-workspace-path').className).toContain('text-caption12');
    // 入口标签落在原型 12.5–13.5px 区间（label13 = 13px）
    const entry = screen.getByTestId('sidebar-entry-board');
    expect(entry.className).toContain('text-label13');
    expect(entry.className).not.toContain('text-body14');
  });

  it('未选工作区时显示占位文案（名称占位；路径行换成选择工作区入口，WS-EMPTY-CTA）', () => {
    renderSideBar(null);
    expect(screen.getByTestId('topbar-workspace')).toHaveTextContent('未选择工作区');
    // 路径占位行不再渲染，换成可点击入口（WS-EMPTY-CTA，见 sidebarCollapse.test.tsx [T14]/[T15]）
    expect(screen.queryByTestId('sidebar-workspace-path')).toBeNull();
    expect(screen.getByTestId('sidebar-select-workspace')).toBeInTheDocument();
  });

  it('AUDIT-SETTINGS（F-13）：状态行主题只读显示，不再是切换入口', async () => {
    renderSideBar(ws);
    const themeLabel = within(screen.getByTestId('sidebar-status')).getByTestId('topbar-theme');
    // 只读：不是 button、不可点、aria 说明「在设置里切换」
    expect(themeLabel.tagName).toBe('SPAN');
    expect(themeLabel).toHaveAttribute('data-readonly', 'true');
    expect(themeLabel).toHaveAttribute('aria-label', expect.stringContaining('在设置里切换'));
    expect(screen.queryByRole('button', { name: '切换主题' })).toBeNull();
    // 点击不再改主题（唯一入口在设置）
    const before = localStorage.getItem('agentboard.theme');
    await userEvent.click(themeLabel);
    expect(localStorage.getItem('agentboard.theme')).toBe(before);
  });

  it('不再渲染 CLI 徽标（CodeBuddy / Codex / OpenCode / DSH 都不出现）', async () => {
    server.use(http.get('/api/clis', () => HttpResponse.json(clisMixed)));
    renderSideBar(null);
    await waitFor(() => expect(screen.queryByTitle('CodeBuddy 2.0.0')).toBeNull());
    for (const cli of clisMixed) {
      expect(screen.queryByTitle(cli.displayName)).toBeNull();
      expect(screen.queryByText(cli.displayName)).toBeNull();
    }
    expect(document.querySelector('[data-installed]')).toBeNull();
  });

  it('不再有「新建 issue」与「工作区日志」入口', () => {
    renderSideBar(ws);
    expect(screen.queryByRole('button', { name: '新建 issue' })).toBeNull();
    expect(screen.queryByTestId('topbar-changelog')).toBeNull();
    expect(screen.queryByRole('button', { name: '工作区日志' })).toBeNull();
    expect(screen.queryByTestId('app-version')).toBeNull();
  });

  it('WS 状态点反映连接状态（只保留圆点，无文字）', async () => {
    useAppStore.setState({ wsStatus: 'open' });
    renderSideBar(null);
    const dot = screen.getByTestId('topbar-ws-status');
    expect(dot).toHaveAttribute('data-status', 'open');
    expect(screen.queryByText('已连接')).toBeNull();

    useAppStore.setState({ wsStatus: 'closed' });
    await waitFor(() => expect(screen.getByTestId('topbar-ws-status')).toHaveAttribute('data-status', 'closed'));
    expect(screen.queryByText('已断开')).toBeNull();
  });

});

