/**
 * transcript 步骤折叠（卡 33473e92）：tool 调用/结果事件流 → 可渲染的行。
 *
 * 语义参考 multica packages/views/common/task-transcript/build-steps.ts：
 * 1. 调用与结果按 call ID 配对成一步；无 ID 时按工具名 FIFO 兜底（结果乱序也按 ID 归位）；
 * 2. 连续同工具 ≥ MIN_GROUP_SIZE 折叠成组行；shell 类（input.command 是字符串）永不折叠——
 *    按 input 形状判，不按工具名白名单；
 * 3. durationMs 仅在起止两个时间戳都存在时计算。
 *
 * 纯函数，不触 DOM，便于单测。
 */
import type { TaskEvent } from '@agentboard/shared';

export const MIN_GROUP_SIZE = 3;

/** transcript 源数据：session_event 回放的 task:message 载荷（扁平形状）。 */
export interface TranscriptItem {
  /** 会话内单调序号 */
  seq: number;
  type: 'text' | 'thinking' | 'tool' | 'error';
  /** 文本/思考增量 */
  delta?: string;
  /** 错误文本 */
  message?: string;
  /** 工具名 */
  name?: string;
  /** 工具调用 ID（与结果配对） */
  call_id?: string | null;
  /** 调用参数（JSON 字符串） */
  input?: string;
  /** 结果文本 */
  output?: string;
  /** tool 事件阶段：call（缺省）/ result */
  phase?: 'call' | 'result';
  /** 事件时间戳（epoch 毫秒） */
  created_at?: number;
}

/** 一次工具调用（可带结果）。 */
export interface CallStep {
  kind: 'call';
  seq: number;
  tool: string;
  call?: TranscriptItem;
  result?: TranscriptItem;
  startedAt?: number;
  endedAt?: number;
  durationMs?: number;
}

/** 文本 / 思考 / 错误消息行。 */
export interface MessageStep {
  kind: 'text' | 'thinking' | 'error';
  seq: number;
  item: TranscriptItem;
  startedAt?: number;
}

export type Step = CallStep | MessageStep;

/** 连续同工具折叠出的组行。 */
export interface GroupRow {
  kind: 'group';
  seq: number;
  tool: string;
  steps: CallStep[];
  startedAt?: number;
  endedAt?: number;
  durationMs?: number;
}

export type Row = Step | GroupRow;

/** 双时间戳才计：缺一端即无时长。 */
export function durationBetween(start: number | undefined, end: number | undefined): number | undefined {
  if (start === undefined || end === undefined) return undefined;
  // 夹到 0 而不是丢弃：墙上时钟回拨会让结果早于调用。
  return Math.max(0, end - start);
}

/**
 * shell 调用永不折叠：input 带 command 字符串即视为 shell，按 input 形状判，不按工具名白名单。
 */
export function isShellCall(step: CallStep): boolean {
  const raw = step.call?.input;
  if (typeof raw !== 'string' || raw === '') return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return false;
  }
  if (typeof parsed !== 'object' || parsed === null) return false;
  return typeof (parsed as { command?: unknown }).command === 'string';
}

/** 把 tool 调用/结果事件流折叠成一步一步的调用与消息。 */
export function buildSteps(items: TranscriptItem[]): Step[] {
  const steps: Step[] = [];
  // 尚未配到结果的调用，按发出顺序排队
  const open: CallStep[] = [];

  for (const item of items) {
    if (item.type !== 'tool') {
      steps.push({ kind: item.type, seq: item.seq, item, startedAt: item.created_at });
      continue;
    }
    const tool = item.name ?? '';
    if (item.phase !== 'result') {
      const step: CallStep = { kind: 'call', seq: item.seq, tool, call: item, startedAt: item.created_at };
      steps.push(step);
      open.push(step);
      continue;
    }
    // 配对优先用 call ID；无 ID 时按工具名 FIFO；连工具名都没有（协议只给结果）时按发出顺序 FIFO
    const index = item.call_id
      ? open.findIndex((step) => step.call?.call_id === item.call_id)
      : tool !== ''
        ? open.findIndex((step) => step.tool === tool)
        : 0;
    const pending = index >= 0 ? open.splice(index, 1)[0] : undefined;
    if (pending) {
      pending.result = item;
      pending.endedAt = item.created_at;
      pending.durationMs = durationBetween(pending.startedAt, item.created_at);
      continue;
    }
    // 孤儿结果：单独成一步，结果不丢。
    steps.push({
      kind: 'call', seq: item.seq, tool, result: item,
      startedAt: item.created_at, endedAt: item.created_at,
    });
  }

  return steps;
}

/** 连续同工具 ≥ MIN_GROUP_SIZE 的调用折叠成组行；shell 调用永不折叠，且打断连续段。 */
export function groupSteps(steps: Step[]): Row[] {
  const rows: Row[] = [];
  let run: CallStep[] = [];

  const flush = (): void => {
    if (run.length === 0) return;
    if (run.length < MIN_GROUP_SIZE) {
      rows.push(...run);
    } else {
      const first = run[0]!;
      // 调用顺序不等于完成顺序：任一成员缺结束时间戳就不展示完成跨度。
      const endedAt = run.every((step) => step.endedAt !== undefined)
        ? Math.max(...run.map((step) => step.endedAt!))
        : undefined;
      rows.push({
        kind: 'group', seq: first.seq, tool: first.tool, steps: run,
        startedAt: first.startedAt, endedAt, durationMs: durationBetween(first.startedAt, endedAt),
      });
    }
    run = [];
  };

  for (const step of steps) {
    // 只有非 shell 且有工具名的调用才进折叠段；其余行各自独立成行
    const groupable = step.kind === 'call' && step.tool !== '' && !isShellCall(step);
    if (!groupable) {
      flush();
      rows.push(step);
      continue;
    }
    if (run.length > 0 && run[0]!.tool !== step.tool) flush();
    run.push(step);
  }
  flush();

  return rows;
}

/** 一行里的全部调用：组行与单调用读法一致。 */
export function rowCalls(row: Row): CallStep[] {
  if (row.kind === 'group') return row.steps;
  return row.kind === 'call' ? [row] : [];
}

export function isGroupRow(row: Row): row is GroupRow {
  return row.kind === 'group';
}

/** run 事件帧（REST 回放 / WS 帧）→ transcript 源数据；非 task:message 帧忽略。 */
export function itemsFromEvents(events: readonly TaskEvent[]): TranscriptItem[] {
  const items: TranscriptItem[] = [];
  for (const event of events) {
    if (event.type !== 'task:message') continue;
    const message = event.message;
    if (!message) continue;
    if (message.type !== 'text' && message.type !== 'thinking' && message.type !== 'tool' && message.type !== 'error') continue;
    items.push({
      seq: event.seq,
      type: message.type,
      delta: message.delta,
      message: message.message,
      name: message.name,
      call_id: message.call_id,
      input: message.input,
      output: message.output,
      phase: message.phase,
      created_at: event.created_at,
    });
  }
  return items;
}
