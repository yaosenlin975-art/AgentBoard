/**
 * 快捷键表弹窗（P3-16 / B37）：`?` 打开（shortcuts.ts 派发 'help' 动作）。
 *
 * 口径：
 * - 可改键部分现读 loadBindings()（与设置页同一 localStorage 口径），打开时快照一次；
 * - G 序列与 Ctrl/Cmd+K 面板为固定说明段；Esc / 关闭按钮走 Modal 既有口径。
 */
import { useEffect, useState } from 'react';
import { Modal } from '../ui/Modal';
import { Kbd } from '../ui/Kbd';
import { ACTION_LABEL, DEFAULT_BINDINGS, formatBinding, G_SEQUENCE_TARGETS, loadBindings, SHORTCUT_EVENT, type ShortcutAction, type ShortcutEventDetail } from '../../lib/shortcuts';

/** G 序列第二键展示名（与 G_SEQUENCE_TARGETS 同序） */
const G_SEQUENCE_LABEL: Record<string, string> = {
  h: '首页',
  b: '看板',
  d: '待决策',
  k: '知识库',
  l: '日志',
  g: '教程',
};

/** 快捷键表固定展示的默认表动作顺序（DEFAULT_BINDINGS 键序） */
const HELP_ACTIONS = Object.keys(DEFAULT_BINDINGS) as ShortcutAction[];

export function ShortcutsHelpDialog() {
  const [open, setOpen] = useState(false);
  const [bindings, setBindings] = useState(() => loadBindings());
  useEffect(() => {
    const onShortcut = (event: Event): void => {
      const action = (event as CustomEvent<ShortcutEventDetail>).detail?.action;
      if (action !== 'help') return;
      // 打开时快照当前绑定表（设置页改键即时生效，表内展示以打开时刻为准）
      setBindings(loadBindings());
      setOpen(true);
    };
    window.addEventListener(SHORTCUT_EVENT, onShortcut as EventListener);
    return () => window.removeEventListener(SHORTCUT_EVENT, onShortcut as EventListener);
  }, []);
  return (
    <Modal open={open} title="快捷键表" onClose={() => setOpen(false)} size="md" scrollable>
      <div data-testid="shortcuts-help" className="space-y-4 text-sm">
        <section>
          <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-ink-3">全局命令（可在设置中改键）</h3>
          <ul data-testid="shortcuts-help-bindings" className="space-y-1">
            {HELP_ACTIONS.map((action) => (
              <li
                key={action}
                data-testid={`shortcuts-help-row-${action}`}
                className="flex items-center justify-between gap-2"
              >
                <span className="text-ink-2">{ACTION_LABEL[action]}</span>
                <Kbd>{formatBinding(bindings[action])}</Kbd>
              </li>
            ))}
          </ul>
        </section>
        <section>
          <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-ink-3">G 序列跳转（先按 G，再按目标键）</h3>
          <ul data-testid="shortcuts-help-gseq" className="flex flex-wrap gap-1.5">
            {Object.keys(G_SEQUENCE_TARGETS).map((key) => (
              <li key={key} className="flex items-center gap-1">
                <Kbd>G</Kbd>
                <span className="text-ink-3">→</span>
                <Kbd>{key.toUpperCase()}</Kbd>
                <span className="text-xs text-ink-2">{G_SEQUENCE_LABEL[key]}</span>
              </li>
            ))}
          </ul>
        </section>
        <p className="text-xs text-ink-3">
          输入框聚焦时快捷键不生效；<Kbd>Esc</Kbd> 关闭弹窗与命令面板。
        </p>
      </div>
    </Modal>
  );
}
