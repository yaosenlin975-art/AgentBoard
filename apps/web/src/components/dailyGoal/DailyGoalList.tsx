/**
 * 今日目标共享列表（主页 / 浮窗 / 日历选中日清单复用）。
 * 纯展示：只接收条目、查看日期和回调；日期过滤、排序、超时判定统一由 lib/dailyGoal.ts 提供。
 * 传入 onReorder 时每行渲染握柄：指针拖动与键盘 ↑/↓ 共用同一套可见顺序改序规则（§16.3）。
 */
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { entriesForDate, isOverdue, type DailyGoalEntry } from '../../lib/dailyGoal';
import { focusCountFor } from '../../lib/pomodoro';
import './DailyGoalList.css';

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
  /** 今天（本机当日）：用于选中日日期过滤（§16.2），也作番茄计数日期。 */
  today?: string;
  activePomodoroGoalId?: string | null;
  hasActivePomodoro?: boolean;
  onStartPomodoro?: (entry: DailyGoalEntry) => void;
  /** 首页使用紧凑图标按钮；浮窗和回看页保留原有文字操作。 */
  homeActionIcons?: boolean;
  /** 首页紧凑行（约 1/3 行高、添加栏置顶、🍅 专注图标）；浮窗和回看不传。 */
  homeCompact?: boolean;
  /** 可见列表改序回调：只传当前列表可见条目 ID；不传则行为与旧版一致（不渲染握柄）。 */
  onReorder?: (orderedVisibleIds: string[]) => void;
}

interface DailyGoalRowDrag {
  onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => void;
  dragging: boolean;
  drop: 'before' | 'after' | null;
}
interface DailyGoalDropTarget {
  id: string;
  position: 'before' | 'after';
}

interface DailyGoalDragState {
  id: string;
  drop: DailyGoalDropTarget | null;
}

/** 把 dragId 移到 targetId 前/后；无效或原地返回等长副本。 */
function moveId(ids: readonly string[], dragId: string, targetId: string, after: boolean): string[] {
  if (dragId === targetId || !ids.includes(dragId) || !ids.includes(targetId)) return [...ids];
  const next = ids.filter((id) => id !== dragId);
  const targetIndex = next.indexOf(targetId);
  next.splice(after ? targetIndex + 1 : targetIndex, 0, dragId);
  return next;
}

/** 键盘 ↑/↓：与相邻可见项交换；越界返回等长副本。 */
function swapId(ids: readonly string[], id: string, delta: number): string[] {
  const index = ids.indexOf(id);
  const swapIndex = index + delta;
  if (index < 0 || swapIndex < 0 || swapIndex >= ids.length) return [...ids];
  const next = [...ids];
  const moved = next[index];
  const other = next[swapIndex];
  if (moved === undefined || other === undefined) return [...ids];
  next[index] = other;
  next[swapIndex] = moved;
  return next;
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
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
  homeCompact,
  drag,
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
  | 'homeCompact'
> & { entry: DailyGoalEntry; drag?: DailyGoalRowDrag }) {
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
      data-dg-row={entry.id}
      data-done={entry.done === true ? 'true' : 'false'}
      data-overdue={overdue ? 'true' : 'false'}
      data-dragging={drag?.dragging === true ? 'true' : undefined}
      data-drop={drag?.drop ?? undefined}
      className="dg-item flex items-center gap-2 rounded border border-hairline px-2 py-1.5 text-xs"
    >
      {drag !== undefined && (
        <button
          type="button"
          data-testid={`daily-goal-grip-${entry.id}`}
          aria-label={`调整顺序：${entry.text}（拖动或按上、下方向键移动）`}
          title="拖动调整顺序，或按 ↑/↓ 移动"
          onPointerDown={drag.onPointerDown}
          onKeyDown={drag.onKeyDown}
          className="dg-grip flex shrink-0 cursor-grab touch-none items-center justify-center rounded text-ink-3 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4" fill="currentColor">
            <circle cx="9" cy="6" r="1.5" />
            <circle cx="15" cy="6" r="1.5" />
            <circle cx="9" cy="12" r="1.5" />
            <circle cx="15" cy="12" r="1.5" />
            <circle cx="9" cy="18" r="1.5" />
            <circle cx="15" cy="18" r="1.5" />
          </svg>
        </button>
      )}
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
        className="dg-text min-w-0 flex-1 border-0 bg-transparent text-ink focus-visible:outline-2 focus-visible:outline-accent"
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
          {homeCompact === true ? (
            <span aria-hidden="true" className="dg-tomato">🍅</span>
          ) : homeActionIcons ? (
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
  homeCompact,
  onReorder,
}: DailyGoalListProps) {
  const [draft, setDraft] = useState('');
  const listRef = useRef<HTMLUListElement | null>(null);
  const [dragState, setDragState] = useState<DailyGoalDragState | null>(null);
  const endDragRef = useRef<(() => void) | null>(null);
  useEffect(() => () => endDragRef.current?.(), []);
  const visibleAll = entriesForDate(entries, viewDate, today);
  // 卡 7cb50879 §4：活动会话（任何相位，含 awaiting）排除当前目标行；idle 保留全部。
  const visible =
    hasActivePomodoro === true && activePomodoroGoalId != null
      ? visibleAll.filter((entry) => entry.id !== activePomodoroGoalId)
      : visibleAll;
  const visibleIds = visible.map((entry) => entry.id);
  const visibleIdsRef = useRef(visibleIds);
  visibleIdsRef.current = visibleIds;
  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;

  const locateDrop = (clientY: number): DailyGoalDropTarget | null => {
    const list = listRef.current;
    if (list === null) return null;
    let lastId: string | null = null;
    for (const row of Array.from(list.querySelectorAll<HTMLElement>('[data-dg-row]'))) {
      const id = row.dataset.dgRow;
      if (id === undefined) continue;
      const rect = row.getBoundingClientRect();
      if (rect.height <= 0) continue;
      if (clientY < rect.top) return { id, position: 'before' };
      if (clientY <= rect.bottom) return { id, position: clientY < rect.top + rect.height / 2 ? 'before' : 'after' };
      lastId = id;
    }
    return lastId === null ? null : { id: lastId, position: 'after' };
  };

  const startDrag = (event: ReactPointerEvent<HTMLButtonElement>, entryId: string): void => {
    if (onReorderRef.current === undefined) return;
    // 只接受主键（RW-3）：右键/中键与多指副指针不得启动拖动。
    if (event.button !== 0 || event.isPrimary === false) return;
    event.preventDefault();
    endDragRef.current?.();
    const pointerId = event.pointerId;
    let drop: DailyGoalDropTarget | null = null;
    setDragState({ id: entryId, drop: null });

    function detach(): void {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
      if (endDragRef.current === detach) endDragRef.current = null;
    }
    function finish(commitOrder: boolean): void {
      detach();
      setDragState(null);
      const reorder = onReorderRef.current;
      if (!commitOrder || drop === null || drop.id === entryId || reorder === undefined) return;
      const current = visibleIdsRef.current;
      const next = moveId(current, entryId, drop.id, drop.position === 'after');
      if (!sameIds(next, current)) reorder(next);
    }
    function onMove(moveEvent: PointerEvent): void {
      if (moveEvent.pointerId !== pointerId) return;
      const target = locateDrop(moveEvent.clientY);
      drop = target !== null && target.id === entryId ? null : target;
      setDragState({ id: entryId, drop });
    }
    function onUp(upEvent: PointerEvent): void {
      if (upEvent.pointerId !== pointerId) return;
      finish(true);
    }
    function onCancel(cancelEvent: PointerEvent): void {
      if (cancelEvent.pointerId !== pointerId) return;
      finish(false);
    }
    function onKey(keyEvent: KeyboardEvent): void {
      if (keyEvent.key !== 'Escape') return;
      finish(false);
    }
    endDragRef.current = detach;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
  };

  const handleGripKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, entryId: string): void => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    const reorder = onReorderRef.current;
    if (reorder === undefined) return;
    event.preventDefault();
    const current = visibleIdsRef.current;
    const next = swapId(current, entryId, event.key === 'ArrowUp' ? -1 : 1);
    if (!sameIds(next, current)) reorder(next);
  };

  const add = (): void => {
    const text = draft.trim();
    if (text === '') return;
    onAdd(text);
    setDraft('');
  };

  const addForm = (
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
  );

  return (
    <div className="grid gap-2">
      {homeCompact === true ? addForm : null}
      {visible.length === 0 ? (
        <p data-testid="daily-goal-empty" className="m-0 text-xs text-ink-3">{emptyText}</p>
      ) : (
        <ul
          ref={listRef}
          data-testid="daily-goal-list"
          className={`dg-list m-0 grid list-none gap-1.5 p-0${hasActivePomodoro === true ? ' is-focus' : ''}${homeCompact === true ? ' is-compact' : ''}`}
        >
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
              homeCompact={homeCompact}
              drag={
                onReorder === undefined
                  ? undefined
                  : {
                      onPointerDown: (event) => startDrag(event, entry.id),
                      onKeyDown: (event) => handleGripKeyDown(event, entry.id),
                      dragging: dragState?.id === entry.id,
                      drop: dragState?.drop?.id === entry.id ? dragState.drop.position : null,
                    }
              }
            />
          ))}
        </ul>
      )}
      {homeCompact !== true ? addForm : null}
    </div>
  );
}
