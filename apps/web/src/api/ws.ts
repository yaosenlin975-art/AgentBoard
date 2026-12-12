/**
 * 浏览器 WebSocket 连接 /ws（dev 经 Vite 代理，prod 由 server 同源托管）。
 * 断线 2s 重连；每条消息一个 JSON 事件（容忍一行一事件的多行拼接）。
 */
import type { ServerWsEvent } from '@agentboard/shared';
import type { QueryClient } from '@tanstack/react-query';
import type { WsStatus } from '../state/appStore';
import { HOME_FOCUS_EVENT_KEYS } from './homeFocusKeys';
import { isIssueListFrozen, patchServerEvent, refreshIssueList } from './ws-updaters';

export const RECONNECT_MS = 2000;

/**
 * P3-13：task:* 帧的 patch 批处理窗口。首帧立即写缓存（不阻塞渲染），
 * 窗口内的后续帧合并成一次 flush；帧本身经 mergeTaskEvents 按 seq 折叠，
 * 批处理只减少 setQueryData 调度次数，不改变合并语义。
 */
export const TASK_BATCH_MS = 150;

/**
 * PERF-8：同一 query key 在该窗口内的重复失效合并为一次。
 * 服务端一次写操作会连发 `comment.added` + `issue.changed`，两者都会命中 `['issue', id]`；
 * 评论批量的多帧也会反复命中同一个列表前缀。400ms 内的重复失效不再调用 invalidateQueries。
 */
export const INVALIDATE_DEDUPE_MS = 400;

/**
 * 前端按服务端实际广播的联合类型收事件（`ServerWsEvent`）。
 * RETIRE-CHAT：session.* / message.added / team_update 事件已随聊天与专家团下线，
 * 服务端不再广播；shared 类型清理归 ee9f1bd8，此处未显式列出的类型走 default 不失效。
 */
export function eventToQueryKeys(event: ServerWsEvent): unknown[][] {
  switch (event.type) {
    case 'issue.changed':
      return [
        ['issues', event.issue.workspace_id],
        // 侧栏状态计数：ws-updaters 已按载荷就地加减，这里再按前缀失效兜底
        // （旧状态未知、乱序帧等算不出增量的情形），PERF-8 去重窗口把连发事件合并成一次聚合请求。
        ['issues', 'counts'],
        ['issue', event.issue.id],
        // 依赖区（blocker 状态、被阻塞者增减）按前缀失效；不新增 WS 事件类型（设计 §17 末条）
        ['dependencies'],
        // 个人重点由服务端按 issue 状态/归属重读；关闭、废弃、失权都会从列表退出。
        ...HOME_FOCUS_EVENT_KEYS,
      ];
    case 'issue.deleted':
      return [
        ['issues', event.workspace_id],
        ['issues', 'counts'],
        ['issue', event.issue_id],
        ['dependencies'],
      ];
    case 'comment.added':
      // PERF-8：载荷无 workspace_id，无法定位到具体列表 → 只失效评论/详情相关 key，不再全域失效 ['issues']。
      // 列表与 counts 的刷新由服务端同批发送的 `issue.changed`（带 workspace_id）负责，粒度正确。
      // 详情 issue 对象含 comment_count，一并精确失效
      return [
        ['comments', event.comment.issue_id],
        ['issue', event.comment.issue_id],
        ...(event.comment.attachments?.length ? [['pending-attachments', event.comment.issue_id]] : []),
      ];
    case 'comment.delivery.changed':
      return [['comments', event.issue_id], ['pending-attachments', event.issue_id]];
    case 'supplement.changed':
      // P1-7（卡 77a8bc15）：steer 回执变化 → 刷新回执列表（SteerBadge 状态）
      return [['supplements', event.issue_id]];
    case 'clis.changed':
      return [['clis']];
    case 'knowledge.changed':
      // 知识写端点（create/revise/action/rename/import）成功后广播；前缀族覆盖列表/星图/详情/最近页缓存
      return [['knowledge'], ['knowledge-graph'], ['knowledge-page'], ['knowledge-recent']];
    case 'decision.grace_started':
    case 'decision.answered':
    case 'decision.expired':
    case 'decision.revised':
    case 'decision.withdrawn':
    case 'issue.stop_requested':
      // DEC-3：决策事件已进入 `ServerWsEvent`（服务端可广播）；前端待决策视图/通知归 DEC-6/DEC-7 消费，
      // 当前无对应查询需失效，返回空列表。
      return [];
    case 'task:queued':
    case 'task:running':
    case 'task:message':
    case 'task:completed':
    case 'task:failed':
    case 'task:cancelled':
      // P3-13：run 执行事件族直接 patch 缓存（handleEvent 走 150ms 批处理），
      // 不再失效重取；防乱序合并与状态投影归 ws-updaters。
      return [];
    case 'chat:message':
      // chat 会话域：流式增量直接写 live 行缓存，无需失效
      return [];
    case 'chat:status':
      // 终态：REST 消息列表回填（含 assistant 行）交给失效兜底重取
      return [['chat-messages', event.chat_session_id]];
    default:
      // 新增 `ServerWsEvent` 类型默认不做缓存失效，确实需要刷新查询的必须在上方显式加 case。
      // 本分支同时保证穷尽 switch 不因联合类型扩展而失去出口（TS2366 已复发两次：decision.*、session.paused/resumed）。
      // RETIRE-CHAT：session.* / message.added / team_update 不再广播，落到本分支即「不失效任何查询」。
      // 显式处理清单的完整性由 test/ws.test.ts 的事件夹具约束（Record<ServerWsEvent['type'], …> 缺键即编译失败）。
      return [];
  }
}

export interface ConnectWsOptions {
  queryClient: QueryClient;
  onEvent?: (event: ServerWsEvent) => void;
  onStatus?: (status: WsStatus) => void;
}

/** 连接 /ws 并自动失效受影响查询；返回清理函数 */
export function connectWs(options: ConnectWsOptions): () => void {
  const { queryClient, onEvent, onStatus } = options;
  let closedByUs = false;
  let ws: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  /** PERF-8：key → 上次失效时间戳；400ms 内的重复失效直接跳过 */
  const lastInvalidatedAt = new Map<string, number>();
  /** P3-13：task:* 帧 150ms 批处理缓冲与计时器 */
  let taskBuffer: ServerWsEvent[] = [];
  let taskTimer: ReturnType<typeof setTimeout> | null = null;
  /** P3-13：是否成功连接过；断线后的重连成功需全量失效补回丢失帧 */
  let everConnected = false;

  const flushTaskBuffer = (): void => {
    taskTimer = null;
    const batch = taskBuffer;
    taskBuffer = [];
    for (const event of batch) patchServerEvent(queryClient, event);
  };

  const shouldInvalidate = (key: unknown[]): boolean => {
    const id = JSON.stringify(key);
    const now = Date.now();
    const last = lastInvalidatedAt.get(id);
    if (last !== undefined && now - last < INVALIDATE_DEDUPE_MS) return false;
    if (lastInvalidatedAt.size >= 500) {
      for (const [staleId, at] of lastInvalidatedAt) {
        if (now - at >= INVALIDATE_DEDUPE_MS) lastInvalidatedAt.delete(staleId);
      }
    }
    lastInvalidatedAt.set(id, now);
    return true;
  };

  const handleEvent = (event: ServerWsEvent): void => {
    onEvent?.(event);
    // P3-13：task:* 帧直接 patch 缓存（不再失效重取），150ms 批处理合并 flush；
    // eventToQueryKeys 对 task 返回 []，此处无需再走失效路径。
    if (event.type.startsWith('task:')) {
      taskBuffer.push(event);
      if (taskTimer === null) taskTimer = setTimeout(flushTaskBuffer, TASK_BATCH_MS);
      return;
    }
    // 其余事件：先直接 patch（界面立即更新），再对 patch 覆盖不到的 key 失效兜底。
    // P3-14：拖拽沉降冻结期跳过 `['issues', wsId]` 失效（挂起的帧在 release 时回放）。
    patchServerEvent(queryClient, event);
    for (const key of eventToQueryKeys(event)) {
      if (isIssueListFrozen(key)) continue;
      if (!shouldInvalidate(key)) continue;
      void queryClient.invalidateQueries({ queryKey: key });
    }
  };

  const handleMessage = (raw: unknown): void => {
    for (const line of String(raw).split('\n')) {
      const text = line.trim();
      if (text === '') continue;
      try {
        handleEvent(JSON.parse(text) as ServerWsEvent);
      } catch {
        // 非 JSON 行忽略
      }
    }
  };

  const open = (): void => {
    if (closedByUs) return;
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    onStatus?.('connecting');
    try {
      ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
    } catch {
      onStatus?.('closed');
      reconnectTimer = setTimeout(open, RECONNECT_MS);
      return;
    }
    ws.onopen = () => {
      onStatus?.('open');
      // Even first success may follow failed attempts / an old REST snapshot.
      // Repair issue lists separately so reconnect never overwrites a frozen drag.
      for (const query of queryClient.getQueryCache().findAll({ queryKey: ['issues'] })) {
        const key = query.queryKey;
        if (key.length === 2 && typeof key[1] === 'string' && key[1] !== 'counts') {
          refreshIssueList(queryClient, key[1]);
        }
      }
      if (everConnected) void queryClient.invalidateQueries({
        predicate: query => query.queryKey[0] !== 'issues' || query.queryKey[1] === 'counts',
      });
      everConnected = true;
    };
    ws.onmessage = (ev) => handleMessage(ev.data);
    // onerror 后必然跟随 onclose，重连统一在 onclose 处理
    ws.onclose = () => {
      onStatus?.('closed');
      if (!closedByUs) reconnectTimer = setTimeout(open, RECONNECT_MS);
    };
  };

  open();

  return () => {
    closedByUs = true;
    if (reconnectTimer !== null) clearTimeout(reconnectTimer);
    if (taskTimer !== null) { clearTimeout(taskTimer); taskTimer = null; }
    ws?.close();
  };
}
