/**
 * 今日目标共享列表（主页 / 浮窗 / 回看页复用）。
 * 纯展示：只接收条目、查看日期和回调；日期过滤、排序、超时判定统一由 lib/dailyGoal.ts 提供。
 */
import { useEffect, useState } from 'react';
import { entriesForDate, isOverdue, type DailyGoalEntry } from '../../lib/dailyGoal';
import { focusCountFor } from '../../lib/pomodoro';

export interface DailyGoalListProps {
  entries: readonly DailyGoalEntry[];
  viewDate: string;
  onAdd: (text: string) => void;
  onToggle: (id: string) => void;
  onEditText: (id: string, text: string) => void;
  onRemove: (id: string) => void;
  emptyText?: string;
  /** 番茄计数：goalId -> 日期 -> 完成数；不传则不渲染番茄列。 */
  pomodoroCounts?: Record<string, Record<string, number>>;
  /** 番茄计数日期，默认 viewDate。 */
  today?: string;
  activePomodoroGoalId?: string | null;
  hasActivePomodoro?: boolean;
  onStartPomodoro?: (entry: DailyGoalEntry) => void;
}

function DailyGoalRow({
  entry,
  viewDate,
  onToggle,
  onEditText,
  onRemove,
  pomodoroCounts,
  today,
  activePomodoroGoalId,
  hasActivePomodoro,
  onStartPomodoro,
}: Pick<
  DailyGoalListProps,
  | 'viewDate'
  | 'onToggle'
  | 'onEditText'
  | 'onRemove'
  | 'pomodoroCounts'
  | 'today'
  | 'activePomodoroGoalId'
  | 'hasActivePomodoro'
  | 'onStartPomodoro'
> & { entry: DailyGoalEntry }) {
  const [draft, setDraft] = useState(entry.text);

  useEffect(() => {
    setDraft(entry.text);
  }, [entry.text]);

  const commit = (): void => {
    const trimmed = draft.trim();
    if (trimmed === '') {
      setDraft(entry.text);
      return;
    }
    if (trimmed !== entry.text) onEditText(entry.id, trimmed);
    else setDraft(trimmed);
  };

  const overdue = isOverdue(entry, viewDate);
  return (
    <li
      data-testid={`daily-goal-item-${entry.id}`}
      data-done={entry.done === true ? 'true' : 'false'}
      data-overdue={overdue ? 'true' : 'false'}
      className="flex items-center gap-2 rounded border border-hairline px-2 py-1.5 text-xs"
    >
      <input
        type="checkbox"
        data-testid={`daily-goal-toggle-${entry.id}`}
        aria-label={`完成目标：${entry.text}`}
        checked={entry.done === true}
        onChange={() => onToggle(entry.id)}
        className="size-3.5 shrink-0 accent-accent"
      />
      <input
        type="text"
        data-testid={`daily-goal-text-${entry.id}`}
        aria-label={`编辑目标：${entry.text}`}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          // 卡 c139b5de：中文输入法组词确认的回车不算提交（与 TitleInlineEditor 等既有口径一致）
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Enter') event.currentTarget.blur();
          if (event.key === 'Escape') {
            setDraft(entry.text);
            event.currentTarget.blur();
          }
        }}
        className="min-w-0 flex-1 border-0 bg-transparent text-ink focus-visible:outline-2 focus-visible:outline-accent"
      />
      {overdue && (
        <span data-testid={`daily-goal-overdue-${entry.id}`} className="shrink-0 text-red-600 dark:text-red-400">超时</span>
      )}
      {pomodoroCounts != null && today != null && (
        <span data-testid={`daily-goal-pomodoro-${entry.id}`} className="shrink-0 text-xs text-ink-2">
          🍅 {focusCountFor(pomodoroCounts, entry.id, today)}
        </span>
      )}
      {onStartPomodoro != null && (
        <button
          type="button"
          data-testid={`daily-goal-focus-${entry.id}`}
          disabled={entry.done === true || hasActivePomodoro === true}
          onClick={() => onStartPomodoro(entry)}
          className="shrink-0 rounded px-1 text-ink-3 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-50"
        >
          {hasActivePomodoro === true && entry.id === activePomodoroGoalId ? '进行中' : '专注'}
        </button>
      )}
      <button
        type="button"
        data-testid={`daily-goal-remove-${entry.id}`}
        aria-label={`删除目标：${entry.text}`}
        onClick={() => onRemove(entry.id)}
        className="shrink-0 rounded px-1 text-ink-3 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
      >
        删除
      </button>
    </li>
  );
}

export function DailyGoalList({
  entries,
  viewDate,
  onAdd,
  onToggle,
  onEditText,
  onRemove,
  emptyText = '今天还没有目标',
  pomodoroCounts,
  today,
  activePomodoroGoalId,
  hasActivePomodoro,
  onStartPomodoro,
}: DailyGoalListProps) {
  const [draft, setDraft] = useState('');
  const visible = entriesForDate(entries, viewDate);

  const add = (): void => {
    const text = draft.trim();
    if (text === '') return;
    onAdd(text);
    setDraft('');
  };

  return (
    <div className="grid gap-2">
      {visible.length === 0 ? (
        <p data-testid="daily-goal-empty" className="m-0 text-xs text-ink-3">{emptyText}</p>
      ) : (
        <ul data-testid="daily-goal-list" className="m-0 grid list-none gap-1.5 p-0">
          {visible.map((entry) => (
            <DailyGoalRow
              key={entry.id}
              entry={entry}
              viewDate={viewDate}
              onToggle={onToggle}
              onEditText={onEditText}
              onRemove={onRemove}
              pomodoroCounts={pomodoroCounts}
              today={today}
              activePomodoroGoalId={activePomodoroGoalId}
              hasActivePomodoro={hasActivePomodoro}
              onStartPomodoro={onStartPomodoro}
            />
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        <input
          type="text"
          data-testid="daily-goal-add-input"
          aria-label="新增今日目标"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            // 卡 c139b5de：组词确认的回车不新增（否则会落下半截目标）
            if (event.nativeEvent.isComposing) return;
            event.preventDefault();
            add();
          }}
          placeholder="输入今日目标，回车添加"
          className="min-w-0 flex-1 rounded border border-hairline bg-surface px-2 py-1 text-xs text-ink focus-visible:outline-2 focus-visible:outline-accent"
        />
        <button
          type="button"
          data-testid="daily-goal-add-button"
          aria-label="添加今日目标"
          onClick={add}
          className="shrink-0 rounded border border-hairline px-2 py-1 text-xs text-ink-2 hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-accent"
        >
          添加
        </button>
      </div>
    </div>
  );
}
