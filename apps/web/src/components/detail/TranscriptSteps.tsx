/**
 * transcript 步骤视图（卡 33473e92）：把工具调用/结果事件流渲染成「一步一步」的行。
 *
 * - 一次工具调用 + 它的结果 = 一行（build-steps 按 call ID 配对）；
 * - 连续同工具 ≥3 折叠成一行组，点开看明细；
 * - shell 类调用永不折叠（按 input 形状判）。
 *
 * 折叠壳复用 detail/FoldSection 的交互口径（toggle + aria-expanded + grid-rows 动画），
 * 但组行是列表中的一行而非区块，故独立实现最小壳。
 */
import { useState } from 'react';
import { redactSecrets } from '../../lib/redact';
import {
  buildSteps,
  groupSteps,
  rowCalls,
  type CallStep,
  type Row,
  type TranscriptItem,
} from '../../lib/transcript/build-steps';

export interface TranscriptStepsProps {
  /** 源数据：会话事件流 */
  items: TranscriptItem[];
  testId?: string;
}

function formatDuration(ms: number | undefined): string | null {
  if (ms === undefined) return null;
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function CallLine({ step }: { step: CallStep }) {
  const duration = formatDuration(step.durationMs);
  const input = redactSecrets(step.call?.input ?? '');
  const shortInput = input.length > 80 ? `${input.slice(0, 80)}…` : input;
  return (
    <div className="flex items-baseline gap-1.5 text-[11.5px] text-ink-2">
      <span className="font-medium text-ink">{step.tool || 'tool'}</span>
      {shortInput !== '' && <span className="truncate font-mono text-ink-3">{shortInput}</span>}
      {duration !== null && <span className="ml-auto shrink-0 tabular-nums text-ink-3">{duration}</span>}
    </div>
  );
}

function GroupRowView({ row, testId }: { row: Extract<Row, { kind: 'group' }>; testId: string }) {
  const [open, setOpen] = useState(false);
  const bodyId = `${testId}-group-${row.seq}-body`;
  const duration = formatDuration(row.durationMs);
  return (
    <div data-testid={`${testId}-group`}>
      <button
        type="button"
        data-testid={`${testId}-group-toggle`}
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((current) => !current)}
        className="flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-left text-[11.5px] text-ink-2 hover:bg-accent-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        <span aria-hidden className={`inline-block text-[9px] transition-transform ${open ? 'rotate-90' : ''}`}>▸</span>
        <span className="font-medium text-ink">{row.tool}</span>
        <span className="text-ink-3">× {row.steps.length}</span>
        {duration !== null && <span className="ml-auto tabular-nums text-ink-3">{duration}</span>}
      </button>
      <div
        id={bodyId}
        data-testid={`${testId}-group-body`}
        className={`grid transition-[grid-template-rows] duration-[160ms] ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:duration-[1ms] ${
          open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'
        }`}
      >
        <div className="min-h-0 overflow-hidden" inert={open ? undefined : true}>
          <div className="space-y-0.5 py-1 pl-4">
            {rowCalls(row).map((step) => (
              <CallLine key={step.seq} step={step} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export function TranscriptSteps({ items, testId = 'transcript-steps' }: TranscriptStepsProps) {
  const rows = groupSteps(buildSteps(items));
  if (rows.length === 0) {
    return (
      <p data-testid={`${testId}-empty`} className="px-1 py-2 text-[11.5px] text-ink-3">
        暂无执行步骤
      </p>
    );
  }
  return (
    <div data-testid={testId} className="space-y-0.5">
      {rows.map((row, index) => {
        if (row.kind === 'group') {
          return <GroupRowView key={`group-${row.seq}`} row={row} testId={testId} />;
        }
        if (row.kind === 'call') {
          return (
            <div key={`call-${row.seq}-${index}`} data-testid={`${testId}-row`}>
              <CallLine step={row} />
            </div>
          );
        }
        if (row.kind === 'error') {
          return (
            <div key={`error-${row.seq}`} data-testid={`${testId}-row`} className="text-[11.5px] text-red-600 dark:text-red-400">
              {redactSecrets(row.item.message ?? '错误')}
            </div>
          );
        }
        return (
          <div
            key={`${row.kind}-${row.seq}`}
            data-testid={`${testId}-row`}
            className="whitespace-pre-wrap text-[11.5px] text-ink-2"
          >
            {redactSecrets(row.item.delta ?? '')}
          </div>
        );
      })}
    </div>
  );
}
