import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod/v4';
import { mcpToolFailure, mcpToolSuccess, type McpToolResponse } from './result.js';

export interface BoardToolSpec<Schema extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string;
  description: string;
  inputSchema: Schema;
  /** 默认 true（readOnlyHint 注解）；写工具传 false */
  readOnly?: boolean;
  /** 缺省 `mcpToolSuccess(data, summary)`；域内需再加工（写结果裁剪、体积闸）时覆写 */
  onResult?: (data: unknown, summary: string) => McpToolResponse;
}

/**
 * CR2-8 注册收敛：handler try/catch 与成功包装六域共用一份。
 */
export function registerBoardTool<Schema extends z.ZodTypeAny>(
  server: McpServer,
  spec: BoardToolSpec<Schema>,
  run: (input: z.infer<Schema>) => Promise<unknown>,
): void {
  const { name, description, inputSchema, readOnly = true, onResult } = spec;
  const handler = async (input: unknown) => {
    try {
      const data = await run(input as z.infer<Schema>);
      return onResult ? onResult(data, `${name} succeeded.`) : mcpToolSuccess(data, `${name} succeeded.`);
    } catch (error) {
      return mcpToolFailure(error);
    }
  };
  const meta = { description, inputSchema: inputSchema as z.ZodTypeAny, annotations: { readOnlyHint: readOnly } };
  server.registerTool(name, meta, handler);
}
