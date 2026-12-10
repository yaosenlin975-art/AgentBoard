import { textWindow } from '@agentboard/shared';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod/v4';
import type { McpConfig } from '../config.js';
import { requireAgentId, resolveWorkspaceId } from '../config.js';
import { AgentBoardApiClient } from '../apiClient.js';
import { registerBoardTool } from './register.js';
import { resolveIdByRef, withIdPrefixFallback } from './idRef.js';
import { changeTypeField, requestIdField, workspaceField } from './schemaText.js';

type JsonObject = Record<string, unknown>;

/**
 * MCP-C2：工作区变更日志（list / show / create）。
 * 只消费 LOG01 的 REST：GET/POST `/workspaces/:workspaceId/changelog`。
 * 列表只回摘要（正文窗口 300），详情才回正文（窗口 12000）。
 */

const changeTypeSchema = changeTypeField;

function boundedBody(value: unknown, max: number) {
  const window = textWindow(typeof value === 'string' ? value : '', 0, max);
  return { body_md: window.content, body_truncated: window.truncated, next_offset_chars: window.next_offset_chars };
}

function summarizeEntry(entry: JsonObject): JsonObject {
  const body = boundedBody(entry.body_md, 300);
  return {
    id: entry.id,
    workspace_id: entry.workspace_id,
    title: entry.title,
    change_type: entry.change_type,
    occurred_at: entry.occurred_at,
    created_by: entry.created_by,
    revision: entry.revision,
    issue_id: entry.issue_id ?? null,
    ...body,
  };
}

async function resolveChangelogId(api: AgentBoardApiClient, workspaceId: string, ref: string): Promise<string> {
  const path = `/workspaces/${encodeURIComponent(workspaceId)}/changelog`;
  return resolveIdByRef<JsonObject>(ref, {
    fieldName: 'changelog_id',
    notFoundCode: 'CHANGELOG_NOT_FOUND',
    listAll: (prefix) => withIdPrefixFallback(async () => {
      const page = await api.get<{ items: JsonObject[] }>(path, { limit: 100, id_prefix: prefix }, 'WORKSPACE_NOT_FOUND');
      return page.items ?? [];
    }, async () => {
      const out: JsonObject[] = [];
      let offset = 0;
      for (;;) {
        const page = await api.get<{ items: JsonObject[]; next_offset: number | null }>(path, { limit: 100, offset }, 'WORKSPACE_NOT_FOUND');
        const items = page.items ?? [];
        out.push(...items);
        if (page.next_offset === null || items.length === 0) break;
        offset = page.next_offset;
      }
      return out;
    }),
    idOf: item => String(item.id ?? ''),
    describe: item => `${String(item.id ?? '')}${item.title === undefined ? '' : ` · ${String(item.title)}`}`,
  });
}

export function registerChangelogTools(server: McpServer, config: McpConfig, api: AgentBoardApiClient): void {
  registerBoardTool(server, {
    name: 'list_changelog',
    description: 'List change-log entries with body previews.',
    inputSchema: z.object({
      ...workspaceField,
      limit: z.number().int().min(1).max(100).default(20).describe('Max entries.'),
      offset: z.number().int().min(0).default(0).describe('Row offset.'),
      change_type: changeTypeSchema.optional(),
      q: z.string().trim().max(200).optional().describe('Substring filter.'),
    }).strict(),
  }, async ({ workspace_id, limit, offset, change_type, q }) => {
    const workspaceId = resolveWorkspaceId(config, workspace_id, 'task');
    const page = await api.get<{ items: JsonObject[]; next_offset: number | null }>(
      `/workspaces/${encodeURIComponent(workspaceId)}/changelog`,
      { limit, offset, ...(change_type === undefined ? {} : { change_type }), ...(q === undefined ? {} : { q }) },
      'WORKSPACE_NOT_FOUND',
    );
    return {
      workspace_id: workspaceId,
      items: (page.items ?? []).map(summarizeEntry),
      next_offset: page.next_offset ?? null,
    };
  });

  registerBoardTool(server, {
    name: 'get_changelog',
    description: 'Read one change-log entry with a bounded body window.',
    inputSchema: z.object({
      ...workspaceField,
      changelog_id: z.string().trim().min(1).describe('Changelog UUID.'),
      body_offset: z.number().int().min(0).default(0).describe('Body offset.'),
      body_max_chars: z.number().int().min(1).max(20000).default(12000)
        .describe('Max body chars.'),
    }).strict(),
    agentHidden: true,
  }, async ({ workspace_id, changelog_id, body_offset, body_max_chars }) => {
    const workspaceId = resolveWorkspaceId(config, workspace_id, 'task');
    const resolvedId = await resolveChangelogId(api, workspaceId, changelog_id);
    const entry = await api.get<JsonObject>(
      `/workspaces/${encodeURIComponent(workspaceId)}/changelog/${encodeURIComponent(resolvedId)}`,
      {},
      'CHANGELOG_NOT_FOUND',
    );
    const window = textWindow(String(entry.body_md ?? ''), body_offset, body_max_chars);
    return {
      entry: {
        ...entry,
        body_md: window.content,
        body_truncated: window.truncated,
        next_offset_chars: window.next_offset_chars,
      },
    };
  }, config.agentId);

  registerBoardTool(server, {
    name: 'create_changelog',
    description: 'Append a change-log entry; issue_id satisfies the task changelog gate.',
    readOnly: false,
    mutation: true,
    inputSchema: z.object({
      ...workspaceField,
      ...requestIdField,
      title: z.string().trim().min(1).max(200).describe('Entry title.'),
      body_md: z.string().min(1).max(100000)
        .describe('Entry body.'),
      change_type: changeTypeSchema.default('新增'),
      occurred_at: z.number().int().nonnegative().optional()
        .describe('Change ms.'),
      issue_id: z.string().uuid().optional()
        .describe('Task UUID.'),
    }).strict(),
  }, async ({ workspace_id, request_id, title, body_md, change_type, occurred_at, issue_id }) => {
    const workspaceId = resolveWorkspaceId(config, workspace_id, 'task');
    const actor = requireAgentId(config);
    const entry = await api.mutate<JsonObject>(
      'POST',
      `/workspaces/${encodeURIComponent(workspaceId)}/changelog`,
      {
        title,
        body_md,
        change_type,
        actor,
        ...(occurred_at === undefined ? {} : { occurred_at }),
        ...(issue_id === undefined ? {} : { issue_id }),
      },
      request_id,
      undefined,
      'WORKSPACE_NOT_FOUND',
    );
    return { entry: summarizeEntry(entry) };
  });
}
