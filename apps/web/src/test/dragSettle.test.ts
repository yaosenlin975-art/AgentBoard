/**
 * P3-14（卡 8005fefa）：拖拽沉降冻结层。
 * 拖拽/沉降期间 WS issue.changed 不得覆盖本地乐观移动（缓存 patch 与失效重取两路都要挡）；
 * release 后挂起帧按序回放，服务端顺序生效。
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import type { Issue, ServerWsEvent } from '@agentboard/shared';
import { connectWs } from '../api/ws';
import { freezeIssueCache, isIssueListFrozen, patchServerEvent } from '../api/ws-updaters';
import { commitDrop, resolveDrop } from '../lib/dnd';

/** 与 board.test.tsx 同款夹具：待规划 a(0) b(1000) c(2000)；待验收 x(0)；进行中 z 占用 */
const dndIssues: Issue[] = ([
  ['a', {}], ['b', { sort_order: 1000 }], ['c', { sort_order: 2000 }],
  ['x', { status: '待验收', sort_order: 0 }],
  ['z', { status: '进行中', sort_order: 0, claimed_by: 'agent:codex', claimed_at: 1, session_id: 's1' }],
] as const).map(([id, overrides]) => ({
  id,
  workspace_id: 'ws-1',
  title: `任务${id}`,
  description: '',
  priority: '中',
  labels: [],
  status: '待规划',
  sort_order: 0,
  parent_issue_id: null,
  claimed_by: null,
  claimed_at: null,
  session_id: null,
  comment_count: 0,
  created_at: 1,
  updated_at: 1,
  ...overrides,
}));

function issue(id: string, over: Partial<Issue> = {}): Issue {
  return { ...dndIssues.find((i) => i.id === id)!, ...over };
}

describe('拖拽沉降冻结层（P3-14）', () => {
  const queryKey = ['issues', 'ws-1'];

  let qc: QueryClient;
  beforeEach(() => {
    qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(queryKey, dndIssues);
  });
  afterEach(() => vi.restoreAllMocks());

  it('冻结期 WS issue.changed 不写列表缓存：本地乐观顺序不变', () => {
    const release = freezeIssueCache(qc, 'ws-1');
    expect(isIssueListFrozen(queryKey)).toBe(true);

    patchServerEvent(qc, { type: 'issue.changed', issue: issue('a', { status: '进行中', sort_order: 9000, updated_at: 9 }) });

    const cached = qc.getQueryData<Issue[]>(queryKey)!.find((i) => i.id === 'a')!;
    expect(cached.status).toBe('待规划'); // 本地顺序原样，未被服务端旧态打翻
    expect(cached.sort_order).toBe(0);
    release();
  });

  it('release 后挂起帧按序回放：服务端顺序生效', () => {
    const release = freezeIssueCache(qc, 'ws-1');
    patchServerEvent(qc, { type: 'issue.changed', issue: issue('a', { status: '进行中', sort_order: 9000, updated_at: 9 }) });
    release();
    expect(isIssueListFrozen(queryKey)).toBe(false);

    const cached = qc.getQueryData<Issue[]>(queryKey)!.find((i) => i.id === 'a')!;
    expect(cached.status).toBe('进行中');
    expect(cached.sort_order).toBe(9000);

    // release 后恢复正常：后续帧直接生效
    patchServerEvent(qc, { type: 'issue.changed', issue: issue('a', { status: '已关闭', sort_order: 0, updated_at: 10 }) });
    expect(qc.getQueryData<Issue[]>(queryKey)!.find((i) => i.id === 'a')!.status).toBe('已关闭');
  });

  it('验收 ① 完整流：冻结 → commitDrop 乐观移动 → WS issue.changed 注入 → 顺序不变 → 沉降 release → 服务端生效', async () => {
    const release = freezeIssueCache(qc, 'ws-1');
    const drop = resolveDrop(dndIssues, 'a', 'x')!;
    expect(drop).toEqual({ id: 'a', patch: { status: '待验收', sort_order: -1000 } });
    commitDrop({
      queryClient: qc,
      queryKey,
      drop,
      patchIssue: () => Promise.resolve(issue('a', { status: '待验收', sort_order: -1000, updated_at: 99 })),
    });

    // PATCH 在途，同批 WS 帧带着服务端当前（尚旧）的顺序进来
    patchServerEvent(qc, { type: 'issue.changed', issue: issue('a', { status: '待规划', sort_order: 0, updated_at: 98 }) });
    let cached = qc.getQueryData<Issue[]>(queryKey)!.find((i) => i.id === 'a')!;
    expect(cached.status).toBe('待验收'); // 乐观移动未被 WS 打翻
    expect(cached.sort_order).toBe(-1000);

    // 沉降释放：PATCH 响应 + 挂起帧回放，最终以服务端为准
    release();
    await vi.waitFor(() => expect(qc.getQueryData<Issue[]>(queryKey)!.find((i) => i.id === 'a')!.updated_at).toBe(99));
    cached = qc.getQueryData<Issue[]>(queryKey)!.find((i) => i.id === 'a')!;
    expect(cached.status).toBe('待验收');
    expect(cached.sort_order).toBe(-1000);
  });

  it('冻结期 ws.ts 失效兜底也跳过该 key（重取同样会打翻乐观顺序）', () => {
    class FakeWebSocket {
      static instances: FakeWebSocket[] = [];
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      constructor(public url: string) { FakeWebSocket.instances.push(this); }
      close(): void { /* no-op */ }
    }
    vi.stubGlobal('WebSocket', FakeWebSocket);
    try {
      const spy = vi.spyOn(qc, 'invalidateQueries').mockResolvedValue(undefined as never);
      const release = freezeIssueCache(qc, 'ws-1');
      const dispose = connectWs({ queryClient: qc });
      const frame: ServerWsEvent = { type: 'issue.changed', issue: issue('a', { sort_order: 9000, updated_at: 9 }) };
      FakeWebSocket.instances[0]!.onmessage?.({ data: JSON.stringify(frame) });

      expect(spy.mock.calls.map((c) => JSON.stringify((c[0] as { queryKey: unknown[] }).queryKey)))
        .not.toContain(JSON.stringify(queryKey));

      release();
      dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('release 引用计数：连续两次拖拽共享队列，最后一次 release 才回放', () => {
    const release1 = freezeIssueCache(qc, 'ws-1');
    const release2 = freezeIssueCache(qc, 'ws-1');
    patchServerEvent(qc, { type: 'issue.changed', issue: issue('a', { sort_order: 9000, updated_at: 9 }) });

    release1();
    expect(qc.getQueryData<Issue[]>(queryKey)!.find((i) => i.id === 'a')!.sort_order).toBe(0); // 仍在冻结
    release2();
    expect(qc.getQueryData<Issue[]>(queryKey)!.find((i) => i.id === 'a')!.sort_order).toBe(9000);
  });
});
