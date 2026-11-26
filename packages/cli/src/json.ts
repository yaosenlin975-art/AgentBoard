/**
 * KB-CLI-3c：CLI raw JSON 的统一形状（`--json` 保留为隐藏兼容别名）。
 *
 * - 列表类命令 → `{ items: [...], next_offset: number | null }`；空结果也两个字段齐全，不省略。
 * - 单对象命令 → 对象直出，不套 `items`。
 * - stdout 只放 JSON，进度/警告一律走 stderr。
 * - 服务端已返回 `{ items, next_offset }` 的分页视图原样透传（`writePageJson`）。
 */
import type { Ctx } from './io.js';

export interface JsonListEnvelope<T> {
  items: T[];
  next_offset: number | null;
}

/** 列表结果 → 信封；无分页的列表把 nextOffset 传 null */
export function listEnvelope<T>(items: T[], nextOffset: number | null = null): JsonListEnvelope<T> {
  return { items, next_offset: nextOffset };
}

export function rawJsonText(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export function writeRawJson(ctx: Ctx, value: unknown): void {
  ctx.io.write(rawJsonText(value));
}

/** 列表类命令的唯一 JSON 出口 */
export function writeListJson<T>(ctx: Ctx, items: T[], nextOffset: number | null = null): void {
  writeRawJson(ctx, listEnvelope(items, nextOffset));
}

/** 单对象命令的唯一 JSON 出口：对象直出，不套信封 */
export function writeObjectJson(ctx: Ctx, value: unknown): void {
  writeRawJson(ctx, value);
}

/** 服务端分页视图（已是 { items, next_offset }）透传，缺 next_offset 时补 null */
export function writePageJson<T>(ctx: Ctx, page: { items: T[]; next_offset?: number | null }): void {
  writeListJson(ctx, page.items, page.next_offset ?? null);
}
