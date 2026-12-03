/** 卡 5b7e70e9：commentRuns 纯函数（时间线穿插/让位/折叠/侧栏三行规则）。 */
import { describe, expect, it } from 'vitest';
import type { IssueComment } from '@agentboard/shared';
import type { AgentRunRow } from '../api/runs';
import {
  ACTIVITY_VISIBLE_LIMIT,
  LIST_ROWS,
  buildTimeline,
  hasReplyAfter,
  isActiveRun,
  runsSidebarRows,
} from '../lib/commentRuns';

function makeComment(overrides: Partial<IssueComment> = {}): IssueComment {
  return {
    id: 'c1',
    issue_id: 'i1',
    author: 'user',
    content: '你好',
    ts: 1000,
    ...overrides,
  };
}

function makeRun(overrides: Partial<AgentRunRow> = {}): AgentRunRow {
  return {
    id: 'r1',
    issue_id: 'i1',
    session_id: null,
    cli: 'webdev',
    model: null,
    prompt: '',
    cwd: null,
    status: 'running',
    attempt: 1,
    max_attempts: 1,
    failure_reason: null,
    error: null,
    result: null,
    lease_expires_at: null,
    last_heartbeat_at: null,
    trigger_comment_id: null,
    coalesced_comment_ids: null,
    supplement_capability: null,
    created_at: 2000,
    dispatched_at: null,
    started_at: 2000,
    completed_at: null,
    ...overrides,
  };
}

describe('commentRuns.buildTimeline', () => {
  it('live run 卡插在触发评论之后（comment-runs.ts:302 插入语义）', () => {
    const c1 = makeComment({ id: 'c1', ts: 1000 });
    const c2 = makeComment({ id: 'c2', ts: 3000 });
    const run = makeRun({ trigger_comment_id: 'c1', created_at: 1100 });
    const items = buildTimeline([c1, c2], [run]);
    expect(items.map((item) => item.kind)).toEqual(['comment', 'run', 'comment']);
    expect(items[0]).toMatchObject({ kind: 'comment', comment: { id: 'c1' } });
    expect(items[1]).toMatchObject({ kind: 'run', run: { id: 'r1' } });
    expect(items[2]).toMatchObject({ kind: 'comment', comment: { id: 'c2' } });
  });

  it('reply 发布后 run 让位：不再内联，归入活动块', () => {
    const c1 = makeComment({ id: 'c1', ts: 1000 });
    const reply = makeComment({ id: 'c2', author: 'agent:webdev', ts: 2500 });
    const run = makeRun({ trigger_comment_id: 'c1', created_at: 1100, status: 'running' });
    const items = buildTimeline([c1, reply], [run]);
    expect(items.some((item) => item.kind === 'run')).toBe(false);
    const activity = items.find((item) => item.kind === 'activity');
    expect(activity).toMatchObject({ kind: 'activity', runs: [{ id: 'r1' }] });
  });

  it('终态 run 归入活动块（新在前），失败文案不在行内重复', () => {
    const c1 = makeComment({ id: 'c1', ts: 1000 });
    const failed = makeRun({ id: 'rf', created_at: 1200, status: 'failed', error: 'boom' });
    const done = makeRun({ id: 'rd', created_at: 1500, status: 'completed' });
    const items = buildTimeline([c1], [failed, done]);
    const activity = items.at(-1);
    expect(activity).toMatchObject({ kind: 'activity' });
    if (activity?.kind === 'activity') {
      expect(activity.runs.map((run) => run.id)).toEqual(['rd', 'rf']);
      expect(activity.runs.every((run) => run.error === null || run.status !== 'completed')).toBe(true);
    }
  });

  it('活动块行数折叠上限 ACTIVITY_VISIBLE_LIMIT', () => {
    const runs = Array.from({ length: ACTIVITY_VISIBLE_LIMIT + 3 }, (_, index) =>
      makeRun({ id: `r${index}`, created_at: 1000 + index, status: 'completed' }));
    const items = buildTimeline([], runs);
    const activity = items.find((item) => item.kind === 'activity');
    expect(activity?.kind === 'activity' && activity.runs.length).toBe(ACTIVITY_VISIBLE_LIMIT + 3);
  });

  it('无锚点 working run 排在末尾（评论之后）', () => {
    const c1 = makeComment({ id: 'c1', ts: 1000 });
    const run = makeRun({ trigger_comment_id: null, created_at: 1200 });
    const items = buildTimeline([c1], [run]);
    expect(items.map((item) => item.kind)).toEqual(['comment', 'run']);
  });
});

describe('commentRuns.hasReplyAfter / isActiveRun', () => {
  it('同执行器 agent 评论在 run 之后发布才算让位', () => {
    const run = makeRun({ cli: 'webdev', created_at: 2000 });
    expect(hasReplyAfter(run, [makeComment({ author: 'agent:webdev', ts: 2500 })])).toBe(true);
    expect(hasReplyAfter(run, [makeComment({ author: 'agent:webdev', ts: 1500 })])).toBe(false);
    expect(hasReplyAfter(run, [makeComment({ author: 'agent:other', ts: 2500 })])).toBe(false);
    expect(hasReplyAfter(run, [makeComment({ author: 'user', ts: 2500 })])).toBe(false);
  });

  it('isActiveRun 只认 queued/dispatched/running', () => {
    expect(isActiveRun(makeRun({ status: 'queued' }))).toBe(true);
    expect(isActiveRun(makeRun({ status: 'dispatched' }))).toBe(true);
    expect(isActiveRun(makeRun({ status: 'running' }))).toBe(true);
    expect(isActiveRun(makeRun({ status: 'completed' }))).toBe(false);
    expect(isActiveRun(makeRun({ status: 'failed' }))).toBe(false);
    expect(isActiveRun(makeRun({ status: 'cancelled' }))).toBe(false);
  });
});

describe('commentRuns.runsSidebarRows（LIST_ROWS=3）', () => {
  it('活跃 run 永不截断，历史填满剩余行', () => {
    const running = makeRun({ id: 'r-active', status: 'running', created_at: 5000 });
    const history = [1, 2, 3].map((index) => makeRun({ id: `r${index}`, status: 'completed', created_at: 4000 - index }));
    const rows = runsSidebarRows([running, ...history]);
    expect(rows).toHaveLength(LIST_ROWS);
    expect(rows[0]).toMatchObject({ kind: 'run', run: { id: 'r-active' } });
    expect(rows.slice(1).map((row) => (row.kind === 'run' ? row.run.id : ''))).toEqual(['r1', 'r2']);
  });

  it('≥2 排队 run 折叠一行，活跃 run 仍占位', () => {
    const running = makeRun({ id: 'r-active', status: 'running' });
    const queued = [1, 2].map((index) => makeRun({ id: `q${index}`, status: 'queued' }));
    const rows = runsSidebarRows([running, ...queued]);
    expect(rows[0]).toMatchObject({ kind: 'run', run: { id: 'r-active' } });
    expect(rows[1]).toMatchObject({ kind: 'queued-group', count: 2 });
    expect(rows).toHaveLength(2); // running + 折叠行；LIST_ROWS=3 的剩余行位留给历史（本例无历史）
  });

  it('单条排队不折叠；无活跃时历史占满三行', () => {
    const queued = makeRun({ id: 'q1', status: 'queued' });
    const history = [1, 2, 3, 4].map((index) => makeRun({ id: `r${index}`, status: 'completed', created_at: 4000 - index }));
    const rows = runsSidebarRows([queued, ...history]);
    expect(rows[0]).toMatchObject({ kind: 'run', run: { id: 'q1' } });
    expect(rows.filter((row) => row.kind === 'run')).toHaveLength(LIST_ROWS);
  });
});
