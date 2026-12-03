/**
 * P0-4（卡 f905a47e）：run 事件流写入器（session_event 唯一写入方）。
 *
 * 参考 multica daemon.go:185/:10724：缓冲首事件立即落库，窗口内其余事件 150ms 批量 flush；
 * seq 按会话单调递增（进程内计数，起步 MAX(seq)+1），INSERT OR IGNORE 幂等去重。
 * WS 帧在 append 时立即广播（不等待落库）；终态事件前调用 flush 保证回放先于终态行可见。
 */
import type { Db } from '../db/connection.js';
import type { TaskEvent } from '@agentboard/shared';

const FLUSH_MS = 150;

export interface RunEventSink {
  /** 分配 seq、立即广播 WS 帧、按缓冲策略落库；返回带 seq 的完整事件 */
  append(rdb: Db, event: Omit<TaskEvent, 'seq'>): TaskEvent;
  /** 写尽缓冲（终态事件前调用） */
  flush(): void;
  /** 幂等直写（不分配 seq、不广播）：重复上报同 (session_id, seq) 靠 INSERT OR IGNORE 去重 */
  record(rdb: Db, event: TaskEvent): void;
}

interface BufferedEvent { rdb: Db; event: TaskEvent }

export function createRunEventSink(broadcast: (event: TaskEvent) => void): RunEventSink {
  const nextSeqBySession = new Map<string, number>();
  let pending: BufferedEvent[] = [];
  let timer: NodeJS.Timeout | null = null;
  let lastFlushAt = 0;

  function record(rdb: Db, event: TaskEvent): void {
    try {
      rdb.prepare(
        `INSERT OR IGNORE INTO session_event (session_id, seq, type, payload, created_at) VALUES (?, ?, ?, ?, ?)`,
      ).run(event.session_id, event.seq, event.type, JSON.stringify(event), event.created_at ?? Date.now());
    } catch {
      // 会话已被删除等场景：落库尽力而为（与 taskQueue 终态回写的容错口径一致），广播已发出
    }
  }

  function flush(): void {
    if (timer !== null) { clearTimeout(timer); timer = null; }
    const batch = pending;
    pending = [];
    for (const buffered of batch) record(buffered.rdb, buffered.event);
    if (batch.length > 0) lastFlushAt = Date.now();
  }

  function append(rdb: Db, event: Omit<TaskEvent, 'seq'>): TaskEvent {
    let next = nextSeqBySession.get(event.session_id);
    if (next === undefined) {
      const row = rdb.prepare('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM session_event WHERE session_id = ?')
        .get(event.session_id) as { max_seq: number };
      next = row.max_seq + 1;
    }
    nextSeqBySession.set(event.session_id, next + 1);
    const full = { ...event, created_at: Date.now(), seq: next } as TaskEvent;
    broadcast(full);
    const buffered = { rdb, event: full };
    if (pending.length === 0 && timer === null && Date.now() - lastFlushAt >= FLUSH_MS) {
      record(rdb, full); // 首事件立即落库（daemon.go:185 语义）
      lastFlushAt = Date.now();
      return full;
    }
    pending.push(buffered);
    if (timer === null) {
      timer = setTimeout(() => { timer = null; flush(); }, FLUSH_MS);
      timer.unref();
    }
    return full;
  }

  return { append, flush, record };
}
