import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import type { Issue, ServerWsEvent, WsEvent } from '@agentboard/shared';
import { INVALIDATE_DEDUPE_MS, RECONNECT_MS, connectWs, eventToQueryKeys } from '../api/ws';
import { freezeIssueCache } from '../api/ws-updaters';

const issue: Issue = {
  id: 'i-1',
  workspace_id: 'ws-1',
  title: 't',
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
};

describe('eventToQueryKeys', () => {
  it('issue.changed → issues+workspace、counts 前缀、issue+id、依赖前缀与个人重点', () => {
    const event: WsEvent = { type: 'issue.changed', issue };
    expect(eventToQueryKeys(event)).toEqual([
      ['issues', 'ws-1'],
      ['issues', 'counts'],
      ['issue', 'i-1'],
      ['dependencies'],
      ['home', 'focus'],
      ['home', 'focus', 'candidates'],
    ]);
  });

  it('issue.deleted → issues+workspace、counts 前缀、issue+id 与依赖前缀', () => {
    const event: WsEvent = { type: 'issue.deleted', issue_id: 'i-1', workspace_id: 'ws-1' };
    expect(eventToQueryKeys(event)).toEqual([
      ['issues', 'ws-1'],
      ['issues', 'counts'],
      ['issue', 'i-1'],
      ['dependencies'],
    ]);
  });

  it('comment.added → comments+issue_id、issue+issue_id（不再全域失效 issues 列表，PERF-8）', () => {
    const event: WsEvent = {
      type: 'comment.added',
      comment: { id: 'c-1', issue_id: 'i-1', author: 'user', content: 'x', ts: 1 },
    };
    expect(eventToQueryKeys(event)).toEqual([
      ['comments', 'i-1'],
      ['issue', 'i-1'],
    ]);
    const imageEvent: WsEvent = {
      type: 'comment.added',
      comment: {
        id: 'c-image', issue_id: 'i-1', author: 'user', content: '', ts: 2,
        attachments: [{ id: 'a-1', file_name: 'a.png', mime_type: 'image/png', size_bytes: 8, url: '/a', delivery_state: 'pending' }],
      },
    };
    expect(eventToQueryKeys(imageEvent)).toContainEqual(['pending-attachments', 'i-1']);
  });

  it('comment.delivery.changed → comments 与待派发图片+issue_id', () => {
    const event: WsEvent = { type: 'comment.delivery.changed', issue_id: 'i-1', comment_ids: ['c-1'] };
    expect(eventToQueryKeys(event)).toEqual([['comments', 'i-1'], ['pending-attachments', 'i-1']]);
  });

  it('clis.changed → clis', () => {
    const event: WsEvent = {
      type: 'clis.changed',
      clis: [
        { id: 'dsh', displayName: 'DSH', installed: true, version: '0.2.1', supportsModelSelection: false },
      ],
    };
    expect(eventToQueryKeys(event)).toEqual([['clis']]);
  });

  it('knowledge.changed → 知识缓存前缀族', () => {
    const event: WsEvent = { type: 'knowledge.changed' };
    expect(eventToQueryKeys(event)).toEqual([['knowledge'], ['knowledge-graph'], ['knowledge-page'], ['knowledge-recent']]);
  });

  // RETIRE-CHAT / RETIRE-ACCOUNT：session.* / message.added / account.notice 已从
  // WsEvent / ServerWsEvent 联合类型移除，对应事件不再存在，用例随之删除。
});

describe('connectWs 失效去重（PERF-8）', () => {
  class FakeWebSocket {
    static instances: FakeWebSocket[] = [];
    onopen: (() => void) | null = null;
    onmessage: ((ev: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;

    constructor(public url: string) {
      FakeWebSocket.instances.push(this);
    }

    close(): void {
      /* no-op */
    }
  }

  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeWebSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function emit(frame: unknown): void {
    FakeWebSocket.instances[0]!.onmessage?.({ data: JSON.stringify(frame) });
  }

  function invalidatedKeys(calls: readonly unknown[][]): string[] {
    return calls.map(([arg]) =>
      JSON.stringify((arg as { queryKey: unknown[] }).queryKey),
    );
  }

  function setup() {
    const qc = new QueryClient();
    const spy = vi.spyOn(qc, 'invalidateQueries').mockResolvedValue(undefined as never);
    const dispose = connectWs({ queryClient: qc });
    return { spy, dispose };
  }

  it('一次写评论（comment.added + issue.changed）：不触达全域 issues，列表只失效一次', () => {
    const { spy, dispose } = setup();
    emit({ type: 'comment.added', comment: { id: 'c-1', issue_id: 'i-1', author: 'user', content: 'x', ts: 1 } });
    emit({ type: 'issue.changed', issue });

    const keys = invalidatedKeys(spy.mock.calls);
    expect(keys).not.toContain(JSON.stringify(['issues']));
    expect(keys.filter((k) => k === JSON.stringify(['issues', 'ws-1']))).toHaveLength(1);
    // 两个帧都指向 ['issue','i-1']，去重后只失效一次
    expect(keys.filter((k) => k === JSON.stringify(['issue', 'i-1']))).toHaveLength(1);
    // 侧栏计数：issue.changed 的载荷已就地加减，同时进失效链兜底
    expect(keys.filter((k) => k === JSON.stringify(['issues', 'counts']))).toHaveLength(1);
    dispose();
  });

  it('issue.changed 冻结 issues 列表时，个人重点仍进入失效链', () => {
    const qc = new QueryClient();
    const spy = vi.spyOn(qc, 'invalidateQueries').mockResolvedValue(undefined as never);
    const release = freezeIssueCache(qc, 'ws-1');
    const dispose = connectWs({ queryClient: qc });
    emit({ type: 'issue.changed', issue });

    const keys = invalidatedKeys(spy.mock.calls);
    expect(keys).not.toContain(JSON.stringify(['issues', 'ws-1']));
    expect(keys).toContain(JSON.stringify(['home', 'focus']));
    expect(keys).toContain(JSON.stringify(['home', 'focus', 'candidates']));
    dispose();
    release();
  });

  it('超过去重窗口后同一 key 再次失效（不吞掉真实的二次变更）', () => {
    let now = 1_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const { spy, dispose } = setup();

    emit({ type: 'issue.changed', issue });
    now += INVALIDATE_DEDUPE_MS;
    emit({ type: 'issue.changed', issue });

    const keys = invalidatedKeys(spy.mock.calls);
    expect(keys.filter((k) => k === JSON.stringify(['issues', 'ws-1']))).toHaveLength(2);
    dispose();
  });

  it('首连关闭后重连成功会刷新已缓存列表（弥补失败空窗）', async () => {
    vi.useFakeTimers();
    const qc = new QueryClient();
    qc.setQueryData(['issues', 'ws-1'], [issue]);
    const spy = vi.spyOn(qc, 'invalidateQueries').mockResolvedValue(undefined as never);
    const dispose = connectWs({ queryClient: qc });
    FakeWebSocket.instances[0]!.onclose?.(); // 首次握手失败，尚未 everConnected
    await vi.advanceTimersByTimeAsync(RECONNECT_MS);
    FakeWebSocket.instances[1]!.onopen?.();
    await vi.waitFor(() => expect(spy).toHaveBeenCalledWith({ queryKey: ['issues', 'ws-1'], exact: true }));
    dispose();
    vi.useRealTimers();
  });

  it('首次连接成功也刷新已缓存列表（旧 REST 快照自愈）', async () => {
    const qc = new QueryClient();
    qc.setQueryData(['issues', 'ws-1'], [issue]);
    const spy = vi.spyOn(qc, 'invalidateQueries').mockResolvedValue(undefined as never);
    const dispose = connectWs({ queryClient: qc });
    FakeWebSocket.instances[0]!.onopen?.();
    await vi.waitFor(() => expect(spy).toHaveBeenCalledWith({ queryKey: ['issues', 'ws-1'], exact: true }));
    dispose();
  });

  it('在线 task 批处理直接 patch；重连时全域失效（列表由独立 repair 路径处理）', async () => {
    vi.useFakeTimers();
    const qc = new QueryClient();
    const spy = vi.spyOn(qc, 'invalidateQueries').mockResolvedValue(undefined as never);
    qc.setQueryData(['run-events', 'r-1'], []);
    qc.setQueryData(['issues', 'ws-1'], [issue]);
    const dispose = connectWs({ queryClient: qc });
    FakeWebSocket.instances[0]!.onopen?.();
    await vi.waitFor(() => expect(spy).toHaveBeenCalledWith({ queryKey: ['issues', 'ws-1'], exact: true }));
    spy.mockClear();
    emit({ type: 'task:message', workspace_id: 'ws-1', issue_id: 'i-1', run_id: 'r-1', session_id: 's-1', seq: 5, message: { type: 'text', delta: 'new' } });
    emit({ type: 'task:message', workspace_id: 'ws-1', issue_id: 'i-1', run_id: 'r-1', session_id: 's-1', seq: 3, message: { type: 'text', delta: 'old' } });
    await vi.advanceTimersByTimeAsync(150);
    expect(spy).not.toHaveBeenCalled();
    expect(qc.getQueryData<Array<{ seq: number }>>(['run-events', 'r-1'])!.map((item) => item.seq)).toEqual([3, 5]);
    FakeWebSocket.instances[0]!.onclose?.();
    await vi.advanceTimersByTimeAsync(2000);
    FakeWebSocket.instances[1]!.onopen?.();
    expect(spy).toHaveBeenCalledWith({ predicate: expect.any(Function) });
    dispose();
    vi.useRealTimers();
  });
});

/**
 * 类型护栏：`ServerWsEvent['type']` 的每个取值都必须出现在这个夹具里。
 *
 * `satisfies Record<ServerWsEvent['type'], …>` 在编译期强制键集与联合类型一致——
 * 以后谁往 `ServerWsEvent` 加事件却忘了在 `eventToQueryKeys` 里显式加 case，
 * 这里会先报「缺少属性 <新事件>」，而不是等到运行时才发现缓存没刷新。
 * 运行时再把每个 type 真跑一遍，断言不抛错、返回二维数组。
 */
const EVENT_FIXTURES = {
  'issue.changed': { type: 'issue.changed', issue },
  'issue.deleted': { type: 'issue.deleted', issue_id: 'i-1', workspace_id: 'ws-1' },
  'comment.added': {
    type: 'comment.added',
    comment: { id: 'c-1', issue_id: 'i-1', author: 'user', content: 'x', ts: 1 },
  },
  'comment.delivery.changed': { type: 'comment.delivery.changed', issue_id: 'i-1', comment_ids: [] },
  'supplement.changed': { type: 'supplement.changed', issue_id: 'i-1', comment_ids: [] },
  'clis.changed': { type: 'clis.changed', clis: [] },
  'knowledge.changed': { type: 'knowledge.changed' },
  'decision.grace_started': {
    type: 'decision.grace_started',
    workspace_id: 'ws-1',
    issue_id: 'i-1',
    decision_id: 'd-1',
    state: 'grace',
  },
  'decision.answered': {
    type: 'decision.answered',
    workspace_id: 'ws-1',
    issue_id: 'i-1',
    decision_id: 'd-1',
    state: 'answered',
  },
  'decision.expired': {
    type: 'decision.expired',
    workspace_id: 'ws-1',
    issue_id: 'i-1',
    decision_id: 'd-1',
    state: 'open',
  },
  'decision.revised': {
    type: 'decision.revised',
    workspace_id: 'ws-1',
    issue_id: 'i-1',
    decision_id: 'd-1',
    state: 'answered',
  },
  'decision.withdrawn': {
    type: 'decision.withdrawn',
    workspace_id: 'ws-1',
    issue_id: 'i-1',
    decision_id: 'd-1',
    state: 'withdrawn',
  },
  'decision.extended': {
    type: 'decision.extended',
    workspace_id: 'ws-1',
    issue_id: 'i-1',
    decision_id: 'd-1',
    state: 'grace',
    grace_until: 2,
    extended_seconds: 60,
    extension_count: 1,
  },
  'decision.undone': {
    type: 'decision.undone',
    workspace_id: 'ws-1',
    issue_id: 'i-1',
    decision_id: 'd-1',
    state: 'grace',
    reverted_to: 'grace',
    last_undone_revision: 1,
    undo_deadline_at: 2,
  },
  'issue.stop_requested': {
    type: 'issue.stop_requested',
    workspace_id: 'ws-1',
    issue_id: 'i-1',
    decision_id: 'd-1',
    state: 'open',
    reason: 'grace_expired',
  },
  'task:queued': { type: 'task:queued', workspace_id: 'ws-1', issue_id: 'i-1', run_id: 'r-1', session_id: 's-1', seq: 1 },
  'task:running': { type: 'task:running', workspace_id: 'ws-1', issue_id: 'i-1', run_id: 'r-1', session_id: 's-1', seq: 2 },
  'task:message': {
    type: 'task:message',
    workspace_id: 'ws-1',
    issue_id: 'i-1',
    run_id: 'r-1',
    session_id: 's-1',
    seq: 3,
    message: { type: 'text', delta: '你好' },
  },
  'task:completed': { type: 'task:completed', workspace_id: 'ws-1', issue_id: 'i-1', run_id: 'r-1', session_id: 's-1', seq: 4 },
  'task:failed': { type: 'task:failed', workspace_id: 'ws-1', issue_id: 'i-1', run_id: 'r-1', session_id: 's-1', seq: 5 },
  'task:cancelled': { type: 'task:cancelled', workspace_id: 'ws-1', issue_id: 'i-1', run_id: 'r-1', session_id: 's-1', seq: 6 },
  'chat:message': {
    type: 'chat:message',
    workspace_id: 'ws-1',
    chat_session_id: 'cs-1',
    run_id: 'r-1',
    message: { type: 'text', delta: '你好' },
  },
  'chat:status': { type: 'chat:status', workspace_id: 'ws-1', chat_session_id: 'cs-1', run_id: 'r-1', status: 'completed' },
} satisfies Record<ServerWsEvent['type'], ServerWsEvent>;

describe('eventToQueryKeys 类型护栏', () => {
  it('ServerWsEvent 每个 type 都跑一遍：不抛错且返回二维数组', () => {
    for (const [type, event] of Object.entries(EVENT_FIXTURES)) {
      expect(event.type).toBe(type);
      const keys = eventToQueryKeys(event);
      expect(Array.isArray(keys)).toBe(true);
      for (const key of keys) expect(Array.isArray(key)).toBe(true);
    }
  });

  it('夹具覆盖 ServerWsEvent 的全部 type（缺键由 satisfies 编译期拦截）', () => {
    // RETIRE-CHAT / RETIRE-ACCOUNT：session.* / message.added / account.notice / team_update 移除后共 13 类；
    // knowledge.changed 加入后 14 类；P0-4 task:* 事件族 6 类加入后 20 类；P1-7 supplement.changed 加入后 21 类；
    // chat 会话域（卡 3699c9e5 建，卡 77d1a6b5 改名）chat:message/chat:status 加入后 23 类
    expect(Object.keys(EVENT_FIXTURES)).toHaveLength(23);
  });

  it('task:* 事件族由 WS 直接写缓存，不再失效重取', () => {
    expect(eventToQueryKeys({ type: 'task:queued', workspace_id: 'ws-1', issue_id: 'i-1', run_id: 'r-1', session_id: 's-1', seq: 1 }))
      .toEqual([]);
    expect(eventToQueryKeys({ type: 'task:completed', workspace_id: 'ws-1', issue_id: 'i-1', run_id: 'r-1', session_id: 's-1', seq: 4 }))
      .toEqual([]);
  });
});
