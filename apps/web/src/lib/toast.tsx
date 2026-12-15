/**
 * 卡 f85793f0：全局 toast（轻量自研，不引第三方依赖）。
 * ToastProvider 提供上下文 + 渲染容器；useToast().success(message) 弹状态提示，
 * 3 秒自动消失，新消息顶替旧消息并重新计时。文案由调用方拼装
 * （手动建单成功 = 「“标题”任务创建完成」，超 24 字符截断）。
 *
 * 卡 140e1928：可销毁窗口（/new-issue 建单浮窗）里弹的 toast 会随窗口一起消失。
 * 跨窗通道用同源 localStorage 的 storage 事件投递（其它窗口才能收到，写入方自己收不到），
 * 主窗 ToastProvider 接收后照常 3 秒展示；主窗不在前台时先挂起，回到前台再弹，避免提示在看不见时过期。
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

interface ToastContextValue {
  /** 弹一条状态 toast，3 秒后自动消失；同一时间只显示最新一条。 */
  success: (message: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

const TOAST_DURATION_MS = 3000;
// Provider 外的降级出口：不弹任何提示（仅测试直挂场景会走到）。
const NOOP_TOAST: ToastContextValue = { success: () => {} };

/** 跨窗 toast 通道键；写入方（浮窗）与接收方（主窗 ToastProvider）共用。 */
export const TOAST_CHANNEL_KEY = 'agentboard.toast-request';

interface CrossWindowToastPayload {
  /** 每次投递唯一，保证同文案重复投递也能触发 storage 事件。 */
  id: string;
  message: string;
}

/** 把提示投递给「别的窗口」（主窗）展示；同源存储不可用时静默放弃，不抛异常。 */
export function postToastToOtherWindows(message: string): void {
  try {
    const payload: CrossWindowToastPayload = { id: crypto.randomUUID(), message };
    globalThis.localStorage?.setItem(TOAST_CHANNEL_KEY, JSON.stringify(payload));
  } catch {
    // 隐私模式 / 配额异常：提示丢失好过打断建单成功流程。
  }
}

function parseCrossWindowToast(raw: string): string | null {
  try {
    const parsed = JSON.parse(raw) as Partial<CrossWindowToastPayload>;
    return typeof parsed.message === 'string' && parsed.message !== '' ? parsed.message : null;
  } catch {
    return null;
  }
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [message, setMessage] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);
  // 主窗不在前台时收到的跨窗提示先挂起。
  const pendingRef = useRef<string | null>(null);

  const success = useCallback((next: string) => {
    setMessage(next);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setMessage(null);
    }, TOAST_DURATION_MS);
  }, []);

  // 卸载时清计时器，避免对已卸载组件 setState。
  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);

  // 接收可销毁窗口（浮窗）投递的提示：storage 事件只在其它窗口触发，写入方自己不会收到。
  useEffect(() => {
    const onStorage = (event: StorageEvent): void => {
      if (event.key !== TOAST_CHANNEL_KEY || event.newValue === null) return;
      const incoming = parseCrossWindowToast(event.newValue);
      if (incoming === null) return;
      if (document.hidden) {
        pendingRef.current = incoming;
        return;
      }
      success(incoming);
    };
    const flushPending = (): void => {
      if (document.hidden || pendingRef.current === null) return;
      const pending = pendingRef.current;
      pendingRef.current = null;
      success(pending);
    };
    window.addEventListener('storage', onStorage);
    document.addEventListener('visibilitychange', flushPending);
    window.addEventListener('focus', flushPending);
    return () => {
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', flushPending);
      window.removeEventListener('focus', flushPending);
    };
  }, [success]);

  const value = useMemo(() => ({ success }), [success]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      {message !== null && (
        <div data-testid="toast" role="status" aria-live="polite" className="fixed left-1/2 top-4 z-[100] -translate-x-1/2">
          <p
            data-testid="toast-message"
            className="max-w-[80vw] truncate rounded-lg bg-neutral-800 px-4 py-2 text-sm text-white shadow-lg dark:bg-neutral-700"
          >
            {message}
          </p>
        </div>
      )}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  // Provider 缺席时降级为 no-op：生产入口 App.tsx 根部始终包裹 ToastProvider；
  // 旧测试单挂 NewIssueDialog（无 Provider）不应被 throw 炸掉（卡 f85793f0 收敛）。
  return useContext(ToastContext) ?? NOOP_TOAST;
}
