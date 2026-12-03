import { afterEach, describe, expect, it } from 'vitest';
import { createHarness } from './helpers.js';

const DESC_BUDGET = 3_000;
const SCHEMA_BUDGET = 35_000;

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
