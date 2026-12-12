import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import type { Issue, TaskEvent } from '@agentboard/shared';
import { patchServerEvent } from '../api/ws-updaters';
import { runsQueryOptions, runEventsQueryOptions, mergeTaskEvents, type AgentRunRow } from '../api/runs';

const event = (seq: number, message = `message-${seq}`): TaskEvent => ({
  type: 'task:message', workspace_id: 'ws-1', issue_id: 'i-1', run_id: 'r-1', session_id: 's-1', seq,
  message: { type: 'text', delta: message },
});

const issue = (id: string, title: string, updated_at: number): Issue => ({
  id, workspace_id: 'ws-1', title, description: '', status: '待规划', priority: '中', labels: [],
  sort_order: 0, parent_issue_id: null, claimed_by: null, claimed_at: null, session_id: null,
  comment_count: 0, created_at: updated_at, updated_at,
});

const run = (status: AgentRunRow['status']): AgentRunRow => ({
  id: 'r-1', issue_id: 'i-1', session_id: 's-1', cli: 'codex', model: null, prompt: 'task', cwd: null,
  status, attempt: 1, max_attempts: 1, failure_reason: null, error: null, result: null,
  lease_expires_at: null, last_heartbeat_at: null, trigger_comment_id: null, coalesced_comment_ids: null,
  supplement_capability: null, created_at: 1, dispatched_at: null, started_at: null, completed_at: null,
});

describe('WS cache patch ordering', () => {
  it('folds a late seq=3 without rolling back seq=5; duplicate seq keeps the reference', () => {
    const qc = new QueryClient();
    const key = ['run-events', 'r-1'] as const;
    const before = [event(1), event(5)];
    qc.setQueryData(key, before);
    patchServerEvent(qc, event(3));
    const cached = qc.getQueryData<TaskEvent[]>(key)!;
    expect(cached.map((item) => item.seq)).toEqual([1, 3, 5]);
    expect(cached[2]).toBe(before[1]);
    expect(mergeTaskEvents(before, event(3)).map((item) => item.seq)).toEqual([1, 3, 5]);
    expect(mergeTaskEvents(before, event(5))).toBe(before);
    expect(mergeTaskEvents(before, event(2)).map((item) => item.seq)).toEqual([1, 2, 5]);
  });

  it('patches board and detail issue caches and rejects older timestamps', () => {
    const qc = new QueryClient();
    const initial = issue('i-1', 'old', 5);
    const next = { ...initial, title: 'new', updated_at: 6 };
    qc.setQueryData(['issue', 'i-1'], initial);
    qc.setQueryData(['issues', 'ws-1'], [initial]);
    patchServerEvent(qc, { type: 'issue.changed', issue: next });
    expect(qc.getQueryData<Issue[]>(['issues', 'ws-1'])![0]).toEqual(next);
    expect(qc.getQueryData(['issue', 'i-1'])).toEqual(next);
    // structuralSharing 会复制对象，引用稳定性只能相对缓存断言：旧帧不得触发缓存替换（否则订阅者重渲染）
    const cachedIssue = qc.getQueryData(['issue', 'i-1']);
    const cachedList = qc.getQueryData<Issue[]>(['issues', 'ws-1']);
    patchServerEvent(qc, { type: 'issue.changed', issue: initial });
    expect(qc.getQueryData(['issue', 'i-1'])).toBe(cachedIssue);
    expect(qc.getQueryData(['issues', 'ws-1'])).toBe(cachedList);
  });

  it('patches full CLI and comment payloads without refetching', () => {
    const qc = new QueryClient();
    qc.setQueryData(['clis'], []);
    qc.setQueryData(['comments', 'i-1'], []);
    patchServerEvent(qc, { type: 'clis.changed', clis: [{ id: 'codex', displayName: 'Codex', installed: true, version: '1', supportsModelSelection: true }] });
    expect(qc.getQueryData(['clis'])).toHaveLength(1);
    patchServerEvent(qc, { type: 'comment.added', comment: { id: 'c-1', issue_id: 'i-1', author: 'user', content: 'hello', ts: 1 } });
    expect(qc.getQueryData(['comments', 'i-1'])).toHaveLength(1);
  });

  it('unions REST backfill with realtime events and lets the server win conflicts', async () => {
    const qc = new QueryClient();
    const query = runEventsQueryOptions('i-1', 'r-1', () => Promise.resolve([
      { ...event(2), message: { type: 'text', delta: 'server-authoritative' } },
    ]));
    qc.setQueryData(query.queryKey, [event(5), event(1)]);
    await qc.fetchQuery(query);
    const merged = qc.getQueryData<TaskEvent[]>(query.queryKey)!;
    expect(merged.map((item) => item.seq)).toEqual([1, 2, 5]);
    expect(merged[1]!.message?.delta).toBe('server-authoritative');
    expect(mergeTaskEvents(merged, event(5))).toBe(merged);
  });

  it('maps run terminal states from task events into the run cache', () => {
    const qc = new QueryClient();
    const original = [run('queued')];
    qc.setQueryData(['runs', 'i-1'], original);
    patchServerEvent(qc, { ...event(2), type: 'task:running' });
    expect(qc.getQueryData<AgentRunRow[]>(['runs', 'i-1'])![0]!.status).toBe('running');
    patchServerEvent(qc, { ...event(1), type: 'task:queued' });
    expect(qc.getQueryData<AgentRunRow[]>(['runs', 'i-1'])![0]!.status).toBe('running');
    patchServerEvent(qc, { ...event(3), type: 'task:completed' });
    expect(qc.getQueryData<AgentRunRow[]>(['runs', 'i-1'])![0]!.status).toBe('completed');
  });

  it('preserves live events while a REST query merges a stale run list', async () => {
    const qc = new QueryClient();
    const query = runsQueryOptions('i-1', () => Promise.resolve([run('queued')]));
    qc.setQueryData(query.queryKey, [{ ...run('running'), id: 'r-live' }, run('running')]);
    await qc.fetchQuery(query);
    expect(qc.getQueryData<AgentRunRow[]>(query.queryKey)!.map((item) => item.status)).toEqual(['running', 'queued']);
  });

  it('P2-10（5b7e70e9）：空缓存下 task:queued/running 先建 stub 行，终态不建；REST 并集回填完整字段', async () => {
    const qc = new QueryClient();
    patchServerEvent(qc, { ...event(1), type: 'task:queued' });
    const stubs = qc.getQueryData<AgentRunRow[]>(['runs', 'i-1'])!;
    expect(stubs).toHaveLength(1);
    expect(stubs[0]).toMatchObject({ id: 'r-1', status: 'queued', cli: '' });
    patchServerEvent(qc, { ...event(2), type: 'task:running' });
    expect(qc.getQueryData<AgentRunRow[]>(['runs', 'i-1'])![0]!.status).toBe('running');

    const backfill = runsQueryOptions('i-1', () => Promise.resolve([{ ...run('running'), cli: 'codex', prompt: 'task' }]));
    await qc.fetchQuery(backfill);
    expect(qc.getQueryData<AgentRunRow[]>(['runs', 'i-1'])![0]).toMatchObject({ cli: 'codex', prompt: 'task' });

    const empty = new QueryClient();
    patchServerEvent(empty, { ...event(1), type: 'task:failed' });
    expect(empty.getQueryData(['runs', 'i-1'])).toBeUndefined();
  });
});

const countsKey = ['issues', 'counts', ['ws-1']] as const;

describe('issue 事件与侧栏 counts 缓存', () => {
  it('新建卡：列表已加载但没有该卡 → 只加新状态', () => {
    const qc = new QueryClient();
    qc.setQueryData(['issues', 'ws-1'], [issue('i-1', 'a', 1)]);
    qc.setQueryData(countsKey, { 'ws-1': { 待规划: 1 } });
    patchServerEvent(qc, { type: 'issue.changed', issue: { ...issue('i-2', 'b', 2), status: '进行中' } });
    expect(qc.getQueryData(countsKey)).toEqual({ 'ws-1': { 待规划: 1, 进行中: 1 } });
  });

  it('状态变更：旧状态 -1、新状态 +1，看板与侧栏一致', () => {
    const qc = new QueryClient();
    const moved = issue('i-1', 'a', 1);
    qc.setQueryData(['issues', 'ws-1'], [moved, issue('i-2', 'b', 1)]);
    qc.setQueryData(countsKey, { 'ws-1': { 待规划: 2, 进行中: 0 } });
    patchServerEvent(qc, { type: 'issue.changed', issue: { ...moved, status: '进行中', updated_at: 2 } });
    expect(qc.getQueryData(countsKey)).toEqual({ 'ws-1': { 待规划: 1, 进行中: 1 } });
    expect(qc.getQueryData<Issue[]>(['issues', 'ws-1'])![0]!.status).toBe('进行中');
  });

  it('删除卡：按缓存里的旧状态 -1', () => {
    const qc = new QueryClient();
    qc.setQueryData(['issue', 'i-1'], { ...issue('i-1', 'a', 1), status: '已关闭' });
    qc.setQueryData(countsKey, { 'ws-1': { 待规划: 1, 已关闭: 1 } });
    patchServerEvent(qc, { type: 'issue.deleted', issue_id: 'i-1', workspace_id: 'ws-1' });
    expect(qc.getQueryData(countsKey)).toEqual({ 'ws-1': { 待规划: 1, 已关闭: 0 } });
  });

  it('旧状态未知（列表与详情都未缓存）→ 不做猜测性加减，兜底失效归 ws.ts 的 counts 前缀', () => {
    const qc = new QueryClient();
    qc.setQueryData(countsKey, { 'ws-1': { 待规划: 1 } });
    patchServerEvent(qc, { type: 'issue.changed', issue: { ...issue('i-9', 'x', 1), status: '进行中' } });
    expect(qc.getQueryData(countsKey)).toEqual({ 'ws-1': { 待规划: 1 } });
    expect(qc.getQueryState(countsKey)?.isInvalidated).toBe(false);
  });

  it('乱序旧帧不改计数（updated_at 守卫与列表写入同一条）', () => {
    const qc = new QueryClient();
    const current = { ...issue('i-1', 'a', 5), status: '进行中' };
    qc.setQueryData(['issues', 'ws-1'], [current]);
    qc.setQueryData(countsKey, { 'ws-1': { 进行中: 1 } });
    patchServerEvent(qc, { type: 'issue.changed', issue: { ...current, status: '待规划', updated_at: 4 } });
    expect(qc.getQueryData(countsKey)).toEqual({ 'ws-1': { 进行中: 1 } });
  });
});

/**
 * cca73f23：创建任务成功后看板不刷新。根因——writeIssue 对「列表已加载但没有该卡」
 * 的新建帧只更新 counts、不向列表追加，看板列（由列表驱动）保持空；唯一兜底的
 * ['issues',ws] 失效重取又会被 ws.ts 的 PERF-8 400ms 去重吞掉或撞上陈旧快照，
 * staleTime:Infinity 下不再自愈。修复：新建帧直接向列表 upsert。
 */
describe('新建卡列表追加（cca73f23）', () => {
  it('列表已加载但没有新卡 → issue.changed 把卡追加进列表，与 counts 同步', () => {
    const qc = new QueryClient();
    qc.setQueryData(['issues', 'ws-1'], [issue('i-1', 'a', 1)]);
    qc.setQueryData(countsKey, { 'ws-1': { 待规划: 1 } });
    patchServerEvent(qc, { type: 'issue.changed', issue: issue('i-2', 'b', 2) });
    const list = qc.getQueryData<Issue[]>(['issues', 'ws-1'])!;
    expect(list.map((i) => i.id)).toEqual(['i-1', 'i-2']);
    expect(qc.getQueryData(countsKey)).toEqual({ 'ws-1': { 待规划: 2 } });
  });

  it('属性不变量：任意已加载列表 + 任意新建卡 → 恰好追加一次且原成员全部保留', () => {
    for (let n = 0; n < 25; n += 1) {
      const qc = new QueryClient();
      const existing = Array.from({ length: n % 6 }, (_, k) => issue(`old-${k}`, `t${k}`, k + 1));
      qc.setQueryData(['issues', 'ws-1'], existing);
      const fresh = issue(`new-${n}`, `fresh-${n}`, 100 + n);
      patchServerEvent(qc, { type: 'issue.changed', issue: fresh });
      const list = qc.getQueryData<Issue[]>(['issues', 'ws-1'])!;
      expect(list.filter((i) => i.id === fresh.id)).toHaveLength(1);
      expect(list).toHaveLength(existing.length + 1);
      for (const old of existing) expect(list.some((i) => i.id === old.id)).toBe(true);
    }
  });

  it('重复帧：新卡已在列表 → 不重复追加', () => {
    const qc = new QueryClient();
    const fresh = issue('i-2', 'b', 2);
    qc.setQueryData(['issues', 'ws-1'], [issue('i-1', 'a', 1), fresh]);
    patchServerEvent(qc, { type: 'issue.changed', issue: fresh });
    expect(qc.getQueryData<Issue[]>(['issues', 'ws-1'])!.filter((i) => i.id === 'i-2')).toHaveLength(1);
  });

  it('列表未加载（无缓存）→ 不凭空造出部分列表', () => {
    const qc = new QueryClient();
    patchServerEvent(qc, { type: 'issue.changed', issue: issue('i-2', 'b', 2) });
    expect(qc.getQueryData(['issues', 'ws-1'])).toBeUndefined();
  });
});
