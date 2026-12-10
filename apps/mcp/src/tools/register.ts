import { textWindow } from '@agentboard/shared';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod/v4';
import { mcpToolFailure, mcpToolSuccess, type McpToolResponse } from './result.js';

export interface BoardToolSpec<Schema extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string;
  description: string;
  inputSchema: Schema;
  /** 默认 true（readOnlyHint 注解）；写工具传 false */
  readOnly?: boolean;
  /**
   * 写工具回执裁剪：统一走 `compactMutationReceipt(boundedMutationData(data))`。
   * 与 readOnly 解耦、需显式开启：决策/依赖/状态等写工具的回执形状本身就是精简契约。
   */
  mutation?: boolean;
  /** 缺省 `mcpToolSuccess(data, summary)`；域内需再加工（体积闸）时覆写 */
  onResult?: (data: unknown, summary: string) => McpToolResponse;
  /** 代理身份不注册；人类/CLI（无 agentId）保留。 */
  agentHidden?: boolean;
}

function boundedMutationData(data: unknown): unknown {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return data;
  const result = { ...(data as Record<string, unknown>) };
  if (typeof result.description === 'string') {
    const window = textWindow(result.description);
    result.description = window.content;
    result.description_truncated = window.truncated;
    result.next_description_offset_chars = window.next_offset_chars;
  }
  if (result.comment && typeof result.comment === 'object' && !Array.isArray(result.comment)) {
    const comment = { ...(result.comment as Record<string, unknown>) };
    if (typeof comment.content === 'string') {
      const window = textWindow(comment.content);
      comment.content = window.content;
      comment.truncated = window.truncated;
      comment.next_content_offset_chars = window.next_offset_chars;
    }
    result.comment = comment;
  }
  return result;
}

/** Write receipts expose only state needed for the next decision. */
function compactMutationReceipt(data: unknown): Record<string, unknown> {
  const source = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  // Non-task mutations (delete/accept/workspace lifecycle) keep their own compact result shape.
  if (source.id === undefined || source.archived_at !== undefined || source.archived_reason !== undefined)
    return source;
  const keys = [
    'id',
    'workspace_id',
    'title',
    'status',
    'priority',
    'parent_issue_id',
    'claimed_by',
    'claimed_at',
    'claim_fence',
    'updated_at',
    'due_date',
    'due_time',
    'git_commit',
    'knowledge_hint',
    'comment',
    'claim',
    'changelog',
    'skipped',
  ];
  const result = Object.fromEntries(keys.filter((key) => source[key] !== undefined).map((key) => [key, source[key]]));
  if (result.comment && typeof result.comment === 'object' && !Array.isArray(result.comment)) {
    const comment = result.comment as Record<string, unknown>;
    const window = textWindow(typeof comment.content === 'string' ? comment.content : '', 0, 12000);
    result.comment = {
      id: comment.id,
      issue_id: comment.issue_id,
      author: comment.author,
      ts: comment.ts,
      content: window.content,
      truncated: window.truncated,
      next_content_offset_chars: window.next_offset_chars,
      ...(comment.attachments ? { attachments: comment.attachments } : {}),
    };
  }
  return result;
}

/**
 * CR2-8 注册收敛：handler try/catch 与成功包装六域共用一份。
 */
export function registerBoardTool<Schema extends z.ZodTypeAny>(
  server: McpServer,
  spec: BoardToolSpec<Schema>,
  run: (input: z.infer<Schema>) => Promise<unknown>,
  agentId?: string,
): void {
  if (spec.agentHidden === true && agentId !== undefined) return;
  const { name, description, inputSchema, readOnly = true, mutation = false, onResult } = spec;
  const handler = async (input: unknown) => {
    try {
      const data = await run(input as z.infer<Schema>);
      const summary = `${name} succeeded.`;
      if (onResult) return onResult(data, summary);
      return mcpToolSuccess(mutation ? compactMutationReceipt(boundedMutationData(data)) : data, summary);
    } catch (error) {
      return mcpToolFailure(error);
    }
  };
  const meta = { description, inputSchema: inputSchema as z.ZodTypeAny, annotations: { readOnlyHint: readOnly } };
  server.registerTool(name, meta, handler);
}
