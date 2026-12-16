/**
 * 今日目标服务端主存储契约（后端并行实现，见卡 519a8765）。
 * GET 返回 store:null 表示服务端空库；PUT  body 为 { store }。
 */
import { api } from './client';
import type { DailyGoalStore } from '../lib/dailyGoal';

export interface DailyGoalsRemoteState {
  store: DailyGoalStore | null;
  updatedAt: number | null;
}

export async function fetchDailyGoalsRemote(): Promise<DailyGoalsRemoteState> {
  return api.get<DailyGoalsRemoteState>('/api/daily-goals');
}

export async function saveDailyGoalsRemote(
  store: DailyGoalStore,
): Promise<{ store: DailyGoalStore; updatedAt: number }> {
  return api.put('/api/daily-goals', { store });
}
