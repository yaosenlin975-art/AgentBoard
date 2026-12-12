/**
 * 卡 6c441e16 接线验证（RULE-3）：真实 createApp + 真实 ADAPTERS 启动探测，
 * GET /api/clis 必须含 dsh 且 installed=true（本机装有 DeepSeek Harness），
 * GET /api/clis/dsh/models 返回非空静态清单。不 mock 适配器——这正是修复的探测链路本身。
 */
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createTestDb } from './helpers.js';
import { createApp } from '../src/index.js';

describe('dsh CLI 接线（真实探测）', () => {
  it('启动探测后 /api/clis 含 installed dsh，models 接口非空', async () => {
    const t = createTestDb();
    try {
      const created = await createApp({ db: t.db, refreshClisOnBoot: true });
      const clis = await request(created.app).get('/api/clis');
      expect(clis.status).toBe(200);
      const dsh = (clis.body as Array<{ id: string; installed: boolean; version: string | null }>).find((c) => c.id === 'dsh');
      expect(dsh).toBeDefined();
      expect(dsh!.installed).toBe(true);
      expect(dsh!.version).toMatch(/^0\.2\./);
      const models = await request(created.app).get('/api/clis/dsh/models');
      expect(models.status).toBe(200);
      expect((models.body as unknown[]).length).toBeGreaterThan(0);
    } finally {
      t.cleanup();
    }
  }, 30000);
});