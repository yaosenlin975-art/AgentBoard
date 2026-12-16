/**
 * 跨窗工作区变更信号。
 * 主窗新增/移除/改名/归档工作区后写同源 localStorage，其它窗口（/new-issue 浮窗等）
 * 经 storage 事件收到后失效 ['workspaces'] 缓存；写入方自己收不到 storage 事件，
 * 其缓存已由各自的 invalidateQueries 更新。
 */

export const WORKSPACES_CHANGED_KEY = 'agentboard.workspaces-changed';

interface WorkspacesChangedPayload {
  /** 每次投递唯一，保证重复信号也能触发 storage 事件。 */
  id: string;
  at: number;
}

/** 通知其它窗口工作区列表已变化；同源存储不可用时静默放弃，不抛异常。 */
export function notifyWorkspacesChanged(): void {
  try {
    const payload: WorkspacesChangedPayload = { id: crypto.randomUUID(), at: Date.now() };
    globalThis.localStorage?.setItem(WORKSPACES_CHANGED_KEY, JSON.stringify(payload));
  } catch {
    // 隐私模式 / 配额异常：列表稍旧好过打断建单流程。
  }
}

/** 订阅其它窗口的工作区变更信号；返回取消订阅函数。 */
export function subscribeWorkspacesChanged(handler: () => void): () => void {
  const onStorage = (event: StorageEvent): void => {
    if (event.key !== WORKSPACES_CHANGED_KEY) return;
    handler();
  };
  window.addEventListener('storage', onStorage);
  return () => window.removeEventListener('storage', onStorage);
}
