/**
 * 看板显示偏好（BORROW-1.1）：密度 + 分组，仅本地持久化，不改服务端契约。
 * 借鉴方案原文 T1.1/T1.2 在本工作区不可得；这里按卡面语义落最小实现：
 * - 密度：舒适 / 紧凑（影响卡片内边距与列内间距）。
 * - 分组：不分组 / 按标签（列内按首个标签分组；分组模式下每组独立 SortableContext，
 *   拖拽仍可用：组内重排、跨列拖拽改状态，结算语义与不分组一致）。
 */
import type { Issue } from '@agentboard/shared';

export type BoardDensity = 'comfortable' | 'compact';
export type BoardGrouping = 'none' | 'label';

export interface DisplayOptions {
  density: BoardDensity;
  grouping: BoardGrouping;
}

export const DEFAULT_DISPLAY_OPTIONS: DisplayOptions = { density: 'comfortable', grouping: 'none' };

const STORAGE_KEY = 'agentboard.board.displayOptions.v1';

export function parseDisplayOptions(raw: string | null): DisplayOptions {
  if (raw === null) return DEFAULT_DISPLAY_OPTIONS;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return DEFAULT_DISPLAY_OPTIONS;
    const density = (parsed as { density?: unknown }).density;
    const grouping = (parsed as { grouping?: unknown }).grouping;
    return {
      density: density === 'compact' ? 'compact' : 'comfortable',
      grouping: grouping === 'label' ? 'label' : 'none',
    };
  } catch {
    return DEFAULT_DISPLAY_OPTIONS;
  }
}

/** HOME-01：首页圆环带来的看板状态过滤，独立键，避免污染密度/分组与知识列表偏好 */
const STATUS_FILTER_KEY = 'agentboard.board.statusFilter.v1';

export function readStatusFilter(storage: Pick<Storage, 'getItem'> | null = globalThis.localStorage ?? null): string | null {
  const raw = storage?.getItem(STATUS_FILTER_KEY) ?? '';
  return raw === '' ? null : raw;
}

export function writeStatusFilter(value: string | null, storage: Pick<Storage, 'setItem' | 'removeItem'> | null = globalThis.localStorage ?? null): void {
  if (value === null || value === '') storage?.removeItem(STATUS_FILTER_KEY);
  else storage?.setItem(STATUS_FILTER_KEY, value);
}

/**
 * 卡 e7dab705：首次进入任务看板不再继承上个会话的筛选条件。
 * 只清「状态过滤」（首页圆环带来的临时过滤）；密度/分组是用户偏好，保留。
 * 由主窗冷启动调用一次：同一次会话内首页圆环 → 看板、看板内切换筛选照常沿用。
 */
export function resetStaleBoardFilters(storage: Pick<Storage, 'removeItem'> | null = globalThis.localStorage ?? null): void {
  storage?.removeItem(STATUS_FILTER_KEY);
}

export function readDisplayOptions(storage: Pick<Storage, 'getItem'> | null = globalThis.localStorage ?? null, key: string = STORAGE_KEY): DisplayOptions {
  return parseDisplayOptions(storage?.getItem(key) ?? null);
}

export function writeDisplayOptions(
  options: DisplayOptions,
  storage: Pick<Storage, 'setItem'> | null = globalThis.localStorage ?? null,
  key: string = STORAGE_KEY,
): void {
  storage?.setItem(key, JSON.stringify(options));
}

/** BORROW-3.3：知识列表独立存储键——与看板偏好互不影响（同一 DisplayOptions 形状复用） */
export const KNOWLEDGE_DISPLAY_KEY = 'agentboard.knowledge.displayOptions.v1';

export interface DisplayGroup {
  key: string;
  label: string;
  issues: Issue[];
}

/** 列内分组：按首个标签；无标签归「未分类」。组顺序按首次出现，组内保持原顺序。 */
export function groupIssuesForDisplay(issues: Issue[], grouping: BoardGrouping): DisplayGroup[] | null {
  if (grouping === 'none') return null;
  const groups = new Map<string, DisplayGroup>();
  for (const issue of issues) {
    // 子任务不参与标签分组，归入「未分类」；只有根任务按首个标签分组。
    const label = issue.parent_issue_id !== null ? '未分类' : (issue.labels[0]?.trim() || '未分类');
    const existing = groups.get(label);
    if (existing) existing.issues.push(issue);
    else groups.set(label, { key: label, label, issues: [issue] });
  }
  return [...groups.values()];
}
