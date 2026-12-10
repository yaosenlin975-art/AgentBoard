import { afterEach, describe, expect, it } from 'vitest';
import { createHarness } from './helpers.js';

const DESC_BUDGET = 3_000;
// 36_500 = 原 35_000 + 约 1.0k：TRIAL-FIX-MCP 按已批准契约给 create/update_task 补 due_date/due_time、
// 给 create/revise_knowledge 补 domain/category/landed（与 REST 同名同语义）。字段本身不可裁剪，
// 故只上调上限并保留体积闸语义；新增字段描述已压到最短。
const SCHEMA_BUDGET = 36_500;

describe('MCP tool surface budget', () => {
  const harnesses: Array<ReturnType<typeof createHarness>> = [];
  afterEach(async () => {
    await Promise.all(harnesses.splice(0).map((harness) => harness.close()));
  });

  it('keeps descriptions and input schemas within the agreed budget', async () => {
    const harness = createHarness({ baseUrl: 'http://127.0.0.1:8787', workspaceId: 'workspace-a', agentId: 'codex' });
    harnesses.push(harness);
    await harness.start();
    const tools = ((await harness.request('tools/list')).result as { tools: Array<{ description?: string; inputSchema?: unknown }> }).tools;
    const descTotal = tools.reduce((sum, tool) => sum + (tool.description?.length ?? 0), 0);
    const schemaTotal = tools.reduce((sum, tool) => sum + JSON.stringify(tool.inputSchema ?? {}).length, 0);
    expect(tools).toHaveLength(46);
    expect(descTotal).toBeLessThanOrEqual(DESC_BUDGET);
    expect(schemaTotal).toBeLessThanOrEqual(SCHEMA_BUDGET);
  });
});
