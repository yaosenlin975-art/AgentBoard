/** 紧凑时间戳：MM-DD HH:mm（会话行元信息用，不需要跨年精度）。会话抽屉与聊天列表共用。 */
export function formatSessionTime(ts: number): string {
  const date = new Date(ts);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
