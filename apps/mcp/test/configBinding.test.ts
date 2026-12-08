import { describe, expect, it, vi } from 'vitest';
import { bindWorkspaceByName, loadMcpConfig, prepareMcpConfig, requireAgentId, resolveWorkspaceId } from '../src/config.js';

const jsonResponse = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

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

  it('AGENTBOARD_WORKSPACE_NAME binds by exact name match', async () => {
    const config = loadMcpConfig({
      AGENTBOARD_BASE_URL: 'http://127.0.0.1:8787',
      AGENTBOARD_WORKSPACE_NAME: '任务看板',
    });
    const fetcher = vi.fn().mockResolvedValue(jsonResponse({
      items: [{ id: 'ws-1', name: 'dsh-plugins' }, { id: 'ws-2', name: '任务看板' }],
    }));
    const bound = await bindWorkspaceByName(config, fetcher as unknown as typeof fetch);
    expect(bound.workspaceId).toBe('ws-2');
  });

  it('AGENTBOARD_WORKSPACE_NAME mismatch lists candidates and errors at startup', async () => {
    const config = loadMcpConfig({
      AGENTBOARD_BASE_URL: 'http://127.0.0.1:8787',
      AGENTBOARD_WORKSPACE_NAME: 'nope',
    });
    const fetcher = vi.fn(() => jsonResponse({
      items: [{ id: 'ws-1', name: 'dsh-plugins' }, { id: 'ws-2', name: '任务看板' }],
    }));
    await expect(bindWorkspaceByName(config, fetcher as unknown as typeof fetch))
      .rejects.toThrowError(/matched no workspace/);
    await expect(bindWorkspaceByName(config, fetcher as unknown as typeof fetch))
      .rejects.toThrowError(/ws-1 \(dsh-plugins\), ws-2 \(任务看板\)/);
  });

  it('prepareMcpConfig prefetches workspace candidates for WORKSPACE_REQUIRED messages', async () => {
    const config = loadMcpConfig({ AGENTBOARD_BASE_URL: 'http://127.0.0.1:8787' });
    const fetcher = vi.fn().mockResolvedValue(jsonResponse({
      items: [{ id: 'ws-1', name: 'dsh-plugins' }, { id: 'ws-2', name: '任务看板' }],
    }));
    const prepared = await prepareMcpConfig(config, fetcher as unknown as typeof fetch);
    expect(prepared.workspaceCandidates).toEqual(['ws-1 (dsh-plugins)', 'ws-2 (任务看板)']);
    expect(() => resolveWorkspaceId(prepared)).toThrowError(/Available workspaces: ws-1 \(dsh-plugins\), ws-2 \(任务看板\)/);
    const thrown = (() => { try { resolveWorkspaceId(prepared, undefined, 'knowledge'); } catch (error) { return error; } })();
    expect((thrown as { details?: { candidates?: string[] } }).details?.candidates).toEqual(['ws-1 (dsh-plugins)', 'ws-2 (任务看板)']);
  });

  it('prepareMcpConfig degrades silently when prefetch fails', async () => {
    const config = loadMcpConfig({ AGENTBOARD_BASE_URL: 'http://127.0.0.1:8787' });
    const fetcher = vi.fn().mockRejectedValue(new Error('down'));
    const prepared = await prepareMcpConfig(config, fetcher as unknown as typeof fetch);
    expect(prepared.workspaceCandidates).toBeUndefined();
    expect(() => resolveWorkspaceId(prepared)).toThrowError(/cannot be validated/);
    expect(() => resolveWorkspaceId(prepared)).toThrowError(/^((?!Available workspaces).)*$/s);
  });
});
