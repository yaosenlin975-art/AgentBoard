/**
 * LEASE-EXPIRY：租约过期自动释放（周期扫描 + 15 分钟固定宽限期）。
 *
 * 用户最关心**误释放**，所以每条用例都正反两面：
 * 1. 过期 + 宽限期已过 → 回「待规划」、清占用、`claim_fence+1`、system 评论、`issue_git_baseline` 保留；
 * 2. 宽限期内 / 边界值 / 心跳续租后 / 无租约 / 无主卡 / grace 决策卡 / open 决策卡 → **一个都不许释放**；
 * 3. 中心库与工作区库两侧都扫（`sweepExpiredLeasesOnce` 注入两库 + 真实服务 `main()` 集成）；
 * 4. 真实服务：ticker 真跑（启动一轮 + 周期），心跳保活不被释放。
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from './helpers.js';
import { openDb, type Db } from '../src/db/connection.js';
import { initSchema } from '../src/db/schema.js';
import { configDir, defaultDbPath } from '../src/config.js';
import { workspaceDbPath, workspaceStateDir } from '../src/db/resolver.js';
import { createWorkspace } from '../src/db/repos/workspace.js';
import { createIssue } from '../src/db/repos/issue.js';
import { listCommentsByIssue } from '../src/db/repos/comment.js';
import { claimIssue, doneIssue, heartbeatClaim } from '../src/services/claim.js';
import { createPendingDecision } from '../src/services/decision.js';
import {
  LEASE_EXPIRY_GRACE_MS,
  releaseExpiredLeases,
  releaseExpiredLeasesInDb,
} from '../src/services/releaseRunning.js';
import {
  LEASE_SWEEP_INTERVAL_MS,
  startLeaseExpirySweep,
  sweepExpiredLeasesOnce,
} from '../src/services/leaseExpirySweep.js';
import { main, type StartedServer } from '../src/index.js';

vi.mock('../src/services/cliDetect.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/services/cliDetect.js')>(),
  refreshClis: async () => [],
}));

const MINUTE = 60_000;

interface LeaseRow {
  status: string;
  claimed_by: string | null;
  claimed_at: number | null;
  claim_lease_until: number | null;
  last_heartbeat_at: number | null;
  session_id: string | null;
  claim_fence: number;
}

function rowOf(db: Db, id: string): LeaseRow {
  return db.prepare(
    `SELECT status, claimed_by, claimed_at, claim_lease_until, last_heartbeat_at, session_id, claim_fence
     FROM issue WHERE id=?`,
  ).get(id) as LeaseRow;
}

/** 领取一张卡并把租约拨到指定时刻（null = 无租约存量占用） */
function seedClaimed(db: Db, workspaceId: string, title: string, agent: string, leaseUntil: number | null): { id: string; fence: number } {
  const issue = createIssue(db, { workspace_id: workspaceId, title });
  const claimed = claimIssue(db, issue.id, agent, null);
  db.prepare('UPDATE issue SET claim_lease_until=? WHERE id=?').run(leaseUntil, issue.id);
  return { id: issue.id, fence: claimed.claim_fence };
}

function insertBaseline(db: Db, issueId: string, workspaceId: string): void {
  db.prepare(
    `INSERT INTO issue_git_baseline (issue_id, workspace_id, head_sha, paths_json, file_count, captured_at, claimed_by)
     VALUES (?, ?, 'head-sha', '{}', 0, ?, 'previous-owner')`,
  ).run(issueId, workspaceId, Date.now());
}

describe('releaseExpiredLeases（内核：过期 + 15 分钟宽限期）', () => {
  let t: TestDb;
  let ws: string;

  beforeEach(() => {
    t = createTestDb();
    ws = createWorkspace(t.db, { name: 'ws', path: join(tmpdir(), 'ab-lease-ws') }).id;
  });

  afterEach(() => {
    t.cleanup();
  });

  it('过期且宽限期已过：回待规划、清占用、fence+1、只写一条 system 评论、保留 git 基线', async () => {
    const now = Date.now();
    const { id, fence } = seedClaimed(t.db, ws, '死掉的占用', 'agent-dead', now - LEASE_EXPIRY_GRACE_MS - 1);
    insertBaseline(t.db, id, ws);

    const released = releaseExpiredLeases(t.db, ws, now);
    expect(released.map((issue) => issue.id)).toEqual([id]);

    expect(rowOf(t.db, id)).toMatchObject({
      status: '待规划',
      claimed_by: null,
      claimed_at: null,
      claim_lease_until: null,
      last_heartbeat_at: null,
      session_id: null,
      claim_fence: fence + 1,
    });

    const system = listCommentsByIssue(t.db, id).filter((comment) => comment.author === 'system');
    expect(system).toHaveLength(1);
    expect(system[0]!.content).toContain('租约');
    expect(system[0]!.content).toContain('宽限期');
    expect(system[0]!.content).toContain('agent-dead');

    // 基线保留：接手者/原代次仍能按基线判断本卡改动范围
    const baseline = t.db.prepare('SELECT COUNT(*) AS n FROM issue_git_baseline WHERE issue_id=?').get(id) as { n: number };
    expect(baseline.n).toBe(1);

    // 旧代次立刻失效（防止死掉的 agent 事后收尾）
    await expect(doneIssue(t.db, id, 'agent-dead', undefined, fence)).rejects.toMatchObject({ status: 409, code: 'STALE_FENCE' });
    // 再扫一轮：无可释放（幂等）
    expect(releaseExpiredLeases(t.db, ws, now)).toEqual([]);
  });

  it('租约已过期但仍在 15 分钟宽限期内：不释放', () => {
    const now = Date.now();
    const { id, fence } = seedClaimed(t.db, ws, '宽限期内', 'agent-alive', now - LEASE_EXPIRY_GRACE_MS + 1);
    const before = rowOf(t.db, id);

    expect(releaseExpiredLeases(t.db, ws, now)).toEqual([]);
    expect(rowOf(t.db, id)).toEqual(before);
    expect(rowOf(t.db, id).claim_fence).toBe(fence);
    expect(listCommentsByIssue(t.db, id).filter((comment) => comment.author === 'system')).toHaveLength(0);
  });

  it('边界：租约到期 + 宽限期恰等于 now 不算过期（严格小于才释放）', () => {
    const now = Date.now();
    const { id } = seedClaimed(t.db, ws, '边界卡', 'agent-edge', now - LEASE_EXPIRY_GRACE_MS);
    expect(releaseExpiredLeases(t.db, ws, now)).toEqual([]);
    expect(rowOf(t.db, id).claimed_by).toBe('agent-edge');
    // 再过 1ms 才释放
    expect(releaseExpiredLeases(t.db, ws, now + 1).map((issue) => issue.id)).toEqual([id]);
  });

  it('回归：宽限期内心跳续租后不再被释放', () => {
    const now = Date.now();
    const { id } = seedClaimed(t.db, ws, '心跳保活', 'agent-beat', now - LEASE_EXPIRY_GRACE_MS + 1);
    heartbeatClaim(t.db, id, 'agent-beat');
    // 续租后租约 = 真实 now + 租约窗；用「续租时刻 + 宽限期 - 1」扫描仍在保护期内
    expect(releaseExpiredLeases(t.db, ws, Date.now() + LEASE_EXPIRY_GRACE_MS - 1)).toEqual([]);
    expect(rowOf(t.db, id).claimed_by).toBe('agent-beat');
  });

  it('无租约的存量占用、无主进行中卡、非进行中卡：一律不碰', () => {
    const now = Date.now();
    const legacy = seedClaimed(t.db, ws, '无租约存量', 'agent-legacy', null);
    const orphanIssue = createIssue(t.db, { workspace_id: ws, title: '无主进行中' });
    t.db.prepare("UPDATE issue SET status='进行中', updated_at=? WHERE id=?").run(now - 60 * MINUTE, orphanIssue.id);
    const planning = createIssue(t.db, { workspace_id: ws, title: '待规划' });

    expect(releaseExpiredLeases(t.db, ws, now + 10 * LEASE_EXPIRY_GRACE_MS)).toEqual([]);
    expect(rowOf(t.db, legacy.id).claimed_by).toBe('agent-legacy');
    expect(rowOf(t.db, orphanIssue.id)).toMatchObject({ status: '进行中', claimed_by: null });
    expect(rowOf(t.db, planning.id).status).toBe('待规划');
  });

  it('DEC-2：grace / open 在途决策卡即使租约过期也不释放', () => {
    const now = Date.now();
    const expiredLease = now - LEASE_EXPIRY_GRACE_MS - 1;
    const graceCard = seedClaimed(t.db, ws, '宽限决策', 'agent-grace', expiredLease);
    createPendingDecision(t.db, {
      workspace_id: ws,
      issue_id: graceCard.id,
      created_by: 'agent-grace',
      question: '继续还是停止？',
      options: [{ label: '继续', consequence: '继续' }, { label: '停止', consequence: '停止' }],
      grace_seconds: 180,
    });
    const openCard = seedClaimed(t.db, ws, '落锁决策', 'agent-open', expiredLease);
    createPendingDecision(t.db, {
      workspace_id: ws,
      issue_id: openCard.id,
      created_by: 'agent-open',
      question: '继续还是停止？',
      options: [{ label: '继续', consequence: '继续' }, { label: '停止', consequence: '停止' }],
      grace_seconds: 0,
    });

    // 落锁（grace_seconds=0）流程本身会改状态/清占用，所以按「扫描前后逐字段一致」断言未被自动释放
    const before = [rowOf(t.db, graceCard.id), rowOf(t.db, openCard.id)];
    const commentsBefore = [graceCard.id, openCard.id].map((id) => listCommentsByIssue(t.db, id).length);

    expect(releaseExpiredLeases(t.db, ws, now)).toEqual([]);
    expect([rowOf(t.db, graceCard.id), rowOf(t.db, openCard.id)]).toEqual(before);
    expect(rowOf(t.db, graceCard.id).status).toBe('进行中');
    expect([graceCard.id, openCard.id].map((id) => listCommentsByIssue(t.db, id).length)).toEqual(commentsBefore);
    expect(
      t.db.prepare('SELECT state FROM issue_decision WHERE issue_id=?').get(graceCard.id),
    ).toEqual({ state: 'grace' });
    expect(
      t.db.prepare('SELECT state FROM issue_decision WHERE issue_id=?').get(openCard.id),
    ).toEqual({ state: 'open' });
  });

  it('releaseExpiredLeasesInDb：同库多工作区一次扫完', () => {
    const now = Date.now();
    const other = createWorkspace(t.db, { name: 'other', path: join(tmpdir(), 'ab-lease-other') }).id;
    const a = seedClaimed(t.db, ws, 'A 区', 'agent-a', now - LEASE_EXPIRY_GRACE_MS - 1);
    const b = seedClaimed(t.db, other, 'B 区', 'agent-b', now - LEASE_EXPIRY_GRACE_MS - 1);
    const alive = seedClaimed(t.db, other, 'B 区活着的', 'agent-c', now + MINUTE);

    const released = releaseExpiredLeasesInDb(t.db, now).map((issue) => issue.id).sort();
    expect(released).toEqual([a.id, b.id].sort());
    expect(rowOf(t.db, alive.id).claimed_by).toBe('agent-c');
  });
});

describe('sweepExpiredLeasesOnce / startLeaseExpirySweep（跨库遍历）', () => {
  let center: TestDb;
  let wsDb: TestDb;
  let centerWs: string;
  let localWs: string;

  beforeEach(() => {
    center = createTestDb();
    wsDb = createTestDb();
    centerWs = createWorkspace(center.db, { name: 'center', path: join(tmpdir(), 'ab-lease-center') }).id;
    // 工作区库自带 workspace 行副本（与已下沉形态一致）
    localWs = createWorkspace(wsDb.db, { name: 'local', path: join(tmpdir(), 'ab-lease-local') }).id;
  });

  afterEach(() => {
    center.cleanup();
    wsDb.cleanup();
  });

  it('中心库 + 工作区库两侧都扫到，并逐条广播 issue.changed', () => {
    const now = Date.now();
    const expired = now - LEASE_EXPIRY_GRACE_MS - 1;
    const inCenter = seedClaimed(center.db, centerWs, '中心库卡', 'agent-center', expired);
    const inWorkspace = seedClaimed(wsDb.db, localWs, '工作区库卡', 'agent-local', expired);
    const alive = seedClaimed(wsDb.db, localWs, '工作区库活卡', 'agent-alive', now + MINUTE);
    const events: unknown[] = [];
    const logs: string[] = [];

    const total = sweepExpiredLeasesOnce({
      centerDb: center.db,
      listWorkspaceDbs: () => [wsDb.db],
      broadcast: (event) => { events.push(event); },
      log: (message) => { logs.push(message); },
      now: () => now,
    });

    expect(total).toBe(2);
    expect(rowOf(center.db, inCenter.id).status).toBe('待规划');
    expect(rowOf(wsDb.db, inWorkspace.id).status).toBe('待规划');
    expect(rowOf(wsDb.db, alive.id).claimed_by).toBe('agent-alive');
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'issue.changed', issue: expect.objectContaining({ id: inCenter.id, status: '待规划' }) }),
      expect.objectContaining({ type: 'issue.changed', issue: expect.objectContaining({ id: inWorkspace.id, status: '待规划' }) }),
    ]));
    expect(logs.join('\n')).toContain('租约过期自动释放');
  });

  it('单个库坏掉只记日志，不影响其余库', () => {
    const now = Date.now();
    const inCenter = seedClaimed(center.db, centerWs, '中心库卡', 'agent-center', now - LEASE_EXPIRY_GRACE_MS - 1);
    const broken = {
      name: 'broken.db',
      prepare: (sql: string) => {
        if (sql.includes('FROM workspace')) return { all: () => [{ id: 'ws-broken' }] };
        throw new Error('库坏了');
      },
    } as unknown as Db;
    const logs: string[] = [];

    const total = sweepExpiredLeasesOnce({
      centerDb: center.db,
      listWorkspaceDbs: () => [broken],
      broadcast: () => {},
      log: (message) => { logs.push(message); },
      now: () => now,
    });

    expect(total).toBe(1);
    expect(rowOf(center.db, inCenter.id).status).toBe('待规划');
    expect(logs.join('\n')).toContain('broken.db');
  });

  it('startLeaseExpirySweep：启动即扫一轮，之后按周期扫；停止后不再扫', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    try {
      const base = Date.now();
      vi.setSystemTime(base);
      const card = seedClaimed(center.db, centerWs, '周期卡', 'agent-cycle', base - LEASE_EXPIRY_GRACE_MS - 1);
      const stop = startLeaseExpirySweep({
        centerDb: center.db,
        listWorkspaceDbs: () => [],
        broadcast: () => {},
        log: () => {},
        intervalMs: LEASE_SWEEP_INTERVAL_MS,
      });
      // 启动即扫：已过期 + 过宽限期的卡当场释放
      expect(rowOf(center.db, card.id).status).toBe('待规划');

      const later = seedClaimed(center.db, centerWs, '周期内新死卡', 'agent-later', base);
      vi.setSystemTime(base + LEASE_EXPIRY_GRACE_MS + 1);
      vi.advanceTimersByTime(LEASE_SWEEP_INTERVAL_MS);
      expect(rowOf(center.db, later.id).status).toBe('待规划');

      const afterStop = seedClaimed(center.db, centerWs, '停表后不扫', 'agent-stopped', base);
      stop();
      vi.setSystemTime(base + 10 * LEASE_EXPIRY_GRACE_MS);
      vi.advanceTimersByTime(10 * LEASE_SWEEP_INTERVAL_MS);
      expect(rowOf(center.db, afterStop.id).status).toBe('进行中');
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * RULE-3 接线证明：真实 `main()` 起服务，ticker 真跑、覆盖中心库与已下沉工作区库。
 */
describe('真实服务：租约过期周期扫描接线', () => {
  let root: string;
  let port: number;
  let started: StartedServer | undefined;
  const priorListeners = new Map<string, Function[]>();
  const signals = ['exit', 'SIGINT', 'SIGTERM'] as const;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'agentboard-lease-sweep-'));
    const probe = createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    port = (probe.address() as { port: number }).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    vi.stubEnv('APPDATA', root);
    vi.stubEnv('AGENTBOARD_DB', undefined);
    vi.stubEnv('AGENTBOARD_RESTART_FROM', undefined);
    vi.stubEnv('AGENTBOARD_WORKSPACE_DB', undefined);
    vi.stubEnv('AGENTBOARD_HOST', '127.0.0.1');
    vi.stubEnv('AGENTBOARD_PORT', String(port));
    vi.stubEnv('AGENTBOARD_LOG', join(root, 'server.log'));
    mkdirSync(configDir(), { recursive: true });
    for (const event of signals) priorListeners.set(event, process.listeners(event));
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  });

  afterEach(async () => {
    const server = started?.server;
    if (server?.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    vi.clearAllTimers();
    for (const event of signals) {
      for (const listener of process.listeners(event)) {
        if (priorListeners.get(event)?.includes(listener)) continue;
        process.removeListener(event, listener);
        if (event === 'exit') (listener as (code: number) => void)(0);
      }
    }
    started?.db.close();
    started = undefined;
    vi.useRealTimers();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });

  async function getIssueOverHttp(id: string): Promise<{ status: string; claimed_by: string | null; claim_fence: number }> {
    const response = await fetch(`http://127.0.0.1:${port}/api/issues/${id}`);
    expect(response.status).toBe(200);
    return await response.json() as { status: string; claimed_by: string | null; claim_fence: number };
  }

  it('启动即扫 + 周期扫描：中心库与已下沉工作区库都释放；心跳保活的不释放', async () => {
    const db = openDb(defaultDbPath());
    initSchema(db);
    const centerWs = createWorkspace(db, { name: 'center', path: join(root, 'center') });
    const localWs = createWorkspace(db, { name: 'local', path: join(root, 'local') });
    db.prepare("UPDATE workspace SET db_mode='localized' WHERE id=?").run(localWs.id);

    const expiredAt = Date.now() - LEASE_EXPIRY_GRACE_MS - 1;
    const centerCard = seedClaimed(db, centerWs.id, '中心库死卡', 'agent-center', expiredAt);
    const withinGrace = seedClaimed(db, centerWs.id, '宽限期内', 'agent-grace', Date.now() - LEASE_EXPIRY_GRACE_MS + 1);

    // 已下沉工作区库：同形态建库（meta.localized=1 + workspace 行副本）
    mkdirSync(workspaceStateDir(localWs.path), { recursive: true });
    const localDb = openDb(workspaceDbPath(localWs.path));
    initSchema(localDb);
    localDb.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    localDb.prepare("INSERT INTO meta VALUES ('localized','1'),('workspace_id',?)").run(localWs.id);
    localDb.prepare('INSERT INTO workspace (id,name,path,created_at,db_mode) VALUES (?,?,?,?,?)')
      .run(localWs.id, localWs.name, localWs.path, localWs.created_at, 'localized');
    const localCard = seedClaimed(localDb, localWs.id, '工作区库死卡', 'agent-local', expiredAt);
    const localAlive = seedClaimed(localDb, localWs.id, '工作区库活卡', 'agent-alive', Date.now() + MINUTE);
    localDb.close();
    db.close();

    started = await main();

    // 启动即扫一轮：两侧都释放
    expect(await getIssueOverHttp(centerCard.id)).toMatchObject({ status: '待规划', claimed_by: null });
    expect(await getIssueOverHttp(localCard.id)).toMatchObject({ status: '待规划', claimed_by: null });
    expect(await getIssueOverHttp(withinGrace.id)).toMatchObject({ status: '进行中', claimed_by: 'agent-grace' });
    expect(await getIssueOverHttp(localAlive.id)).toMatchObject({ status: '进行中', claimed_by: 'agent-alive' });

    // 周期扫描：宽限期一过，下一轮就释放（不必重启服务）
    vi.setSystemTime(Date.now() + 2 * MINUTE);
    vi.advanceTimersByTime(LEASE_SWEEP_INTERVAL_MS);
    expect(await getIssueOverHttp(withinGrace.id)).toMatchObject({ status: '待规划', claimed_by: null });

    // 心跳保活：领取后按周期心跳，租约一直新鲜 → 不释放
    const heartbeat = await fetch(`http://127.0.0.1:${port}/api/issues/${localAlive.id}/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent_id: 'agent-alive', workspace_id: localWs.id }),
    });
    expect(heartbeat.status).toBe(200);
    vi.setSystemTime(Date.now() + 20 * MINUTE);
    vi.advanceTimersByTime(LEASE_SWEEP_INTERVAL_MS);
    expect(await getIssueOverHttp(localAlive.id)).toMatchObject({ status: '进行中', claimed_by: 'agent-alive' });
  });
});
