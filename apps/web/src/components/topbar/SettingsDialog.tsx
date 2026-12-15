/**
 * 设置弹窗（设计 §7.1）：打开时拉取 GET /api/settings 展示真实持久化配置；
 * 32844d94：端口 / 并发上限改为自动保存（500ms 防抖 → PATCH /api/settings），不再有保存 / 取消按钮；
 * 端口改动需重启服务生效，并发上限立即生效；主题三选项走 theme.ts setTheme（localStorage + 即时切换）。
 * 底部显示服务端版本（GET /api/version，不可达/加载中显示 ?）与前端版本。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { useServerVersion, WEB_VERSION } from '../../api/version';
import { setTheme, useTheme, type Theme } from '../../theme';
import { Modal } from '../ui/Modal';
import { AutostartSection } from '../settings/AutostartSection';
import { McpSection } from '../settings/McpSection';
import { RestartServerPanel } from '../settings/RestartServerPanel';
import { SkillsSyncSection } from '../settings/SkillsSyncSection';
import { WorkspaceStatusSettings } from '../settings/WorkspaceStatusSettings';
import { VoiceSection } from '../settings/VoiceSection';
import {
  ACTION_LABEL,
  DEFAULT_BINDINGS,
  captureBinding,
  formatBinding,
  hasModifier,
  loadBindings,
  saveBindings,
  sameBinding,
  isShortcutAction,
  type Binding,
  type ShortcutAction,
} from '../../lib/shortcuts';
import {
  syncGlobalShortcuts,
  type GlobalShortcutFailure,
} from '../../lib/globalShortcutBridge';
import { readCaptureShortcut, setCaptureShortcut, triggerCapture } from '../../lib/captureBridge';
import { useAppStore } from '../../state/appStore';

interface Settings {
  port: number;
  /** SETTINGS-DB-DEDUP：响应仍带 dbPath（只读展示用），但保存体不再发送 */
  dbPath: string;
  maxConcurrentTurns: number;
}

/** 32844d94：自动保存防抖窗口，与详情描述编辑（DetailPanel DEBOUNCE_MS）同一节奏 */
const AUTO_SAVE_MS = 500;

/** 与服务端 patchSettingsSchema 同口径的本地校验：非法值不发请求，就地提示 */
function validateServiceFields(port: string, maxTurns: string): string | null {
  const portValue = Number(port);
  if (port.trim() === '' || !Number.isInteger(portValue) || portValue < 1 || portValue > 65535) {
    return '端口必须为 1-65535 的整数';
  }
  const turnsValue = Number(maxTurns);
  if (maxTurns.trim() === '' || !Number.isInteger(turnsValue) || turnsValue < 1) {
    return '并发上限必须为 ≥1 的整数';
  }
  return null;
}

const inputCls =
  'w-full rounded border border-hairline bg-surface-card px-2 py-1.5 text-sm text-ink outline-none transition-colors duration-150 focus:border-accent motion-reduce:transition-none';

const THEME_OPTIONS: Array<{ value: Theme; label: string }> = [
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
  { value: 'system', label: '跟随系统' },
];

/** C5：设置页可改键的动作清单（按默认表顺序展示） */
const SHORTCUT_ACTIONS = Object.keys(DEFAULT_BINDINGS) as ShortcutAction[];

const CAPTURE_MODIFIER_ALIAS: Record<string, string> = {
  ctrl: 'control', control: 'control',
  alt: 'alt', option: 'alt',
  shift: 'shift',
  meta: 'super', cmd: 'super', super: 'super',
};

/** tauri global-shortcut 接受 Code 名，这里把 DOM code 收敛为 alt+t / ctrl+shift+k 形式。 */
function captureShortcutKey(code: string): string | null {
  const value = code.toLowerCase();
  if (/^key[a-z]$/.test(value)) return value.slice(3);
  if (/^digit\d$/.test(value)) return value.slice(5);
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(value)) return value;
  const aliases: Record<string, string> = {
    space: 'space', arrowup: 'up', arrowdown: 'down', arrowleft: 'left', arrowright: 'right',
    enter: 'enter', tab: 'tab', slash: '/', backquote: '`', minus: '-', equal: '=',
    bracketleft: '[', bracketright: ']', semicolon: ';', quote: "'", comma: ',', period: '.', backslash: '\\',
  };
  return aliases[value] ?? (value.length === 1 && /[a-z0-9]/.test(value) ? value : null);
}

function captureShortcutFromEvent(event: React.KeyboardEvent): string | null {
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(event.key)) return null;
  const key = captureShortcutKey(event.code || event.key);
  if (key === null) return null;
  const modifiers: string[] = [];
  if (event.ctrlKey) modifiers.push('ctrl');
  if (event.altKey) modifiers.push('alt');
  if (event.shiftKey) modifiers.push('shift');
  if (event.metaKey) modifiers.push('super');
  return modifiers.length > 0 ? [...modifiers, key].join('+') : null;
}

/** 规范到修饰键别名 + 排序，用于与应用内快捷键比对冲突。 */
function canonicalShortcut(shortcut: string): string {
  return shortcut
    .split('+')
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part !== '')
    .map((part) => CAPTURE_MODIFIER_ALIAS[part] ?? part)
    .sort()
    .join('+');
}

function bindingToCaptureShortcut(binding: Binding): string {
  const parts: string[] = [];
  if (binding.ctrl) parts.push('ctrl');
  if (binding.alt) parts.push('alt');
  if (binding.shift) parts.push('shift');
  if (binding.meta) parts.push('super');
  parts.push(binding.key.toLowerCase());
  return canonicalShortcut(parts.join('+'));
}

/** C5 快捷键段：列出动作与当前绑定，点「改键」进入录制（keydown 一次即捕获），Esc 取消；
 *  录到裸键（无 Ctrl/Alt/Meta）拒绝；与其它动作冲突拒绝保存并提示占用者；一键恢复默认。 */
function ShortcutsSection() {
  const [bindings, setBindings] = useState(loadBindings);
  const [recording, setRecording] = useState<ShortcutAction | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  // 3cbba66f：改键后壳侧全局注册的失败清单（这些键在窗口非前置时不会响应）
  const [shellIssues, setShellIssues] = useState<GlobalShortcutFailure[]>([]);

  const startRecording = (action: ShortcutAction): void => {
    setRecording(action);
    setMessage(null);
  };
  const cancelRecording = (): void => {
    setRecording(null);
    setMessage(null);
  };

  /** 把绑定表同步到壳侧全局热键；浏览器里返回 null（这些键只在窗口前置时生效） */
  const syncShell = (next: Record<ShortcutAction, Binding>): void => {
    void syncGlobalShortcuts(next).then((report) => setShellIssues(report?.failed ?? []));
  };
  const applyBinding = (action: ShortcutAction, binding: Binding): void => {
    if (!hasModifier(binding)) {
      setMessage('自定义快捷键必须带 Ctrl / Alt / Cmd 修饰键（裸键保留给默认表，避免与输入框冲突）');
      return;
    }
    // 冲突检测：其它动作已占用同一组合键 → 拒绝并提示占用者
    const occupant = SHORTCUT_ACTIONS.find((other) => other !== action && sameBinding(bindings[other], binding));
    if (occupant !== undefined) {
      setMessage(`该组合键已被「${ACTION_LABEL[occupant]}」占用，请换一个`);
      return;
    }
    const next = { ...bindings, [action]: binding };
    saveBindings(next);
    setBindings(next);
    syncShell(next);
    setRecording(null);
    setMessage(null);
  };
  const onRecordingKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      cancelRecording();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const action = recording;
    if (action === null) return;
    // 纯修饰键按下不算主键：保持录制态等下一个键，否则单按 Alt 会存成 Alt+Alt（卡 911e51f8）。
    const binding = captureBinding(event);
    if (binding === null) return;
    applyBinding(action, binding);
  };
  const restoreDefaults = (): void => {
    saveBindings(DEFAULT_BINDINGS);
    setBindings({ ...DEFAULT_BINDINGS });
    syncShell(DEFAULT_BINDINGS);
    setRecording(null);
    setMessage(null);
  };

  return (
    <section data-testid="settings-section-shortcuts" className="mt-4 border-t border-hairline pt-3">
      <h3 className="mb-2 text-xs font-medium text-ink-2">
        快捷键
        <span className="ml-2 rounded-full bg-accent-soft px-1.5 py-0.5 text-[10px] text-accent">即时生效，无需保存</span>
      </h3>
      <ul data-testid="settings-shortcut-list" className="space-y-1">
        {SHORTCUT_ACTIONS.map((action) => {
          const isRecording = recording === action;
          return (
            <li key={action} className="flex items-center justify-between gap-2 text-sm">
              <span className="text-ink-2">{ACTION_LABEL[action]}</span>
              {isRecording ? (
                <button
                  type="button"
                  data-testid={`shortcut-recording-${action}`}
                  aria-label={`正在录制 ${ACTION_LABEL[action]} 的新快捷键，按 Esc 取消`}
                  onKeyDown={onRecordingKeyDown}
                  autoFocus
                  className="min-w-24 rounded border border-accent bg-accent-soft px-2 py-1 text-center text-xs font-medium text-accent"
                >
                  按下组合键…（Esc 取消）
                </button>
              ) : (
                <button
                  type="button"
                  data-testid={`shortcut-edit-${action}`}
                  aria-label={`修改 ${ACTION_LABEL[action]} 快捷键，当前 ${formatBinding(bindings[action])}`}
                  onClick={() => startRecording(action)}
                  className="rounded border border-hairline bg-surface-card px-2 py-1 text-xs text-ink-2 transition-colors duration-150 hover:bg-surface-raised motion-reduce:transition-none"
                >
                  {formatBinding(bindings[action])}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {message !== null && (
        <p role="alert" data-testid="settings-shortcut-error" className="mt-2 text-xs text-red-600 dark:text-red-400">
          {message}
        </p>
      )}
      <button
        type="button"
        data-testid="settings-shortcut-restore"
        onClick={restoreDefaults}
        className="mt-2 rounded border border-hairline bg-surface-card px-2 py-1 text-xs text-ink-2 transition-colors duration-150 hover:bg-surface-raised motion-reduce:transition-none"
      >
        恢复默认
      </button>
      <p className="mt-1 text-xs text-ink-3">
        快捷键保存在本浏览器，窗口前置时由页面响应；带 Ctrl / Alt / Cmd 的组合键同时注册为桌面全局热键（窗口非前置也能唤起），裸键只在窗口前置时生效。
      </p>
      {shellIssues.length > 0 && (
        <ul
          role="alert"
          data-testid="settings-shortcut-shell-failed"
          className="mt-2 space-y-1 text-xs text-red-600 dark:text-red-400"
        >
          {shellIssues.map((failure) => (
            <li key={`${failure.action}-${failure.accelerator}`}>
              窗口非前置时不会响应「
              {isShortcutAction(failure.action) ? ACTION_LABEL[failure.action] : failure.action}
              」({failure.accelerator})：{failure.reason}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** 57b5f320：截图捕获全局热键（壳侧注册/持久化）+ 可见触发入口。 */
function CaptureShortcutSection() {
  const [shortcut, setShortcut] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void readCaptureShortcut().then((value) => { if (alive) setShortcut(value); });
    return () => { alive = false; };
  }, []);

  const onRecordKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      setRecording(false);
      setMessage(null);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const next = captureShortcutFromEvent(event);
    if (next === null) {
      setMessage('请按下带 Ctrl / Alt / Cmd 修饰键的有效组合键');
      return;
    }
    const bindings = loadBindings();
    const occupant = SHORTCUT_ACTIONS.find(
      (action) => canonicalShortcut(next) === bindingToCaptureShortcut(bindings[action]),
    );
    if (occupant !== undefined) {
      setMessage(`该组合键已被「${ACTION_LABEL[occupant]}」占用，请换一个`);
      return;
    }
    setBusy(true);
    setMessage(null);
    void setCaptureShortcut(next)
      .then(() => { setShortcut(next); setRecording(false); setBusy(false); })
      .catch((error: unknown) => {
        setMessage(error instanceof Error ? error.message : String(error));
        setRecording(false);
        setBusy(false);
      });
  };

  const onTrigger = (): void => {
    setMessage(null);
    setBusy(true);
    void triggerCapture()
      .then(() => setBusy(false))
      .catch((error: unknown) => {
        setMessage(error instanceof Error ? error.message : String(error));
        setBusy(false);
      });
  };

  return (
    <section data-testid="settings-section-capture-shortcut" className="mt-4 border-t border-hairline pt-3">
      <h3 className="mb-2 text-xs font-medium text-ink-2">
        截图捕获
        <span className="ml-2 rounded-full bg-accent-soft px-1.5 py-0.5 text-[10px] text-accent">全局热键 · 重启后保留</span>
      </h3>
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="text-ink-2">触发截图</span>
        {recording ? (
          <button
            type="button"
            data-testid="settings-capture-shortcut-recording"
            aria-label="正在录制截图全局热键，按 Esc 取消"
            onKeyDown={onRecordKeyDown}
            autoFocus
            className="min-w-24 rounded border border-accent bg-accent-soft px-2 py-1 text-center text-xs font-medium text-accent"
          >
            按下组合键…（Esc 取消）
          </button>
        ) : (
          <button
            type="button"
            data-testid="settings-capture-shortcut-edit"
            aria-label={`修改截图全局热键，当前 ${shortcut ?? 'alt+t'}`}
            onClick={() => { setRecording(true); setMessage(null); }}
            className="rounded border border-hairline bg-surface-card px-2 py-1 text-xs text-ink-2 transition-colors duration-150 hover:bg-surface-raised motion-reduce:transition-none"
          >
            <span data-testid="settings-capture-shortcut-current">{shortcut ?? 'alt+t'}</span>
          </button>
        )}
      </div>
      <button
        type="button"
        data-testid="settings-capture-shortcut-trigger"
        disabled={busy}
        onClick={onTrigger}
        className="mt-2 rounded border border-hairline bg-surface-card px-2 py-1 text-xs text-ink-2 transition-colors duration-150 hover:bg-surface-raised motion-reduce:transition-none disabled:opacity-60"
      >
        立即截图
      </button>
      {message !== null && (
        <p role="alert" data-testid="settings-capture-shortcut-error" className="mt-2 text-xs text-red-600 dark:text-red-400">
          {message}
        </p>
      )}
      <p className="mt-1 text-xs text-ink-3">全局热键在桌面壳内注册，改键即时生效、重启后保留；必须带 Ctrl / Alt / Cmd 修饰键。</p>
    </section>
  );
}

export type SettingsCloseGuard = () => Promise<boolean>;

export function SettingsDialog({ open, onClose, variant = 'modal', registerCloseGuard }: { open: boolean; onClose: () => void; /** S2c：drawer 内联渲染时不再自带 Modal 壳（标题由 DrawerPanel 提供） */ variant?: 'modal' | 'inline'; registerCloseGuard?: (guard: SettingsCloseGuard | null) => void }) {
  const currentWorkspaceId = useAppStore((s) => s.workspaceId);
  const queryClient = useQueryClient();
  const [port, setPort] = useState('');
  const [maxTurns, setMaxTurns] = useState('');
  const [error, setError] = useState<string | null>(null);
  // 32844d94：自动保存状态行（自动保存中 / 已自动保存），让用户看到「哪些改动何时生效」
  const [saved, setSaved] = useState<string | null>(null);
  const [theme] = useTheme();
  const serverVersion = useServerVersion().data?.version;

  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: () => api.get<Settings>('/api/settings'),
    enabled: open,
  });

  // 接口值到达后回填表单；本地已有改动时不覆盖（重取快照不得吃掉用户正在输入的值）
  const syncedRef = useRef<Settings | null>(null);
  useEffect(() => {
    const data = settingsQuery.data;
    if (data === undefined) return;
    const prev = syncedRef.current;
    const untouched = prev === null
      || (port === String(prev.port) && maxTurns === String(prev.maxConcurrentTurns));
    syncedRef.current = data;
    if (!untouched) return;
    editedRef.current = false;
    setPort(String(data.port));
    setMaxTurns(String(data.maxConcurrentTurns));
    setError(null);
    // port/maxTurns 只作「是否被用户改过」的判据，不进依赖（否则每次输入都会被回填覆盖）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, settingsQuery.data]);

  const save = useMutation({
    // SETTINGS-DB-DEDUP：只发 port / maxConcurrentTurns，不发 dbPath（路径唯一写入口是迁移端点）
    mutationFn: (body: { port: number; maxConcurrentTurns: number }) => api.patch<Settings>('/api/settings', body),
    onSuccess: (updated) => {
      setError(null);
      setSaved('已自动保存：并发上限立即生效；端口改动需重启服务后生效。');
      // 写回缓存而非 invalidate：落后的重取快照会把刚保存的值覆盖回旧值（同 DetailPanel 口径）
      queryClient.setQueryData(['settings'], updated);
    },
    onError: (e) => {
      setSaved(null);
      setError(e instanceof Error ? e.message : '保存失败');
    },
  });
  const { mutateAsync } = save;

  const pendingRef = useRef<{ port: number; maxConcurrentTurns: number } | null>(null);
  /** 只有用户真正改过才参与校验与自动保存：首帧 data 到达时表单仍是初始 ''，不得据此报错 */
  const editedRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flightRef = useRef<Promise<boolean> | null>(null);

  /** 发出一次 PATCH（防抖到期、关闭前落盘、卸载 flush 共用同一条保存路径） */
  const commit = useCallback((payload: { port: number; maxConcurrentTurns: number }): Promise<boolean> => {
    setSaved('自动保存中…');
    const flight = mutateAsync(payload).then(() => true, () => false);
    flightRef.current = flight;
    void flight.then(() => {
      if (flightRef.current === flight) flightRef.current = null;
    });
    return flight;
  }, [mutateAsync]);

  /** 取出防抖窗口内待发的改动（取出即取消定时器，调用方负责发出） */
  const takePending = useCallback((): { port: number; maxConcurrentTurns: number } | null => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const payload = pendingRef.current;
    pendingRef.current = null;
    return payload;
  }, []);

  // 输入停顿 AUTO_SAVE_MS 后自动落盘；非法值只就地提示，不发请求
  useEffect(() => {
    const data = settingsQuery.data;
    if (!open || data === undefined || !editedRef.current) return;
    if (port === String(data.port) && maxTurns === String(data.maxConcurrentTurns)) {
      // 改回已持久化值：无待发变更，旧校验错误一并清掉（保留「已自动保存」提示）
      pendingRef.current = null;
      setError(null);
      return;
    }
    const problem = validateServiceFields(port, maxTurns);
    if (problem !== null) {
      pendingRef.current = null;
      setSaved(null);
      setError(problem);
      return;
    }
    setError(null);
    pendingRef.current = { port: Number(port), maxConcurrentTurns: Number(maxTurns) };
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      const payload = pendingRef.current;
      pendingRef.current = null;
      if (payload !== null) void commit(payload);
    }, AUTO_SAVE_MS);
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [open, port, maxTurns, settingsQuery.data, commit]);

  // 非正常卸载兜底 flush；正常 modal / 抽屉关闭先走下方门禁，takePending 避免重复 PATCH
  useEffect(() => () => {
    const payload = takePending();
    if (payload !== null) void commit(payload);
  }, [takePending, commit]);

  // 关闭后清空本地草稿：下次打开从持久化值回填，不残留已被确认丢弃的非法输入
  useEffect(() => {
    if (open) return;
    const payload = takePending();
    if (payload !== null) void commit(payload);
    syncedRef.current = null;
    editedRef.current = false;
    setPort('');
    setMaxTurns('');
    setError(null);
    setSaved(null);
  }, [open, takePending, commit]);

  const loaded = settingsQuery.data !== undefined;
  const canClose = useCallback(async (): Promise<boolean> => {
    // modal 与真实 inline 抽屉共用落盘门禁；失败保留宿主与输入，下一次关闭再确认丢弃
    const pending = takePending();
    const flight = pending !== null ? commit(pending) : flightRef.current;
    if (flight !== null) return flight;
    return error === null || typeof window === 'undefined'
      || window.confirm('端口 / 并发上限有无效或保存失败的修改，关闭会丢弃，确定关闭？');
  }, [takePending, commit, error]);

  useEffect(() => {
    registerCloseGuard?.(canClose);
    return () => registerCloseGuard?.(null);
  }, [registerCloseGuard, canClose]);

  const requestClose = (): void => {
    void canClose().then((ok) => { if (ok) onClose(); });
  };

  return (
    <Modal open={open} title="设置" onClose={requestClose} size="lg" scrollable variant={variant}>
      <div className="space-y-3">
        {/* 32844d94：服务与并发改为自动保存，标注只说生效时机，不再有保存按钮 */}
        <section data-testid="settings-section-server" aria-labelledby="settings-section-server-title" className="space-y-3">
          <h3 id="settings-section-server-title" className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-ink-3">
            服务与并发
            <span data-testid="settings-badge-save" className="rounded-full bg-surface-raised px-1.5 py-0.5 text-[10px] font-medium normal-case text-ink-3">自动保存</span>
          </h3>
          <label className="block text-sm">
            <span className="mb-1 flex items-center gap-2 text-ink-2">
              服务端口
              <span data-testid="settings-effect-port" className="rounded-full bg-surface-raised px-1.5 py-0.5 text-[10px] text-ink-3">自动保存，重启服务后生效</span>
            </span>
            <input
              data-testid="settings-port"
              aria-label="服务端口"
              type="number"
              value={port}
              onChange={(e) => { editedRef.current = true; setPort(e.target.value); }}
              disabled={!loaded}
              className={inputCls}
            />
          </label>
          <label className="block text-sm">
            <span className="mb-1 flex items-center gap-2 text-ink-2">
              并发上限
              <span data-testid="settings-effect-max-turns" className="rounded-full bg-accent-soft px-1.5 py-0.5 text-[10px] text-accent">自动保存，立即生效</span>
            </span>
            <input
              data-testid="settings-max-turns"
              aria-label="并发上限"
              type="number"
              value={maxTurns}
              onChange={(e) => { editedRef.current = true; setMaxTurns(e.target.value); }}
              disabled={!loaded}
              className={inputCls}
            />
          </label>
        </section>
        {/* SETTINGS-DB-DEDUP：数据库位置只在「数据存储」分区维护（含迁移），这里不再重复输入框；
            保存不再发 dbPath —— 路径的唯一写入口是迁移端点，避免绕过迁移直接改路径。 */}
        <p data-testid="settings-db-path-hint" className="text-xs text-ink-3">
          中心库路径与迁移见下方「数据存储」分区
        </p>
        <section data-testid="settings-section-theme" aria-labelledby="settings-section-theme-title" className="text-sm">
          <span id="settings-section-theme-title" className="mb-1 flex items-center gap-2 text-ink-2">
            主题
            {/* AUDIT-SETTINGS（F-13）：主题的唯一权威入口就在这里；切换即生效，不需要保存 */}
            <span data-testid="settings-effect-theme" className="rounded-full bg-accent-soft px-1.5 py-0.5 text-[10px] text-accent">即时生效，无需保存</span>
          </span>
          <div className="flex gap-2">
            {THEME_OPTIONS.map((opt) => {
              const selected = theme === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  data-testid={`theme-${opt.value}`}
                  aria-pressed={selected}
                  onClick={() => setTheme(opt.value)}
                  className={
                    selected
                      ? 'rounded border border-accent bg-accent-soft px-3 py-1 text-sm font-medium text-accent'
                      : 'rounded border border-hairline px-3 py-1 text-sm text-ink-2 transition-colors duration-150 hover:bg-surface-raised motion-reduce:transition-none'
                  }
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </section>
        {settingsQuery.isError && (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">
            读取设置失败
          </p>
        )}
        {error !== null && (
          <p role="alert" data-testid="settings-error" className="text-sm text-red-600 dark:text-red-400">
            {error}
          </p>
        )}
        {saved !== null && (
          <p role="status" data-testid="settings-saved" className="text-sm text-accent">{saved}</p>
        )}
        {/* 32844d94：自动保存后文案只说生效时机；DB 路径仍不在保存体内（SETTINGS-DB-DEDUP） */}
        <p data-testid="settings-save-hint" className="text-xs text-ink-3">
          端口与并发上限改动后自动保存；端口需重启服务生效，并发上限立即生效；主题点击即时生效。
        </p>
        <div className="flex justify-end pt-2">
          <span data-testid="settings-version" className="mr-auto self-center text-xs text-ink-3">
            服务端 {serverVersion ?? '?'} · 前端 {WEB_VERSION}
          </span>
        </div>
      </div>
      {/* RETIRE-CHAT：智能体人设/专家包导入（PersonaSection）随 persona 域下线移除 */}
      {/* STATUS-3-UI：自定义状态增删（删除必须选迁移目标）；成功后失效状态字典与任务列表 */}
      <section data-testid="settings-statuses" className="mt-4 border-t border-hairline pt-3">
        <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-3">
          工作区状态
        </h3>
        <WorkspaceStatusSettings workspaceId={currentWorkspaceId} />
      </section>
      {/* VOICE-4：语音输入（总开关 / 语言 / 模型下载与删除 / 占用空间 / 检测麦克风） */}
      <section data-testid="settings-voice-wrap" className="mt-4 border-t border-hairline pt-3">
        <h3 className="mb-2 text-xs font-medium text-ink-2">语音输入</h3>
        <VoiceSection />
      </section>
      {/* C5：全局快捷键改键（录制 / Esc 取消 / 冲突拒绝并提示占用者 / 恢复默认；localStorage agentboard.shortcuts） */}
      <ShortcutsSection />
      {/* 57b5f320：截图捕获全局热键（壳侧改键/持久化）+ 可见触发入口 */}
      <CaptureShortcutSection />
      {/* MCP：本机 stdio 服务接入配置（mcpServers JSON / 工具清单） */}
      <McpSection />
      {/* SKILLS-SYNC：一键把 8 份配套技能复制到常见 agent skills 目录（含冲突三选与移除） */}
      <SkillsSyncSection />
      <RestartServerPanel />
      {/* SETTINGS-AUTOSTART：开机自启（桌面壳 IPC；浏览器环境显示不可用） */}
      <AutostartSection />
    </Modal>
  );
}






