/** 893e247f：不投递任何 WS 事件，验证共享 CLI 快照最终收敛及查询成本不变量。 */
import { act, cleanup, renderHook } from '@testing-library/react';
import { focusManager, onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { CliInfo } from '@agentboard/shared';
import type { PropsWithChildren } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { CLIS_RECONCILE_MS, useClis } from '../api/clis';

const snapshot = (installed: boolean): CliInfo[] => [{
  id: 'dsh', displayName: 'DSH', installed,
  version: installed ? '0.2.2-rc.5' : null, supportsModelSelection: false, streaming: 'block',
}];
let client: QueryClient;

function wrapper({ children }: PropsWithChildren) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
async function tick(ms = 1) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

beforeEach(() => {
  vi.useFakeTimers();
  focusManager.setFocused(true);
  onlineManager.setOnline(true);
  // 复刻生产全局 Infinity，证明 hook 自己提供新鲜度边界。
  client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false, gcTime: Infinity } } });
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
});

describe('CLI 快照漏事件对账', () => {
  it.each([false, true])('无 WS 事件，installed 从 %s 翻转后一个周期内收敛；完整保留 DSH 能力字段', async (installed) => {
    let serverSnapshot = snapshot(installed);
    const get = vi.spyOn(api, 'get').mockResolvedValue(serverSnapshot);
    const { result } = renderHook(() => useClis(), { wrapper });
    await tick();
    expect(result.current.data).toEqual(serverSnapshot);
    serverSnapshot = snapshot(!installed); // 服务端快照变了，但故意不发 clis.changed
    get.mockResolvedValue(serverSnapshot);
    await tick(CLIS_RECONCILE_MS);
    expect(result.current.data).toEqual(serverSnapshot);
    expect(result.current.data?.[0]?.supportsModelSelection).toBe(false);
    expect(get).toHaveBeenCalledTimes(2);
    expect(get).toHaveBeenLastCalledWith('/api/clis');
  });

  it('同 key 多消费者共享一次请求，不在短于对账周期时反复请求', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue(snapshot(true));
    const { result } = renderHook(() => [useClis(), useClis(), useClis()] as const, { wrapper });
    await tick();
    expect(get).toHaveBeenCalledTimes(1);
    expect(result.current.every(q => q.data === result.current[0].data)).toBe(true);
    await tick(CLIS_RECONCILE_MS - 2);
    expect(get).toHaveBeenCalledTimes(1);
    await tick(3);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('关闭的弹窗不启动查询/轮询；重新打开过期缓存自动对账', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue(snapshot(false));
    const { result, rerender } = renderHook(({ open }) => useClis(open), { wrapper, initialProps: { open: false } });
    await tick(CLIS_RECONCILE_MS * 2);
    expect(get).not.toHaveBeenCalled();
    rerender({ open: true });
    await tick();
    expect(result.current.data?.[0]?.installed).toBe(false);
    rerender({ open: false });
    get.mockResolvedValue(snapshot(true));
    await tick(CLIS_RECONCILE_MS * 2);
    expect(get).toHaveBeenCalledTimes(1);
    rerender({ open: true });
    await tick();
    expect(result.current.data?.[0]?.installed).toBe(true);
  });

  it.each(['focus', 'reconnect'] as const)('%s：后台不轮询，恢复前台/网络后 stale 快照自愈', async (trigger) => {
    const get = vi.spyOn(api, 'get').mockResolvedValue(snapshot(false));
    const { result } = renderHook(() => useClis(), { wrapper });
    await tick();
    act(() => {
      focusManager.setFocused(false);
      if (trigger === 'reconnect') onlineManager.setOnline(false);
    });
    get.mockResolvedValue(snapshot(true));
    await tick(CLIS_RECONCILE_MS * 2);
    expect(get).toHaveBeenCalledTimes(1);
    act(() => {
      if (trigger === 'focus') focusManager.setFocused(true);
      else onlineManager.setOnline(true);
    });
    await tick();
    expect(result.current.data?.[0]?.installed).toBe(true);
  });

  it('保留 WS 写缓存即时更新契约，不引入第二份 CLI 缓存', async () => {
    vi.spyOn(api, 'get').mockResolvedValue(snapshot(false));
    const { result } = renderHook(() => useClis(), { wrapper });
    await tick();
    act(() => { client.setQueryData(['clis'], snapshot(true)); });
    await tick();
    expect(result.current.data).toEqual(snapshot(true));
    expect(client.getQueryCache().getAll()).toHaveLength(1);
  });

  it('对账失败暴露 error 并保留上次快照，下周期成功后自愈', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue(snapshot(false));
    const { result } = renderHook(() => useClis(), { wrapper });
    await tick();
    get.mockRejectedValueOnce(new Error('network unavailable'));
    await tick(CLIS_RECONCILE_MS);
    expect(result.current.isError).toBe(true);
    expect(result.current.data).toEqual(snapshot(false));
    get.mockResolvedValue(snapshot(true));
    await tick(CLIS_RECONCILE_MS);
    expect(result.current.isError).toBe(false);
    expect(result.current.data).toEqual(snapshot(true));
  });
});
