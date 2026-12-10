import { isIP } from 'node:net';

export interface McpConfig {
  baseUrl: string;
  workspaceId?: string;
  /** AGENTBOARD_WORKSPACE_NAME：按工作区名绑定（启动时预取 /workspaces 匹配）。 */
  workspaceName?: string;
  /** 预取的「id (name)」候选列表，供 WORKSPACE_REQUIRED 错误信息展示；预取失败时缺省。 */
  workspaceCandidates?: string[];
  agentId?: string;
}

export class McpError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly retryable = false,
    readonly operationState?: 'unknown',
    readonly details?: { current_updated_at?: number; current_revision?: number; candidates?: string[] },
    readonly httpStatus?: number,
  ) {
    super(message);
    this.name = 'McpError';
  }
}

function loopbackBaseUrl(raw: string | undefined): string {
  const value = raw?.trim() || 'http://127.0.0.1:8787';
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new McpError('INVALID_CONFIG', 'AGENTBOARD_BASE_URL must be a loopback HTTP URL.');
  }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const loopback =
    hostname === 'localhost' ||
    (isIP(hostname) === 4 && hostname.startsWith('127.')) ||
    (isIP(hostname) === 6 && hostname === '::1');
  if (
    url.protocol !== 'http:' ||
    !loopback ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new McpError(
      'INVALID_CONFIG',
      'AGENTBOARD_BASE_URL must be a loopback HTTP origin without credentials or path.',
    );
  }
  return url.origin;
}

export function loadMcpConfig(env: NodeJS.ProcessEnv = process.env): McpConfig {
  return {
    baseUrl: loopbackBaseUrl(env.AGENTBOARD_BASE_URL),
    ...(env.AGENTBOARD_WORKSPACE_ID?.trim() ? { workspaceId: env.AGENTBOARD_WORKSPACE_ID.trim() } : {}),
    ...(env.AGENTBOARD_WORKSPACE_NAME?.trim() ? { workspaceName: env.AGENTBOARD_WORKSPACE_NAME.trim() } : {}),
    ...(env.AGENTBOARD_AGENT_ID?.trim() ? { agentId: env.AGENTBOARD_AGENT_ID.trim() } : {}),
  };
}

/** 「<id> (<name>)」格式化；name 缺省时只列 id。 */
export function formatWorkspaceCandidate(workspace: { id: string; name?: string | null }): string {
  return workspace.name ? `${workspace.id} (${workspace.name})` : workspace.id;
}

/**
 * 按名字绑定工作区：精确匹配 name，找不到就抛错（附候选列表）。
 * 仅在 workspaceId 未显式给出时生效。
 */
export async function bindWorkspaceByName(config: McpConfig, fetcher: typeof fetch = fetch): Promise<McpConfig> {
  if (!config.workspaceName || config.workspaceId) return config;
  // ponytail: /workspaces 上限 100，不做翻页；>100 工作区时按名字绑定退回候选列表提示
  const res = await fetcher(new URL('/api/workspaces?limit=100', `${config.baseUrl}/`));
  const page = (await res.json()) as { items?: Array<{ id: string; name: string }> };
  const match = page.items?.find((item) => item.name === config.workspaceName);
  if (!match) {
    const candidates = page.items?.map((item) => formatWorkspaceCandidate(item)) ?? [];
    throw new McpError(
      'INVALID_CONFIG',
      `AGENTBOARD_WORKSPACE_NAME '${config.workspaceName}' matched no workspace. ` +
        `Available: ${candidates.length ? candidates.join(', ') : '(workspaces could not be listed)'}`,
      false,
      undefined,
      { candidates },
    );
  }
  return { ...config, workspaceId: match.id };
}

/**
 * 启动期准备：workspaceId 已定则原样返回；否则先按名字绑定（bindWorkspaceByName），
 * 仍未绑定则预取工作区候选列表（失败静默降级），供 WORKSPACE_REQUIRED 错误信息展示。
 */
export async function prepareMcpConfig(config: McpConfig, fetcher: typeof fetch = fetch): Promise<McpConfig> {
  if (config.workspaceId) return config;
  if (config.workspaceName) return bindWorkspaceByName(config, fetcher);
  try {
    const res = await fetcher(new URL('/api/workspaces?limit=100', `${config.baseUrl}/`));
    const page = (await res.json()) as { items?: Array<{ id: string; name?: string }> };
    return { ...config, workspaceCandidates: page.items?.map((item) => formatWorkspaceCandidate(item)) };
  } catch {
    return config; // 预取失败静默降级：错误信息退回无列表版本
  }
}

/**
 * 工具族：决定「未绑定工作区」时 WORKSPACE_REQUIRED 的文案。
 * 原实现所有工具共用一句 `for this task operation`，把知识页/统计/协作类都叫成任务操作，
 * 调用方看不出缺的是哪个上下文（C7）。
 */
export type WorkspaceFamily = 'task' | 'knowledge' | 'stats' | 'collab';

const FAMILY_LABEL: Record<WorkspaceFamily, string> = {
  task: 'a task operation',
  knowledge: 'a knowledge-page operation',
  stats: 'a board statistics operation',
  collab: 'a collaboration operation (next_tasks / stop_check)',
};

export function resolveWorkspaceId(
  config: McpConfig,
  inputWorkspaceId?: string,
  family: WorkspaceFamily = 'task',
): string {
  const explicit = inputWorkspaceId?.trim();
  if (config.workspaceId) {
    if (explicit && explicit !== config.workspaceId) {
      throw new McpError('WORKSPACE_BOUND', 'This MCP server is bound to a different workspace.');
    }
    return config.workspaceId;
  }
  if (!explicit) {
    throw new McpError(
      'WORKSPACE_REQUIRED',
      `Specify workspace_id for ${FAMILY_LABEL[family]}. ` +
        'Pass workspace_id explicitly, or set AGENTBOARD_WORKSPACE_ID when launching this MCP server. ' +
        'Until a workspace is bound, task/page ids cannot be validated (a malformed or unknown id also reports this error).' +
        (config.workspaceCandidates?.length ? ` Available workspaces: ${config.workspaceCandidates.join(', ')}.` : ''),
      false,
      undefined,
      config.workspaceCandidates?.length ? { candidates: config.workspaceCandidates } : undefined,
    );
  }
  return explicit;
}

export function requireAgentId(config: McpConfig): string {
  if (!config.agentId) throw new McpError('AGENT_ID_REQUIRED', 'Set AGENTBOARD_AGENT_ID before using write tools.');
  return config.agentId;
}
