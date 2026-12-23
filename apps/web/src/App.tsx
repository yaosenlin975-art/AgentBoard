import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { parseKnowledgeDeepLink } from './lib/knowledgeDeepLink';
import { useWsEvents } from './api/useWsEvents';
import { useAppStore } from './state/appStore';
import { useNavStore } from './state/navStore';
import { SHORTCUT_EVENT, type ShortcutEventDetail } from './lib/shortcuts';
import { SideBar } from './components/shell/SideBar';
import { WindowTitleBar } from './components/shell/WindowTitleBar';
import { Board } from './components/board/Board';
import { DecisionNotifier } from './components/decisions/DecisionNotifier';
import { IssueNotifier } from './components/board/IssueNotifier';
import { DailyGoalCalendarNotifier } from './components/board/DailyGoalCalendarNotifier';
import { VoiceInputProvider } from './components/voice/useLongPressVoice';
import { OnboardingTour } from './components/onboarding';
import { ViewErrorBoundary } from './components/shell/ViewErrorBoundary';
import { useRestartStore } from './state/restartStore';
import { useAllWorkspaces } from './components/workspace/WorkspaceList';
import { dispatchShortcut, isShortcutAction, loadBindings, useShortcuts } from './lib/shortcuts';
import { SHELL_SHORTCUT_EVENT, syncGlobalShortcuts } from './lib/globalShortcutBridge';
import { CommandPalette } from './components/shell/CommandPalette';
import { ShortcutsHelpDialog } from './components/shell/ShortcutsHelpDialog';
import { SmartCreatePanel } from './components/topbar/SmartCreatePanel';
import { ToastProvider } from './lib/toast';
import { PomodoroFab, PomodoroPhaseNotifier } from './components/pomodoro/PomodoroFab';

// e20aeaf9：新建任务弹窗升到 App 层，任意视图按 n 都能唤起（Board 只在 view==='board' 消费自己那份）
const NewIssueDialog = lazy(() =>
  import('./components/newIssue/NewIssueLauncher').then((m) => ({ default: m.NewIssueLauncher })),
);

// WEB-BUNDLE（3451075e）：重视图改成动态导入，避免它们进首屏 modulepreload。
// 只改加载时机，不改加载图：这些模块原本就只由主区/抽屉/右栏渲染，切换视图时才拉取。
const KnowledgePanel = lazy(() =>
  import('./components/knowledge/KnowledgePanel').then((m) => ({ default: m.KnowledgePanel })),
);
const DrawerPanel = lazy(() => import('./components/drawer/DrawerPanel').then((m) => ({ default: m.DrawerPanel })));
const RightPanel = lazy(() => import('./components/right/RightPanel').then((m) => ({ default: m.RightPanel })));
const DecisionsView = lazy(() =>
  import('./components/decisions/DecisionsView').then((m) => ({ default: m.DecisionsView })),
);
const ChangelogPanel = lazy(() =>
  import('./components/changelog/ChangelogPanel').then((m) => ({ default: m.ChangelogPanel })),
);
// GUIDE-1：教程（左栏第 7 个主入口，与其余六个平级）
const GuideView = lazy(() => import('./components/guide/GuideView').then((m) => ({ default: m.GuideView })));
// HOME-01：首页（跨工作区总览，左栏首位入口）
const HomeView = lazy(() => import('./components/home/HomeView').then((m) => ({ default: m.HomeView })));
// chat 会话整页（卡 3699c9e5 建，卡 77d1a6b5 全局改名「会话」，左栏入口）
const ChatPage = lazy(() => import('./components/chat/ChatPage').then((m) => ({ default: m.ChatPage })));
const DailyGoalCalendar = lazy(() =>
  import('./components/dailyGoal/DailyGoalHistoryPage').then((m) => ({ default: m.DailyGoalHistoryPage })),
);
// chat 浮窗（卡 3699c9e5，⌘J 开关；常驻挂载，自管开关态）
const FloatingChat = lazy(() => import('./components/chat/FloatingChat').then((m) => ({ default: m.FloatingChat })));

/** 动态视图加载中的占位（每次切换视图时出现一次） */
const viewLoading = (
  <p data-testid="view-loading" className="p-6 text-sm text-ink-3">
    加载中…
  </p>
);

/**
 * 布局（导航重构 S2a）：左栏 SideBar + 主内容。
 *
 * 视图状态权威是 `useNavStore.view`（S1）——本组件不再有 `layout/knowledgeOpen/logOpen` 三态，
 * 左栏入口与工具条里的 ViewSwitcher 都写同一份 store，避免双层导航各持一份状态。
 * 左右两栏（工作区列表、任务详情/引用）仍是 absolute 浮窗，开合不改变主内容宽度。
 */
export default function App() {
  // 重启期间用透明遮罩挡住整个应用，阻断所有写操作入口（SYSTEM-RESTART）
  const restarting = useRestartStore((s) => s.restarting);
  useWsEvents();
  const workspaceId = useAppStore((s) => s.workspaceId);
  const view = useNavStore((s) => s.view);
  const setView = useNavStore((s) => s.setView);
  // BORROW-3.2：知识深链（/k/:id/:slug 与 ?kb=<id>）——挂载时读一次 URL，切知识视图并传面板定位；
  // 刷新后 URL 不清除（?kb= 保留语义），每次挂载重新解析
  const deepLink = useMemo(() => parseKnowledgeDeepLink(window.location.href), []);
  useEffect(() => {
    if (deepLink) setView('knowledge');
  }, [deepLink, setView]);
  // C5 全局快捷键：非输入焦点时响应（n 新建 / / 搜索 / 1..6 切视图）；绑定表每次 keydown 现读 localStorage
  useShortcuts(loadBindings);
  // 3cbba66f：带修饰键的组合键在壳侧注册为全局热键，窗口非前置时由壳把动作派回来
  useEffect(() => {
    void syncGlobalShortcuts();
    const onShellShortcut = (event: Event): void => {
      const action = (event as CustomEvent<{ action?: unknown }>).detail?.action;
      if (isShortcutAction(action)) dispatchShortcut(action);
    };
    window.addEventListener(SHELL_SHORTCUT_EVENT, onShellShortcut);
    return () => window.removeEventListener(SHELL_SHORTCUT_EVENT, onShellShortcut);
  }, []);
  const { data: workspaces } = useAllWorkspaces(true);
  const current = (workspaces ?? []).find((w) => w.id === workspaceId) ?? null;
  const archived = current?.archived_at != null;
  const allWorkspacesArchived = Boolean(workspaces?.length && workspaces.every((workspace) => workspace.archived_at != null));

  // e20aeaf9：App 级消费 'new-issue' 快捷键——非看板视图也唤起新建任务弹窗。
  // view==='board' 时 Board 自己也在监听并弹自己的实例，这里跳过避免双弹窗。
  const [appNewIssueOpen, setAppNewIssueOpen] = useState(false);
  useEffect(() => {
    const onShortcut = (event: Event): void => {
      const detail = (event as CustomEvent<ShortcutEventDetail>).detail;
      if (detail?.action !== 'new-issue') return;
      if (useNavStore.getState().view === 'board') return;
      if (useAppStore.getState().workspaceId === null) return;
      setAppNewIssueOpen(true);
    };
    window.addEventListener(SHORTCUT_EVENT, onShortcut);
    return () => window.removeEventListener(SHORTCUT_EVENT, onShortcut);
  }, []);
  useEffect(() => {
    if (archived) setAppNewIssueOpen(false);
  }, [archived]);
  const closeAppNewIssue = useCallback(() => setAppNewIssueOpen(false), []);
  return (
    <ToastProvider>
    {/* 卡6：番茄钟浮标与相位通知消费（fixed 浮层不占布局；通知消费需在 ToastProvider 内取 useToast） */}
    <PomodoroPhaseNotifier />
    <PomodoroFab />
    <div className="flex h-screen flex-col overflow-hidden bg-surface-page text-ink">
      {/* WINTITLE-01：桌面壳无边框窗口的自绘标题栏；浏览器里返回 null，不占布局 */}
      <WindowTitleBar />
      <VoiceInputProvider>
        <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
          <SideBar workspace={current} />
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            {/* NAV-TOPBAR-01：顶栏已移除；FIX-1：窄屏也不再保留工作空间 select（由左栏承担） */}
            {/* DEC-7：待决策汇总条 + 常驻 toast（通知失败时的可靠通道），无待决策时零占位 */}
            <DecisionNotifier />
            {/* AUTO-3：待验收系统通知点击跳转消费端（无事件时零渲染） */}
            <IssueNotifier />
            {/* 浮窗日历入口：主窗口消费壳派发的 open-daily-goal-calendar 事件与启动 pending 槽 */}
            <DailyGoalCalendarNotifier />
            {archived && (
              <p role="status" className="border-b border-hairline bg-surface-raised px-4 py-2 text-sm text-ink-2">
                工作区已归档。暂停新建和领取任务，已有任务可继续查看和收尾。
              </p>
            )}
            <div className="relative flex min-h-0 flex-1">
              <main data-testid="main-content" className="min-w-0 flex-1 overflow-auto">
                {/* G3：每个视图各包一层边界——单个视图抛错只坏这一块，左栏与其它入口不受影响 */}
                {view === 'dailyGoalCalendar' ? (
                  <ViewErrorBoundary view="daily-goal-calendar">
                    <Suspense fallback={viewLoading}>
                      <DailyGoalCalendar />
                    </Suspense>
                  </ViewErrorBoundary>
                ) : view === 'home' ? (
                  <ViewErrorBoundary view="home">
                    <Suspense fallback={viewLoading}>
                      <HomeView />
                    </Suspense>
                  </ViewErrorBoundary>
                ) : view === 'decisions' ? (
                  <ViewErrorBoundary view="decisions">
                    <Suspense fallback={viewLoading}>
                      <DecisionsView />
                    </Suspense>
                  </ViewErrorBoundary>
                ) : view === 'log' ? (
                  workspaceId === null ? (
                    <p data-testid="log-view-needs-workspace" className="p-6 text-sm text-ink-3">
                      请先选择工作空间，再查看日志
                    </p>
                  ) : (
                    <ViewErrorBoundary view="log">
                      <Suspense fallback={viewLoading}>
                        <ChangelogPanel
                          key={workspaceId}
                          workspaceId={workspaceId}
                        />
                      </Suspense>
                    </ViewErrorBoundary>
                  )
                ) : view === 'knowledge' ? (
                  <ViewErrorBoundary view="knowledge">
                    <Suspense fallback={viewLoading}>
                      <KnowledgePanel
                        key={workspaceId ?? 'common'}
                        workspaceId={workspaceId}
                        workspaceName={current?.name ?? null}
                        deepLinkPageId={deepLink?.pageId ?? null}
                      />
                    </Suspense>
                  </ViewErrorBoundary>
                ) : view === 'guide' ? (
                  <ViewErrorBoundary view="guide">
                    <Suspense fallback={viewLoading}>
                      <GuideView />
                    </Suspense>
                  </ViewErrorBoundary>
                ) : view === 'chat' ? (
                  <ViewErrorBoundary view="chat">
                    <Suspense fallback={viewLoading}>
                      <ChatPage workspaceId={workspaceId} />
                    </Suspense>
                  </ViewErrorBoundary>
                ) : (
                  <ViewErrorBoundary view="board">
                    <Board archived={archived} allWorkspacesArchived={allWorkspacesArchived} />
                  </ViewErrorBoundary>
                )}
              </main>
              {/* 设置滑出面板——宽屏挤压主区，窄屏覆盖并锁 body 滚动 */}
              <Suspense fallback={null}>
                <DrawerPanel />
                <RightPanel />
              </Suspense>
              {restarting && (
                <div
                  data-testid="restart-blocker"
                  aria-hidden="true"
                  className="absolute inset-0 z-40 cursor-wait bg-white/40 dark:bg-neutral-950/40"
                />
              )}
            </div>
          </div>
        </div>
      </VoiceInputProvider>
      {/* G2：首次进入的新手引导（遮罩 + 分步气泡）；覆盖层自身 fixed，不影响布局 */}
      <OnboardingTour />
      {/* P3-16：命令面板（Ctrl/Cmd+K）与快捷键表（?），开关均由 useShortcuts 派发 SHORTCUT_EVENT */}
      <CommandPalette />
      <SmartCreatePanel />
      <ShortcutsHelpDialog />
      {/* e20aeaf9：App 级新建任务弹窗（view!=='board' 时的 n 快捷键入口） */}
      {appNewIssueOpen && workspaceId !== null && !archived && (
        <Suspense fallback={null}>
          <NewIssueDialog
            open={appNewIssueOpen}
            workspaceId={workspaceId}
            onClose={closeAppNewIssue}
          />
        </Suspense>
      )}
      {/* chat 浮窗（⌘J） */}
      <Suspense fallback={null}>
        <FloatingChat workspaceId={workspaceId} />
      </Suspense>
    </div>
    </ToastProvider>
  );
}
