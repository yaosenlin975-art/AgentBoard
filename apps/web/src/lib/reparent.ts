/**
 * 卡⑥（ad3af188）：拖拽改父级结算 —— 纯函数。
 * 卡片间拖拽在悬停超过阈值后语义从「插入排序」切换为「归子」；
 * 这里只负责判定与目标计算，悬停计时在 Board 层。
 */
import type { Issue } from '@agentboard/shared';
import { getIssueDescendantIds } from './issueTree';

export interface ReparentPatch {
  id: string;
  parent_issue_id: string;
}

/**
 * 判定一次「拖到卡片上释放」是否应解释为改父级。
 * - 拖动卡占用中（claimed_by 非空）→ null（与 resolveDrop 同口径）；
 * - 落点是自己 / 自己的后代 → null（服务端 400 父任务不能是自身或其后代）；
 * - 落点就是当前父 → null（无变化）；
 * - 落点占用中 → null（占用卡内容字段受保护，且服务端只在 create 路径做父卡回退）。
 */
export function resolveReparent(
  issues: readonly Issue[],
  activeId: string,
  overId: string,
): ReparentPatch | null {
  const active = issues.find((issue) => issue.id === activeId);
  const over = issues.find((issue) => issue.id === overId);
  if (!active || !over) return null;
  if (active.claimed_by !== null) return null;
  if (over.claimed_by !== null) return null;
  if (overId === activeId) return null;
  if (getIssueDescendantIds(issues, activeId).has(overId)) return null;
  if (active.parent_issue_id === overId) return null;
  return { id: activeId, parent_issue_id: overId };
}
