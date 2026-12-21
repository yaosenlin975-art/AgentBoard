import { afterEach, describe, expect, it } from 'vitest';
import { createHarness } from './helpers.js';

const DESC_BUDGET = 3_000;
// 36_500 = 原 35_000 + 约 1.0k：TRIAL-FIX-MCP 按已批准契约给 create/update_task 补 due_date/due_time、
// 给 create/revise_knowledge 补 domain/category/landed（与 REST 同名同语义）。字段本身不可裁剪，
// 故只上调上限并保留体积闸语义；新增字段描述已压到最短。
const SCHEMA_BUDGET = 36_500;

// 代理身份下不注册的工具；人类/CLI 身份仍保留完整工具面。
const AGENT_HIDDEN = [
  'accept_task',
  'add_status',
  'answer_decision',
  'archive_workspace',
  'delete_task',
  'extend_decision_grace',
  'find_knowledge_sources',
  'get_changelog',
  'remove_status',
  'restore_workspace',
];
const TOTAL_TOOLS = 46;

type ListedTool = { name: string; description?: string; inputSchema?: unknown };

describe('MCP tool surface budget', () => {
  const harnesses: Array<ReturnType<typeof createHarness>> = [];
  afterEach(async () => {
    await Promise.all(harnesses.splice(0).map((harness) => harness.close()));
  });

  async function listTools(agentId?: string): Promise<ListedTool[]> {
    const harness = createHarness({
      baseUrl: 'http://127.0.0.1:8787',
      workspaceId: 'workspace-a',
      agentId,
    });
    harnesses.push(harness);
    await harness.start();
    const tools = ((await harness.request('tools/list')).result as { tools: ListedTool[] }).tools;
    return tools;
  }

  it('keeps descriptions and input schemas within the agreed budget', async () => {
    const tools = await listTools('codex');
    const descTotal = tools.reduce((sum, tool) => sum + (tool.description?.length ?? 0), 0);
    const schemaTotal = tools.reduce((sum, tool) => sum + JSON.stringify(tool.inputSchema ?? {}).length, 0);
    expect(tools).toHaveLength(TOTAL_TOOLS - AGENT_HIDDEN.length);
    expect(descTotal).toBeLessThanOrEqual(DESC_BUDGET);
    expect(schemaTotal).toBeLessThanOrEqual(SCHEMA_BUDGET);
  });

  it('hides human/admin tools from agents and keeps all tools for humans', async () => {
    const agentNames = (await listTools('codex')).map((tool) => tool.name);
    for (const name of AGENT_HIDDEN) expect(agentNames).not.toContain(name);
    // 代理仍要能自己提问：ask_decision 不属于隐藏面
    expect(agentNames).toContain('ask_decision');
    expect(agentNames).toContain('withdraw_decision');

    const humanNames = (await listTools()).map((tool) => tool.name);
    expect(humanNames).toHaveLength(TOTAL_TOOLS);
    for (const name of AGENT_HIDDEN) expect(humanNames).toContain(name);
  });

  it('returns Tool not found for hidden tools under agent identity', async () => {
    const harness = createHarness({ baseUrl: 'http://127.0.0.1:8787', workspaceId: 'workspace-a', agentId: 'codex' });
    harnesses.push(harness);
    await harness.start();
    for (const name of AGENT_HIDDEN) {
      const response = await harness.request('tools/call', { name, arguments: {} });
      expect(response.result).toBeUndefined();
      expect(response.error).toMatchObject({ code: -32602 });
      expect(response.error?.message).toBe(`Tool ${name} not found`);
    }
  });
});
