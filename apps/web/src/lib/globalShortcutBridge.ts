/**
 * 卡 3cbba66f：把「带 Ctrl / Alt / Cmd 的应用组合键」同步到桌面壳注册为全局热键。
 *
 * 窗口前置时走 `lib/shortcuts` 的 keydown；窗口不在前台时 webview 收不到任何键，
 * 只能由壳侧系统热键命中后把主窗捞到前台并回派 `agentboard:shell-shortcut`。
 * 裸键（n / 1 / / 等默认表）刻意不同步：系统级裸键会抢走其它程序的输入。
 */
import { loadBindings, type Binding, type ShortcutAction } from './shortcuts';

export const SHELL_SHORTCUT_EVENT = 'agentboard:shell-shortcut';

export interface GlobalShortcutEntry {
  action: ShortcutAction;
  accelerator: string;
}

export interface GlobalShortcutFailure {
  action: string;
  accelerator: string;
  reason: string;
}

export interface GlobalShortcutReport {
  registered: string[];
  failed: GlobalShortcutFailure[];
}

interface TauriInternals {
  invoke<T = unknown>(command: string, args?: Record<string, unknown>): Promise<T>;
}

function internals(): TauriInternals | undefined {
  return (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
}

/**
 * 单条绑定 → 壳侧加速键；返回 null 表示「不进全局注册」。
 * 只放行壳确实能解析的键形（字母 / 数字 / F1–F12），标点键留给窗口内 keydown。
 */
export function bindingToAccelerator(binding: Binding): string | null {
  if (!binding.ctrl && !binding.alt && !binding.meta) return null;
  const key = binding.key.trim().toLowerCase();
  if (!/^([a-z0-9]|f([1-9]|1[0-2]))$/.test(key)) return null;
  const parts: string[] = [];
  if (binding.ctrl) parts.push('ctrl');
  if (binding.alt) parts.push('alt');
  if (binding.shift) parts.push('shift');
  // 壳的加速键解析把 Cmd/Win 记为 super
  if (binding.meta) parts.push('super');
  parts.push(key);
  return parts.join('+');
}

/** 本轮要同步给壳的条目：同一加速键只出现一次（与设置页的冲突检测互为兜底）。 */
export function globalShortcutEntries(
  bindings: Record<ShortcutAction, Binding> = loadBindings(),
): GlobalShortcutEntry[] {
  const entries: GlobalShortcutEntry[] = [];
  const seen = new Set<string>();
  for (const action of Object.keys(bindings) as ShortcutAction[]) {
    const accelerator = bindingToAccelerator(bindings[action]!);
    if (accelerator === null || seen.has(accelerator)) continue;
    seen.add(accelerator);
    entries.push({ action, accelerator });
  }
  return entries;
}

function normalizeReport(value: unknown): GlobalShortcutReport {
  const raw = (value ?? {}) as { registered?: unknown; failed?: unknown };
  const registered = Array.isArray(raw.registered)
    ? raw.registered.filter((item): item is string => typeof item === 'string')
    : [];
  const failed = Array.isArray(raw.failed)
    ? raw.failed.flatMap((item): GlobalShortcutFailure[] => {
        const entry = item as Partial<GlobalShortcutFailure> | null;
        if (typeof entry?.action !== 'string' || typeof entry?.accelerator !== 'string') return [];
        return [
          {
            action: entry.action,
            accelerator: entry.accelerator,
            reason: typeof entry.reason === 'string' ? entry.reason : '壳侧未说明原因',
          },
        ];
      })
    : [];
  return { registered, failed };
}

/**
 * 同步当前绑定表；返回壳侧回执（注册成功 / 被拒原因）。
 * 浏览器或命令失败时返回 null：此时所有组合键都退回「窗口前置时生效」，不假装成功。
 */
export async function syncGlobalShortcuts(
  bindings: Record<ShortcutAction, Binding> = loadBindings(),
): Promise<GlobalShortcutReport | null> {
  const tauri = internals();
  if (tauri === undefined) return null;
  const entries = globalShortcutEntries(bindings);
  try {
    return normalizeReport(await tauri.invoke('app_shortcuts_sync', { entries }));
  } catch {
    return null;
  }
}
