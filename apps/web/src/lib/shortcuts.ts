/**
 * 全局快捷键（C5）：绑定类型 + 默认表 + localStorage 读写 + 匹配/冲突。
 *
 * 口径：
 * - 用户级界面偏好走 localStorage `agentboard.*`（与 theme/displayOptions 同层），服务端不消费；
 * - 默认表是裸键（n / / / 1/2/4/5/6/?）加 Ctrl+K 命令面板，只在「非输入焦点」生效（isEditableTarget 口径）；
 * - 自定义录制必须带 Ctrl/Alt/Meta 修饰键，裸键组合被录制拒绝——避免与表单输入全局冲突；
 * - 冲突检测：同一绑定被两个动作占用即拒绝保存（findConflicts）。
 */
import { useEffect, useCallback, useRef } from 'react';
import { useNavStore, type NavView } from '../state/navStore';
import { isEditableTarget } from '../components/shell/useSidebarShortcut';

export type ShortcutAction =
  | 'view:board'
  | 'view:decisions'
  | 'view:knowledge'
  | 'view:log'
  | 'view:guide'
  | 'chat'
  | 'new-issue'
  | 'focus-search'
  | 'palette'
  | 'help';

/** 展示用动作名（设置页与冲突提示共用） */
export const ACTION_LABEL: Record<ShortcutAction, string> = {
  'view:board': '切到看板',
  'view:decisions': '切到待决策',
  'view:knowledge': '切到知识库',
  'view:log': '切到日志',
  'view:guide': '切到教程',
  'chat': '会话浮窗',
  'new-issue': '新建任务',
  'focus-search': '聚焦搜索',
  'palette': '命令面板',
  'help': '快捷键表',
};

export interface Binding {
  key: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
}

/** 1/2/4/5/6 与 SideBar ENTRIES 顺序一致（board/decisions/knowledge/log/guide） */
export const DEFAULT_BINDINGS: Record<ShortcutAction, Binding> = {
  'new-issue': { key: 'n', ctrl: false, alt: false, shift: false, meta: false },
  'focus-search': { key: '/', ctrl: false, alt: false, shift: false, meta: false },
  'view:board': { key: '1', ctrl: false, alt: false, shift: false, meta: false },
  'view:decisions': { key: '2', ctrl: false, alt: false, shift: false, meta: false },
  'view:knowledge': { key: '4', ctrl: false, alt: false, shift: false, meta: false },
  'view:log': { key: '5', ctrl: false, alt: false, shift: false, meta: false },
  'view:guide': { key: '6', ctrl: false, alt: false, shift: false, meta: false },
  'chat': { key: 'j', ctrl: true, alt: false, shift: false, meta: false },
  'palette': { key: 'k', ctrl: true, alt: false, shift: false, meta: false },
  'help': { key: '?', ctrl: false, alt: false, shift: false, meta: false },
};

/** G 序列第二键 → 视图（P3-16：G then B/K/D…；裸键，非输入焦点生效，不可改键） */
export const G_SEQUENCE_TARGETS: Record<string, NavView> = {
  h: 'home',
  b: 'board',
  d: 'decisions',
  k: 'knowledge',
  l: 'log',
  g: 'guide',
};

export const SHORTCUTS_STORAGE_KEY = 'agentboard.shortcuts';

/** 视图动作 ↔ NavView（App 层分发用） */
export const ACTION_VIEW: Partial<Record<ShortcutAction, NavView>> = {
  'view:board': 'board',
  'view:decisions': 'decisions',
  'view:knowledge': 'knowledge',
  'view:log': 'log',
  'view:guide': 'guide',
};

/** localStorage 读（JSON；非法/缺失动作回落默认表，坏 JSON 整体回落默认表） */
export function loadBindings(): Record<ShortcutAction, Binding> {
  try {
    const raw = localStorage.getItem(SHORTCUTS_STORAGE_KEY);
    if (raw === null) return { ...DEFAULT_BINDINGS };
    const parsed = JSON.parse(raw) as Partial<Record<ShortcutAction, Partial<Binding>>>;
    const next = { ...DEFAULT_BINDINGS };
    for (const action of Object.keys(DEFAULT_BINDINGS) as ShortcutAction[]) {
      const saved = parsed[action];
      if (saved && typeof saved.key === 'string' && saved.key !== '') {
        next[action] = {
          key: saved.key,
          ctrl: saved.ctrl === true,
          alt: saved.alt === true,
          shift: saved.shift === true,
          meta: saved.meta === true,
        };
      }
    }
    return next;
  } catch {
    return { ...DEFAULT_BINDINGS };
  }
}

/** localStorage 写 */
export function saveBindings(bindings: Record<ShortcutAction, Binding>): void {
  localStorage.setItem(SHORTCUTS_STORAGE_KEY, JSON.stringify(bindings));
}

/** 绑定全等（键名不分大小写） */
export function sameBinding(a: Binding, b: Binding): boolean {
  return (
    a.key.toLowerCase() === b.key.toLowerCase()
    && a.ctrl === b.ctrl && a.alt === b.alt && a.shift === b.shift && a.meta === b.meta
  );
}

/** 冲突自检：同一绑定被多个动作占用 → 占用对列表 */
export function findConflicts(bindings: Record<ShortcutAction, Binding>): Array<[ShortcutAction, ShortcutAction]> {
  const actions = Object.keys(bindings) as ShortcutAction[];
  const conflicts: Array<[ShortcutAction, ShortcutAction]> = [];
  for (let i = 0; i < actions.length; i++) {
    for (let j = i + 1; j < actions.length; j++) {
      if (sameBinding(bindings[actions[i]!], bindings[actions[j]!])) conflicts.push([actions[i]!, actions[j]!]);
    }
  }
  return conflicts;
}

/** keydown 是否命中绑定（修饰键全等；事件带 repeat 时由调用方先过滤） */
export function matchBinding(event: {
  key: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
}, binding: Binding): boolean {
  return (
    event.key.toLowerCase() === binding.key.toLowerCase()
    && (event.ctrlKey ?? false) === binding.ctrl
    && (event.altKey ?? false) === binding.alt
    && (event.shiftKey ?? false) === binding.shift
    && (event.metaKey ?? false) === binding.meta
  );
}

/** 从 keydown 录制组合键（纯修饰键按下时返回 null） */
export function captureBinding(event: {
  key: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
}): Binding | null {
  const { key } = event;
  if (key === 'Control' || key === 'Alt' || key === 'Shift' || key === 'Meta') return null;
  return {
    key,
    ctrl: event.ctrlKey === true,
    alt: event.altKey === true,
    shift: event.shiftKey === true,
    meta: event.metaKey === true,
  };
}

/** 自定义绑定必须带 Ctrl/Alt/Meta 之一（Shift 不算修饰——Shift+字母会打大写） */
export function hasModifier(binding: Binding): boolean {
  return binding.ctrl || binding.alt || binding.meta;
}

/** 绑定展示文案：n · Ctrl+S · Alt+Shift+P（单键大写展示） */
export function formatBinding(binding: Binding): string {
  const parts: string[] = [];
  if (binding.ctrl) parts.push('Ctrl');
  if (binding.alt) parts.push('Alt');
  if (binding.shift) parts.push('Shift');
  if (binding.meta) parts.push('Cmd');
  parts.push(binding.key.length === 1 ? binding.key.toUpperCase() : binding.key);
  return parts.join('+');
}

/** App 层动作分发事件（new-issue / focus-search 由 Board 内部消费） */
export const SHORTCUT_EVENT = 'agentboard:shortcut';
export interface ShortcutEventDetail {
  action: ShortcutAction;
}

export const SHORTCUT_ACTIONS: readonly ShortcutAction[] = Object.keys(
  DEFAULT_BINDINGS,
) as ShortcutAction[];

export function isShortcutAction(value: unknown): value is ShortcutAction {
  return typeof value === 'string' && (SHORTCUT_ACTIONS as readonly string[]).includes(value);
}

/**
 * 单个动作的分发：窗口内 keydown 与壳侧全局热键（卡 3cbba66f）共用这一条路径。
 * 视图动作直接写 navStore，其余派发 SHORTCUT_EVENT 交给 Board / App / 各面板消费。
 */
export function dispatchShortcut(action: ShortcutAction): void {
  const view = ACTION_VIEW[action];
  if (view !== undefined) {
    useNavStore.getState().setView(view);
    return;
  }
  window.dispatchEvent(new CustomEvent<ShortcutEventDetail>(SHORTCUT_EVENT, { detail: { action } }));
}

/**
 * App 级全局快捷键 hook（App.tsx 挂载一次）：
 * - 非输入焦点才响应（isEditableTarget）；忽略 event.repeat；
 * - 视图切换直接写 navStore；new-issue / focus-search / palette / help 派发 window 事件由消费者处理；
 * - G 序列（G 然后 h/b/d/k/l/g 跳视图）：裸键，与默认表一样只在非输入焦点生效。
 * onDispatch 供测试注入（默认 window CustomEvent）。
 */
export function useShortcuts(
  getBindings: () => Record<ShortcutAction, Binding>,
  onDispatch?: (action: ShortcutAction) => void,
): void {
  // G 序列武装态：上一键是裸 G 时置真，下一个键查 G_SEQUENCE_TARGETS
  const gArmed = useRef(false);
  const handle = useCallback(
    (event: KeyboardEvent): void => {
      if (event.repeat) return;
      if (isEditableTarget(event.target)) {
        gArmed.current = false;
        // 输入焦点只放行 Ctrl/Cmd 组合（⌘J 浮窗、⌘K 面板等）；裸键仍被输入框吞掉
        if (!event.ctrlKey && !event.metaKey) return;
      }
      const bare = !event.ctrlKey && !event.altKey && !event.metaKey;
      const lower = event.key.toLowerCase();
      if (gArmed.current) {
        gArmed.current = false;
        const target = bare ? G_SEQUENCE_TARGETS[lower] : undefined;
        if (target !== undefined) {
          event.preventDefault();
          useNavStore.getState().setView(target);
          return;
        }
      } else if (bare && lower === 'g') {
        gArmed.current = true;
        return;
      }
      const bindings = getBindings();
      for (const action of Object.keys(bindings) as ShortcutAction[]) {
        if (!matchBinding(event, bindings[action]!)) continue;
        event.preventDefault();
        if (onDispatch !== undefined) {
          onDispatch(action);
        } else {
          dispatchShortcut(action);
        }
      }
    },
    [getBindings, onDispatch],
  );
  useEffect(() => {
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  }, [handle]);
}
