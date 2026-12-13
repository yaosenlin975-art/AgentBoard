/**
 * AUDIT-SETTINGS（F-12 / F-13 / V-08）：设置面板的保存语义、主题单入口、长表单分区。
 *
 * 覆盖：
 * 1. 「自动保存 / 即时生效」标注存在且文案一致（端口=自动保存后需重启、并发=自动保存立即生效、主题=即时生效无需保存）；
 * 2. 自动保存成功给一次可见提示（`settings-saved`），页脚不再有保存 / 取消按钮；
 * 3. 自动保存成功后关闭不再确认；非法值未落盘时关闭仍要确认（window.confirm），未确认则不关；
 * 4. 主题唯一入口在设置内（三选一按钮），左栏状态行只读（非 button、点击不改主题）；
 * 5. 长表单分区：服务与并发 / 主题 / MCP 各自有 section（不被折叠）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import { SettingsDialog } from '../components/topbar/SettingsDialog';
import { server } from './server';

const settingsPayload = { port: 9000, dbPath: 'D:\\db\\agentboard.db', maxConcurrentTurns: 4 };

/** MCP 分区默认夹具（各用例可覆盖）；分区挂载即拉 /api/system/mcp-info */
const mcpInfoPayload = {
  mcp_entry: 'D:\\db\\apps\\mcp\\dist\\index.js',
  mcp_built: true,
  base_url: 'http://127.0.0.1:9000',
  tools: null,
  tools_error: null,
};

function renderSettings(onClose = vi.fn()): () => void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <SettingsDialog open onClose={onClose} />
    </QueryClientProvider>,
  );
  return onClose as unknown as () => void;
}

beforeEach(() => {
  server.use(
    http.get('/api/settings', () => HttpResponse.json(settingsPayload)),
    http.get('/api/system/mcp-info', () => HttpResponse.json(mcpInfoPayload)),
  );
});
afterEach(() => vi.restoreAllMocks());

describe('AUDIT-SETTINGS 自动保存语义标注', () => {
  it('三处生效标注与底部说明一致（端口自动保存需重启 / 并发自动保存立即 / 主题即时）', async () => {
    renderSettings();
    await screen.findByDisplayValue('9000');
    expect(screen.getByTestId('settings-badge-save')).toHaveTextContent('自动保存');
    expect(screen.getByTestId('settings-effect-port')).toHaveTextContent('自动保存，重启服务后生效');
    expect(screen.getByTestId('settings-effect-max-turns')).toHaveTextContent('自动保存，立即生效');
    expect(screen.getByTestId('settings-effect-theme')).toHaveTextContent('即时生效，无需保存');
    const hint = screen.getByTestId('settings-save-hint').textContent ?? '';
    expect(hint).toContain('端口与并发上限改动后自动保存');
    expect(hint).toContain('端口需重启服务生效');
    expect(hint).toContain('并发上限立即生效');
    // 旧文案里的「DB 路径修改后需重启」必须消失（SETTINGS-DB-DEDUP 后已无该输入）
    expect(hint).not.toContain('DB 路径修改后需重启');
    // 32844d94：页脚不再有保存 / 取消按钮
    expect(screen.queryByTestId('settings-save')).toBeNull();
    expect(screen.queryByRole('button', { name: '取消' })).toBeNull();
  });
});

describe('AUDIT-SETTINGS 关闭语义（32844d94）', () => {
  it('自动保存成功后关闭不再二次确认', async () => {
    server.use(http.patch('/api/settings', () => HttpResponse.json({ ...settingsPayload, maxConcurrentTurns: 9 })));
    const onClose = renderSettings();
    await screen.findByDisplayValue('9000');
    fireEvent.change(screen.getByTestId('settings-max-turns'), { target: { value: '9' } });
    await waitFor(() => expect(screen.getByTestId('settings-saved')).toHaveTextContent('已自动保存'), { timeout: 2000 });

    const confirmSpy = vi.spyOn(window, 'confirm');
    await userEvent.click(screen.getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('非法值未落盘时关闭 → window.confirm 拒绝则不关；同意才关', async () => {
    const onClose = renderSettings();
    await screen.findByDisplayValue('9000');
    fireEvent.change(screen.getByTestId('settings-port'), { target: { value: '0' } });
    expect(await screen.findByTestId('settings-error')).toBeInTheDocument();

    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await userEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(confirmSpy).toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    confirmSpy.mockReturnValue(true);
    await userEvent.click(screen.getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});

describe('AUDIT-SETTINGS 长表单分区', () => {
  it('服务与并发 / 主题两组存在（不折叠）', async () => {
    renderSettings();
    await screen.findByDisplayValue('9000');
    expect(screen.getByTestId('settings-section-server')).toBeInTheDocument();
    expect(screen.getByTestId('settings-section-theme')).toBeInTheDocument();
    expect(screen.getByTestId('settings-section-mcp')).toBeInTheDocument();
    // P1-02：数据存储分区（路径输入 / 目录选择 / 迁移进度）已整体下线
    expect(screen.queryByTestId('settings-storage')).not.toBeInTheDocument();
  });
});
