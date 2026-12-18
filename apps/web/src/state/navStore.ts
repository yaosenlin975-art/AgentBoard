/**
 * 导航状态（S1，设计稿 `Docs/designs/chat/2026-11-04-nav-sidebar-chat-view.md` §4）。
 *
 * 单一视图枚举替代 App 的 `layout + knowledgeOpen + logOpen` 三态组合：
 *   view ∈ { home, board, decisions, knowledge, log, guide }   —— 入口互斥（单值即互斥）
 *   drawer ∈ { settings } | null                             —— 右侧滑出设置面板
 *
 * DEC-6：`decisions` 是「待决策」视图（设计 v3 §3.7 方案 A，紧随看板、与任务同域）；
 * `decisionFocus` 仅用于深链（通知点击 / 待决策列表跳转）选中某条决策，不持久化。
 *
 * 互斥与叠放规则（S2 的布局按此实现，本卡只落状态）：
 * - `view` 与 `drawer` **正交**：滑出面板是主区右侧兄弟（宽屏挤压 / 窄屏覆盖），
 *   打开面板不改变当前视图，切换视图也不自动收起面板；
 * 持久化：只持久化 `view`（`agentboard.nav`）；`drawer` 不持久化（刷新后不该自动弹出面板）。
 * 兜底：持久化里出现未知/非法 view（旧版本遗留、手改 localStorage）一律回落 `board`。
 *
 * SIDEBAR-1：侧栏两形态骨架 —— `sidebarMode ∈ { expanded, collapsed }`，默认展开；
 * 本卡只落状态与切换动作，持久化策略由 SIDEBAR-2 负责（现在仍只写 `view`）。
 *
 * SIDEBAR-2：形态记忆 —— 显式切换后随 `agentboard.nav` 持久化；无存储时按视口给默认
 * （≥920 展开 / <920 收起），该默认不写盘（`sidebarModeExplicit` 只在用户切换后置真）。
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { DRAWER_ANCHOR_MIN_VIEWPORT } from '../lib/drawerAnchor';

export type NavView = 'home' | 'board' | 'decisions' | 'knowledge' | 'log' | 'guide' | 'chat' | 'dailyGoalCalendar';
export type NavDrawer = 'settings';
/** SIDEBAR-1：侧栏形态 —— 展开 176px / 收起 56px 图标栏 */
export type SidebarMode = 'expanded' | 'collapsed';

/** GUIDE-1：`guide` = 教程主入口；`chat` = 会话整页（卡 3699c9e5 建，卡 77d1a6b5 改名，⌘J 是浮窗，不走 setView） */
export const NAV_VIEWS: readonly NavView[] = ['home', 'board', 'decisions', 'knowledge', 'log', 'guide', 'chat', 'dailyGoalCalendar'];
export const NAV_DRAWERS: readonly NavDrawer[] = ['settings'];
export const SIDEBAR_MODES: readonly SidebarMode[] = ['expanded', 'collapsed'];
export const DEFAULT_NAV_VIEW: NavView = 'board';
export const DEFAULT_SIDEBAR_MODE: SidebarMode = 'expanded';
export const NAV_STORAGE_KEY = 'agentboard.nav';

export function isNavView(value: unknown): value is NavView {
  return typeof value === 'string' && (NAV_VIEWS as readonly string[]).includes(value);
}

export function isNavDrawer(value: unknown): value is NavDrawer {
  return typeof value === 'string' && (NAV_DRAWERS as readonly string[]).includes(value);
}

export function isSidebarMode(value: unknown): value is SidebarMode {
  return typeof value === 'string' && (SIDEBAR_MODES as readonly string[]).includes(value);
}

/** 持久化恢复用：非法/缺失一律回落默认视图 */
export function normalizeNavView(value: unknown): NavView {
  return isNavView(value) ? value : DEFAULT_NAV_VIEW;
}

/** 持久化恢复用：非法/缺失一律回落展开（与 normalizeNavView 同风格） */
export function normalizeSidebarMode(value: unknown): SidebarMode {
  return isSidebarMode(value) ? value : DEFAULT_SIDEBAR_MODE;
}

/**
 * SIDEBAR-2：无存储时的首次默认 —— 宽屏（≥920）展开、窄屏收起。
 * 920 是窄屏浮层的唯一断点口径（`DRAWER_ANCHOR_MIN_VIEWPORT`），不另造魔法数。
 */
export function computeInitialSidebarMode(viewportWidth: number): SidebarMode {
  return viewportWidth < DRAWER_ANCHOR_MIN_VIEWPORT ? 'collapsed' : 'expanded';
}

export interface NavState {
  view: NavView;
  drawer: NavDrawer | null;
  /** SIDEBAR-1：侧栏形态（默认按视口；显式切换后持久化，见 SIDEBAR-2） */
  sidebarMode: SidebarMode;
  /** SIDEBAR-2：用户是否显式切过形态 —— 只有显式切换才把 sidebarMode 写盘 */
  sidebarModeExplicit: boolean;
  /** 显式设定侧栏形态（非法值回落展开） */
  setSidebarMode: (mode: SidebarMode) => void;
  /** 展开 ↔ 收起 */
  toggleSidebar: () => void;
  /** DEC-6 深链：待决策视图要选中的决策 id（切走即清空；不持久化） */
  decisionFocus: string | null;
  /**
   * DEC-JUMP-WS：待决策跳任务详情时要定位的看板卡 id（切走看板即清空；不持久化）。
   * Board 消费后负责滚动到该卡并清空，避免下次进看板莫名跳过去。
   */
  boardFocus: string | null;
  /** 卡 77d1a6b5：左栏会话抽屉/新建弹窗要打开的会话 id（ChatPage 消费后清空；不持久化） */
  chatSessionFocus: string | null;
  /** 卡6（U5）：会话浮窗面板是否打开；PomodoroFab 据此避让。FloatingChat 同步写入，不持久化 */
  floatingChatOpen: boolean;
  /** 卡6（U5）：同步会话浮窗面板开合（FloatingChat 打开/关闭/卸载时调用） */
  setFloatingChatOpen: (open: boolean) => void;
  /** 切视图（入口互斥）；非法值回落默认视图 */
  setView: (view: NavView) => void;
  /** DEC-6 深链：切到待决策视图并选中一条决策（通知点击 / 列表跳转） */
  focusDecision: (decisionId: string | null) => void;
  /** DEC-JUMP-WS：切到看板并定位一张卡（工作区切换由调用方先行完成） */
  focusIssue: (issueId: string | null) => void;
  /** Board 消费完定位后清空 */
  clearBoardFocus: () => void;
  /** 卡 77d1a6b5：切到会话整页并定位一条会话（工作区切换由调用方先行完成） */
  focusChatSession: (sessionId: string | null) => void;
  /** ChatPage 消费完定位后清空 */
  clearChatSessionFocus: () => void;
  /** 打开滑出面板（与另一个面板互斥，不影响 view） */
  openDrawer: (drawer: NavDrawer) => void;
  closeDrawer: () => void;
  /** 再点同一入口收起；点另一个入口直接切换 */
  toggleDrawer: (drawer: NavDrawer) => void;
}

export const useNavStore = create<NavState>()(
  persist(
    (set) => ({
      view: DEFAULT_NAV_VIEW,
      drawer: null,
      // SIDEBAR-2：创建时只读视口，不调用 set，避免无存储时把临时默认固化进 localStorage
      sidebarMode:
        typeof window === 'undefined' ? DEFAULT_SIDEBAR_MODE : computeInitialSidebarMode(window.innerWidth),
      sidebarModeExplicit: false,
      decisionFocus: null,
      boardFocus: null,
      chatSessionFocus: null,
      floatingChatOpen: false,
      setSidebarMode: (mode) =>
        set({ sidebarMode: normalizeSidebarMode(mode), sidebarModeExplicit: true }),
      toggleSidebar: () =>
        set((state) => ({
          sidebarMode: state.sidebarMode === 'expanded' ? 'collapsed' : 'expanded',
          sidebarModeExplicit: true,
        })),
      setView: (view) =>
        set((state) => {
          const next = normalizeNavView(view);
          // 离开待决策视图时清空深链选中（保留焦点会让下次进入莫名高亮一条）
          return {
            view: next,
            decisionFocus: next === 'decisions' ? state.decisionFocus : null,
            // DEC-JUMP-WS：离开看板即丢弃未消费的定位目标
            boardFocus: next === 'board' ? state.boardFocus : null,
            // 卡 77d1a6b5：离开会话整页即丢弃未消费的会话定位目标
            chatSessionFocus: next === 'chat' ? state.chatSessionFocus : null,
          };
        }),
      focusDecision: (decisionId) => set({ view: 'decisions', decisionFocus: decisionId, boardFocus: null }),
      focusIssue: (issueId) =>
        set({ view: 'board', boardFocus: issueId, decisionFocus: null }),
      clearBoardFocus: () => set({ boardFocus: null }),
      // 卡 77d1a6b5：左栏会话抽屉/新建弹窗 → 会话整页并定位该会话
      focusChatSession: (sessionId) => set({ view: 'chat', chatSessionFocus: sessionId, boardFocus: null }),
      clearChatSessionFocus: () => set({ chatSessionFocus: null }),
      setFloatingChatOpen: (open) => set({ floatingChatOpen: open }),
      openDrawer: (drawer) => set({ drawer }),
      closeDrawer: () => set({ drawer: null }),
      toggleDrawer: (drawer) => set((state) => ({ drawer: state.drawer === drawer ? null : drawer })),
    }),
    {
      name: NAV_STORAGE_KEY,
      version: 0,
      // drawer / decisionFocus 都不持久化：刷新后不该自动弹出面板或高亮旧决策
      // 卡6：floatingChatOpen 同样不持久化（会话面板刷新后保持关闭）
      // SIDEBAR-2：只有用户显式切过形态才写 sidebarMode（视口默认不落盘）
      partialize: (state) => ({
        view: state.view,
        ...(state.sidebarModeExplicit ? { sidebarMode: state.sidebarMode } : {}),
      }),
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as { view?: unknown; sidebarMode?: unknown };
        // 旧数据没有 sidebarMode：保留按当前视口算出的默认，并视为「未显式设置」
        const hasSavedMode = saved.sidebarMode !== undefined;
        return {
          ...current,
          view: normalizeNavView(saved.view),
          sidebarMode: hasSavedMode ? normalizeSidebarMode(saved.sidebarMode) : current.sidebarMode,
          sidebarModeExplicit: hasSavedMode,
          // drawer 不持久化：恢复时一律收起（否则刷新会自动弹出面板）
          drawer: null,
          decisionFocus: null,
          boardFocus: null,
          // 卡6：floatingChatOpen 不持久化：恢复时一律关闭（否则刷新后面板自动打开）
          floatingChatOpen: false,
        };
      },
    },
  ),
);

/** 非 React 场景（store 之间联动、事件回调）读取当前视图 */
export function currentNavView(): NavView {
  return useNavStore.getState().view;
}
