/**
 * HOME-FOCUS（卡 014e3dc3 / 7ae2bb16）：个人重点查询键。
 * WS 失效链与本组件必须共用同一约定，避免 key 漂移。
 */
export const HOME_FOCUS_QUERY_KEYS = {
  focus: ['home', 'focus'],
  candidates: ['home', 'focus', 'candidates'],
} as const;

/** issue.changed 时由 apps/web/src/api/ws.ts 失效的重点相关 key。 */
export const HOME_FOCUS_EVENT_KEYS = [
  [...HOME_FOCUS_QUERY_KEYS.focus],
  [...HOME_FOCUS_QUERY_KEYS.candidates],
];
