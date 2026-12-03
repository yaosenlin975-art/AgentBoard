import { ValidationError } from '../errors.js';

/** 前缀解析查询参数：8–36 位十六进制，统一小写；不传时返回 undefined。 */
export function parseIdPrefix(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^[0-9a-f]{8,36}$/i.test(value)) {
    throw new ValidationError('id_prefix 必须是 8–36 位十六进制前缀');
  }
  return value.toLowerCase();
}
