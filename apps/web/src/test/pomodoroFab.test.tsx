/**
 * 卡6：番茄钟浮标（Docs/design-pomodoro.md §9.5）与会话面板避让（U5）。
 *
 * - 浮标数据走真实 usePomodoro：种子写 localStorage、假定时器冻结 Date.now；
 *   render = ToastProvider > PomodoroPhaseNotifier + PomodoroFab，等价 App 集成路径。
 * - U5 接线用真实 FloatingChat + SHORTCUT_EVENT（同 chatFabViewGuard.test.tsx 手法）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import { PomodoroFab, PomodoroPhaseNotifier } from '../components/pomodoro/PomodoroFab';
import { FloatingChat } from '../components/chat/FloatingChat';
import { useNavStore } from '../state/navStore';
import { useAppStore } from '../state/appStore';
import { SHORTCUT_EVENT } from '../lib/shortcuts';
import { ToastProvider } from '../lib/toast';
import { resetOverlays } from '../state/overlayStore';
import { server } from './server';
import {
  DEFAULT_SETTINGS,
  EMPTY_STORE,
  POMODORO_STORAGE_KEY,
  startFocus,
  type PomodoroSession,
  type PomodoroStore,
} from '../lib/pomodoro';

const MIN = 60_000;
const BASE = new Date('2026-01-01T10:00:00Z').getTime();
const GOAL = { id: 'goal-1', text: '写浮标测试', done: false } as const;
const REDUCED_QUERY = '(prefers-reduced-motion: reduce)';

function seed(store: PomodoroStore): void {
  window.localStorage.setItem(POMODORO_STORAGE_KEY, JSON.stringify(store));
}

/** running 会话：开始于 BASE，时长 25 分钟；假定时器停在 BASE+10min，剩余 15 分钟 */
function runningStore(): PomodoroStore {
  const started = startFocus(EMPTY_STORE, GOAL, BASE);
  if (started.session === null) throw new Error('seed: startFocus 应产出会话');
  const session: PomodoroSession = { ...started.session, phaseEndsAt: BASE + 25 * MIN };
  return { ...EMPTY_STORE, settings: DEFAULT_SETTINGS, session };
}

function awaitingStore(): PomodoroStore {
  const started = startFocus(EMPTY_STORE, GOAL, BASE);
  if (started.session === null) throw new Error('seed: startFocus 应产出会话');
  // sanitize：awaiting 必须是刚结束的休息相位（同 pomodoroHook.test.ts:397-401）
  const session: PomodoroSession = {
    ...started.session,
    phase: 'shortBreak',
    status: 'awaiting',
    phaseEndsAt: null,
    remainingMs: 0,
  };
  return { ...EMPTY_STORE, settings: DEFAULT_SETTINGS, session };
}

/** 等价 App 集成：ToastProvider 内挂 notifier + 浮标 */
function renderPomodoro() {
  return render(
    <ToastProvider>
      <PomodoroPhaseNotifier />
      <PomodoroFab />
    </ToastProvider>,
  );
}

function renderChat() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <FloatingChat workspaceId="ws-1" />
    </QueryClientProvider>,
  );
}

function toggleChatPanel(): void {
  act(() => {
    window.dispatchEvent(
      new CustomEvent(SHORTCUT_EVENT, { detail: { action: 'chat' } }) as unknown as Event,
    );
  });
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
  // 会话开始于 BASE，定时器停在开始 +10min → 剩余 15min / 25min = 60%
  vi.setSystemTime(BASE + 10 * MIN);
  resetOverlays();
  useNavStore.setState({ view: 'board', drawer: null, floatingChatOpen: false });
  useAppStore.setState({ workspaceId: 'ws-1', wsStatus: 'open' });
  server.use(
    http.get('/api/clis', () => HttpResponse.json([{ id: 'dsh', installed: true }])),
    http.get('/api/chat/sessions', () => HttpResponse.json({ sessions: [] })),
  );
});

afterEach(() => {
  vi.useRealTimers();
});

describe('番茄钟浮标（§9.5）', () => {
  it('无会话不渲染（PomodoroPhaseNotifier 同挂不报错）', () => {
    renderPomodoro();
    act(() => {});
    expect(screen.queryByTestId('pomodoro-fab')).toBeNull();
  });

  it('有会话显示 mm:ss 与进度弧（剩余 15/25 → 60%），位置与既有浮标错开', () => {
    seed(runningStore());
    renderPomodoro();
    act(() => {});
    const fab = screen.getByTestId('pomodoro-fab');
    expect(screen.getByTestId('pomodoro-fab-countdown').textContent).toBe('15:00');
    expect(fab.className).toContain('bottom-[144px]');
    expect(fab.className).toContain('right-6');
    expect(fab.className).toContain('size-12');
    expect(fab.className).toContain('rounded-full');
    expect(fab.className).toContain('z-40');
    const ring = screen.getByTestId('pomodoro-fab-ring');
    expect(ring.className).toContain('inset-1');
    expect(ring.style.background).toContain('conic-gradient');
    expect(ring.style.background).toContain('60%');
    expect(ring.style.background).toContain('var(--color-accent)');
  });

  it('awaiting 显示「待开始」（9px 不裁切），满环且不隐藏', () => {
    seed(awaitingStore());
    renderPomodoro();
    act(() => {});
    const countdown = screen.getByTestId('pomodoro-fab-countdown');
    expect(countdown.textContent).toBe('待开始');
    expect(countdown.className).toContain('text-[9px]');
    const ring = screen.getByTestId('pomodoro-fab-ring');
    expect(ring.style.background).toContain('100%');
    expect(ring.style.background).toContain('var(--ab-rest)');
    expect(countdown.parentElement?.className).toContain('bg-surface-card');
  });

  it('休息相位用 --ab-rest 且进度反向（剩余 15/25 → 40%）', () => {
    const store = runningStore();
    seed({ ...store, session: { ...store.session!, phase: 'shortBreak' } });
    renderPomodoro();
    act(() => {});
    const ring = screen.getByTestId('pomodoro-fab-ring');
    expect(ring.style.background).toContain('40%');
    expect(ring.style.background).toContain('var(--ab-rest)');
  });

  it('点击浮标 setView(home)（U4）', () => {
    useNavStore.setState({ view: 'board' });
    seed(runningStore());
    renderPomodoro();
    act(() => {});
    fireEvent.click(screen.getByTestId('pomodoro-fab'));
    expect(useNavStore.getState().view).toBe('home');
  });

  it('floatingChatOpen=true 时避让不渲染（U5，store 驱动）', () => {
    seed(runningStore());
    renderPomodoro();
    act(() => {});
    expect(screen.getByTestId('pomodoro-fab')).toBeInTheDocument();
    act(() => {
      useNavStore.setState({ floatingChatOpen: true });
    });
    expect(screen.queryByTestId('pomodoro-fab')).toBeNull();
    act(() => {
      useNavStore.setState({ floatingChatOpen: false });
    });
    expect(screen.getByTestId('pomodoro-fab')).toBeInTheDocument();
  });

  it('reduced-motion 下进度弧退化为纯色边框', () => {
    const realMatchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query === REDUCED_QUERY,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    try {
      seed(runningStore());
      renderPomodoro();
      act(() => {});
      expect(screen.queryByTestId('pomodoro-fab-ring')).toBeNull();
      const countdown = screen.getByTestId('pomodoro-fab-countdown');
      expect(countdown.textContent).toBe('15:00');
      expect(countdown.parentElement?.className).toContain('border-accent');
    } finally {
      window.matchMedia = realMatchMedia;
    }
  });
});

describe('U5 接线：FloatingChat 开合同步 floatingChatOpen', () => {
  it('⌘J 打开 → true，再按 → false', async () => {
    vi.useRealTimers();
    renderChat();
    expect(useNavStore.getState().floatingChatOpen).toBe(false);
    toggleChatPanel();
    await waitFor(() => expect(useNavStore.getState().floatingChatOpen).toBe(true));
    toggleChatPanel();
    await waitFor(() => expect(useNavStore.getState().floatingChatOpen).toBe(false));
  });

  it('卸载时复位 false', async () => {
    vi.useRealTimers();
    const { unmount } = renderChat();
    toggleChatPanel();
    await waitFor(() => expect(useNavStore.getState().floatingChatOpen).toBe(true));
    unmount();
    expect(useNavStore.getState().floatingChatOpen).toBe(false);
  });
});
