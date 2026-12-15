/**
 * F-07：标签 chips 编辑器（替代「逗号分隔」输入框）。
 * - 已有标签渲染成 chip（与任务卡 chips 同一视觉），每枚可点 × 删除；
 * - 输入框回车/中英文逗号成 chip，自动 trim + 去重（大小写不同视为不同标签）；
 * - 卡 57ff6b09：workspace 已有标签做成显式下拉（datalist 在 WebView2 下选不中，已移除），点选即成 chip；
 *   空输入按 Backspace 删最后一枚。
 * - 卡 20f09476：输入关键词时按子串联想已有标签，↑/↓ 选择、Enter 落 chip，Esc 清空输入。
 */
import { useEffect, useState, type KeyboardEvent } from 'react';

export function LabelChipsEditor({
  labels,
  suggestions,
  onChange,
}: {
  labels: string[];
  suggestions: string[];
  onChange: (labels: string[]) => void;
}) {
  const [input, setInput] = useState('');
  const [highlight, setHighlight] = useState(0);

  const available = suggestions.filter((label) => !labels.includes(label));
  const keyword = input.trim().toLowerCase();
  const matches = keyword === ''
    ? []
    : available.filter((label) => label.toLowerCase().includes(keyword)).slice(0, 8);

  useEffect(() => {
    setHighlight(0);
  }, [input]);

  const add = (raw: string): void => {
    const value = raw.trim();
    if (value === '') return;
    if (labels.includes(value)) {
      setInput('');
      return;
    }
    onChange([...labels, value]);
    setInput('');
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && matches.length > 0) {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : matches.length - 1;
      setHighlight((prev) => (prev + step) % matches.length);
      return;
    }
    if (event.key === 'Escape') {
      if (input !== '') {
        event.preventDefault();
        setInput('');
      }
      return;
    }
    if (event.key === 'Enter' || event.key === ',' || event.key === '，') {
      event.preventDefault();
      add(event.key === 'Enter' && matches.length > 0 ? matches[Math.min(highlight, matches.length - 1)]! : input);
      return;
    }
    if (event.key === 'Backspace' && input === '' && labels.length > 0) {
      event.preventDefault();
      onChange(labels.slice(0, -1));
    }
  };

  return (
    <div className="space-y-1">
      <div data-testid="label-chips" className="flex flex-wrap items-center gap-1">
        {labels.map((label) => (
          <span
            key={label}
            data-testid={`label-chip-${label}`}
            className="inline-flex items-center gap-1 rounded bg-surface-raised px-1.5 py-0.5 text-xs text-ink-2"
          >
            {label}
            <button
              type="button"
              aria-label={`移除标签 ${label}`}
              data-testid={`label-chip-remove-${label}`}
              onClick={() => onChange(labels.filter((item) => item !== label))}
              className="text-ink-3 hover:text-red-600 focus-visible:outline-2 focus-visible:outline-accent"
            >
              ×
            </button>
          </span>
        ))}
        <input
          data-testid="labels-input"
          aria-label="新增标签"
          value={input}
          placeholder={labels.length === 0 ? '输入标签后回车' : '继续添加…'}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={onKeyDown}
          onBlur={() => add(input)}
          className="min-w-24 flex-1 rounded border border-transparent bg-transparent px-1 py-0.5 text-xs text-ink outline-none focus-visible:outline-2 focus-visible:outline-accent"
        />
      </div>
      {matches.length > 0 && (
        <ul
          data-testid="label-suggestions"
          role="listbox"
          aria-label="标签联想"
          className="m-0 list-none rounded border border-hairline bg-surface-raised p-0"
        >
          {matches.map((label, index) => (
            <li key={label} role="option" aria-selected={index === highlight}>
              <button
                type="button"
                data-testid={`label-suggestion-${label}`}
                onMouseDown={(event) => {
                  event.preventDefault();
                  add(label);
                }}
                className={`w-full px-1.5 py-0.5 text-left text-xs ${index === highlight ? 'bg-accent/10 text-ink' : 'text-ink-2'}`}
              >
                {label}
              </button>
            </li>
          ))}
        </ul>
      )}
      {keyword === '' && available.length > 0 && (
        <select
          data-testid="labels-select"
          aria-label="选择已有标签"
          value=""
          onChange={(event) => {
            if (event.target.value !== '') add(event.target.value);
          }}
          className="w-full rounded border border-hairline bg-surface-raised px-1 py-0.5 text-xs text-ink-2"
        >
          <option value="">选择已有标签…</option>
          {available.map((label) => (
            <option key={label} value={label}>{label}</option>
          ))}
        </select>
      )}
    </div>
  );
}
