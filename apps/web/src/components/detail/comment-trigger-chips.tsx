/**
 * P1-6（卡 4b436266）：发送前收件人 chips——头像堆叠（MAX_STACK_HEADS=4）+ Popover 每 agent 一行。
 * 菜单只给当前状态允许的动作：start（无活跃 run / queued）→ [start, skip]；
 * after_run（dispatched/running）→ [after_run, skip]；blocked 只显名警告不可改。
 * steer/restart 需执行器投递支持（p1-steer 卡），当前不下发。
 */
import { useState } from 'react';
import type { RecipientAction, TriggerPreviewRecipient } from '@agentboard/shared';

export const MAX_STACK_HEADS = 4;

const ACTION_LABEL: Record<'start' | 'after_run' | 'skip', string> = {
  start: '新建 run',
  after_run: '并入活跃 run',
  skip: '不触发',
};

/** 当前状态允许的菜单项（steer/restart 待 p1-steer 卡补执行器投递后加入） */
export function allowedActions(action: RecipientAction): RecipientAction[] {
  if (action === 'start') return ['start', 'skip'];
  if (action === 'after_run') return ['after_run', 'skip'];
  return [action];
}

const headCls =
  'flex h-5 w-5 items-center justify-center rounded-full border border-neutral-200 bg-neutral-100 text-[10px] font-medium text-neutral-600 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-300';

export function CommentTriggerChips({
  recipients,
  chosen,
  onChoose,
}: {
  recipients: TriggerPreviewRecipient[];
  /** 用户改选动作（agent → action），未改选用 preview 默认 */
  chosen: Record<string, RecipientAction>;
  onChoose: (agent: string, action: RecipientAction) => void;
}) {
  const [open, setOpen] = useState(false);
  if (recipients.length === 0) return null;
  const heads = recipients.slice(0, MAX_STACK_HEADS);
  const overflow = recipients.length - heads.length;
  const blocked = recipients.filter((r) => r.blocked_reason !== undefined);
  const effective = (r: TriggerPreviewRecipient): RecipientAction => {
    const picked = chosen[r.agent];
    return picked !== undefined && allowedActions(r.action).includes(picked) ? picked : r.action;
  };
  return (
    <div className="relative flex flex-wrap items-center gap-1.5">
      {blocked.map((r) => (
        <span key={r.agent} data-testid={`trigger-blocked-${r.agent}`} className="text-[11px] text-red-600 dark:text-red-400">
          ⚠ {r.agent}：{r.blocked_reason}
        </span>
      ))}
      <button
        type="button"
        data-testid="trigger-chip-stack"
        aria-label={`发送将影响 ${recipients.length} 个收件人`}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex items-center"
      >
        <span className="flex -space-x-1.5">
          {heads.map((r) => (
            <span
              key={r.agent}
              data-testid={`trigger-chip-${r.agent}`}
              title={ACTION_LABEL[effective(r) as 'start' | 'after_run' | 'skip'] ?? effective(r)}
              className={`${headCls} ${r.blocked_reason !== undefined ? 'border-red-300 bg-red-50 text-red-600 dark:border-red-800 dark:bg-red-950 dark:text-red-400' : ''}`}
            >
              {r.blocked_reason !== undefined ? '!' : r.agent.charAt(0).toUpperCase()}
            </span>
          ))}
          {overflow > 0 && <span data-testid="trigger-chip-overflow" className={headCls}>+{overflow}</span>}
        </span>
      </button>
      {open && (
        <ul
          data-testid="trigger-chip-popover"
          aria-label="收件人动作"
          className="absolute bottom-full z-10 mb-1 w-64 space-y-1 rounded border border-neutral-200 bg-white p-2 text-xs shadow dark:border-neutral-700 dark:bg-neutral-900"
        >
          {recipients.map((r) => (
            <li key={r.agent} data-testid={`trigger-chip-row-${r.agent}`} className="flex items-center justify-between gap-2">
              <span className={r.blocked_reason !== undefined ? 'text-red-600 dark:text-red-400' : ''}>
                {r.agent}
                {r.blocked_reason !== undefined ? `：不触发（${r.blocked_reason}）` : `：${ACTION_LABEL[effective(r) as 'start' | 'after_run' | 'skip']}`}
              </span>
              {r.blocked_reason === undefined && (
                <span className="flex gap-1">
                  {allowedActions(r.action).map((action) => (
                    <button
                      key={action}
                      type="button"
                      data-testid={`trigger-action-${r.agent}-${action}`}
                      onClick={() => onChoose(r.agent, action)}
                      className={`rounded border px-1.5 py-0.5 ${
                        effective(r) === action
                          ? 'border-accent text-accent'
                          : 'border-neutral-300 text-neutral-500 hover:text-accent dark:border-neutral-700'
                      }`}
                    >
                      {ACTION_LABEL[action as 'start' | 'after_run' | 'skip']}
                    </button>
                  ))}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
