import type { Ctx } from './io.js';

export type AgentOutputMode = 'agent-v1' | 'raw-json' | 'legacy';
export type AgentField = string | number | boolean | null | undefined;

export function resolveOutputMode(rawJson: boolean, output = process.env.KB_OUTPUT): AgentOutputMode {
  if (rawJson) return 'raw-json';
  return output === 'legacy' ? 'legacy' : 'agent-v1';
}

export function escapeAgentField(value: AgentField): string {
  if (value === null || value === undefined || value === '') return '-';
  return String(value)
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/\t/g, '\\t')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n');
}

export function formatAgentRecord(fields: readonly AgentField[]): string {
  return `${fields.map(escapeAgentField).join(' | ')}\n`;
}

export function formatAgentList(
  kind: string,
  rows: readonly (readonly AgentField[])[],
  nextOffset: number | null = null,
): string {
  const body = rows.map(row => formatAgentRecord(row)).join('');
  return `${kind} ${rows.length}\n${body}${nextOffset === null ? '' : `NEXT ${nextOffset}\n`}`;
}

export function formatAgentBlock(section: string, value: string): string {
  return `${section} ${Array.from(value).length}\n${value}\n`;
}

export function formatAgentError(code: string, message: string): string {
  const singleLineMessage = message.replace(/\t/g, '\\t').replace(/\r/g, '\\r').replace(/\n/g, '\\n');
  return `ERROR ${escapeAgentField(code)} ${singleLineMessage || '-'}`;
}

export function writeAgentList(
  ctx: Pick<Ctx, 'io'>,
  kind: string,
  rows: readonly (readonly AgentField[])[],
  nextOffset: number | null = null,
): void {
  ctx.io.write(formatAgentList(kind, rows, nextOffset));
}

export function writeAgentRecord(ctx: Pick<Ctx, 'io'>, fields: readonly AgentField[]): void {
  ctx.io.write(formatAgentRecord(fields));
}

export function writeAgentBlock(ctx: Pick<Ctx, 'io'>, section: string, value: string): void {
  ctx.io.write(formatAgentBlock(section, value));
}
