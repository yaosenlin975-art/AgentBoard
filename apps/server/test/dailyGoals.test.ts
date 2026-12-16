/**
 * DAILY-GOAL-SRV（bf48da5a）：今日目标 SQLite 主存储与 REST。
 * 真库 + 真实 createRouter HTTP（supertest），不 mock 仓储层。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express, { type Express } from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { initSchema } from '../src/db/schema.js';
import { createRouter, errorHandler } from '../src/api/routes.js';
import { createApp } from '../src/index.js';
import { AttachmentStore } from '../src/services/attachments.js';
import { openDb, type Db } from '../src/db/connection.js';
import { createTestDb, type TestDb } from './helpers.js';
import { dailyGoalStoreSchema } from '../src/api/routes/dailyGoalRoutes.js';
import { readDailyGoalStore, writeDailyGoalStore, type DailyGoalStore } from '../src/db/repos/dailyGoal.js';

/** 真实 createRouter + 统一 errorHandler 的 express app（真实库）。 */
function makeApp(db: Db): Express {
  const app = express();
  app.use(express.json({ limit: '8mb' }));
  app.use('/api', createRouter({
    db,
    getAdapter: () => { throw new Error('unused'); },
    broadcast: () => {},
    attachments: new AttachmentStore(db, join(tmpdir(), 'agentboard-daily-goals-test-attachments'), { attachmentQuotaBytes: 64 * 1024 * 1024, attachmentStagedTtlMs: 24 * 60 * 60 * 1000, attachmentCleanupIntervalMs: 60 * 60 * 1000 }),
  }));
  app.use(errorHandler);
  return app;
}

function validStore(): DailyGoalStore {
  return {
    version: 1,
    nextOrder: 2,
    entries: [
      { id: 'g1', text: '写设计文档', createdDate: '2026-12-16', createdOrder: 1, done: false, doneDate: null },
      { id: 'g2', text: '跑全量测试', createdDate: '2026-12-15', createdOrder: 2, done: true, doneDate: '2026-12-16' },
    ],
  };
}

describe('daily goals server (DAILY-GOAL-SRV)', () => {
  it('迁移幂等：initSchema 可重复执行且表存在', () => {
    const t = createTestDb();
    try {
      initSchema(t.db);
      initSchema(t.db);
      const row = t.db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='daily_goal_store'")
        .get() as { name: string } | undefined;
      expect(row?.name).toBe('daily_goal_store');
    } finally {
      t.cleanup();
    }
  });

  it('空库 GET 返回 store=null / updatedAt=null', async () => {
    const t = createTestDb();
    try {
      const app = makeApp(t.db);
      const res = await request(app).get('/api/daily-goals');
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toEqual({ store: null, updatedAt: null });
    } finally {
      t.cleanup();
    }
  });

  it('PUT 请求体结构非法返回 400：store 为 null / 缺 store / 顶层未知字段', async () => {
    const t = createTestDb();
    try {
      const app = makeApp(t.db);
      const nullStore = await request(app).put('/api/daily-goals').send({ store: null });
      expect(nullStore.status).toBe(400);
      expect(nullStore.body.error.code).toBe('VALIDATION_ERROR');

      const missing = await request(app).put('/api/daily-goals').send({});
      expect(missing.status).toBe(400);
      expect(missing.body.error.code).toBe('VALIDATION_ERROR');

      const extra = await request(app).put('/api/daily-goals').send({ store: validStore(), extra: 1 });
      expect(extra.status).toBe(400);
      expect(extra.body.error.code).toBe('VALIDATION_ERROR');
    } finally {
      t.cleanup();
    }
  });

  it('跨连接落盘：PUT 后关闭重开同一路径，GET 仍返回原 store 与 updatedAt', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agentboard-daily-goals-test-'));
    const dbPath = join(dir, 'agentboard.db');
    const store = validStore();
    let updatedAt = 0;
    try {
      let db = openDb(dbPath);
      try {
        initSchema(db);
        const put = await request(makeApp(db)).put('/api/daily-goals').send({ store });
        expect(put.status).toBe(200);
        expect(typeof put.body.updatedAt).toBe('number');
        updatedAt = put.body.updatedAt;
        expect(db.prepare('SELECT COUNT(*) AS n FROM daily_goal_store').get()).toEqual({ n: 1 });
      } finally {
        db.close();
      }

      db = openDb(dbPath);
      try {
        initSchema(db);
        const get = await request(makeApp(db)).get('/api/daily-goals');
        expect(get.status).toBe(200);
        expect(get.body.store).toEqual(store);
        expect(get.body.updatedAt).toBe(updatedAt);
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('PUT 写入后 GET 原样返回，updatedAt 为服务端时间', async () => {
    const t = createTestDb();
    try {
      const app = makeApp(t.db);
      const before = Date.now();
      const store = validStore();
      const putRes = await request(app).put('/api/daily-goals').send({ store });
      expect(putRes.status, JSON.stringify(putRes.body)).toBe(200);
      expect(putRes.body.store).toEqual(store);
      expect(typeof putRes.body.updatedAt).toBe('number');
      expect(putRes.body.updatedAt).toBeGreaterThanOrEqual(before);

      const getRes = await request(app).get('/api/daily-goals');
      expect(getRes.status).toBe(200);
      expect(getRes.body.store).toEqual(store);
      expect(getRes.body.updatedAt).toBe(putRes.body.updatedAt);
    } finally {
      t.cleanup();
    }
  });

  it('PUT 单行 upsert：后写覆盖前写', async () => {
    const t = createTestDb();
    try {
      const app = makeApp(t.db);
      const first = validStore();
      await request(app).put('/api/daily-goals').send({ store: first }).expect(200);
      const second: DailyGoalStore = { version: 1, nextOrder: 5, entries: [] };
      await request(app).put('/api/daily-goals').send({ store: second }).expect(200);

      const rows = t.db.prepare('SELECT COUNT(*) AS n FROM daily_goal_store').get() as { n: number };
      expect(rows.n).toBe(1);
      const getRes = await request(app).get('/api/daily-goals');
      expect(getRes.body.store).toEqual(second);
    } finally {
      t.cleanup();
    }
  });

  it('边界：2000 条合法、2001 条 400', async () => {
    const t = createTestDb();
    try {
      const app = makeApp(t.db);
      const entry = { id: 'g', text: '', createdDate: '2026-12-16', createdOrder: 1, done: false, doneDate: null };
      const at = (n: number): DailyGoalStore => ({
        version: 1,
        nextOrder: n + 1,
        entries: Array.from({ length: n }, (_, i) => ({ ...entry, id: `g${i}` })),
      });
      const ok = await request(app).put('/api/daily-goals').send({ store: at(2000) });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      const tooMany = await request(app).put('/api/daily-goals').send({ store: at(2001) });
      expect(tooMany.status, JSON.stringify(tooMany.body)).toBe(400);
      expect(tooMany.body.error?.code).toBe('VALIDATION_ERROR');
    } finally {
      t.cleanup();
    }
  });

  it('非法入参一律 400 VALIDATION_ERROR', async () => {
    const t = createTestDb();
    try {
      const app = makeApp(t.db);
      const base = validStore();
      const cases: Array<[string, unknown]> = [
        ['version 非 1', { ...base, version: 2 }],
        ['nextOrder < 1', { ...base, nextOrder: 0 }],
        ['nextOrder 非整数', { ...base, nextOrder: 1.5 }],
        ['日期格式错', { ...base, entries: [{ ...base.entries[0], createdDate: '2026/12/16' }] }],
        ['未知字段', { ...base, extra: 1 }],
        ['entry 未知字段', { ...base, entries: [{ ...base.entries[0], extra: 1 }] }],
        ['id 为空', { ...base, entries: [{ ...base.entries[0], id: '' }] }],
        ['done 非布尔', { ...base, entries: [{ ...base.entries[0], done: null }] }],
        ['createdOrder 非有限数', { ...base, entries: [{ ...base.entries[0], createdOrder: '1' }] }],
        ['text 超 2000', { ...base, entries: [{ ...base.entries[0], text: 'x'.repeat(2001) }] }],
        ['entries 超 2000', { ...base, entries: Array.from({ length: 2001 }, (_, i) => ({ ...base.entries[0], id: `g${i}` })) }],
      ];
      for (const [label, store] of cases) {
        const res = await request(app).put('/api/daily-goals').send({ store });
        expect(res.status, `${label}: ${JSON.stringify(res.body)}`).toBe(400);
        expect(res.body.error?.code, label).toBe('VALIDATION_ERROR');
      }
      const badBody = await request(app).put('/api/daily-goals').send({ store: base, extra: 1 });
      expect(badBody.status).toBe(400);
      expect(badBody.body.error?.code).toBe('VALIDATION_ERROR');
    } finally {
      t.cleanup();
    }
  });

  it('非法 JSON → 400', async () => {
    const t = createTestDb();
    try {
      const app = makeApp(t.db);
      const res = await request(app)
        .put('/api/daily-goals')
        .set('Content-Type', 'application/json')
        .send('{not json');
      expect(res.status).toBe(400);
    } finally {
      t.cleanup();
    }
  });

  it('repo 层可独立 import：读空库与写入读取', () => {
    const t = createTestDb();
    try {
      expect(readDailyGoalStore(t.db)).toEqual({ store: null, updatedAt: null });
      const store = validStore();
      const written = writeDailyGoalStore(t.db, store);
      expect(written.store).toEqual(store);
      expect(readDailyGoalStore(t.db)).toEqual(written);
    } finally {
      t.cleanup();
    }
  });

  it('zod schema 可独立 import：合法通过、非法拒绝', () => {
    expect(dailyGoalStoreSchema.safeParse(validStore()).success).toBe(true);
    expect(dailyGoalStoreSchema.safeParse({ ...validStore(), version: 2 }).success).toBe(false);
  });
});

// DAILY-GOAL-BODY-LIMIT（b7c3dc4a）：真实 createApp() 入口的请求体上限边界。
// 全局 express.json() 是 100kb；此块证明 /api/daily-goals 专用 16mb parser 生效，
// 合法 2000 条不再被 413 误拦，非法 >100kb 载荷仍由路由级 zod 判 400。
describe('daily goals real createApp entry body limit', () => {
  let t: TestDb;
  let storageRoot: string;
  let app: Express;

  beforeEach(async () => {
    t = createTestDb();
    storageRoot = mkdtempSync(join(tmpdir(), 'agentboard-daily-goals-limit-'));
    const created = await createApp({ db: t.db, refreshClisOnBoot: false, attachmentStorageDir: join(storageRoot, 'attachments') });
    app = created.app;
  });

  afterEach(() => {
    t.cleanup();
    rmSync(storageRoot, { recursive: true, force: true });
  });

  it('PUT 2000 条合法 store，请求体超过全局 100kb 上限', async () => {
    const text = '测'.repeat(40);
    const store: DailyGoalStore = {
      version: 1,
      nextOrder: 2001,
      entries: Array.from({ length: 2000 }, (_, i) => ({ id: `g${i}`, text, createdDate: '2026-12-16', createdOrder: i + 1, done: false, doneDate: null })),
    };
    expect(Buffer.byteLength(JSON.stringify({ store }), 'utf8')).toBeGreaterThan(100 * 1024);

    const put = await request(app).put('/api/daily-goals').send({ store });
    expect(put.status).toBe(200);
    expect(put.body.store.entries).toHaveLength(2000);
    expect(put.body.updatedAt).toEqual(expect.any(Number));

    const got = await request(app).get('/api/daily-goals');
    expect(got.status).toBe(200);
    expect(got.body.store).toEqual(store);
  });

  it('真实入口下 2001 条返回 400 VALIDATION_ERROR，不是 413', async () => {
    const text = '测'.repeat(40);
    const store: DailyGoalStore = {
      version: 1,
      nextOrder: 2002,
      entries: Array.from({ length: 2001 }, (_, i) => ({ id: `g${i}`, text, createdDate: '2026-12-16', createdOrder: i + 1, done: false, doneDate: null })),
    };
    expect(Buffer.byteLength(JSON.stringify({ store }), 'utf8')).toBeGreaterThan(100 * 1024);
    const res = await request(app).put('/api/daily-goals').send({ store });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.message).toContain('2000');
  });

  it('真实入口下超长文本（载荷 >100kb）返回 400 VALIDATION_ERROR，不是 413', async () => {
    const store: DailyGoalStore = {
      version: 1,
      nextOrder: 2,
      entries: [{ id: 'g1', text: '测'.repeat(50000), createdDate: '2026-12-16', createdOrder: 1, done: false, doneDate: null }],
    };
    expect(Buffer.byteLength(JSON.stringify({ store }), 'utf8')).toBeGreaterThan(100 * 1024);
    const res = await request(app).put('/api/daily-goals').send({ store });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.message).toContain('2000');
  });
});
