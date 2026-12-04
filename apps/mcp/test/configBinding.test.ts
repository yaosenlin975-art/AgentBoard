import { describe, expect, it } from 'vitest';
import { loadMcpConfig, requireAgentId, resolveWorkspaceId } from '../src/config.js';

describe('MCP binding config', () => {
  it('global AGENTBOARD_AGENT_ID binds audit actor without workspace binding', () => {
    const config = loadMcpConfig({
      AGENTBOARD_BASE_URL: 'http://127.0.0.1:8787',
      AGENTBOARD_AGENT_ID: 'agentboard-mcp',
    });
    expect(config.workspaceId).toBeUndefined();
    expect(requireAgentId(config)).toBe('agentboard-mcp');
    expect(resolveWorkspaceId(config, 'workspace-a')).toBe('workspace-a');
  });

  it('missing AGENTBOARD_AGENT_ID still rejects write tools', () => {
    const config = loadMcpConfig({ AGENTBOARD_BASE_URL: 'http://127.0.0.1:8787' });
    expect(() => requireAgentId(config)).toThrowError(/AGENTBOARD_AGENT_ID/);
  });
});
