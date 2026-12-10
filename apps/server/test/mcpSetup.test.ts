/**
 * MCP-HARNESS：Harness MCP 快速配置契约测试。
 *
 * 覆盖 4 种目标格式（Pi / Codex / Deepseek / Z code）的 status / install / uninstall：
 * - install 后 JSON 容器与 TOML 段内容正确、备份文件存在且保存写前原文；
 * - 幂等重跑（第二次 install 字节不变、changed=false、备份不被覆盖）；
 * - uninstall 干净移除 agentboard 条目且其余键/段原样保留；
 * - status 侦测 configured=true；入口缺失、非法 JSON、容器形状冲突、未知 id 的错误分支。
 *
 * 全程只碰临时 home（不读写真实 ~/.pi、~/.codex 等）；端口/入口路径由 deps 注入。
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import express, { type Express } from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRouter, errorHandler } from '../src/api/routes.js';
import { createApp } from '../src/index.js';
import { AttachmentStore } from '../src/services/attachments.js';
import { createTestDb, type TestDb } from './helpers.js';

const PORT = 8787;
const BASE_URL = `http://127.0.0.1:${PORT}`;

let t: TestDb;
let home: string;
let entry: string;
let app: Express;

const configPath = {
  pi: (): string => join(home, '.pi', 'agent', 'mcp.json'),
  codex: (): string => join(home, '.codex', 'config.toml'),
  deepseek: (): string => join(home, '.deepseek', 'mcp.json'),
  zcode: (): string => join(home, '.zcode', 'cli', 'config.json'),
};

/** 与写入口径一致的期望条目（JSON 目标） */
function expectedJsonEntry(): Record<string, unknown> {
  return { type: 'stdio', command: 'node', args: [entry], env: { AGENTBOARD_BASE_URL: BASE_URL } };
}

function read(path: string): string {
  return readFileSync(path, 'utf8');
}

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, 'utf8');
}

/** 用真实 createRouter 装配 app（含 /api 前缀与本卡新增路由），只注入临时 home/entry/port */
function buildApp(overrides: { homeDir?: string; entryPath?: string } = {}): Express {
  const built = express();
  built.use(express.json());
  built.use('/api', createRouter({
    db: t.db,
    getAdapter: () => { throw Error('unused'); },
    broadcast: () => {},
    attachments: new AttachmentStore(t.db, join(home, 'attachments')),
    mcpSetup: {
      homeDir: overrides.homeDir ?? home,
      entryPath: overrides.entryPath ?? entry,
      port: PORT,
    },
  }));
  built.use(errorHandler);
  return built;
}

beforeEach(() => {
  t = createTestDb();
  home = mkdtempSync(join(tmpdir(), 'agentboard-mcp-setup-'));
  // 伪造已构建的 MCP 入口：install 只校验存在性，不执行
  entry = join(home, 'repo', 'apps', 'mcp', 'dist', 'index.js');
  write(entry, '// mcp entry stub\n');
  app = buildApp();
});

afterEach(() => {
  t.cleanup();
  rmSync(home, { recursive: true, force: true });
});

describe('GET /api/system/mcp-targets', () => {
  it('返回 4 个目标：id/label/configPath/exists/configured/error 齐全，未配置时 configured=false', async () => {
    const res = await request(app).get('/api/system/mcp-targets');
    expect(res.status).toBe(200);
    expect(res.body.server_name).toBe('agentboard');
    expect(res.body.mcp.entry_path).toBe(entry);
    expect(res.body.mcp.entry_missing).toBe(false);
    expect(res.body.mcp.command).toBe('node');
    expect(res.body.mcp.args).toEqual([entry]);
    expect(res.body.mcp.env).toEqual({ AGENTBOARD_BASE_URL: BASE_URL });

    expect(res.body.targets.map((target: { id: string }) => target.id)).toEqual(['pi', 'codex', 'deepseek', 'zcode']);
    for (const target of res.body.targets) {
      expect(typeof target.label).toBe('string');
      expect(target.configPath.startsWith(home)).toBe(true);
      expect(target.exists).toBe(false);
      expect(target.configured).toBe(false);
      expect(target.error).toBeNull();
    }
    expect(res.body.targets.map((target: { configPath: string }) => target.configPath)).toEqual([
      configPath.pi(),
      configPath.codex(),
      configPath.deepseek(),
      configPath.zcode(),
    ]);
  });

  it('入口未构建：entry_missing=true 且每个目标 error 带构建提示', async () => {
    const missingApp = buildApp({ entryPath: join(home, 'repo', 'apps', 'mcp', 'dist', 'nope.js') });
    const res = await request(missingApp).get('/api/system/mcp-targets');
    expect(res.status).toBe(200);
    expect(res.body.mcp.entry_missing).toBe(true);
    expect(String(res.body.mcp.error)).toContain('MCP 未构建');
    for (const target of res.body.targets) {
      expect(String(target.error)).toContain('MCP 未构建');
    }
  });

  it('非法 JSON：该目标 configured=false 且 error 说明解析失败（其余目标不受影响）', async () => {
    write(configPath.pi(), '{ "mcpServers": ');
    const res = await request(app).get('/api/system/mcp-targets');
    expect(res.status).toBe(200);
    const pi = res.body.targets.find((target: { id: string }) => target.id === 'pi');
    expect(pi.exists).toBe(true);
    expect(pi.configured).toBe(false);
    expect(String(pi.error)).toContain('不是合法 JSON');
    const codex = res.body.targets.find((target: { id: string }) => target.id === 'codex');
    expect(codex.error).toBeNull();
  });
});

describe('POST /api/system/mcp-targets/pi/install', () => {
  const original = `${JSON.stringify({ mcpServers: { other: { type: 'stdio', command: 'x', args: [], env: {} } } }, null, 2)}\n`;

  it('写入 mcpServers.agentboard、留备份、status 变 configured=true', async () => {
    write(configPath.pi(), original);
    const res = await request(app).post('/api/system/mcp-targets/pi/install').send({});
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.changed).toBe(true);
    expect(res.body.backup_created).toBe(true);
    expect(res.body.backup_path).toBe(`${configPath.pi()}.bak-agentboard`);
    expect(res.body.target.configured).toBe(true);

    const written = JSON.parse(read(configPath.pi()));
    expect(written.mcpServers.agentboard).toEqual(expectedJsonEntry());
    // 其他条目原样保留
    expect(written.mcpServers.other).toEqual({ type: 'stdio', command: 'x', args: [], env: {} });
    // 备份保存写前原文
    expect(read(`${configPath.pi()}.bak-agentboard`)).toBe(original);

    const status = await request(app).get('/api/system/mcp-targets');
    const pi = status.body.targets.find((target: { id: string }) => target.id === 'pi');
    expect(pi.configured).toBe(true);
  });

  it('幂等重跑：第二次 install 不改文件、changed=false、备份保持最原始版本', async () => {
    write(configPath.pi(), original);
    await request(app).post('/api/system/mcp-targets/pi/install').send({});
    const first = read(configPath.pi());

    const second = await request(app).post('/api/system/mcp-targets/pi/install').send({});
    expect(second.status).toBe(200);
    expect(second.body.changed).toBe(false);
    expect(second.body.backup_created).toBe(false);
    expect(read(configPath.pi())).toBe(first);
    expect(read(`${configPath.pi()}.bak-agentboard`)).toBe(original);
    // 条目只出现一次
    expect(first.match(/"agentboard"/g)).toHaveLength(1);
  });

  it('无既有文件：新建父目录并写入容器', async () => {
    const res = await request(app).post('/api/system/mcp-targets/pi/install').send({});
    expect(res.status).toBe(200);
    expect(res.body.backup_path).toBeNull();
    expect(existsSync(`${configPath.pi()}.bak-agentboard`)).toBe(false);
    expect(JSON.parse(read(configPath.pi()))).toEqual({ mcpServers: { agentboard: expectedJsonEntry() } });
  });

  it('容器不是对象时拒绝覆盖（422 CONFIG_SHAPE_CONFLICT，文件不动）', async () => {
    const broken = `${JSON.stringify({ mcpServers: 'oops', keep: 1 }, null, 2)}\n`;
    write(configPath.pi(), broken);
    const res = await request(app).post('/api/system/mcp-targets/pi/install').send({});
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('CONFIG_SHAPE_CONFLICT');
    expect(read(configPath.pi())).toBe(broken);
    expect(existsSync(`${configPath.pi()}.bak-agentboard`)).toBe(false);
  });

  it('入口缺失时 400 MCP_ENTRY_MISSING 且不写文件', async () => {
    const missingApp = buildApp({ entryPath: join(home, 'repo', 'apps', 'mcp', 'dist', 'nope.js') });
    const res = await request(missingApp).post('/api/system/mcp-targets/pi/install').send({});
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('MCP_ENTRY_MISSING');
    expect(existsSync(configPath.pi())).toBe(false);
  });

  it('未知目标 404', async () => {
    const res = await request(app).post('/api/system/mcp-targets/cursor/install').send({});
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});

describe('deepseek（JSON，容器按现文件探测）', () => {
  it('无文件：写成 {"mcpServers":{...}}（与 Pi 同构）', async () => {
    const res = await request(app).post('/api/system/mcp-targets/deepseek/install').send({});
    expect(res.status).toBe(200);
    expect(JSON.parse(read(configPath.deepseek()))).toEqual({ mcpServers: { agentboard: expectedJsonEntry() } });
    // 嵌套目录被创建
    expect(existsSync(join(home, '.deepseek'))).toBe(true);
  });

  it('既有 servers 容器：沿用现字段名，其他 server 保留', async () => {
    const original = { servers: { legacy: { command: 'legacy-cmd', args: [] } }, note: 'keep-me' };
    write(configPath.deepseek(), `${JSON.stringify(original, null, 2)}\n`);
    await request(app).post('/api/system/mcp-targets/deepseek/install').send({});
    const written = JSON.parse(read(configPath.deepseek()));
    expect(written.note).toBe('keep-me');
    expect(written.servers.legacy).toEqual({ command: 'legacy-cmd', args: [] });
    expect(written.servers.agentboard).toEqual(expectedJsonEntry());
    expect(written.mcpServers).toBeUndefined();

    const removed = await request(app).post('/api/system/mcp-targets/deepseek/uninstall').send({});
    expect(removed.status).toBe(200);
    expect(removed.body.removed).toBe(true);
    expect(JSON.parse(read(configPath.deepseek()))).toEqual(original);
  });
});

describe('zcode（复杂 config，其他顶层键必须原样保留）', () => {
  const original = {
    plugins: { enabledPlugins: { 'github@zcode-plugins-official': true }, options: {} },
    skills: { 'C:/skills/a/SKILL.md': { enable: false } },
    mcp: {
      servers: {
        'magpie-plugin': { type: 'http', url: 'http://127.0.0.1:3425/mcp/magpie/tools/magpie-plugin' },
      },
    },
  };

  it('install 只动 mcp.servers.agentboard，plugins/skills 与其他 server 全保留；uninstall 干净移除', async () => {
    write(configPath.zcode(), `${JSON.stringify(original, null, 2)}\n`);
    const res = await request(app).post('/api/system/mcp-targets/zcode/install').send({});
    expect(res.status).toBe(200);

    const written = JSON.parse(read(configPath.zcode()));
    expect(written.plugins).toEqual(original.plugins);
    expect(written.skills).toEqual(original.skills);
    expect(written.mcp.servers['magpie-plugin']).toEqual(original.mcp.servers['magpie-plugin']);
    expect(written.mcp.servers.agentboard).toEqual(expectedJsonEntry());

    const status = await request(app).get('/api/system/mcp-targets');
    const zcode = status.body.targets.find((target: { id: string }) => target.id === 'zcode');
    expect(zcode.configured).toBe(true);

    const removed = await request(app).post('/api/system/mcp-targets/zcode/uninstall').send({});
    expect(removed.status).toBe(200);
    expect(removed.body.removed).toBe(true);
    expect(removed.body.target.configured).toBe(false);
    // 其余内容语义等价于原文件
    expect(JSON.parse(read(configPath.zcode()))).toEqual(original);
    expect(read(`${configPath.zcode()}.bak-agentboard`)).toBe(`${JSON.stringify(original, null, 2)}\n`);
  });

  it('uninstall 幂等：条目不存在时 removed=false 且不改文件', async () => {
    write(configPath.zcode(), `${JSON.stringify(original, null, 2)}\n`);
    const before = read(configPath.zcode());
    const res = await request(app).post('/api/system/mcp-targets/zcode/uninstall').send({});
    expect(res.status).toBe(200);
    expect(res.body.removed).toBe(false);
    expect(read(configPath.zcode())).toBe(before);
  });
});

describe('codex（TOML 段落，文本级替换）', () => {
  const original = [
    'model = "group/easy"',
    'notify = [ "C:\\\\Program Files\\\\x.exe", "turn-ended" ]',
    '',
    '[model_providers.custom]',
    'name = "Magpie"',
    'base_url = "http://127.0.0.1:3425"',
    '',
    '[mcp_servers.codex_plus_dsh]',
    "command = 'D:\\Program Files\\Codex++\\codex-plus-plus.exe'",
    'args = ["--codex-plus-dsh-mcp"]',
    '',
    '[mcp_servers.node_repl]',
    'command = "node_repl.exe"',
    'env_vars = ["BROWSER_USE_ACCESS_EXECUTOR_ID"]',
    '',
    '[mcp_servers.node_repl.env]',
    'NODE_REPL_NODE_PATH = "C:\\\\node.exe"',
    '',
  ].join('\n');

  it('install 追加 [mcp_servers.agentboard] 段（args 数组 + env 内联表），其他段落逐行保留', async () => {
    write(configPath.codex(), original);
    const res = await request(app).post('/api/system/mcp-targets/codex/install').send({});
    expect(res.status).toBe(200);
    expect(res.body.target.configured).toBe(true);

    const written = read(configPath.codex());
    expect(written).toContain('[mcp_servers.agentboard]\n');
    expect(written).toContain('command = "node"');
    // Windows 路径在 TOML 基本字符串里反斜杠要转义，JSON.stringify 的转义规则在此等价
    expect(written).toContain(`args = [${JSON.stringify(entry)}]`);
    expect(written).toContain(`env = { AGENTBOARD_BASE_URL = "${BASE_URL}" }`);
    // 既有段落一字不动
    for (const line of original.split('\n')) {
      if (line.trim() === '') continue;
      expect(written).toContain(line);
    }
    expect(written).toContain('[mcp_servers.node_repl.env]');
    // 备份保存写前原文
    expect(read(`${configPath.codex()}.bak-agentboard`)).toBe(original);
  });

  it('幂等重跑：段不重复、字节不变、changed=false；改端口后覆盖同一条目', async () => {
    write(configPath.codex(), original);
    await request(app).post('/api/system/mcp-targets/codex/install').send({});
    const first = read(configPath.codex());
    const second = await request(app).post('/api/system/mcp-targets/codex/install').send({});
    expect(second.body.changed).toBe(false);
    expect(read(configPath.codex())).toBe(first);
    expect(first.match(/\[mcp_servers\.agentboard\]/g)).toHaveLength(1);

    // 换端口重装：段被覆盖更新而不是新增
    const otherPortApp = express();
    otherPortApp.use(express.json());
    otherPortApp.use('/api', createRouter({
      db: t.db,
      getAdapter: () => { throw Error('unused'); },
      broadcast: () => {},
      attachments: new AttachmentStore(t.db, join(home, 'attachments')),
      mcpSetup: { homeDir: home, entryPath: entry, port: 9999 },
    }));
    otherPortApp.use(errorHandler);
    const third = await request(otherPortApp).post('/api/system/mcp-targets/codex/install').send({});
    expect(third.body.changed).toBe(true);
    const updated = read(configPath.codex());
    expect(updated.match(/\[mcp_servers\.agentboard\]/g)).toHaveLength(1);
    expect(updated).toContain('AGENTBOARD_BASE_URL = "http://127.0.0.1:9999"');
    expect(updated).not.toContain(`AGENTBOARD_BASE_URL = "${BASE_URL}"`);
    // 备份仍是最原始版本（不被后续写入覆盖）
    expect(read(`${configPath.codex()}.bak-agentboard`)).toBe(original);
  });

  it('已存在 agentboard 段（含子表）时替换原地插入，位置稳定', async () => {
    const withSection = [
      'model = "group/easy"',
      '',
      '[mcp_servers.agentboard]',
      'command = "old-node"',
      'args = ["old.js"]',
      '',
      '[mcp_servers.agentboard.env]',
      'STALE = "1"',
      '',
      '[mcp_servers.hi3d]',
      'url = "https://agent.hi3d.ai/mcp"',
      '',
    ].join('\n');
    write(configPath.codex(), withSection);
    await request(app).post('/api/system/mcp-targets/codex/install').send({});
    const written = read(configPath.codex());
    expect(written).toContain('command = "node"');
    expect(written).not.toContain('old-node');
    expect(written).not.toContain('STALE');
    expect(written).toContain('[mcp_servers.hi3d]');
    // 段位置在 model 之后、hi3d 之前（原地替换而非挪到末尾）
    expect(written.indexOf('[mcp_servers.agentboard]')).toBeGreaterThan(written.indexOf('model = "group/easy"'));
    expect(written.indexOf('[mcp_servers.agentboard]')).toBeLessThan(written.indexOf('[mcp_servers.hi3d]'));
  });

  it('uninstall 移除整段（含子表），其余段落与顺序保留', async () => {
    write(configPath.codex(), original);
    await request(app).post('/api/system/mcp-targets/codex/install').send({});
    const removed = await request(app).post('/api/system/mcp-targets/codex/uninstall').send({});
    expect(removed.status).toBe(200);
    expect(removed.body.removed).toBe(true);
    const written = read(configPath.codex());
    expect(written).not.toContain('mcp_servers.agentboard');
    expect(written).toContain('[mcp_servers.codex_plus_dsh]');
    expect(written).toContain('[mcp_servers.node_repl.env]');
    expect(written.indexOf('[model_providers.custom]')).toBeLessThan(written.indexOf('[mcp_servers.codex_plus_dsh]'));
    // 内容行序不变（只在末尾少了两行空行收敛带来的差异，按非空行比对）
    const nonEmpty = (text: string): string[] => text.split(/\r?\n/).filter((line) => line.trim() !== '');
    expect(nonEmpty(written)).toEqual(nonEmpty(original));
  });

  it('CRLF 文件保持 CRLF', async () => {
    const crlf = original.replace(/\n/g, '\r\n');
    write(configPath.codex(), crlf);
    await request(app).post('/api/system/mcp-targets/codex/install').send({});
    const written = read(configPath.codex());
    expect(written).toContain('\r\n[mcp_servers.agentboard]\r\n');
    expect(written.replace(/\r\n/g, '')).not.toContain('\n');
  });
});

describe('真实 createApp 接线（RULE-3）', () => {
  it('GET /api/system/mcp-targets 在真实 app 上返回 200 与 4 个目标', async () => {
    const created = await createApp({ db: t.db, refreshClisOnBoot: false });
    const res = await request(created.app).get('/api/system/mcp-targets');
    expect(res.status).toBe(200);
    expect(res.body.targets.map((target: { id: string }) => target.id)).toEqual(['pi', 'codex', 'deepseek', 'zcode']);
    // 生产装配：路径基于真实 home 动态解析（os.homedir()），必须落在用户主目录下
    for (const target of res.body.targets) {
      expect(target.configPath).toContain('.');
      expect(target.configPath.startsWith(homedir())).toBe(true);
    }
  }, 30_000);
});
