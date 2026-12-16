 import { http, HttpResponse } from 'msw';
 import { setupServer } from 'msw/node';
 import type { DailyGoalStore } from '../lib/dailyGoal';
/** 默认 handlers：空列表；各测试按需 server.use 覆盖。
 * 聊天/账号移除（W2）：/api/skills（聊天联想）、/api/sessions*、账号/签到/额度/凭据类 mock 已删；
 * f339eb31 后看板也不再请求 /api/sessions，个别用例残留的空 mock 无害。 */
export const server = setupServer(
  http.get('/api/workspaces', () => HttpResponse.json([])),
  http.get('/api/issues', () => HttpResponse.json([])),
  // Board's independent 15s reconciliation witness (each test can override exact counts).
  http.get('/api/issues/counts', () => HttpResponse.json({ items: [] })),
  // 工作区状态字典默认空（组件回落内置五条；各测试按需覆盖）
  http.get('/api/workspaces/:id/statuses', () => HttpResponse.json([])),
  // 任务详情「依赖」区默认无依赖（DEP-3；各测试可覆盖）
  http.get('/api/issues/:id/dependencies', () => HttpResponse.json({ blockers: [], blocked: [] })),
  // D7：详情附件路径索引默认空列表（各测试可覆盖）
  http.get('/api/issues/:id/attachments', () => HttpResponse.json({ items: [], next_offset: null })),
  // DEC-6：待决策列表 / 徽标 / 详情默认空（各测试用 server.use 覆盖）
  http.get('/api/decisions', () =>
    HttpResponse.json({ decisions: [], counts: { grace: 0, open: 0, stale_open: 0, answered_recent: 0 } }),
  ),
  http.get('/api/workspaces/:id/decisions/count', () =>
    HttpResponse.json({ grace: 0, open: 0, stale_open: 0, answered_recent: 0 }),
  ),
  http.get('/api/decisions/:id', () =>
    HttpResponse.json({ error: { code: 'NOT_FOUND', message: '决策不存在' } }, { status: 404 }),
  ),
  // P1-C 人设列表：默认空（设置页人设区会拉；各测试按需覆盖）
  http.get('/api/personas', () => HttpResponse.json([])),
  http.get('/api/clis', () =>
    HttpResponse.json([
      { id: 'codebuddy', displayName: 'CodeBuddy', installed: false, version: null },
      { id: 'codex', displayName: 'Codex', installed: false, version: null },
      { id: 'opencode', displayName: 'OpenCode', installed: false, version: null },
      { id: 'dsh', displayName: 'DSH', installed: false, version: null },
    ]),
  ),
  // P1-6（卡 4b436266）：发送前 trigger preview 默认无收件人（各测试按需覆盖）
  http.post('/api/issues/:id/comments/trigger-preview', () => HttpResponse.json({ recipients: [] })),
  // P1-7（卡 77a8bc15）：steer 回执默认空（各测试按需覆盖）
  http.get('/api/issues/:id/supplements', () => HttpResponse.json({ supplements: [] })),
  // 顶栏/设置弹窗版本号（各测试可覆盖）
  http.get('/api/version', () => HttpResponse.json({ name: 'agentboard-server', version: '0.1.0' })),
  // 卡 77d1a6b5：会话抽屉/新建会话弹窗默认数据（各测试按需覆盖）
  http.get('/api/chat/sessions/all', () => HttpResponse.json({ sessions: [] })),
  http.get('/api/clis/:id/models', () => HttpResponse.json([])),
  // MCP-HARNESS（卡 77d25bd6）：Harness 快速配置默认 4 目标（各测试按需覆盖；未覆盖也能安全渲染）
  http.get('/api/system/mcp-targets', () =>
    HttpResponse.json({
      server_name: 'agentboard',
      mcp: {
        entry_path: 'D:/repo/apps/mcp/dist/index.js',
        entry_missing: false,
        command: 'node',
        args: ['D:/repo/apps/mcp/dist/index.js'],
        env: { AGENTBOARD_BASE_URL: 'http://127.0.0.1:9000' },
      },
      targets: [
        { id: 'pi', label: 'Pi Desktop', configPath: 'C:/Users/u/.pi/agent/mcp.json', format: 'json', exists: true, configured: false, error: null },
        { id: 'codex', label: 'Codex', configPath: 'C:/Users/u/.codex/config.toml', format: 'toml', exists: false, configured: false, error: null },
        { id: 'deepseek', label: 'Deepseek Harness', configPath: 'C:/Users/u/.deepseek/mcp.json', format: 'json', exists: false, configured: false, error: null },
        { id: 'zcode', label: 'Z code', configPath: 'C:/Users/u/.zcode/cli/config.json', format: 'json', exists: false, configured: false, error: null },
      ],
    })),
  // 今日目标服务端主存储（卡 519a8765）：默认空库，不覆盖本地已有目标；各测试按需覆盖。
  http.get('/api/daily-goals', () => HttpResponse.json({ store: null, updatedAt: null })),
  http.put('/api/daily-goals', async ({ request }) => {
    const body = (await request.json()) as { store: DailyGoalStore };
    return HttpResponse.json({ store: body.store, updatedAt: Date.now() });
  }),
);
