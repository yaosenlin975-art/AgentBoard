/**
 * 今日目标日历页（/daily-goal/calendar）：顶部返回首页；宽屏左月历、右所选日目标，窄屏上下堆叠。
 * 复用 DailyGoalList 与 useDailyGoals；新增/勾选写入选中 viewDate，今天/历史/未来均完整可编辑。
 * 选中日保留 PickedDate 语义：选中的是「选中当天的今天」时跨零点跟随新 today，否则固定所选日期。
 */
import { useEffect, useMemo, useState } from 'react';
import { entriesForDate, useLocalToday } from '../../lib/dailyGoal';
import { useNavStore } from '../../state/navStore';
import { DailyGoalList } from './DailyGoalList';
import { useDailyGoals } from './useDailyGoals';
import './dailyGoalCalendar.css';

const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const WEEKDAY_HEADERS = ['一', '二', '三', '四', '五', '六', '日'];

interface MonthCursor {
  year: number;
  /** 1..12 */
  month: number;
}

interface CalendarCell {
  date: string;
  year: number;
  month: number;
  day: number;
  outside: boolean;
}

/**
 * 卡 c139b5de：选中日期要连同「选中时的今天」一起记。
 * 用户选的正是选中当天的日期时，跨零点后 viewDate 跟随新的今天；选历史或未来日期则固定所选那一天。
 */
interface PickedDate {
  date: string;
  todayAtPick: string;
}

function pad2(n: number): string {
  return n >= 10 ? `${n}` : `0${n}`;
}

function parseDateStr(dateStr: string): { year: number; month: number; day: number } {
  const [year, month, day] = dateStr.split('-').map(Number);
  return { year: year ?? 1970, month: month ?? 1, day: day ?? 1 };
}

function monthOf(dateStr: string): MonthCursor {
  const { year, month } = parseDateStr(dateStr);
  return { year, month };
}

function shiftMonth(cursor: MonthCursor, delta: number): MonthCursor {
  const shifted = new Date(cursor.year, cursor.month - 1 + delta, 1);
  return { year: shifted.getFullYear(), month: shifted.getMonth() + 1 };
}

/** 周一首列；按当月实际跨周数铺满（28/35/42 格），不补空行。 */
function buildMonthCells(cursor: MonthCursor): CalendarCell[] {
  const first = new Date(cursor.year, cursor.month - 1, 1);
  const lead = (first.getDay() + 6) % 7;
  const daysInMonth = new Date(cursor.year, cursor.month, 0).getDate();
  const rows = Math.ceil((lead + daysInMonth) / 7);
  const cells: CalendarCell[] = [];
  for (let index = 0; index < rows * 7; index += 1) {
    const d = new Date(cursor.year, cursor.month - 1, 1 - lead + index);
    const year = d.getFullYear();
    const month = d.getMonth() + 1;
    const day = d.getDate();
    cells.push({
      date: `${year}-${pad2(month)}-${pad2(day)}`,
      year,
      month,
      day,
      outside: year !== cursor.year || month !== cursor.month,
    });
  }
  return cells;
}

function weekdayOf(dateStr: string): string {
  const { year, month, day } = parseDateStr(dateStr);
  return WEEKDAY_NAMES[new Date(year, month - 1, day).getDay()] ?? '';
}

export function DailyGoalHistoryPage() {
  const today = useLocalToday();
  const [picked, setPicked] = useState<PickedDate | null>(null);
  const [monthCursor, setMonthCursor] = useState<MonthCursor>(() => monthOf(today));

  const followingToday = picked === null || picked.date === picked.todayAtPick;
  const viewDate = followingToday ? today : picked.date;

  // 跟随今天时，跨零点（含跨月）把月视图同步到新 today 所在月；固定日期或手动翻月不受影响。
  useEffect(() => {
    if (!followingToday) return;
    const next = monthOf(today);
    setMonthCursor((current) => (current.year === next.year && current.month === next.month ? current : next));
  }, [followingToday, today]);

  const pick = (date: string): void => {
    setPicked({ date, todayAtPick: today });
    setMonthCursor(monthOf(date));
  };

  const goToday = (): void => {
    setPicked(null);
    setMonthCursor(monthOf(today));
  };

  const { store, add, setText, toggle, remove, reorder } = useDailyGoals(viewDate);
  const cells = useMemo(() => buildMonthCells(monthCursor), [monthCursor]);
  const view = parseDateStr(viewDate);
  const count = entriesForDate(store.entries, viewDate, today).length;
  const isViewToday = viewDate === today;
  const chipLabel = isViewToday ? '今天' : viewDate < today ? '历史日' : '未来日';
  const weekday = weekdayOf(viewDate);
  let emptyText = '今天还没有目标，在下方输入并回车即可添加';
  if (viewDate > today) emptyText = `${viewDate} 还没有目标；未来日只显示在该日新增的目标`;
  else if (viewDate < today) emptyText = `${viewDate} 没有目标；历史日只显示当日新增的目标`;

  return (
    <div data-testid="daily-goal-history-page" className="dgc-page">
      <div className="dgc-topbar">
        <a
          data-testid="daily-goal-back-home"
          href="/"
          className="dgc-back-link"
          onClick={(event) => {
            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            useNavStore.getState().setView('home');
          }}
        >
          <svg
            aria-hidden="true"
            focusable="false"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="m14 6-6 6 6 6" />
          </svg>
          返回首页
        </a>
      </div>
      <div className="dgc-stack">
        <section className="dgc-card dgc-cal-card" aria-labelledby="dgc-cal-title">
          <header className="dgc-cal-head">
            <div className="dgc-cal-nav">
              <button
                type="button"
                data-testid="daily-goal-calendar-prev"
                className="dgc-icon-btn"
                aria-label="上一月"
                onClick={() => setMonthCursor((current) => shiftMonth(current, -1))}
              >
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  focusable="false"
                >
                  <path d="m14 6-6 6 6 6" />
                </svg>
              </button>
              <h1
                id="dgc-cal-title"
                data-testid="daily-goal-calendar-title"
                className="dgc-cal-title"
                aria-live="polite"
              >
                {monthCursor.year}年{monthCursor.month}月
              </h1>
              <button
                type="button"
                data-testid="daily-goal-calendar-next"
                className="dgc-icon-btn"
                aria-label="下一月"
                onClick={() => setMonthCursor((current) => shiftMonth(current, 1))}
              >
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  focusable="false"
                >
                  <path d="m10 6 6 6-6 6" />
                </svg>
              </button>
            </div>
            <button
              type="button"
              data-testid="daily-goal-calendar-today"
              className="dgc-ghost-btn"
              onClick={goToday}
            >
              今天
            </button>
          </header>
          <div className="dgc-cal-scroll">
            <div className="dgc-cal-inner">
              <div className="dgc-cal-week" aria-hidden="true">
                {WEEKDAY_HEADERS.map((label) => (
                  <span key={label}>{label}</span>
                ))}
              </div>
              <div className="dgc-cal-grid" role="group" aria-label="月历日期">
                {cells.map((cell) => {
                  const isToday = cell.date === today;
                  const isSelected = cell.date === viewDate;
                  const dayCount = entriesForDate(store.entries, cell.date, today).length;
                  const classNames = ['dgc-cell'];
                  if (cell.outside) classNames.push('is-outside');
                  if (isToday) classNames.push('is-today');
                  if (isSelected) classNames.push('is-selected');
                  return (
                    <button
                      key={cell.date}
                      type="button"
                      data-testid={`daily-goal-calendar-cell-${cell.date}`}
                      data-date={cell.date}
                      className={classNames.join(' ')}
                      aria-label={`${cell.year}年${cell.month}月${cell.day}日${isToday ? '，今天' : ''}，${dayCount} 项目`}
                      aria-pressed={isSelected}
                      onClick={() => pick(cell.date)}
                    >
                      <span className="dgc-day-num">{cell.day}</span>
                      {dayCount > 0 && (
                        <span
                          className="dgc-day-badge"
                          data-testid={`daily-goal-calendar-badge-${cell.date}`}
                          aria-hidden="true"
                        >
                          {dayCount > 9 ? '9+' : dayCount}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </section>

        <section className="dgc-card dgc-day-sheet" aria-labelledby="dgc-agenda-title">
          <div className="dgc-day-slab">
            <div className="dgc-slab-top">
              <span data-testid="daily-goal-history-year" className="dgc-slab-year">
                {view.year}
              </span>
              <span data-testid="daily-goal-history-month" className="dgc-slab-month">
                {view.month}月
              </span>
            </div>
            <span data-testid="daily-goal-history-day" className="dgc-slab-day">
              {view.day}
            </span>
            <div className="dgc-slab-foot">
              <span data-testid="daily-goal-history-weekday" className="dgc-slab-weekday">
                {weekday}
              </span>
              <span
                data-testid="daily-goal-history-chip"
                className={`dgc-date-chip${isViewToday ? ' is-today' : ''}`}
              >
                {chipLabel}
              </span>
            </div>
          </div>
          <div className="dgc-day-pane">
            <header className="dgc-pane-head">
              <h2 id="dgc-agenda-title" className="dgc-sr-only">
                {view.month}月{view.day}日（{weekday}）
              </h2>
              <span className="dgc-pane-label" aria-hidden="true">
                当日目标
              </span>
              <span data-testid="daily-goal-history-count" className="dgc-count-pill">
                {count}
              </span>
            </header>
            <DailyGoalList
              entries={store.entries}
              viewDate={viewDate}
              today={today}
              onAdd={(text) => add(text, viewDate)}
              onToggle={(id) => toggle(id, viewDate)}
              onEditText={setText}
              onRemove={remove}
              onReorder={reorder}
              emptyText={emptyText}
            />
            <p className="dgc-agenda-hint">
              拖动条目左侧把手改上下位置（或聚焦把手按 ↑ / ↓）；顺序写入全局 createdOrder，其它天里同一批条目的先后会同步变化。
            </p>
          </div>
        </section>
      </div>
    </div>
  );
}
