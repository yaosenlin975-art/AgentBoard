import { writeAgentBlock, writeAgentRecord } from '../agentOutput.js';
import { fetchWorkspaces, request, versionMismatch } from '../api.js';
import type { Ctx } from '../io.js';
import { CLI_VERSION } from '../version.js';
import { findCurrentWorkspace } from '../workspace.js';

interface ServerVersion {
  name?: unknown;
  version?: unknown;
  pid?: unknown;
  instance_id?: unknown;
}

export interface DoctorResult {
  ok: boolean;
  cli: { version: string; agent_id: string; agent_source: 'env' | 'default' };
  server: {
    base: string;
    reachable: boolean;
    name: string | null;
    version: string | null;
    pid: number | null;
    instance_id: string | null;
    error: string | null;
  };
  workspace: {
    status: 'ok' | 'missing' | 'ambiguous' | 'unavailable';
    id: string | null;
    name: string | null;
    path: string | null;
    error: string | null;
  };
  /** fd927877：AGENTBOARD_WORKSPACE_ID 绑定检查（MCP 写工具绑定工作区依赖它） */
  environment: {
    /** 环境变量原始值；未设置为 null */
    workspace_id_env: string | null;
    /** 命中的已登记工作区名；未设置或未命中为 null */
    matched_workspace: string | null;
  };
  issues: string[];
  warnings: string[];
}

/** 只读诊断 CLI、服务与当前工作区；返回 0/1，不抛业务错误，保证 --raw-json 始终有结构化结果。 */
export async function doctor(ctx: Ctx): Promise<number> {
  const agentSource = process.env.KB_AGENT ? 'env' : 'default';
  const result: DoctorResult = {
    ok: true,
    cli: { version: CLI_VERSION, agent_id: ctx.agentId, agent_source: agentSource },
    server: {
      base: ctx.base,
      reachable: false,
      name: null,
      version: null,
      pid: null,
      instance_id: null,
      error: null,
    },
    workspace: { status: 'unavailable', id: null, name: null, path: null, error: null },
    environment: { workspace_id_env: process.env.AGENTBOARD_WORKSPACE_ID ?? null, matched_workspace: null },
    issues: [],
    warnings: [],
  };

  if (agentSource === 'default') {
    result.warnings.push('KB_AGENT 未设置，当前使用公共身份 kb-cli；并行 agent 应设置唯一身份');
  }

  let serverVersion: ServerVersion | null = null;
  try {
    serverVersion = await request<ServerVersion>(ctx.base, 'GET', '/api/version');
    result.server.reachable = true;
    result.server.name = typeof serverVersion?.name === 'string' ? serverVersion.name : null;
    result.server.version = typeof serverVersion?.version === 'string' ? serverVersion.version : null;
    result.server.pid = typeof serverVersion?.pid === 'number' ? serverVersion.pid : null;
    result.server.instance_id = typeof serverVersion?.instance_id === 'string' ? serverVersion.instance_id : null;
    if (result.server.name !== 'agentboard-server' || result.server.version === null) {
      result.issues.push(`服务地址 ${ctx.base} 未返回有效的 AgentBoard 版本信息；请用 --server 指定正确地址`);
    }
  } catch (error) {
    result.server.error = error instanceof Error ? error.message : String(error);
    result.issues.push(result.server.error);
  }

  if (result.server.reachable && result.server.name === 'agentboard-server' && result.server.version !== null) {
    if (versionMismatch(CLI_VERSION, result.server.version)) {
      result.issues.push(`版本不匹配：CLI ${CLI_VERSION} / 服务端 ${result.server.version}`);
    }
    try {
      const spaces = await fetchWorkspaces(ctx.base, true);
      const current = findCurrentWorkspace(spaces);
      if (current === undefined) {
        result.workspace.status = 'missing';
        result.workspace.error = '当前目录不属于任何已登记工作区';
        result.issues.push('当前目录不属于任何已登记工作区；请移动到工作区根目录后重试');
      } else {
        result.workspace = {
          status: 'ok',
          id: current.id,
          name: current.name,
          path: current.path,
          error: null,
        };
      }
      // fd927877：AGENTBOARD_WORKSPACE_ID 绑定检查——缺失只给 setx 修复命令（警告，不影响 ok）；
      // de4da0af：不再罗列全部工作区（无关长列表），id 用 kb list-spaces 查询；
      // 已设但不命中任何登记区属真实配置错误（issue，doctor 退出 1）
      const envWorkspaceId = result.environment.workspace_id_env;
      if (envWorkspaceId === null) {
        result.warnings.push(
          'AGENTBOARD_WORKSPACE_ID 未设置；MCP 写工具需它绑定工作区（kb CLI 不受影响）。'
            + '修复：kb list-spaces 查工作区 id 后 setx AGENTBOARD_WORKSPACE_ID <id>（新开终端生效）',
        );
      } else {
        const matched = spaces.find(space => space.id === envWorkspaceId);
        result.environment.matched_workspace = matched?.name ?? null;
        if (matched === undefined) {
          result.issues.push(`AGENTBOARD_WORKSPACE_ID=${envWorkspaceId} 不在任何已登记工作区；请更正为有效工作区 id`);
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const ambiguous = message.includes('多个工作区');
      result.workspace.status = ambiguous ? 'ambiguous' : 'missing';
      result.workspace.error = message;
      result.issues.push(ambiguous
        ? '当前目录匹配多个工作区；请移动到唯一工作区根目录后重试'
        : message);
    }
  }

  result.ok = result.issues.length === 0;
  if (ctx.json) {
    ctx.io.write(`${JSON.stringify(result, null, 2)}\n`);
  } else if (ctx.outputMode === 'agent-v1') {
    writeAgentRecord(ctx, ['DOCTOR', `ok=${result.ok ? 0 : 1}`]);
    writeAgentRecord(ctx, ['CLI', `version=${result.cli.version}`, `agent=${result.cli.agent_id}`, `agent_source=${result.cli.agent_source}`]);
    writeAgentRecord(ctx, ['SERVER', `reachable=${result.server.reachable}`, `base=${result.server.base}`, `version=${result.server.version}`, `error=${result.server.error}`]);
    writeAgentRecord(ctx, ['WORKSPACE', `status=${result.workspace.status}`, `id=${result.workspace.id}`, `name=${result.workspace.name}`, `path=${result.workspace.path}`]);
    writeAgentRecord(ctx, ['ENV', `workspace_id_env=${result.environment.workspace_id_env}`, `matched_workspace=${result.environment.matched_workspace}`]);
    if (result.issues.length > 0) writeAgentBlock(ctx, 'ISSUES', result.issues.join('\n'));
    if (result.warnings.length > 0) writeAgentBlock(ctx, 'WARNINGS', result.warnings.join('\n'));
  } else {
    ctx.io.write(`DOCTOR ok=${result.ok ? 0 : 1}\n`);
    ctx.io.write(`CLI version=${result.cli.version} agent=${result.cli.agent_id} agent_source=${result.cli.agent_source}\n`);
    ctx.io.write(`SERVER reachable=${result.server.reachable} base=${result.server.base} version=${result.server.version}\n`);
    ctx.io.write(`WORKSPACE status=${result.workspace.status} id=${result.workspace.id ?? '-'} name=${result.workspace.name ?? '-'} path=${result.workspace.path ?? '-'}\n`);
    ctx.io.write(`ENV workspace_id_env=${result.environment.workspace_id_env ?? '-'} matched_workspace=${result.environment.matched_workspace ?? '-'}\n`);
    for (const issue of result.issues) ctx.io.write(`ISSUE ${issue}\n`);
    for (const warning of result.warnings) ctx.io.write(`WARNING ${warning}\n`);
  }
  return result.ok ? 0 : 1;
}
