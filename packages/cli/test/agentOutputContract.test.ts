import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CLI_VERSION } from '../src/version.js';
import { SERVER_VERSION_HEADER } from '../src/api.js';
import {
  formatAgentBlock,
  formatAgentError,
  formatAgentList,
  formatAgentRecord,
} from '../src/agentOutput.js';
import { grep } from '../src/commands/grep.js';
import { stats } from '../src/commands/stats.js';
import type { Ctx } from '../src/io.js';

function context(base = 'http://agentboard.test') {
  let stdout = '';
  let stderr = '';
  const ctx: Ctx = {
    base,
    outputMode: 'agent-v1',
    json: false,
    agentId: 'contract-test',
    allowCrossWorkspace: false,
    io: {
      write: text => { stdout += text; },
      writeErr: text => { stderr += text; },
      readStdin: async () => '',
    },
  };
  return { ctx, out: () => stdout, err: () => stderr };
}

afterEach(() => vi.unstubAllGlobals());

describe('跨命令 agent-v1 goldens', () => {
  it('SPACES / STATUSES / TASKS / NEXT / PAGES / LOGS / DECISIONS / ACCOUNTS', () => {
    const goldens: Array<[string, string, string]> = [
      ['SPACES', formatAgentList('SPACES', [['ws-1', '项目', 'D:/project']]), 'SPACES 1\nws-1 | 项目 | D:/project\n'],
      ['STATUSES', formatAgentList('STATUSES', [['s-1', '待规划', 'open', 10, 1]]), 'STATUSES 1\ns-1 | 待规划 | open | 10 | 1\n'],
      ['TASKS', formatAgentList('TASKS', [['task-1', '修复导出', '待规划', '高', null, null, 'cli', 2]]), 'TASKS 1\ntask-1 | 修复导出 | 待规划 | 高 | - | - | cli | 2\n'],
      ['NEXT', formatAgentList('NEXT', [['task-1', '修复导出', '待规划', '高', null]], 1), 'NEXT 1\ntask-1 | 修复导出 | 待规划 | 高 | -\nNEXT 1\n'],
      ['PAGES', formatAgentList('PAGES', [['page-1', 'cache-policy', '缓存策略', 3, 'partial']], 20), 'PAGES 1\npage-1 | cache-policy | 缓存策略 | 3 | partial\nNEXT 20\n'],
      ['LOGS', formatAgentList('LOGS', [['log-1', '修复', null, '修复导出']], 10), 'LOGS 1\nlog-1 | 修复 | - | 修复导出\nNEXT 10\n'],
      ['DECISIONS', formatAgentList('DECISIONS', [['decision-1', 'task-1', 'A 或 B？', 'grace', 30]]), 'DECISIONS 1\ndecision-1 | task-1 | A 或 B？ | grace | 30\n'],
      ['ACCOUNTS', formatAgentList('ACCOUNTS', [['deepseek', 'account-1', 'sha256:abc', 'desktop']]), 'ACCOUNTS 1\ndeepseek | account-1 | sha256:abc | desktop\n'],
    ];
    for (const [kind, actual, expected] of goldens) expect(actual, kind).toBe(expected);
  });

  it('STATS keeps its one-line golden and omits generated_at', async () => {
    const headers = { [SERVER_VERSION_HEADER]: CLI_VERSION };
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/workspaces') {
        return Response.json([{ id: 'ws-1', name: '项目', path: 'D:/project' }], { headers });
      }
      if (url.pathname === '/api/issues/counts') {
        return Response.json({ items: [{ workspace_id: 'ws-1', total: 7, counts: { 待规划: 2, 进行中: 1, 待验收: 1, 已关闭: 1, 已废弃: 2 } }] }, { headers });
      }
      if (url.pathname === '/api/issues') {
        return Response.json([
          { status: '待规划', claimed_by: null, blocked_by_open_count: 1 },
          { status: '进行中', claimed_by: 'agent-1', blocked_by_open_count: 0 },
        ], { headers });
      }
      return Response.json({ error: { code: 'NOT_FOUND', message: 'mock 未匹配' } }, { status: 404, headers });
    }));
    const output = context();
    expect(await stats(output.ctx, { workspace: 'ws-1' })).toBe(0);
    expect(output.out()).toMatch(/^STATS workspace=ws-1 at=\d{4}-\d{2}-\d{2} \d{2}:\d{2} 待规划=2 进行中=1 待验收=1 已关闭=1 已废弃=2 无主=1 被阻塞=1 总数=7\n$/);
    expect(output.out()).not.toContain('generated_at');
  });

  it('ISSUE / BLOCKERS / OK / ERROR use fixed record and length-block shapes', () => {
    const issue = [
      formatAgentRecord(['ISSUE task-1']),
      formatAgentRecord(['TITLE 修复导出']),
      formatAgentRecord(['META priority=高 labels=cli parent=- due=- sort=0']),
      formatAgentBlock('DESC', '正文'),
      formatAgentRecord(['STATE status=待规划 owner=- comments=2 updated_at=10']),
    ].join('');
    expect(issue).toBe('ISSUE task-1\nTITLE 修复导出\nMETA priority=高 labels=cli parent=- due=- sort=0\nDESC 2\n正文\nSTATE status=待规划 owner=- comments=2 updated_at=10\n');

    const blockers = formatAgentRecord(['BLOCKERS open=1 total=2']) + formatAgentRecord(['BLOCKER task-2']);
    expect(blockers).toBe('BLOCKERS open=1 total=2\nBLOCKER task-2\n');
    expect(formatAgentRecord(['OK create', 'id=task-1', 'status=待规划', 'replayed=false']))
      .toBe('OK create | id=task-1 | status=待规划 | replayed=false\n');
    expect(`${formatAgentError('NOT_FOUND', '任务不存在')}\n`).toBe('ERROR NOT_FOUND 任务不存在\n');
  });

  it('MATCHES prints the stable summary and path/line/column row', async () => {
    const root = mkdtempSync(join(tmpdir(), 'kb-agent-output-'));
    try {
      writeFileSync(join(root, 'sample.ts'), 'const value = needle;\n');
      const output = context();
      await grep(output.ctx, 'needle', { path: root, glob: ['sample.ts'] });
      expect(output.out()).toBe('MATCHES 1 truncated=false skipped=0\nsample.ts:1:15:const value = needle;\n');
      expect(output.err()).toBe('');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
