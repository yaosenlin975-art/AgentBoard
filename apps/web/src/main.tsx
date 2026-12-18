import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import App from './App';
import { ChunkErrorBanner } from './components/ui/ChunkErrorBanner';
import { AppErrorBoundary } from './components/shell/AppErrorBoundary';
import { installChunkErrorRecovery } from './lib/chunkRecovery';
import { installClientErrorHooks } from './lib/errorBuffer';
import { fetchInstanceId, installErrorReporting } from './lib/errorReporting';
import { WEB_VERSION } from './api/version';
import { initTheme } from './theme';
import { TaskWidgetWindow } from './components/taskWidget/TaskWidgetWindow';
import { resetStaleBoardFilters } from './lib/displayOptions';
import { CaptureWindow } from './components/capture/CaptureWindow';
import { NewIssueWindow } from './components/newIssue/NewIssueWindow';
import { DailyGoalRouteSync, DAILY_GOAL_CALENDAR_PATH } from './components/dailyGoal/DailyGoalRouteSync';
import './index.css';

// CHUNK-RECOVER-W：旧页面引用已不存在的 chunk（dist 重建过）→ 自动刷新一次，再失败只提示不循环
installChunkErrorRecovery();

/**
 * G3：全局错误钩子。只记到环形缓冲（白屏时「复制错误信息」能读到完整上下文）。
 */
installClientErrorHooks();

/**
 * G5：把缓冲接到 `POST /api/client-diagnostics`（G4 的取证端点）。
 * 上报在微任务里做、失败静默、同一指纹只报一次；`ab.diagnostics.disabled=1` 时一个请求都不发。
 */
installErrorReporting({ resolveInstanceId: fetchInstanceId, appVersion: WEB_VERSION });

initTheme();

// 卡 e7dab705：主窗冷启动清掉上个会话残留的看板筛选。浮窗（/capture、/new-issue、/task-widget）
// 与主窗同源共用 localStorage，若也清会误清主窗本次会话里刚设的筛选，所以只让主窗执行。
if (!['/capture', '/new-issue', '/task-widget'].includes(window.location.pathname)) {
  resetStaleBoardFilters();
}

if (window.location.pathname === '/task-widget') {
  document.documentElement.style.backgroundColor = 'transparent';
  document.documentElement.style.height = '100%';
  document.body.style.backgroundColor = 'transparent';
  document.body.style.height = '100%';
  document.body.style.overflow = 'hidden';
  const root = document.getElementById('root');
  if (root) {
    root.style.height = '100%';
    root.style.width = '100%';
  }
}

// capture 是独立浮窗：根容器铺满窗口，自己滚动；不继承主应用的页面高度假设
if (window.location.pathname === '/capture' || window.location.pathname === '/new-issue') {
  document.documentElement.style.height = '100%';
  document.body.style.height = '100%';
  document.body.style.overflow = 'hidden';
  const root = document.getElementById('root');
  if (root) {
    root.style.height = '100%';
    root.style.width = '100%';
  }
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      // P3-13：WS 是唯一正常新鲜度来源，缓存永不过期；断线重连由 connectWs 全量失效兜底
      staleTime: Infinity,
    },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* G3：包在 QueryClientProvider 外层（provider 抛错也能兜住）、StrictMode 内层 */}
    <AppErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <DailyGoalRouteSync />
          <Routes>
            <Route path="/task-widget" element={<TaskWidgetWindow />} />
            <Route path="/capture" element={<CaptureWindow />} />
            <Route path="/new-issue" element={<NewIssueWindow />} />
            <Route path="/daily-goal" element={<Navigate to={DAILY_GOAL_CALENDAR_PATH} replace />} />
            <Route path="*" element={<App />} />
          </Routes>
        </BrowserRouter>
        <ChunkErrorBanner />
      </QueryClientProvider>
    </AppErrorBoundary>
  </StrictMode>,
);
