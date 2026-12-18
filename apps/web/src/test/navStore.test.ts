/**
 * S1 状态模型：七视图 + 右滑出面板（仅设置）的互斥/正交/持久化/兜底。
 * 聊天回归（3699c9e5）：chat 回归合法视图（⌘J 浮窗 + 整页）；experts 仍按非法回落 board。
 * 矩阵见卡评论；每个编号对应用例名里的 [n]。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_NAV_VIEW,
  DEFAULT_SIDEBAR_MODE,
  NAV_STORAGE_KEY,
  NAV_VIEWS,
  SIDEBAR_MODES,
  computeInitialSidebarMode,
  currentNavView,
  isNavDrawer,
  isNavView,
  isSidebarMode,
  normalizeNavView,
  normalizeSidebarMode,
  useNavStore,
} from '../state/navStore';
import { usePanelStore } from '../state/panelStore';

function resetNav(): void {
  useNavStore.setState({
    view: DEFAULT_NAV_VIEW,
    drawer: null,
    sidebarMode: DEFAULT_SIDEBAR_MODE,
    sidebarModeExplicit: false,
    decisionFocus: null,
    boardFocus: null,
  });
}

function persistedState(): Record<string, unknown> {
  const raw = localStorage.getItem(NAV_STORAGE_KEY);
  return raw ? ((JSON.parse(raw) as { state?: Record<string, unknown> }).state ?? {}) : {};
}

beforeEach(() => {
  localStorage.clear();
  resetNav();
  usePanelStore.setState({
    view: null,
    issueId: null,
    refPanel: null,
    rightOpen: false,
  });
});

describe('视图枚举与守卫', () => {
  it('[0] 视图枚举固定，默认 board', () => {
    expect(NAV_VIEWS).toEqual(['home', 'board', 'decisions', 'knowledge', 'log', 'guide', 'chat', 'dailyGoalCalendar']);
    expect(useNavStore.getState().view).toBe('board');
    expect(DEFAULT_NAV_VIEW).toBe('board');
    expect(isNavView('home')).toBe(true);
  });

  it('[0b] isNavView / isNavDrawer / normalizeNavView 的边界', () => {
    expect(isNavView('guide')).toBe(true);
    expect(isNavView('dailyGoalCalendar')).toBe(true);
    // 聊天回归（3699c9e5）：chat 回归合法视图
    expect(isNavView('chat')).toBe(true);
    expect(isNavView('experts')).toBe(false);
    // 任务树入口已移除：旧持久化值按非法处理
    expect(isNavView('tree')).toBe(false);
    expect(isNavView('detail')).toBe(false); // RightPanel 的浮窗视图不属于导航视图
    expect(isNavView(undefined)).toBe(false);
    // 账号抽屉已移除（W2）：只剩设置
    expect(isNavDrawer('accounts')).toBe(false);
    expect(isNavDrawer('settings')).toBe(true);
    expect(isNavDrawer('board')).toBe(false);
    expect(normalizeNavView('log')).toBe('log');
    // 验收点：旧持久化 view=chat 合法直用；experts/tree 回落 board
    expect(normalizeNavView('chat')).toBe('chat');
    expect(normalizeNavView('experts')).toBe('board');
    expect(normalizeNavView('tree')).toBe('board');
    expect(normalizeNavView('nope')).toBe('board');
    expect(normalizeNavView(null)).toBe('board');
  });
});

describe('侧栏两形态（SIDEBAR-1）', () => {
  it('[S1] 默认展开；枚举与归一守卫', () => {
    expect(SIDEBAR_MODES).toEqual(['expanded', 'collapsed']);
    expect(DEFAULT_SIDEBAR_MODE).toBe('expanded');
    expect(useNavStore.getState().sidebarMode).toBe('expanded');
    expect(isSidebarMode('collapsed')).toBe(true);
    expect(isSidebarMode('rail')).toBe(false);
    expect(isSidebarMode(undefined)).toBe(false);
    expect(normalizeSidebarMode('collapsed')).toBe('collapsed');
    expect(normalizeSidebarMode('weird')).toBe('expanded');
    expect(normalizeSidebarMode(null)).toBe('expanded');
  });

  it('[S2] toggleSidebar 双向切换；setSidebarMode 非法值回落展开', () => {
    useNavStore.getState().toggleSidebar();
    expect(useNavStore.getState().sidebarMode).toBe('collapsed');
    useNavStore.getState().toggleSidebar();
    expect(useNavStore.getState().sidebarMode).toBe('expanded');

    useNavStore.getState().setSidebarMode('collapsed');
    expect(useNavStore.getState().sidebarMode).toBe('collapsed');
    useNavStore.getState().setSidebarMode('weird' as never);
    expect(useNavStore.getState().sidebarMode).toBe('expanded');
  });

  it('[S3] 未显式切换形态时，任何写入都不落 sidebarMode', () => {
    useNavStore.getState().setView('log');
    expect(persistedState().view).toBe('log');
    expect(persistedState()).not.toHaveProperty('sidebarMode');
  });

  it('[S4] 显式切换后写盘，rehydrate 恢复形态', async () => {
    useNavStore.getState().toggleSidebar();
    expect(useNavStore.getState().sidebarMode).toBe('collapsed');
    expect(persistedState().sidebarMode).toBe('collapsed');

    await useNavStore.persist.rehydrate();
    expect(useNavStore.getState().sidebarMode).toBe('collapsed');
    expect(useNavStore.getState().sidebarModeExplicit).toBe(true);
  });

  it('[S5] 持久化里的非法形态回落展开', async () => {
    localStorage.setItem(NAV_STORAGE_KEY, JSON.stringify({ state: { sidebarMode: 'rail' }, version: 0 }));
    await useNavStore.persist.rehydrate();
    expect(useNavStore.getState().sidebarMode).toBe('expanded');
  });

  it('[S6] 旧数据没有 sidebarMode 时保留当前视口默认，且不标记显式', async () => {
    useNavStore.setState({ sidebarMode: 'collapsed', sidebarModeExplicit: false });
    localStorage.setItem(NAV_STORAGE_KEY, JSON.stringify({ state: { view: 'log' }, version: 0 }));
    await useNavStore.persist.rehydrate();
    expect(useNavStore.getState().view).toBe('log');
    expect(useNavStore.getState().sidebarMode).toBe('collapsed');
    expect(useNavStore.getState().sidebarModeExplicit).toBe(false);
  });

  it('[S7] 首次默认按 920 断点：≥920 展开，<920 收起', () => {
    expect(computeInitialSidebarMode(1280)).toBe('expanded');
    expect(computeInitialSidebarMode(920)).toBe('expanded');
    expect(computeInitialSidebarMode(919)).toBe('collapsed');
  });
});

describe('侧栏形态首次进入（SIDEBAR-2）', () => {
  it('[S8] 清空存储 + 视口 <920：首次进入为收起且不产生 sidebarMode', async () => {
    const original = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 800 });
    vi.resetModules();
    try {
      const mod = await import('../state/navStore');
      expect(mod.useNavStore.getState().sidebarMode).toBe('collapsed');
      const raw = localStorage.getItem(NAV_STORAGE_KEY);
      const state = raw ? ((JSON.parse(raw) as { state?: Record<string, unknown> }).state ?? {}) : {};
      expect(state).not.toHaveProperty('sidebarMode');
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: original });
      vi.resetModules();
    }
  });
});

describe('视图互斥切换（单值即互斥）', () => {
  it('[1-4] 从 board 切到五个其它视图（含首页）', () => {
    for (const view of ['home', 'decisions', 'knowledge', 'log', 'guide'] as const) {
      useNavStore.getState().setView(view);
      expect(useNavStore.getState().view).toBe(view);
      expect(currentNavView()).toBe(view);
    }
  });

  it('[5] 从非默认视图切回 board', () => {
    useNavStore.getState().setView('log');
    useNavStore.getState().setView('board');
    expect(useNavStore.getState().view).toBe('board');
  });

  it('[6] 非法视图值回落 board（不写入脏值）；旧 experts 值同样按非法处理', () => {
    useNavStore.getState().setView('log');
    // 运行时可能有旧值/外部写入，强制喂一个非法值
    useNavStore.getState().setView('detail' as never);
    expect(useNavStore.getState().view).toBe('board');

    useNavStore.getState().setView('log');
    useNavStore.getState().setView('experts' as never);
    expect(useNavStore.getState().view).toBe('board');
  });

  it('[6b] DEC-6 深链：focusDecision 切到待决策并选中；切走即清空', () => {
    useNavStore.getState().setView('log');
    useNavStore.getState().focusDecision('dec-1');
    expect(useNavStore.getState()).toMatchObject({ view: 'decisions', decisionFocus: 'dec-1' });

    // 留在待决策视图内重复设置不会丢焦点
    useNavStore.getState().setView('decisions');
    expect(useNavStore.getState().decisionFocus).toBe('dec-1');

    // 切走清空，避免下次进入莫名高亮
    useNavStore.getState().setView('board');
    expect(useNavStore.getState().decisionFocus).toBeNull();
  });

  it('[6c] DEC-JUMP-WS 深链：focusIssue 切看板并记下定位目标；离开看板清空；可单独消费清空', () => {
    useNavStore.getState().setView('decisions');
    useNavStore.getState().focusIssue('issue-9');
    expect(useNavStore.getState()).toMatchObject({ view: 'board', boardFocus: 'issue-9', decisionFocus: null });

    // 离开看板丢弃未消费的目标，避免下次进看板莫名滚动
    useNavStore.getState().setView('knowledge');
    expect(useNavStore.getState().boardFocus).toBeNull();

    // Board 消费后清空
    useNavStore.getState().focusIssue('issue-9');
    useNavStore.getState().clearBoardFocus();
    expect(useNavStore.getState()).toMatchObject({ view: 'board', boardFocus: null });
  });
});

describe('右滑出面板（仅设置）：收起、与视图正交', () => {
  it('[7] 打开设置面板', () => {
    useNavStore.getState().openDrawer('settings');
    expect(useNavStore.getState().drawer).toBe('settings');
  });

  it('[9] 再点同一入口收起', () => {
    useNavStore.getState().openDrawer('settings');
    useNavStore.getState().toggleDrawer('settings');
    expect(useNavStore.getState().drawer).toBeNull();
  });

  it('[11] closeDrawer 收起面板', () => {
    useNavStore.getState().openDrawer('settings');
    useNavStore.getState().closeDrawer();
    expect(useNavStore.getState().drawer).toBeNull();
  });

  it('[12] 面板与视图正交：切视图不收起面板、开面板不改视图', () => {
    useNavStore.getState().setView('decisions');
    useNavStore.getState().openDrawer('settings');
    expect(useNavStore.getState()).toMatchObject({ view: 'decisions', drawer: 'settings' });

    useNavStore.getState().setView('log');
    expect(useNavStore.getState()).toMatchObject({ view: 'log', drawer: 'settings' });

    useNavStore.getState().closeDrawer();
    expect(useNavStore.getState()).toMatchObject({ view: 'log', drawer: null });
  });
});

describe('持久化与兜底', () => {
  it('[13] 恢复持久化的视图（刷新回到同一视图）', async () => {
    localStorage.setItem(NAV_STORAGE_KEY, JSON.stringify({ state: { view: 'knowledge' }, version: 0 }));
    await useNavStore.persist.rehydrate();
    expect(useNavStore.getState().view).toBe('knowledge');
  });

  it('[13a] HOME-01：持久化的 home 视图可恢复，非法值回落 board（不白屏）', async () => {
    localStorage.setItem(NAV_STORAGE_KEY, JSON.stringify({ state: { view: 'home' }, version: 0 }));
    await useNavStore.persist.rehydrate();
    expect(useNavStore.getState().view).toBe('home');
    localStorage.setItem(NAV_STORAGE_KEY, JSON.stringify({ state: { view: 'home-v2' }, version: 0 }));
    await useNavStore.persist.rehydrate();
    expect(useNavStore.getState().view).toBe('board');
  });

  it('[14] 持久化里的非法视图回落 board', async () => {
    localStorage.setItem(NAV_STORAGE_KEY, JSON.stringify({ state: { view: 'chat-fullscreen' }, version: 0 }));
    await useNavStore.persist.rehydrate();
    expect(useNavStore.getState().view).toBe('board');
  });

  it('[14a] 旧版本持久化 view=chat 直用；view=experts 回落 board', async () => {
    localStorage.setItem(NAV_STORAGE_KEY, JSON.stringify({ state: { view: 'chat' }, version: 0 }));
    await useNavStore.persist.rehydrate();
    expect(useNavStore.getState().view).toBe('chat');

    localStorage.setItem(NAV_STORAGE_KEY, JSON.stringify({ state: { view: 'experts' }, version: 0 }));
    await useNavStore.persist.rehydrate();
    expect(useNavStore.getState().view).toBe('board');
  });

  it('[14b] 持久化缺失 state 也不崩，回落 board', async () => {
    localStorage.setItem(NAV_STORAGE_KEY, JSON.stringify({ version: 0 }));
    await useNavStore.persist.rehydrate();
    expect(useNavStore.getState().view).toBe('board');
  });

  it('[15] drawer 不持久化（刷新后不自动弹面板）', async () => {
    useNavStore.getState().setView('log');
    useNavStore.getState().openDrawer('settings');
    const persisted = JSON.parse(localStorage.getItem(NAV_STORAGE_KEY) ?? '{}') as { state?: Record<string, unknown> };
    expect(persisted.state?.view).toBe('log');
    expect(persisted.state).not.toHaveProperty('drawer');

    await useNavStore.persist.rehydrate();
    expect(useNavStore.getState()).toMatchObject({ view: 'log', drawer: null });
  });
});

describe('面板浮窗与导航视图正交', () => {
  it('[17] openDetail 不改导航视图（详情仍是浮窗）', () => {
    useNavStore.getState().setView('decisions');
    usePanelStore.getState().openDetail('issue-2');
    expect(useNavStore.getState().view).toBe('decisions');
    expect(usePanelStore.getState().view).toBe('detail');
  });

  it('[18] openRef 不改导航视图', () => {
    useNavStore.getState().setView('log');
    usePanelStore.getState().openRef({ kind: 'log', id: 'log-1', title: '日志' });
    expect(useNavStore.getState().view).toBe('log');
  });

  it('[19] 关闭浮窗不动导航视图', () => {
    useNavStore.getState().setView('knowledge');
    usePanelStore.getState().openDetail('issue-3');
    usePanelStore.getState().clearView();
    expect(useNavStore.getState().view).toBe('knowledge');
    expect(usePanelStore.getState().view).toBeNull();
  });
});
