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
  /** 首页使用紧凑图标按钮；浮窗和回看页保留原有文字操作。 */
  homeActionIcons?: boolean;
}

function DailyGoalRow({
  entry,
  viewDate,
  onToggle,
  onEditText,
  onRemove,
  pomodoroCounts,
  today,
  hasActivePomodoro,
  onStartPomodoro,
  homeActionIcons,
}: Pick<
  DailyGoalListProps,
  | 'viewDate'
  | 'onToggle'
  | 'onEditText'
  | 'onRemove'
  | 'pomodoroCounts'
  | 'today'
  | 'hasActivePomodoro'
   | 'onStartPomodoro'
  | 'homeActionIcons'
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
  let focusLabel = `开始专注目标：${entry.text}`;
  let focusTooltip = `开始专注：${entry.text}`;
  if (entry.done === true) {
    focusLabel = '已完成目标不可开始专注';
    focusTooltip = focusLabel;
  }
  if (hasActivePomodoro === true) {
    focusLabel = '已有专注会话';
    focusTooltip = focusLabel;
  }
  return (
    <li
      data-testid={`daily-goal-item-${entry.id}`}
      data-done={entry.done === true ? 'true' : 'false'}
      data-overdue={overdue ? 'true' : 'false'}
      className="dg-item flex items-center gap-2 rounded border border-hairline px-2 py-1.5 text-xs"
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
          {homeActionIcons ? focusCountFor(pomodoroCounts, entry.id, today) : `🍅 ${focusCountFor(pomodoroCounts, entry.id, today)}`}
        </span>
      )}
      {onStartPomodoro != null && (
        <button
          type="button"
          data-testid={`daily-goal-focus-${entry.id}`}
          aria-label={focusLabel}
          title={focusTooltip}
          disabled={entry.done === true || hasActivePomodoro === true}
          onClick={() => onStartPomodoro(entry)}
          className={`dg-focus flex shrink-0 items-center justify-center rounded text-ink-3 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-50 ${homeActionIcons ? 'size-7' : 'px-1'}`}
        >
          {homeActionIcons ? (
            <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 21c4.2 0 7-2.9 7-6.6 0-2.9-2-5.2-4.7-7.2C14 11 12.5 12 12.5 12c.3-2.9-1-5.7-3.8-8C8.5 8.4 5 10.6 5 14.4 5 18.2 7.8 21 12 21Z" />
              <path d="M12 21c-1.8-1.3-2.2-3.7-.2-5.8 1.8 1.5 2.3 3.5 1.6 5.4" />
              <path d="M10.4 3.8 12 2.5l1.6 1.3" />
            </svg>
          ) : '专注'}
        </button>
      )}
      <button
        type="button"
        data-testid={`daily-goal-remove-${entry.id}`}
        aria-label={`删除目标：${entry.text}`}
        title={`删除目标：${entry.text}`}
        onClick={() => onRemove(entry.id)}
        className={`flex shrink-0 items-center justify-center rounded text-ink-3 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent ${homeActionIcons ? 'size-7' : 'px-1'}`}
      >
        {homeActionIcons ? (
          <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 7h16" />
            <path d="M10 11v6M14 11v6" />
            <path d="m6 7 1 14h10l1-14M9 7V4h6v3" />
          </svg>
        ) : '删除'}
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
  homeActionIcons,
}: DailyGoalListProps) {
  const [draft, setDraft] = useState('');
  const visibleAll = entriesForDate(entries, viewDate);
  // 卡 7cb50879 §4：活动会话（任何相位，含 awaiting）排除当前目标行；idle 保留全部。
  const visible =
    hasActivePomodoro === true && activePomodoroGoalId != null
      ? visibleAll.filter((entry) => entry.id !== activePomodoroGoalId)
      : visibleAll;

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
        <ul data-testid="daily-goal-list" className={`dg-list m-0 grid list-none gap-1.5 p-0 ${hasActivePomodoro === true ? 'is-focus' : ''}`}>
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
              hasActivePomodoro={hasActivePomodoro}
              onStartPomodoro={onStartPomodoro}
              homeActionIcons={homeActionIcons}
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
