/**
 * 卡 33473e92：transcript 步骤折叠验收。
 *
 * 单测锁三件事：调用/结果按 call ID 配对（含乱序结果）、连续同工具 ≥3 折叠且 shell 永不折叠、
 * durationMs 仅在双时间戳齐备时计算。
 * 组件测试锁两件事：75 次调用渲染 75 行、5 连同工具折叠成 1 个可展开组行。
 */
import { describe, expect, it } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import {
  buildSteps,
  durationBetween,
  groupSteps,
  isShellCall,
  type CallStep,
  type TranscriptItem,
} from '../lib/transcript/build-steps';
import { TranscriptSteps } from '../components/detail/TranscriptSteps';

const toolCall = (seq: number, tool: string, callId: string | null, at: number, input?: string): TranscriptItem => ({
  seq, type: 'tool', name: tool, call_id: callId, phase: 'call', created_at: at,
  ...(input === undefined ? {} : { input }),
});

const toolResult = (seq: number, tool: string, callId: string | null, at: number, output = 'ok'): TranscriptItem => ({
  seq, type: 'tool', name: tool, call_id: callId, phase: 'result', output, created_at: at,
});

const calls = (steps: ReturnType<typeof buildSteps>): CallStep[] =>
  steps.filter((step): step is CallStep => step.kind === 'call');

describe('buildSteps：调用与结果配对', () => {
  it('同一 call ID 的调用与结果合成一步（150 行→75 行）', () => {
    const steps = buildSteps([
      toolCall(1, 'read_file', 'c1', 1000),
      toolResult(2, '', 'c1', 1250, '内容'),
    ]);
    expect(steps).toHaveLength(1);
    const step = steps[0] as CallStep;
    expect(step.kind).toBe('call');
    expect(step.tool).toBe('read_file');
    expect(step.result?.output).toBe('内容');
    expect(step.durationMs).toBe(250);
  });

  it('乱序到达的结果按 call ID 归位，不串号', () => {
    const steps = buildSteps([
      toolCall(1, 'a', 'c1', 1000),
      toolCall(2, 'b', 'c2', 1010),
      toolResult(3, '', 'c2', 1100, '第二个结果'),
      toolResult(4, '', 'c1', 1200, '第一个结果'),
    ]);
    expect(steps).toHaveLength(2);
    const [first, second] = calls(steps);
    expect(first?.result?.output).toBe('第一个结果');
    expect(second?.result?.output).toBe('第二个结果');
    expect(first?.durationMs).toBe(200);
    expect(second?.durationMs).toBe(90);
  });

  it('无 call ID 时按工具名 FIFO 兜底', () => {
    const steps = buildSteps([
      toolCall(1, 'grep', null, 1000),
      toolCall(2, 'grep', null, 1010),
      toolResult(3, '', null, 1100, '第一个'),
      toolResult(4, '', null, 1200, '第二个'),
    ]);
    const list = calls(steps);
    expect(list).toHaveLength(2);
    expect(list[0]?.result?.output).toBe('第一个');
    expect(list[1]?.result?.output).toBe('第二个');
  });

  it('孤儿结果不丢：单独成一步', () => {
    const steps = buildSteps([toolResult(1, 'read_file', 'nobody', 1000, '孤儿')]);
    expect(steps).toHaveLength(1);
    expect(calls(steps)[0]?.result?.output).toBe('孤儿');
  });
});

describe('durationBetween：双时间戳才计', () => {
  it('缺一端即无时长；结果早于调用时夹到 0', () => {
    expect(durationBetween(1000, 1500)).toBe(500);
    expect(durationBetween(undefined, 1500)).toBeUndefined();
    expect(durationBetween(1000, undefined)).toBeUndefined();
    expect(durationBetween(undefined, undefined)).toBeUndefined();
    expect(durationBetween(1500, 1000)).toBe(0);
  });

  it('调用缺结束时间戳时该步没有 durationMs', () => {
    const steps = buildSteps([toolCall(1, 'read_file', 'c1', 1000)]);
    expect(calls(steps)[0]?.durationMs).toBeUndefined();
  });
});

describe('groupSteps：连续同工具折叠', () => {
  it('连续 3 个同工具折叠成 1 个组行', () => {
    const rows = groupSteps(buildSteps([
      toolCall(1, 'read_file', 'c1', 1000),
      toolCall(2, 'read_file', 'c2', 1010),
      toolCall(3, 'read_file', 'c3', 1020),
    ]));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.kind).toBe('group');
  });

  it('不足 3 个不折叠', () => {
    const rows = groupSteps(buildSteps([
      toolCall(1, 'read_file', 'c1', 1000),
      toolCall(2, 'read_file', 'c2', 1010),
    ]));
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.kind === 'call')).toBe(true);
  });

  it('shell 调用永不折叠，并打断连续段', () => {
    const steps = buildSteps([
      toolCall(1, 'bash', 'c1', 1000, '{"command":"ls"}'),
      toolCall(2, 'bash', 'c2', 1010, '{"command":"pwd"}'),
      toolCall(3, 'bash', 'c3', 1020, '{"command":"cat"}'),
    ]);
    expect(isShellCall(steps[0] as CallStep)).toBe(true);
    const rows = groupSteps(steps);
    expect(rows).toHaveLength(3);
    expect(rows.every((row) => row.kind === 'call')).toBe(true);
  });

  it('按 input 形状判 shell：工具名叫 shell 但无 command 字段照常折叠', () => {
    const steps = buildSteps([
      toolCall(1, 'shell', 'c1', 1000, '{"cmd":"ls"}'),
      toolCall(2, 'shell', 'c2', 1010, '{"cmd":"pwd"}'),
      toolCall(3, 'shell', 'c3', 1020, '{"cmd":"cat"}'),
    ]);
    expect(isShellCall(steps[0] as CallStep)).toBe(false);
    expect(groupSteps(steps)).toHaveLength(1);
  });

  it('工具名不同的相邻调用不折叠', () => {
    const rows = groupSteps(buildSteps([
      toolCall(1, 'a', 'c1', 1000),
      toolCall(2, 'b', 'c2', 1010),
      toolCall(3, 'c', 'c3', 1020),
    ]));
    expect(rows).toHaveLength(3);
  });
});

describe('TranscriptSteps 组件', () => {
  it('75 次调用（含各自结果）渲染 75 行', () => {
    const items: TranscriptItem[] = [];
    for (let i = 0; i < 75; i++) {
      items.push(toolCall(i * 2 + 1, `tool_${i}`, `c${i}`, 1000 + i * 10));
      items.push(toolResult(i * 2 + 2, `tool_${i}`, `c${i}`, 1005 + i * 10));
    }
    render(<TranscriptSteps items={items} />);
    expect(screen.getAllByTestId('transcript-steps-row')).toHaveLength(75);
    expect(screen.queryByTestId('transcript-steps-group')).not.toBeInTheDocument();
  });

  it('5 连同工具折叠成 1 个组行，点开看 5 条明细', () => {
    const items: TranscriptItem[] = [];
    for (let i = 0; i < 5; i++) {
      items.push(toolCall(i * 2 + 1, 'read_file', `c${i}`, 1000 + i * 10));
      items.push(toolResult(i * 2 + 2, 'read_file', `c${i}`, 1005 + i * 10));
    }
    render(<TranscriptSteps items={items} />);
    expect(screen.getAllByTestId('transcript-steps-group')).toHaveLength(1);
    expect(screen.queryAllByTestId('transcript-steps-row')).toHaveLength(0);

    const toggle = screen.getByTestId('transcript-steps-group-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const body = screen.getByTestId('transcript-steps-group-body');
    expect(body.textContent).toContain('read_file');
    expect(screen.getAllByTestId('transcript-steps-group-body')).toHaveLength(1);
  });

  it('空流渲染空态', () => {
    render(<TranscriptSteps items={[]} />);
    expect(screen.getByTestId('transcript-steps-empty')).toHaveTextContent('暂无执行步骤');
  });

  it('thinking 与工具入参展示前脱敏，原文不出现在 DOM 里', () => {
    const token = `sk-${'a'.repeat(20)}`;
    const items: TranscriptItem[] = [
      { seq: 1, type: 'thinking', delta: `读到密钥 ${token}` },
      toolCall(2, 'bash', 'c1', 1000, `{"command":"curl -H 'Authorization: Bearer ${token}'"}`),
    ];
    render(<TranscriptSteps items={items} />);
    const text = screen.getByTestId('transcript-steps').textContent ?? '';
    expect(text).not.toContain(token);
    expect(text).toContain('[REDACTED');
  });
});
