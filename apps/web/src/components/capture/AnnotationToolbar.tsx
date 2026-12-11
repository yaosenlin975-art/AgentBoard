/**
 * 标注工具与配色控件（卡 d14ac627）：两个标注编辑器（CaptureAnnotator / CaptureEditor）共用。
 *
 * 工具按钮只有图标没有可见文字，因此 aria-label / title 是读屏与测试的唯一入口，
 * 改名会同时破坏无障碍与用例；图标 aria-hidden，不进可访问名。
 */
import type { ReactNode } from 'react';
import { BUTTON_PRIMARY, BUTTON_SECONDARY } from '../ui/buttonStyles';
import type { Tool } from './annotations';

export const ANNOTATION_COLORS = ['#ef4444', '#f59e0b', '#22c55e', '#3b82f6', '#111827'] as const;
export const ANNOTATION_WIDTHS = [2, 4, 6] as const;

export const TOOL_LABEL: Record<Tool, string> = {
  ellipse: '圈选',
  rect: '框选',
  text: '文字',
  arrow: '箭头',
  pen: '画笔',
};

const TOOL_ORDER: Tool[] = ['pen', 'ellipse', 'rect', 'text', 'arrow'];

const TOOL_ICON: Record<Tool, ReactNode> = {
  pen: <path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 013 3L8 19l-4 1zM14.5 6.5l3 3" />,
  ellipse: <circle cx="12" cy="12" r="8" />,
  rect: <rect x="4" y="6" width="16" height="12" rx="1.5" />,
  text: <path d="M5 6h14M12 6v13M9 19h6" />,
  arrow: <path d="M5 19L19 5M19 5h-6M19 5v6" />,
};

const SELECT_ICON = <path d="M6 3l13 8-5.5 1.3L16 19l-2.4 1-2.4-6.6L6 17z" />;

interface IconButtonProps {
  testId: string;
  label: string;
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}

function IconButton({ testId, label, active, onClick, children }: IconButtonProps) {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-label={label}
      title={label}
      aria-pressed={active}
      onClick={onClick}
      className={`${active ? BUTTON_PRIMARY : BUTTON_SECONDARY} flex size-7 items-center justify-center p-0`}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className="size-4"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {children}
      </svg>
    </button>
  );
}

/** 选择态（tool=null）+ 四种绘制工具；点工具只切换工具，取消选中走「选择」按钮。 */
export function ToolButtons({ tool, onSelect }: { tool: Tool | null; onSelect: (tool: Tool | null) => void }) {
  return (
    <>
      <IconButton testId="capture-tool-select" label="选择标注" active={tool === null} onClick={() => onSelect(null)}>
        {SELECT_ICON}
      </IconButton>
      {TOOL_ORDER.map((value) => (
        <IconButton
          key={value}
          testId={`capture-tool-${value}`}
          label={TOOL_LABEL[value]}
          active={tool === value}
          onClick={() => onSelect(value)}
        >
          {TOOL_ICON[value]}
        </IconButton>
      ))}
    </>
  );
}

export function ColorSwatches({
  value,
  onChange,
  testIdPrefix = 'capture-color',
}: {
  value: string;
  onChange: (color: string) => void;
  testIdPrefix?: string;
}) {
  return (
    <div role="group" aria-label="标注颜色" className="flex items-center gap-1">
      {ANNOTATION_COLORS.map((color) => (
        <button
          key={color}
          type="button"
          data-testid={`${testIdPrefix}-${color}`}
          aria-label={`颜色 ${color}`}
          title={`颜色 ${color}`}
          aria-pressed={value === color}
          onClick={() => onChange(color)}
          className={`size-5 rounded-full border transition-shadow duration-150 motion-reduce:transition-none ${
            value === color ? 'border-ink ring-2 ring-accent' : 'border-hairline'
          }`}
          style={{ backgroundColor: color }}
        />
      ))}
    </div>
  );
}

export function WidthSwatches({
  value,
  onChange,
  testIdPrefix = 'capture-width',
}: {
  value: number;
  onChange: (width: number) => void;
  testIdPrefix?: string;
}) {
  return (
    <div role="group" aria-label="线宽" className="flex items-center gap-1">
      {ANNOTATION_WIDTHS.map((width) => (
        <button
          key={width}
          type="button"
          data-testid={`${testIdPrefix}-${width}`}
          aria-label={`线宽 ${width}`}
          title={`线宽 ${width}`}
          aria-pressed={value === width}
          onClick={() => onChange(width)}
          className={`flex size-6 items-center justify-center rounded border ${
            value === width ? 'border-accent bg-accent-soft' : 'border-hairline'
          }`}
        >
          <span aria-hidden="true" className="w-3.5 rounded-full bg-current" style={{ height: width }} />
        </button>
      ))}
    </div>
  );
}
