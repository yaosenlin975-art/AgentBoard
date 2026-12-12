/**
 * 0c0ef052：工作区抽屉被 window 状态栏遮挡（全屏）。
 *
 * 根因：抽屉 absolute top-full 锚在侧栏品牌位下方，真实顶边 = 标题栏(桌面32)+品牌位(~75)+gap，
 * 旧 max-h-[calc(100dvh-5rem)] 只从整视口减 80px，未计顶部偏移 → 桌面全屏底边溢出视口被状态栏遮挡。
 * 修复：workspaceDrawerMaxHeight 按真实顶边动态算可用高，底部留状态栏安全边距；组件按 offsetParent 实测。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import {
  WORKSPACE_DRAWER_BOTTOM_MARGIN,
  WORKSPACE_DRAWER_MIN_HEIGHT,
  WORKSPACE_DRAWER_TOP_GAP,
  workspaceDrawerMaxHeight,
} from '../lib/drawerAnchor';
import { WorkspaceSidebarOverlay } from '../components/overlay/WorkspaceSidebarOverlay';
import { resetOverlays, useOverlayStore } from '../state/overlayStore';
import { server } from './server';

describe('workspaceDrawerMaxHeight（0c0ef052 纯函数）', () => {
  it('桌面全屏场景：顶边111（标题栏32+品牌位~75+gap4）、视口900 → 底边恰留状态栏边距', () => {
    const top = 111;
    const vh = 900;
    const h = workspaceDrawerMaxHeight(top, vh);
    expect(h).toBe(vh - top - WORKSPACE_DRAWER_BOTTOM_MARGIN);
    expect(top + h + WORKSPACE_DRAWER_BOTTOM_MARGIN).toBe(vh);
  });

  it('回归对照：旧公式 100dvh-5rem 在该场景溢出视口，新公式不溢出', () => {
    const top = 111;
    const vh = 900;
    const oldMax = vh - 80; // 旧 5rem
    expect(top + oldMax).toBeGreaterThan(vh); // 111+820=931 > 900，溢出 31px
    const h = workspaceDrawerMaxHeight(top, vh);
    expect(top + h).toBeLessThanOrEqual(vh - WORKSPACE_DRAWER_BOTTOM_MARGIN);
  });

  it('属性：任意顶边/视口高，高度≥下限；非兜底时底边不越过「视口-状态栏边距」', () => {
    for (let vh = 200; vh <= 2200; vh += 137) {
      for (let top = 0; top <= vh; top += 53) {
        const h = workspaceDrawerMaxHeight(top, vh);
        expect(h).toBeGreaterThanOrEqual(WORKSPACE_DRAWER_MIN_HEIGHT);
        if (h > WORKSPACE_DRAWER_MIN_HEIGHT) {
          expect(top + h + WORKSPACE_DRAWER_BOTTOM_MARGIN).toBeLessThanOrEqual(vh);
        }
      }
    }
  });

  it('极矮视口兜底到最小高度（内部滚动），不为负', () => {
    expect(workspaceDrawerMaxHeight(150, 200)).toBe(WORKSPACE_DRAWER_MIN_HEIGHT);
    expect(workspaceDrawerMaxHeight(0, 10)).toBe(WORKSPACE_DRAWER_MIN_HEIGHT);
  });
});

describe('WorkspaceSidebarOverlay 高度约束（0c0ef052 组件）', () => {
  beforeEach(() => {
    resetOverlays();
    vi.stubGlobal('innerHeight', 900);
    server.use(
      http.get('/api/workspaces', () => HttpResponse.json([])),
      http.get('/api/issues/counts', () => HttpResponse.json({ items: [] })),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    resetOverlays();
  });

  it('内联 maxHeight 按锚点底边动态计算；旧 max-h-[calc(100dvh-5rem)] 已移除', async () => {
    useOverlayStore.setState({ left: true });
    const triggerRef = { current: document.createElement('button') };
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <div style={{ position: 'relative' }}>
          <WorkspaceSidebarOverlay triggerRef={triggerRef} />
        </div>
      </QueryClientProvider>,
    );
    const aside = await screen.findByTestId('workspace-sidebar');
    // jsdom 不做布局（offsetParent 为 null）：mock 定位祖先（侧栏品牌位）底边=107，再触发 resize 重算
    const anchor = { getBoundingClientRect: () => ({ bottom: 107 }) };
    Object.defineProperty(aside, 'offsetParent', { configurable: true, value: anchor });
    fireEvent(window, new Event('resize'));
    const expected = 900 - 107 - WORKSPACE_DRAWER_TOP_GAP - WORKSPACE_DRAWER_BOTTOM_MARGIN;
    await waitFor(() => expect(aside.style.maxHeight).toBe(`${expected}px`));
    expect(aside.className).not.toContain('max-h-[calc(100dvh-5rem)]');
    // 底边不变量：顶边(107+gap) + maxHeight + 状态栏边距 = 视口高
    expect(107 + WORKSPACE_DRAWER_TOP_GAP + expected + WORKSPACE_DRAWER_BOTTOM_MARGIN).toBe(900);
  });
});