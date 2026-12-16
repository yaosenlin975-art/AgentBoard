/**
 * 番茄钟设置弹层（卡4）。
 * 作为卡片外兄弟节点挂在 PomodoroPanel 的 relative 根下；只写 settings，不影响进行中会话。
 */
import { useEffect, useRef } from 'react';
import type { PomodoroSettings } from '../../lib/pomodoro';

export interface PomodoroSettingsPopoverProps {
  open: boolean;
  settings: PomodoroSettings;
  onClose: () => void;
  onUpdate: (patch: Partial<PomodoroSettings>) => void;
  onReset: () => void;
}

interface FieldConfig {
  key: keyof PomodoroSettings;
  testId: string;
  label: string;
  min: number;
  max: number;
}

const FIELDS: FieldConfig[] = [
  { key: 'focusMinutes', testId: 'pomodoro-setting-focus', label: '专注分钟', min: 1, max: 180 },
  { key: 'shortBreakMinutes', testId: 'pomodoro-setting-short', label: '短休分钟', min: 1, max: 60 },
  { key: 'longBreakMinutes', testId: 'pomodoro-setting-long', label: '长休分钟', min: 1, max: 120 },
  { key: 'roundsPerLongBreak', testId: 'pomodoro-setting-rounds', label: '每几轮长休', min: 1, max: 12 },
];

export function PomodoroSettingsPopover({
  open,
  settings,
  onClose,
  onUpdate,
  onReset,
}: PomodoroSettingsPopoverProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (rootRef.current?.contains(target)) return;
      if (typeof target === 'object' && target instanceof Element && target.closest('[data-testid="pomodoro-settings-open"]')) return;
      onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      ref={rootRef}
      data-testid="pomodoro-settings-popover"
      role="dialog"
      aria-label="番茄钟设置"
      className="absolute right-2 top-11 z-20 w-60 rounded-lg border border-hairline bg-surface-card p-3 shadow-lg"
    >
      <div className="mb-2 flex items-center justify-between">
        <span className="text-xs font-semibold text-ink-2">番茄钟设置</span>
        <button
          type="button"
          data-testid="pomodoro-settings-close"
          aria-label="关闭设置"
          onClick={onClose}
          className="rounded px-1 text-ink-3 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
        >
          ✕
        </button>
      </div>
      <div className="flex flex-col gap-2">
        {FIELDS.map((field) => (
          <label key={field.key} className="flex items-center justify-between gap-2 text-xs text-ink-2">
            <span>{field.label}</span>
            <input
              type="number"
              data-testid={field.testId}
              min={field.min}
              max={field.max}
              value={settings[field.key]}
              onChange={(event) => {
                const raw = event.target.value;
                if (raw === '') return;
                const value = Number(raw);
                if (!Number.isFinite(value)) return;
                const clamped = Math.min(field.max, Math.max(field.min, Math.round(value)));
                if (clamped === settings[field.key]) return;
                onUpdate({ [field.key]: clamped });
              }}
              className="w-20 rounded border border-hairline bg-surface px-1.5 py-0.5 text-xs text-ink focus-visible:outline-2 focus-visible:outline-accent"
            />
          </label>
        ))}
      </div>
      <button
        type="button"
        data-testid="pomodoro-settings-reset"
        onClick={onReset}
        className="mt-3 w-full rounded border border-hairline px-2 py-1 text-xs text-ink-2 hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-accent"
      >
        恢复默认
      </button>
    </div>
  );
}
