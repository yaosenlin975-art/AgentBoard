/**
 * 卡 f85793f0：全局 toast（轻量自研，不引第三方依赖）。
 * ToastProvider 提供上下文 + 渲染容器；useToast().success(message) 弹状态提示，
 * 3 秒自动消失，新消息顶替旧消息并重新计时。文案由调用方拼装
 * （手动建单成功 = 「“标题”任务创建完成」，超 24 字符截断）。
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

export function ToastProvider({ children }: { children: ReactNode }) {
  const [message, setMessage] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);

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
