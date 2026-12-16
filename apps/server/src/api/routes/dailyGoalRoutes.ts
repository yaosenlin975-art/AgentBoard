/**
 * DAILY-GOAL-SRV（bf48da5a）：今日目标 REST 通道。
 *
 * 契约冻结（前后端共用，不得改形）：
 * - GET  /api/daily-goals → 200 { store: DailyGoalStore | null, updatedAt: number | null }
 * - PUT  /api/daily-goals body { store: DailyGoalStore } → 200 { store, updatedAt }
 *
 * 非法结构 / version 非 1 / 日期格式错 / 未知字段 / 超大数组（>2000）/ 超长文本（>2000）
 * 一律 400 VALIDATION_ERROR（沿用 ValidationError + zhZodIssue）。
 */
import { Router } from 'express';
import { z } from 'zod';
import type { Db } from '../../db/connection.js';
import { ValidationError } from '../../errors.js';
import { zhZodIssue } from '../zod.js';
import { readDailyGoalStore, writeDailyGoalStore, type DailyGoalStore } from '../../db/repos/dailyGoal.js';

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期必须是 YYYY-MM-DD');

export const dailyGoalEntrySchema = z.object({
  id: z.string().min(1, 'id 不能为空'),
  text: z.string().max(2000, 'text 不能超过 2000 字符'),
  createdDate: dateSchema,
  createdOrder: z.number().finite('createdOrder 必须是有限数'),
  done: z.boolean(),
  doneDate: dateSchema.nullable(),
}).strict();

export const dailyGoalStoreSchema = z.object({
  version: z.literal(1),
  nextOrder: z.number().int('nextOrder 必须是整数').min(1, 'nextOrder 不能小于 1'),
  entries: z.array(dailyGoalEntrySchema).max(2000, 'entries 不能超过 2000 条'),
}).strict();

const putBodySchema = z.object({ store: dailyGoalStoreSchema }).strict();

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new ValidationError(parsed.error.issues.map((issue) => zhZodIssue(issue)).join('; '));
  }
  return parsed.data;
}

export function createDailyGoalRouter(db: Db): Router {
  const router = Router();

  router.get('/', (_req, res) => {
    res.json(readDailyGoalStore(db));
  });

  router.put('/', (req, res) => {
    const { store } = parseBody(putBodySchema, req.body) as { store: DailyGoalStore };
    res.json(writeDailyGoalStore(db, store));
  });

  return router;
}
