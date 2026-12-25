/**
 * 番茄钟设置弹层（卡4）。
 * 作为卡片外兄弟节点挂在 PomodoroPanel 的 relative 根下；只写 settings，不影响进行中会话。
 * 卡 67a7af12：追加休息提示音设置（开关 / 音色 / 音量 / 试听）。
 * 试听按钮本身是用户手势，顺带完成 AudioContext 解锁。
 */
import { useEffect, useRef } from 'react';
import { POMODORO_SOUNDS, type PomodoroSettings } from '../../lib/pomodoro';
import { playPomodoroSoundOnce } from './pomodoroSound';
import { useToast } from '../../lib/toast';

export interface PomodoroSettingsPopoverProps {
  open: boolean;
  settings: PomodoroSettings;
  onClose: () => void;
  onUpdate: (patch: Partial<PomodoroSettings>) => void;
  onReset: () => void;
}

interface FieldConfig {
  /** 只挂数字型时长/轮次字段；声音类字段单独渲染（PomodoroSettings 的 key 已含布尔与字符串） */
  key: 'focusMinutes' | 'shortBreakMinutes' | 'longBreakMinutes' | 'roundsPerLongBreak';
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

export function PomodoroSettingsPopover({ open, settings, onClose, onUpdate, onReset }: PomodoroSettingsPopoverProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const { success } = useToast();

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
      if (
        typeof target === 'object' &&
        target instanceof Element &&
        target.closest('[data-testid="pomodoro-settings-open"]')
      )
        return;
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
      <div className="mt-3 border-t border-hairline pt-2">
        <label className="flex items-center justify-between gap-2 text-xs text-ink-2">
          <span>休息提示音</span>
          <input
            type="checkbox"
            data-testid="pomodoro-setting-sound-enabled"
            checked={settings.soundEnabled}
            onChange={(event) => onUpdate({ soundEnabled: event.target.checked })}
            className="size-4 accent-[var(--color-accent)]"
          />
        </label>
        <div className={settings.soundEnabled ? undefined : 'pointer-events-none opacity-50'}>
          <label className="mt-2 flex items-center justify-between gap-2 text-xs text-ink-2">
            <span>音色</span>
            <select
              data-testid="pomodoro-setting-sound-id"
              value={settings.soundId}
              onChange={(event) => onUpdate({ soundId: event.target.value })}
              className="w-28 rounded border border-hairline bg-surface px-1.5 py-0.5 text-xs text-ink focus-visible:outline-2 focus-visible:outline-accent"
            >
              {POMODORO_SOUNDS.map((sound) => (
                <option key={sound.id} value={sound.id}>
                  {sound.label}
                </option>
              ))}
            </select>
          </label>
          <label className="mt-2 flex items-center justify-between gap-2 text-xs text-ink-2">
            <span>音量 {settings.soundVolume}%</span>
            <input
              type="range"
              data-testid="pomodoro-setting-sound-volume"
              min={0}
              max={100}
              step={5}
              value={settings.soundVolume}
              onChange={(event) => onUpdate({ soundVolume: Number(event.target.value) })}
              className="w-28 accent-[var(--color-accent)]"
            />
          </label>
          <button
            type="button"
            data-testid="pomodoro-setting-sound-preview"
            onClick={() => {
              const result = playPomodoroSoundOnce(settings);
              if (result === 'played') success('已播放试听提示音');
              else if (result === 'blocked') success('浏览器未授权音频：请先点击页面任意处，或用系统音量检查');
              else if (result === 'unsupported') success('当前环境不支持提示音（浏览器没有 WebAudio）');
              else if (result === 'disabled') success('提示音已静音（开关关闭或音量为 0）');
              else success('提示音播放失败');
            }}
            className="mt-2 w-full rounded border border-hairline px-2 py-1 text-xs text-ink-2 hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-accent"
          >
            试听
          </button>
        </div>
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
