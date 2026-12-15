/**
 * 今日目标回看页（/daily-goal）：按日期查看、补记、修改、勾选与删除。
 * 复用 DailyGoalList 与 useDailyGoals；新增与勾选的写入日期一律取当前选中日期。
 */
import { useState } from 'react';
import { entriesForDate, useLocalToday } from '../../lib/dailyGoal';
import { DailyGoalList } from './DailyGoalList';
import { useDailyGoals } from './useDailyGoals';

function shiftDate(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  if (!year || !month || !day) return date;
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** 回看页只能看 ≤ 今天：任何入口传入的未来日期都夹紧到今天。 */
function clampToToday(date: string, today: string): string {
  return date > today ? today : date;
}

const STEP_BUTTON_CLASS =
  'shrink-0 rounded border border-hairline px-2 py-1 text-xs text-ink-2 hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-50';

/**
 * 卡 c139b5de：选中日期要连同「选中时的今天」一起记。
 * 用户选的正是选中当天的日期时，跨零点后 viewDate 跟随新的今天；
 * 选的是历史日期则继续按 clampToToday 钉住那一天。
 */
interface PickedDate {
  date: string;
  todayAtPick: string;
}

export function DailyGoalHistoryPage() {
  const today = useLocalToday();
  const [picked, setPicked] = useState<PickedDate | null>(null);
  const viewDate =
    picked === null || picked.date === picked.todayAtPick ? today : clampToToday(picked.date, today);
  const pick = (date: string): void => setPicked({ date, todayAtPick: today });
  const { store, add, setText, toggle, remove } = useDailyGoals(viewDate);
  const count = entriesForDate(store.entries, viewDate).length;

  return (
    <div data-testid="daily-goal-history-page" className="min-h-screen bg-surface-page text-ink">
      <main className="mx-auto grid w-full max-w-2xl gap-4 px-4 py-6 sm:px-6">
        <header className="flex flex-wrap items-center gap-2">
          <h1 className="m-0 text-base font-semibold text-ink">今日目标回看</h1>
          <a
            href="/"
            data-testid="daily-goal-history-back"
            className="ml-auto shrink-0 text-xs text-accent hover:underline focus-visible:outline-2 focus-visible:outline-accent"
          >
            返回主页
          </a>
        </header>
        <section
          aria-label="按日期回看今日目标"
          className="rounded-xl border border-hairline bg-surface-card p-3"
        >
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <h2 className="m-0 shrink-0 text-sm font-semibold text-ink">选择日期</h2>
            <span
              data-testid="daily-goal-history-count"
              className="shrink-0 rounded-full bg-surface-raised px-1.5 py-0.5 text-[11px] text-ink-2"
            >
              {count}
            </span>
            {viewDate === today && (
              <span
                data-testid="daily-goal-history-today"
                className="shrink-0 rounded-full bg-accent-soft px-1.5 py-0.5 text-[11px] text-accent"
              >
                今天
              </span>
            )}
            <div className="ml-auto flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="daily-goal-history-prev"
                aria-label="前一天"
                className={STEP_BUTTON_CLASS}
                onClick={() => pick(clampToToday(shiftDate(viewDate, -1), today))}
              >
                前一天
              </button>
              <input
                type="date"
                data-testid="daily-goal-history-date"
                aria-label="查看日期"
                value={viewDate}
                max={today}
                onChange={(event) => {
                  if (event.target.value !== '') pick(clampToToday(event.target.value, today));
                }}
                className="rounded border border-hairline bg-surface-card px-1.5 py-1 text-xs text-ink focus-visible:outline-2 focus-visible:outline-accent"
              />
              <button
                type="button"
                data-testid="daily-goal-history-next"
                aria-label="后一天"
                className={STEP_BUTTON_CLASS}
                disabled={viewDate >= today}
                onClick={() => {
                  if (viewDate < today) pick(clampToToday(shiftDate(viewDate, 1), today));
                }}
              >
                后一天
              </button>
              {viewDate !== today && (
                <button
                  type="button"
                  data-testid="daily-goal-history-reset"
                  className={STEP_BUTTON_CLASS}
                  onClick={() => setPicked(null)}
                >
                  回到今天
                </button>
              )}
            </div>
          </div>
          <DailyGoalList
            entries={store.entries}
            viewDate={viewDate}
            onAdd={(text) => add(text, viewDate)}
            onToggle={(id) => toggle(id, viewDate)}
            onEditText={setText}
            onRemove={remove}
            emptyText={`${viewDate} 没有目标`}
          />
        </section>
      </main>
    </div>
  );
}
