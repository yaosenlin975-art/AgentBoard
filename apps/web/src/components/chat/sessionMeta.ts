/**
 * 卡 30827ee1：会话列表 meta 纯函数模块——meta 兜底、显示名、分组（置顶/今天/7天内/更早/已归档）、
 * harness 色点徽章。不依赖 React 与网络，可独立单测（组间序固定、组内按 created_at 倒序）。
 */
import type { ChatSessionRow } from '../../api/chat';

/** 补齐 meta 的会话行（normalizeSession 兜底旧响应/测试夹具缺字段） */
export interface SessionMetaRow extends ChatSessionRow {
  title: string | null;
  archived: boolean;
  pinned: boolean;
}

export type SessionGroupKey = 'pinned' | 'today' | 'week' | 'earlier' | 'archived';

export interface SessionGroup {
  key: SessionGroupKey;
  label: string;
  /** item⑦：已归档组默认折叠，其余默认展开 */
  collapsedByDefault: boolean;
  sessions: SessionMetaRow[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** meta 兜底：title 缺省 → null；archived/pinned 仅显式 true 才生效 */
export function normalizeSession(row: ChatSessionRow): SessionMetaRow {
  return {
    ...row,
    title: row.title ?? null,
    archived: row.archived === true,
    pinned: row.pinned === true,
  };
}

/** 列表/顶栏显示名：有标题用标题，否则回落 harness 名 */
export function sessionDisplayName(row: ChatSessionRow): string {
  const meta = normalizeSession(row);
  return meta.title !== null && meta.title !== '' ? meta.title : meta.agent_cli;
}

/** 「今天」按本地日历日的 0 点算，不是 24h 滚动窗口 */
function startOfDay(now: number): number {
  const date = new Date(now);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

export function sessionGroupKey(row: SessionMetaRow, dayStart: number): SessionGroupKey {
  if (row.archived) return 'archived';
  if (row.pinned) return 'pinned';
  if (row.created_at >= dayStart) return 'today';
  if (row.created_at >= dayStart - 7 * DAY_MS) return 'week';
  return 'earlier';
}

const GROUP_LABELS: Array<{ key: SessionGroupKey; label: string; collapsedByDefault: boolean }> = [
  { key: 'pinned', label: '置顶', collapsedByDefault: false },
  { key: 'today', label: '今天', collapsedByDefault: false },
  { key: 'week', label: '7 天内', collapsedByDefault: false },
  { key: 'earlier', label: '更早', collapsedByDefault: false },
  { key: 'archived', label: '已归档', collapsedByDefault: true },
];

/**
 * 分组：置顶 → 今天 → 7 天内 → 更早 → 已归档（item⑦ 置顶排最前、归档默认折叠）。
 * 组内 created_at 倒序（同毫秒按 id 稳定序）；空组不出现。
 */
export function groupSessions(rows: ChatSessionRow[], now: number): SessionGroup[] {
  const dayStart = startOfDay(now);
  const buckets = new Map<SessionGroupKey, SessionMetaRow[]>();
  for (const row of rows) {
    const meta = normalizeSession(row);
    const key = sessionGroupKey(meta, dayStart);
    const bucket = buckets.get(key);
    if (bucket === undefined) buckets.set(key, [meta]);
    else bucket.push(meta);
  }
  const byNewest = (a: SessionMetaRow, b: SessionMetaRow): number => b.created_at - a.created_at || (a.id < b.id ? -1 : 1);
  return GROUP_LABELS
    .map(({ key, label, collapsedByDefault }) => ({
      key,
      label,
      collapsedByDefault,
      sessions: (buckets.get(key) ?? []).sort(byNewest),
    }))
    .filter((group) => group.sessions.length > 0);
}

/** harness 色点：已知 CLI 固定色；未知 CLI 哈希取固定备选色。全部是完整类名字面量（Tailwind 扫描安全） */
const HARNESS_TONES: Record<string, string> = {
  codebuddy: 'bg-sky-500',
  codex: 'bg-emerald-500',
  opencode: 'bg-violet-500',
  dsh: 'bg-amber-500',
  pi: 'bg-rose-500',
};
const FALLBACK_TONES = ['bg-teal-500', 'bg-orange-500', 'bg-fuchsia-500', 'bg-lime-500'];

export function harnessDotClass(cli: string): string {
  const known = HARNESS_TONES[cli];
  if (known !== undefined) return known;
  let hash = 0;
  for (let i = 0; i < cli.length; i += 1) hash = (hash * 31 + cli.charCodeAt(i)) >>> 0;
  return FALLBACK_TONES[hash % FALLBACK_TONES.length] ?? 'bg-teal-500';
}
