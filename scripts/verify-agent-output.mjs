import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(root, 'packages', 'cli', 'dist', 'index.js');
const cliVersion = '0.1.0';
const workspace = { id: 'ws-1', name: 'agent-output fixture', path: root, created_at: 1 };
const now = 1_793_000_000_000;

if (!existsSync(cli)) throw new Error('CLI build is missing; run pnpm --config.verify-deps-before-run=false --filter @agentboard/cli build first.');

function issue(id, index, status = '待规划', claimedBy = null) {
  return {
    id,
    workspace_id: workspace.id,
    title: `导出验证任务 ${index}`,
    description: `验收说明 ${index}`,
    priority: index % 3 === 0 ? '高' : '中',
    labels: ['cli', `batch-${index % 4}`],
    status,
    sort_order: index,
    parent_issue_id: null,
    claimed_by: claimedBy,
    claimed_at: claimedBy === null ? null : now,
    claim_lease_until: claimedBy === null ? null : now + 60_000,
    last_heartbeat_at: claimedBy === null ? null : now,
    session_id: null,
    due_date: null,
    due_time: null,
    comment_count: index % 4,
    dependency_violation: null,
    decision_locked: false,
    open_decision_id: null,
    decision_grace_until: null,
    decision_waiting_seconds: null,
    blocked_by_count: index % 3,
    blocked_by_open_count: 0,
    resolved: true,
    created_at: now - index * 1_000,
    updated_at: now + index * 1_000,
    children_total: 0,
    children_closed: 0,
  };
}

const tasks = Array.from({ length: 16 }, (_, index) => issue(
  `task-${String(index + 1).padStart(2, '0')}`,
  index + 1,
  index === 15 ? '已关闭' : index < 2 ? '进行中' : '待规划',
  index === 1 ? 'agent-owner' : null,
));
const statsTasks = tasks.filter(item => item.status !== '已关闭');
const detail = {
  ...issue('metric-show', 1, '待规划'),
  title: '输出契约回归验收',
  description: '验证固定前缀、兼容输出与字节预算。\n第二行含中文与 emoji 🙂。',
  open_decision_id: null,
  children_total: 0,
};
const comments = [
  {
    id: 'comment-1', issue_id: detail.id, author: 'agent:fixture', content: '检查 raw JSON 与 legacy 回滚。', ts: now,
    attachments: [{ id: 'attachment-1', file_name: 'report.png', mime_type: 'image/png', size_bytes: 321, url: '/api/issues/metric-show/attachments/attachment-1', delivery_state: 'unknown' }],
  },
  { id: 'comment-2', issue_id: detail.id, author: 'user', content: '保留退出码语义。', ts: now + 1 },
];
const pages = Array.from({ length: 8 }, (_, index) => ({
  id: `page-${index + 1}`,
  scope: 'common',
  workspace_id: null,
  slug: `output-contract-${index + 1}`,
  title: `输出契约样例 ${index + 1}`,
  body_md: `# 样例 ${index + 1}\n\n${'agent-v1 metadata fixture. '.repeat(8)}`,
  status: 'active',
  revision: 3,
  expires_at: null,
  created_by: 'fixture-agent',
  updated_by: 'fixture-agent',
  created_at: now,
  updated_at: now,
  sources: [{ source_id: `file:sample-${index + 1}`, source_type: 'file', locator: `docs/sample-${index + 1}.md`, captured_at: now, content_hash: 'a'.repeat(64) }],
  evidence: [{ source_id: `file:sample-${index + 1}`, locator: `docs/sample-${index + 1}.md:1-8` }],
  category: 'solved',
  landed: 'landed',
  domain: 'infra',
  link_info: { markdown: `[样例](knowledge:page-${index + 1})`, text: 'large legacy link field' },
}));
const logRecord = {
  id: 'log-1', workspace_id: workspace.id, origin_workspace_id: workspace.id, origin_workspace_name: workspace.name,
  origin_workspace_path: root, title: 'CLI agent-v1 输出迁移', body_md: '记录协议格式与兼容开关。', change_type: '调整',
  occurred_at: now, created_by: 'fixture-agent', updated_by: 'fixture-agent', created_at: now, updated_at: now,
  revision: 3, legacy_source_key: null, issue_id: null,
};
const builtInStatuses = [
  { id: 'status-plan', workspace_id: workspace.id, name: '待规划', kind: 'open', sort_order: 10, is_builtin: 1 },
  { id: 'status-started', workspace_id: workspace.id, name: '进行中', kind: 'started', sort_order: 20, is_builtin: 1 },
  { id: 'status-review', workspace_id: workspace.id, name: '待验收', kind: 'review', sort_order: 30, is_builtin: 1 },
  { id: 'status-closed', workspace_id: workspace.id, name: '已关闭', kind: 'done', sort_order: 40, is_builtin: 1 },
  { id: 'status-deprecated', workspace_id: workspace.id, name: '已废弃', kind: 'deprecated', sort_order: 50, is_builtin: 1 },
];

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'x-agentboard-version': cliVersion });
  res.end(JSON.stringify(body));
}

function mockReply(reqUrl) {
  const url = new URL(reqUrl, 'http://127.0.0.1');
  if (url.pathname === '/api/workspaces') return [200, [workspace]];
  if (url.pathname === `/api/workspaces/${workspace.id}/statuses`) return [200, builtInStatuses];
  if (url.pathname === '/api/issues/counts') {
    return [200, { items: [{
      workspace_id: workspace.id,
      total: tasks.length,
      counts: { 待规划: 13, 进行中: 2, 待验收: 0, 已关闭: 1, 已废弃: 0 },
    }] }];
  }
  if (url.pathname === '/api/issues') {
    if (url.searchParams.get('fields') === 'status,claimed_by,blocked_by_open_count') return [200, statsTasks];
    if (url.searchParams.has('kinds')) return [200, tasks.filter(item => item.status !== '已关闭')];
    return [200, tasks];
  }
  if (url.pathname === `/api/issues/${detail.id}/comments`) return [200, comments];
  if (url.pathname === `/api/issues/${detail.id}`) return [200, detail];
  if (/^\/api\/issues\/task-\d+\/dependencies$/.test(url.pathname)) {
    return [200, { blockers: [], blocked: [], related: [], duplicate: [] }];
  }
  if (url.pathname === '/api/knowledge/pages') return [200, { items: pages, next_offset: null }];
  if (url.pathname === `/api/workspaces/${workspace.id}/changelog`) return [200, { items: [logRecord], next_offset: null }];
  if (url.pathname.startsWith('/api/issues/missing')) return [404, { error: { code: 'NOT_FOUND', message: '任务不存在' } }];
  return [404, { error: { code: 'NOT_FOUND', message: `mock 未匹配：${url.pathname}` } }];
}

function runCli(base, args, outputMode = 'agent-v1') {
  const env = { ...process.env };
  delete env.KB_OUTPUT;
  delete env.KB_METRICS;
  if (outputMode === 'legacy') env.KB_OUTPUT = 'legacy';
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [cli, '--server', base, ...args], { cwd: root, env, windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timeout = setTimeout(() => child.kill(), 20_000);
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.once('error', error => { clearTimeout(timeout); rejectRun(error); });
    child.once('close', code => {
      clearTimeout(timeout);
      resolveRun({ code: code ?? 1, stdout, stderr });
    });
  });
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function comparableRawJson(name, output) {
  if (name !== 'stats') return output;
  let replacements = 0;
  const normalized = output.replace(/("generated_at"\s*:\s*")[^"]*(")/u, (_match, prefix, suffix) => {
    replacements += 1;
    return `${prefix}<dynamic>${suffix}`;
  });
  assert(replacements === 1, 'stats raw-json must contain exactly one generated_at field');
  return normalized;
}

function verifySkillsExamples() {
  const walk = directory => readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return walk(path);
    return entry.isFile() && entry.name.endsWith('.md') ? [path] : [];
  });
  const parseLines = walk(join(root, 'skills')).flatMap(path =>
    readFileSync(path, 'utf8').split(/\r?\n/).map((line, index) => ({ path, index: index + 1, line }))
      .filter(item => /\bkb\b/.test(item.line) && /(JSON\.parse|\|\s*jq\b)/i.test(item.line)));
  const defaults = parseLines.filter(item => !item.line.includes('--raw-json'));
  assert(defaults.length === 0, `skills contain ${defaults.length} default-output JSON parse examples: ${defaults.map(item => `${item.path}:${item.index}`).join(', ')}`);
  return parseLines.length;
}

const cases = [
  { name: 'list-tasks', args: ['list-tasks', '--workspace', workspace.id, '--all-status'], max: 0.30, legacy: 'id' },
  { name: 'next', args: ['next', '--workspace', workspace.id, '--limit', '4'], max: 0.20, legacy: '可派卡' },
  { name: 'knowledge-list', args: ['knowledge', 'list', '--scope', 'common', '--limit', '10'], max: 0.20, legacy: '输出契约样例 1' },
  { name: 'changelog-list', args: ['changelog', 'list', '--workspace', workspace.id, '--limit', '1'], max: 0.20, legacy: 'CLI agent-v1 输出迁移' },
  { name: 'show', args: ['show', detail.id, '--comments', 'all'], max: 0.75, legacy: `id: ${detail.id}` },
  { name: 'stats', args: ['stats', '--workspace', workspace.id], legacy: '生成时间:' },
];

const server = createServer((req, res) => {
  const [status, body] = mockReply(req.url ?? '/');
  sendJson(res, status, body);
});

try {
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const address = server.address();
  const base = `http://127.0.0.1:${address.port}`;
  const readings = [];

  for (const item of cases) {
    const agent = await runCli(base, item.args);
    const raw = await runCli(base, ['--raw-json', ...item.args]);
    const alias = await runCli(base, ['--json', ...item.args]);
    const legacy = await runCli(base, item.args, 'legacy');
    assert(agent.code === 0 && raw.code === 0 && alias.code === 0 && legacy.code === 0, `${item.name} exit codes: agent=${agent.code}, raw=${raw.code}, alias=${alias.code}, legacy=${legacy.code}`);
    assert(comparableRawJson(item.name, raw.stdout) === comparableRawJson(item.name, alias.stdout)
      && raw.stderr === alias.stderr, `${item.name}: --raw-json and --json differ outside dynamic fields`);
    assert(legacy.stdout.includes(item.legacy), `${item.name}: KB_OUTPUT=legacy did not restore its prior output marker`);
    if (item.max !== undefined) {
      const agentBytes = Buffer.byteLength(agent.stdout, 'utf8');
      const rawBytes = Buffer.byteLength(raw.stdout, 'utf8');
      const ratio = rawBytes === 0 ? 0 : agentBytes / rawBytes;
      assert(ratio <= item.max, `${item.name} output is ${(ratio * 100).toFixed(1)}% of raw-json; limit ${(item.max * 100).toFixed(0)}%`);
      readings.push({ name: item.name, agentBytes, rawBytes, ratio, max: item.max });
    }
    if (item.name === 'stats') {
      assert(agent.stdout.startsWith('STATS ') && !agent.stdout.includes('generated_at'), 'stats default must use STATS without generated_at');
      assert(legacy.stdout.includes('生成时间:') && !legacy.stdout.startsWith('STATS '), 'stats legacy output must retain generated time');
    }
  }

  const agentError = await runCli(base, ['show', 'missing']);
  const rawError = await runCli(base, ['--raw-json', 'show', 'missing']);
  const aliasError = await runCli(base, ['--json', 'show', 'missing']);
  const legacyError = await runCli(base, ['show', 'missing'], 'legacy');
  assert(agentError.code === 1 && rawError.code === 1 && aliasError.code === 1 && legacyError.code === 1, 'show missing exit code changed across output modes');
  assert(agentError.stderr.startsWith('ERROR NOT_FOUND '), 'agent-v1 errors must use ERROR on stderr');
  assert(rawError.stdout === aliasError.stdout && rawError.stderr === aliasError.stderr, 'error --raw-json and --json differ byte-for-byte');
  assert(legacyError.stderr.includes('任务不存在'), 'legacy error text was not restored');

  const skillExamples = verifySkillsExamples();
  for (const reading of readings) {
    console.log(`KB_METRICS ${reading.name} agent=${reading.agentBytes}B raw_json=${reading.rawBytes}B ratio=${(reading.ratio * 100).toFixed(1)}% limit=${(reading.max * 100).toFixed(0)}%`);
  }
  console.log(`KB_METRICS skills_raw_json_examples=${skillExamples} skills_default_json_parse_examples=0`);
  console.log('KB_METRICS raw_json_alias=equivalent stats_generated_at=normalized legacy_rollback=ok error_exit_code=1 stats_default_generated_at=omitted');
} catch (error) {
  console.error(`verify-agent-output: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await new Promise(resolveClose => server.close(() => resolveClose()));
}
