import { McpError } from '../config.js';

export const MCP_TOOL_RESULT_LIMIT = 40_000;

export type McpToolResponse = {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent: Record<string, unknown>;
  isError?: boolean;
};

export function mcpToolSuccess(data: unknown, summary: string): McpToolResponse {
  // 1cc0c400：部分宿主只把 content[].text 喂给模型、丢弃 structuredContent，
  // 模型侧只剩「succeeded」空话。payload JSON 内联进 text 兜底；
  // 内联后整体超 MCP_TOOL_RESULT_LIMIT 就退回纯 summary——
  // structuredContent.data 永远保留，40K 体积闸（mcpToolResultFits）语义不变。
  let text = summary;
  try {
    const payload = JSON.stringify(data);
    if (payload !== undefined) {
      const inlined = `${summary}\n${payload}`;
      const wireLength = JSON.stringify({ content: [{ type: 'text', text: inlined }], structuredContent: { ok: true, data } }).length;
      if (wireLength <= MCP_TOOL_RESULT_LIMIT) text = inlined;
    }
  } catch {
    // payload 不可序列化（循环引用等）保持 summary-only
  }
  return { content: [{ type: 'text', text }], structuredContent: { ok: true, data } };
}

export function mcpToolFailure(error: unknown): McpToolResponse {
  // CR2-8：McpError 直通；业务 Error 只透 message 文本（不带堆栈/属性），空 message 或非 Error 保持通用文案
  const safe = error instanceof McpError
    ? error
    : new McpError('UPSTREAM_ERROR', error instanceof Error && error.message !== '' ? error.message : 'The local AgentBoard API request failed.');
  return {
    isError: true,
    // ERR-TEXT-CODE：只喂 content[].text 的宿主也能读到机器可判的 code（最小前缀，不含堆栈/payload）；
    // structuredContent 保持原形（code/message/retryable/operation_state/details）不变。
    // 边界：只覆盖 HTTP/API 业务错误与本地生成错误；SDK 参数校验失败（Input validation error）在进入工具前返回，不经过此处。
    content: [{ type: 'text', text: `${safe.code}: ${safe.message}` }],
    structuredContent: {
      ok: false,
      error: {
        code: safe.code,
        message: safe.message,
        retryable: safe.retryable,
        ...safe.details,
        ...(safe.operationState ? { operation_state: safe.operationState } : {}),
      },
    },
  };
}

export function mcpToolResultFits(response: McpToolResponse, maxChars = MCP_TOOL_RESULT_LIMIT): boolean {
  return JSON.stringify(response).length <= maxChars;
}
