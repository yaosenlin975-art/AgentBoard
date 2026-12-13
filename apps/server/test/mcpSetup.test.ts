/**
 * MCP-HARNESS：Harness MCP 快速配置契约测试。
 *
 * 覆盖各目标格式（Pi / Codex / Deepseek / ZCode / WorkBuddy / Qoder CN / Trae CN）的 status / install / uninstall：
 * - install 后 JSON 容器与 TOML 段内容正确、备份文件存在且保存写前原文；
 * - 幂等重跑（第二次 install 字节不变、changed=false、备份不被覆盖）；
 * - uninstall 干净移除 agentboard 条目且其余键/段原样保留；
 * - status 侦测 configured=true；入口缺失、非法 JSON、容器形状冲突、未知 id 的错误分支。
 *
 * 全程只碰临时 home（不读写真实 ~/.pi、~/.codex 等）；端口/入口路径由 deps 注入。
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import express, { type Express } from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRouter, errorHandler } from '../src/api/routes.js';
import type { McpSetupRouterDeps } from '../src/api/routes/mcpSetupRoutes.js';
import { createApp } from '../src/index.js';
import { AttachmentStore } from '../src/services/attachments.js';
import { createTestDb, type TestDb } from './helpers.js';

const PORT = 8787;
const BASE_URL = `http://127.0.0.1:${PORT}`;

let t: TestDb;
let home: string;
let appData: string;
let entry: string;
let app: Express;

const configPath = {
  pi: (): string => join(home, '.pi', 'agent', 'mcp.json'),
  codex: (): string => join(home, '.codex', 'config.toml'),
  deepseek: (): string => join(home, '.deepseek', 'mcp.json'),
  zcode: (): string => join(home, '.zcode', 'cli', 'config.json'),
  workbuddy: (): string => join(home, '.workbuddy', 'mcp.json'),
  qoder: (): string => join(home, '.qoder-cn', 'settings.json'),
  trae: (): string => join(appData, 'Trae CN', 'User', 'mcp.json'),
  dsh: (): string => join(home, '.dsh', 'profiles', 'desktop', 'cordis.patch.yml'),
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

/** 用真实 createRouter 装配 app（含 /api 前缀与本卡新增路由），只注入临时 home/appData/entry/port */
function buildApp(overrides: Partial<McpSetupRouterDeps> = {}): Express {
  const built = express();
  built.use(express.json());
  built.use('/api', createRouter({
    db: t.db,
    getAdapter: () => { throw Error('unused'); },
    broadcast: () => {},
    attachments: new AttachmentStore(t.db, join(home, 'attachments')),
    mcpSetup: {
      homeDir: overrides.homeDir ?? home,
      appDataDir: overrides.appDataDir ?? appData,
      entryPath: overrides.entryPath ?? entry,
      port: overrides.port ?? PORT,
      now: overrides.now,
      renameImpl: overrides.renameImpl,
      parseYaml: overrides.parseYaml,
    },
  }));
  built.use(errorHandler);
  return built;
}

beforeEach(() => {
  t = createTestDb();
  home = mkdtempSync(join(tmpdir(), 'agentboard-mcp-setup-'));
  appData = mkdtempSync(join(tmpdir(), 'agentboard-mcp-appdata-'));
  // 伪造已构建的 MCP 入口：install 只校验存在性，不执行
  entry = join(home, 'repo', 'apps', 'mcp', 'dist', 'index.js');
  write(entry, '// mcp entry stub\n');
  app = buildApp();
});

afterEach(() => {
  t.cleanup();
  rmSync(home, { recursive: true, force: true });
  rmSync(appData, { recursive: true, force: true });
});

describe('GET /api/system/mcp-targets', () => {
  it('返回全部目标：id/label/configPath/exists/configured/error 齐全，未配置时 configured=false', async () => {
    const res = await request(app).get('/api/system/mcp-targets');
    expect(res.status).toBe(200);
    expect(res.body.server_name).toBe('agentboard');
    expect(res.body.mcp.entry_path).toBe(entry);
    expect(res.body.mcp.entry_missing).toBe(false);
    expect(res.body.mcp.command).toBe('node');
    expect(res.body.mcp.args).toEqual([entry]);
    expect(res.body.mcp.env).toEqual({ AGENTBOARD_BASE_URL: BASE_URL });

    expect(res.body.targets.map((target: { id: string }) => target.id)).toEqual([
      'pi', 'codex', 'deepseek', 'zcode', 'workbuddy', 'qoder', 'trae', 'dsh',
    ]);
    expect(res.body.targets.map((target: { label: string }) => target.label)).toEqual([
      'Pi Desktop', 'Codex', 'Deepseek', 'ZCode', 'WorkBuddy', 'Qoder CN', 'Trae CN', 'DeepSeek Harness',
    ]);
    for (const target of res.body.targets) {
      expect(target.exists).toBe(false);
      expect(target.configured).toBe(false);
      expect(target.error).toBeNull();
    }
    expect(res.body.targets.map((target: { configPath: string }) => target.configPath)).toEqual([
      configPath.pi(),
      configPath.codex(),
      configPath.deepseek(),
      configPath.zcode(),
      configPath.workbuddy(),
      configPath.qoder(),
      configPath.trae(),
      configPath.dsh(),
    ]);
    expect(configPath.trae().startsWith(appData)).toBe(true);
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
  it('GET /api/system/mcp-targets 在真实 app 上返回 200 与全部 8 个目标', async () => {
    const created = await createApp({ db: t.db, refreshClisOnBoot: false });
    const res = await request(created.app).get('/api/system/mcp-targets');
    expect(res.status).toBe(200);
    expect(res.body.targets.map((target: { id: string }) => target.id)).toEqual([
      'pi', 'codex', 'deepseek', 'zcode', 'workbuddy', 'qoder', 'trae', 'dsh',
    ]);
    // 生产装配：路径基于真实 home / 应用数据目录动态解析，不硬编码
    for (const target of res.body.targets) {
      expect(target.configPath).toContain('.');
      if (target.id === 'trae') {
        expect(target.configPath.endsWith(join('Trae CN', 'User', 'mcp.json'))).toBe(true);
      } else {
        expect(target.configPath.startsWith(homedir())).toBe(true);
      }
    }
  }, 30_000);
});

describe('workbuddy / qoder / trae（96863651 新增目标）', () => {
  const workbuddyOriginal = {
    mcpServers: { 'magpie-memory': { type: 'stdio', command: 'magpie', args: ['mcp', 'memory'], env: {} } },
  };
  const qoderOriginal = {
    enabledPlugins: { 'github@qoder': true },
    mcpServers: {
      rea: { command: 'node', args: ['x.js'], env: { A: '1' } },
      unityMCP: { url: 'http://127.0.0.1:1/mcp', type: 'http' },
    },
  };
  const traeOriginal = {
    mcpServers: { GitHub: { command: 'npx', args: ['-y', 'x'], env: {}, fromGalleryId: '123' } },
  };

  it('workbuddy：条目带 type=stdio，其余 server 原样保留，uninstall 后语义等价', async () => {
    write(configPath.workbuddy(), `${JSON.stringify(workbuddyOriginal, null, 2)}\n`);
    const res = await request(app).post('/api/system/mcp-targets/workbuddy/install').send({});
    expect(res.status).toBe(200);
    const written = JSON.parse(read(configPath.workbuddy()));
    expect(written.mcpServers['magpie-memory']).toEqual(workbuddyOriginal.mcpServers['magpie-memory']);
    expect(written.mcpServers.agentboard).toEqual(expectedJsonEntry());

    const removed = await request(app).post('/api/system/mcp-targets/workbuddy/uninstall').send({});
    expect(removed.body.removed).toBe(true);
    expect(JSON.parse(read(configPath.workbuddy()))).toEqual(workbuddyOriginal);
  });

  it('qoder：条目不带 type，enabledPlugins 与其他 server（含远程 url 项）原样保留', async () => {
    write(configPath.qoder(), `${JSON.stringify(qoderOriginal, null, 2)}\n`);
    const res = await request(app).post('/api/system/mcp-targets/qoder/install').send({});
    expect(res.status).toBe(200);
    const written = JSON.parse(read(configPath.qoder()));
    expect(written.enabledPlugins).toEqual(qoderOriginal.enabledPlugins);
    expect(written.mcpServers.rea).toEqual(qoderOriginal.mcpServers.rea);
    expect(written.mcpServers.unityMCP).toEqual(qoderOriginal.mcpServers.unityMCP);
    expect(written.mcpServers.agentboard).toEqual({ command: 'node', args: [entry], env: { AGENTBOARD_BASE_URL: BASE_URL } });
    expect(Object.hasOwn(written.mcpServers.agentboard, 'type')).toBe(false);

    const status = await request(app).get('/api/system/mcp-targets');
    expect(status.body.targets.find((target: { id: string }) => target.id === 'qoder').configured).toBe(true);
  });

  it('trae：写在应用数据目录下，条目不带 type，fromGalleryId 等字段保留；不碰 home', async () => {
    write(configPath.trae(), `${JSON.stringify(traeOriginal, null, 2)}\n`);
    const res = await request(app).post('/api/system/mcp-targets/trae/install').send({});
    expect(res.status).toBe(200);
    const written = JSON.parse(read(configPath.trae()));
    expect(written.mcpServers.GitHub).toEqual(traeOriginal.mcpServers.GitHub);
    expect(Object.hasOwn(written.mcpServers.agentboard, 'type')).toBe(false);
    expect(existsSync(join(home, 'Trae CN'))).toBe(false);

    const removed = await request(app).post('/api/system/mcp-targets/trae/uninstall').send({});
    expect(removed.body.removed).toBe(true);
    expect(JSON.parse(read(configPath.trae()))).toEqual(traeOriginal);
  });

  it('qoder / trae 幂等：第二次 install changed=false 且文件字节不变', async () => {
    write(configPath.qoder(), `${JSON.stringify(qoderOriginal, null, 2)}\n`);
    write(configPath.trae(), `${JSON.stringify(traeOriginal, null, 2)}\n`);
    await request(app).post('/api/system/mcp-targets/qoder/install').send({});
    await request(app).post('/api/system/mcp-targets/trae/install').send({});
    const qoderBytes = read(configPath.qoder());
    const traeBytes = read(configPath.trae());
    const again = await request(app).post('/api/system/mcp-targets/qoder/install').send({});
    expect(again.body.changed).toBe(false);
    expect(read(configPath.qoder())).toBe(qoderBytes);
    const againTrae = await request(app).post('/api/system/mcp-targets/trae/install').send({});
    expect(againTrae.body.changed).toBe(false);
    expect(read(configPath.trae())).toBe(traeBytes);
  });

  it('qoder 容器形状冲突：mcpServers 不是对象时 422 且文件不变', async () => {
    const broken = '{ "mcpServers": [] }\n';
    write(configPath.qoder(), broken);
    const res = await request(app).post('/api/system/mcp-targets/qoder/install').send({});
    expect(res.status).toBe(422);
    expect(read(configPath.qoder())).toBe(broken);
  });
});

describe('属性：任意 JSON 形状下 install/uninstall 只动 agentboard 条目（96863651）', () => {
  function mulberry32(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function randomJson(rand: () => number, depth: number): unknown {
    const pick = Math.floor(rand() * (depth >= 3 ? 5 : 7));
    if (pick === 0) return null;
    if (pick === 1) return rand() < 0.5;
    if (pick === 2) return Math.floor(rand() * 1000);
    if (pick === 3) return `s${Math.floor(rand() * 1000)}`;
    if (pick === 4) return `C:\\Program Files\\x${Math.floor(rand() * 100)}.exe`;
    if (pick === 5) return Array.from({ length: Math.floor(rand() * 3) }, () => randomJson(rand, depth + 1));
    const object: Record<string, unknown> = {};
    for (let i = 0; i < Math.floor(rand() * 4); i += 1) object[`k${i}`] = randomJson(rand, depth + 1);
    return object;
  }

  it('对 45 组随机原文件：其余键值不变、条目形状符合目标、幂等、uninstall 后除 agentboard 外与原文等价、备份保持首轮原文', async () => {
    const targets: Array<{ id: 'workbuddy' | 'qoder' | 'trae'; path: () => string; withType: boolean }> = [
      { id: 'workbuddy', path: configPath.workbuddy, withType: true },
      { id: 'qoder', path: configPath.qoder, withType: false },
      { id: 'trae', path: configPath.trae, withType: false },
    ];
    let seed = 96863651;
    for (const target of targets) {
      let firstOriginal: string | null = null;
      for (let round = 0; round < 15; round += 1) {
        seed += 1;
        const rand = mulberry32(seed);
        const servers: Record<string, unknown> = {};
        for (let i = 0; i < Math.floor(rand() * 4); i += 1) servers[`srv${i}`] = randomJson(rand, 1);
        if (rand() < 0.3) servers.agentboard = randomJson(rand, 1);
        const root: Record<string, unknown> = { mcpServers: servers };
        for (let i = 0; i < Math.floor(rand() * 3); i += 1) root[`top${i}`] = randomJson(rand, 1);
        const originalText = `${JSON.stringify(root, null, 2)}\n`;
        write(target.path(), originalText);
        firstOriginal ??= originalText;

        const installed = await request(app).post(`/api/system/mcp-targets/${target.id}/install`).send({});
        expect(installed.status).toBe(200);
        const afterInstall = JSON.parse(read(target.path()));
        expect(Object.keys(afterInstall).sort()).toEqual(Object.keys(root).sort());
        for (const key of Object.keys(root)) {
          if (key !== 'mcpServers') expect(afterInstall[key]).toEqual(root[key]);
        }
        for (const name of Object.keys(servers)) {
          if (name !== 'agentboard') expect(afterInstall.mcpServers[name]).toEqual(servers[name]);
        }
        expect(Object.hasOwn(afterInstall.mcpServers.agentboard, 'type')).toBe(target.withType);
        expect(afterInstall.mcpServers.agentboard.command).toBe('node');
        expect(afterInstall.mcpServers.agentboard.args).toEqual([entry]);
        expect(afterInstall.mcpServers.agentboard.env).toEqual({ AGENTBOARD_BASE_URL: BASE_URL });
        expect(read(`${target.path()}.bak-agentboard`)).toBe(firstOriginal);

        const installedBytes = read(target.path());
        const again = await request(app).post(`/api/system/mcp-targets/${target.id}/install`).send({});
        expect(again.body.changed).toBe(false);
        expect(read(target.path())).toBe(installedBytes);

        const removed = await request(app).post(`/api/system/mcp-targets/${target.id}/uninstall`).send({});
        expect(removed.body.removed).toBe(true);
        // uninstall 的语义是「移除 agentboard 条目」：原文若自带同名条目也一并移除，其余逐键等价
        const withoutAgentboard = { ...root, mcpServers: Object.fromEntries(Object.entries(servers).filter(([name]) => name !== 'agentboard')) };
        expect(JSON.parse(read(target.path()))).toEqual(withoutAgentboard);
      }
    }
  }, 60_000);
});

describe('dsh（cordis profile 补丁：文本级追加 + 时间戳备份 + 原子写 + 回滚 + 回读校验）', () => {
  const magpieBlock = [
    '- insert:',
    '    # magpie',
    '    - id: magpie-mcp-magpie-memory',
    '      name: "@deepseek-ai/dsh-mcp-client"',
    '      config:',
    '        serverName: "magpie-memory"',
    '        transport: "stdio"',
    '        command: "magpie"',
    '        args: [ "mcp", "memory" ]',
    '',
  ].join('\n');
  const head = '- id: ui-chat\n  name: "@deepseek-ai/dsh-ui-chat"\n\n';
  const original = head + magpieBlock;
  const blockFor = (port: number): string => [
    '- insert:',
    '    - id: agentboard-mcp',
    '      name: "@deepseek-ai/dsh-mcp-client"',
    '      config:',
    '        serverName: "agentboard"',
    '        transport: "stdio"',
    '        command: "node"',
    `        args: [ ${JSON.stringify(entry)} ]`,
    '        env:',
    `          AGENTBOARD_BASE_URL: ${JSON.stringify(`http://127.0.0.1:${port}`)}`,
    '',
  ].join('\n');
  const clock = (seconds: number): Date => new Date(2026, 11, 13, 9, 30, seconds);
  const backups = (): string[] => readdirSync(dirname(configPath.dsh()))
    .filter((name) => name.startsWith('cordis.patch.yml.bak-agentboard-'))
    .sort();
  const idsOf = (text: string): string[] => text.split('\n')
    .map((line) => /^\s*(?:- )?id:\s*(\S.*?)\s*$/.exec(line.replace(/\r$/, ''))?.[1])
    .filter((id): id is string => id !== undefined);

  it('install：追加独立 insert 块，既有行逐字节保留；备份带时间戳且等于写前原文；status 给 preview 与 requiresRestart', async () => {
    write(configPath.dsh(), original);
    const fixed = buildApp({ now: () => clock(5) });
    const res = await request(fixed).post('/api/system/mcp-targets/dsh/install').send({});
    expect(res.status).toBe(200);
    expect(res.body.changed).toBe(true);
    expect(res.body.backup_path).toBe(`${configPath.dsh()}.bak-agentboard-20261213093005`);
    expect(res.body.backup_created).toBe(true);
    expect(read(configPath.dsh())).toBe(original + blockFor(PORT));
    expect(read(res.body.backup_path)).toBe(original);

    const status = await request(fixed).get('/api/system/mcp-targets');
    const dsh = status.body.targets.find((target: { id: string }) => target.id === 'dsh');
    expect(dsh.exists).toBe(true);
    expect(dsh.configured).toBe(true);
    expect(dsh.requiresRestart).toBe(true);
    expect(dsh.preview).toBe(blockFor(PORT));
  });

  it('幂等：第二次 install changed=false、字节不变、不新增备份', async () => {
    write(configPath.dsh(), original);
    const fixed = buildApp({ now: () => clock(5) });
    await request(fixed).post('/api/system/mcp-targets/dsh/install').send({});
    const bytes = read(configPath.dsh());
    const again = await request(fixed).post('/api/system/mcp-targets/dsh/install').send({});
    expect(again.status).toBe(200);
    expect(again.body.changed).toBe(false);
    expect(again.body.backup_path).toBeNull();
    expect(read(configPath.dsh())).toBe(bytes);
    expect(backups()).toEqual(['cordis.patch.yml.bak-agentboard-20261213093005']);
  });

  it('端口变化：只替换本块，其余行逐字节不动；新时间戳备份不覆盖旧备份', async () => {
    write(configPath.dsh(), original);
    const first = buildApp({ now: () => clock(5) });
    await request(first).post('/api/system/mcp-targets/dsh/install').send({});
    const second = buildApp({ port: PORT + 1, now: () => clock(6) });
    const res = await request(second).post('/api/system/mcp-targets/dsh/install').send({});
    expect(res.body.changed).toBe(true);
    expect(read(configPath.dsh())).toBe(original + blockFor(PORT + 1));
    expect(backups()).toEqual([
      'cordis.patch.yml.bak-agentboard-20261213093005',
      'cordis.patch.yml.bak-agentboard-20261213093006',
    ]);
    expect(read(`${configPath.dsh()}.bak-agentboard-20261213093005`)).toBe(original);
    expect(read(`${configPath.dsh()}.bak-agentboard-20261213093006`)).toBe(original + blockFor(PORT));
  });

  it('uninstall：只删本块并恢复写前原文字节；同样留时间戳备份；再删 removed=false 不落盘', async () => {
    write(configPath.dsh(), original);
    const fixed = buildApp({ now: () => clock(5) });
    await request(fixed).post('/api/system/mcp-targets/dsh/install').send({});
    const removed = await request(fixed).post('/api/system/mcp-targets/dsh/uninstall').send({});
    expect(removed.status).toBe(200);
    expect(removed.body.removed).toBe(true);
    expect(read(configPath.dsh())).toBe(original);
    expect(backups()).toHaveLength(2);
    const again = await request(fixed).post('/api/system/mcp-targets/dsh/uninstall').send({});
    expect(again.body.removed).toBe(false);
    expect(read(configPath.dsh())).toBe(original);
    expect(backups()).toHaveLength(2);
  });

  it('本块在文件中间：替换与删除都不动前后其他块', async () => {
    const tail = '- id: preset-cordis\n  name: "@deepseek-ai/dsh-preset"\n';
    write(configPath.dsh(), head + blockFor(PORT) + tail);
    const second = buildApp({ port: PORT + 1, now: () => clock(7) });
    const res = await request(second).post('/api/system/mcp-targets/dsh/install').send({});
    expect(res.body.changed).toBe(true);
    expect(read(configPath.dsh())).toBe(head + blockFor(PORT + 1) + tail);
    const removed = await request(second).post('/api/system/mcp-targets/dsh/uninstall').send({});
    expect(removed.body.removed).toBe(true);
    expect(read(configPath.dsh())).toBe(head + tail);
  });

  it('rename 首次失败、回滚成功：500 CONFIG_WRITE_FAILED，文件回滚到写前原文，临时文件不残留', async () => {
    write(configPath.dsh(), original);
    let calls = 0;
    const broken = buildApp({
      now: () => clock(8),
      renameImpl: (from, to) => {
        calls += 1;
        if (calls === 1) throw new Error('EPERM: rename denied');
        renameSync(from, to);
      },
    });
    const res = await request(broken).post('/api/system/mcp-targets/dsh/install').send({});
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('CONFIG_WRITE_FAILED');
    expect(read(configPath.dsh())).toBe(original);
    expect(readdirSync(dirname(configPath.dsh())).filter((name) => name.includes('.tmp-agentboard-'))).toEqual([]);
  });

  it('rename 持续失败：500 CONFIG_ROLLBACK_FAILED，错误信息带备份路径，原文件未被改动', async () => {
    write(configPath.dsh(), original);
    const broken = buildApp({
      now: () => clock(8),
      renameImpl: () => { throw new Error('EPERM: rename denied'); },
    });
    const res = await request(broken).post('/api/system/mcp-targets/dsh/install').send({});
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('CONFIG_ROLLBACK_FAILED');
    expect(String(res.body.error.message)).toContain('.bak-agentboard-20261213093008');
    expect(read(configPath.dsh())).toBe(original);
    expect(readdirSync(dirname(configPath.dsh())).filter((name) => name.includes('.tmp-agentboard-'))).toEqual([]);
  });

  it('rename 失败且原文件不存在：回滚后不留新文件', async () => {
    const broken = buildApp({ renameImpl: () => { throw new Error('EPERM: rename denied'); } });
    const res = await request(broken).post('/api/system/mcp-targets/dsh/install').send({});
    expect(res.status).toBe(500);
    expect(existsSync(configPath.dsh())).toBe(false);
    expect(readdirSync(dirname(configPath.dsh())).filter((name) => name.includes('.tmp-agentboard-'))).toEqual([]);
  });

  it('YAML 解析失败：写前校验即拒绝（500 CONFIG_WRITE_VERIFY_FAILED），文件不动、不留备份', async () => {
    write(configPath.dsh(), original);
    const broken = buildApp({ parseYaml: () => { throw new Error('bad yaml'); } });
    const res = await request(broken).post('/api/system/mcp-targets/dsh/install').send({});
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('CONFIG_WRITE_VERIFY_FAILED');
    expect(read(configPath.dsh())).toBe(original);
    expect(backups()).toEqual([]);
  });

  it('提供解析器时：写前与写后回读各解析一次，解析对象就是落盘文本', async () => {
    write(configPath.dsh(), original);
    const seen: string[] = [];
    const parsed = buildApp({ now: () => clock(9), parseYaml: (text) => { seen.push(text); return {}; } });
    const res = await request(parsed).post('/api/system/mcp-targets/dsh/install').send({});
    expect(res.status).toBe(200);
    expect(seen).toHaveLength(2);
    expect(seen[1]).toBe(read(configPath.dsh()));
    expect(seen[1]).toBe(original + blockFor(PORT));
  });

  it('写入前文件被其他进程改动：409 CONFIG_CHANGED，不落盘、不留备份', async () => {
    write(configPath.dsh(), original);
    const elsewhere = `${original}- id: added-by-host\n`;
    // 校验阶段模拟宿主进程（DSH）并发改写同一文件：落盘前的再读必须发现并放弃
    const racing = buildApp({
      parseYaml: () => {
        writeFileSync(configPath.dsh(), elsewhere);
        return {};
      },
    });
    const res = await request(racing).post('/api/system/mcp-targets/dsh/install').send({});
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFIG_CHANGED');
    expect(read(configPath.dsh())).toBe(elsewhere);
    expect(backups()).toEqual([]);
  });

  it('形态冲突：agentboard-mcp 混在多条目 insert 块里 → install/uninstall 均 422 且文件不动', async () => {
    const ambiguous = '- insert:\n    - id: other-mcp\n      name: x\n    - id: agentboard-mcp\n      name: y\n';
    write(configPath.dsh(), ambiguous);
    const install = await request(app).post('/api/system/mcp-targets/dsh/install').send({});
    expect(install.status).toBe(422);
    expect(install.body.error.code).toBe('CONFIG_SHAPE_CONFLICT');
    const uninstall = await request(app).post('/api/system/mcp-targets/dsh/uninstall').send({});
    expect(uninstall.status).toBe(422);
    expect(read(configPath.dsh())).toBe(ambiguous);
  });

  it('MCP dist 入口缺失：拒绝写入已有 profile，状态提示先构建，不备份也不修改原文', async () => {
    write(configPath.dsh(), original);
    const missing = buildApp({ entryPath: join(home, 'missing-dist', 'index.js') });
    const status = await request(missing).get('/api/system/mcp-targets');
    expect(status.body.mcp.entry_missing).toBe(true);
    expect(status.body.targets.find((target: { id: string }) => target.id === 'dsh').error).toContain('构建');
    const res = await request(missing).post('/api/system/mcp-targets/dsh/install').send({});
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('MCP_ENTRY_MISSING');
    expect(read(configPath.dsh())).toBe(original);
    expect(backups()).toEqual([]);
  });

  it('同名 id 重复、被引号包裹或搬到顶层：拒绝 install/uninstall，不重复追加也不误删', async () => {
    for (const text of [
      original + blockFor(PORT) + blockFor(PORT),
      original + '- id: agentboard-mcp\n  name: other\n',
      original + '- insert:\n    - id: "agentboard-mcp"\n      name: other\n',
    ]) {
      write(configPath.dsh(), text);
      for (const action of ['install', 'uninstall']) {
        const res = await request(app).post(`/api/system/mcp-targets/dsh/${action}`).send({});
        expect(res.status).toBe(422);
        expect(res.body.error.code).toBe('CONFIG_SHAPE_CONFLICT');
        expect(read(configPath.dsh())).toBe(text);
      }
    }
    expect(backups()).toEqual([]);
  });

  it('无文件：新建父目录写入本块、不留备份；uninstall 后文件为空', async () => {
    const res = await request(app).post('/api/system/mcp-targets/dsh/install').send({});
    expect(res.status).toBe(200);
    expect(res.body.backup_path).toBeNull();
    expect(read(configPath.dsh())).toBe(blockFor(PORT));
    const removed = await request(app).post('/api/system/mcp-targets/dsh/uninstall').send({});
    expect(removed.body.removed).toBe(true);
    expect(read(configPath.dsh())).toBe('');
  });

  it('CRLF 文件：本块按 CRLF 追加，其余行不动', async () => {
    const crlf = original.replace(/\n/g, '\r\n');
    write(configPath.dsh(), crlf);
    const res = await request(app).post('/api/system/mcp-targets/dsh/install').send({});
    expect(res.status).toBe(200);
    expect(read(configPath.dsh())).toBe(crlf + blockFor(PORT).replace(/\n/g, '\r\n'));
  });

  it('属性：20 组随机补丁原文下只追加本块、既有 id 全保留、幂等、uninstall 字节还原', async () => {
    function mulberry32(seed: number): () => number {
      let state = seed >>> 0;
      return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }
    let seed = 96863651;
    for (let round = 0; round < 20; round += 1) {
      seed += 1;
      const rand = mulberry32(seed);
      const chunks: string[] = [];
      const expectedIds: string[] = [];
      const items = 1 + Math.floor(rand() * 5);
      for (let i = 0; i < items; i += 1) {
        if (rand() < 0.5) {
          const id = `row-${round}-${i}`;
          expectedIds.push(id);
          chunks.push(`- id: ${id}\n  name: "n${i}"\n  config:\n    k: "v${Math.floor(rand() * 100)}"\n`);
        } else {
          const id = `ins-${round}-${i}`;
          expectedIds.push(id);
          chunks.push(`- insert:\n    - id: ${id}\n      name: "@deepseek-ai/dsh-mcp-client"\n      config:\n        serverName: "s${i}"\n        transport: "stdio"\n        command: "node"\n        args: [ "x" ]\n`);
        }
      }
      const text = chunks.join('\n');
      write(configPath.dsh(), text);
      const fixed = buildApp({ now: () => clock(10 + round) });
      const installed = await request(fixed).post('/api/system/mcp-targets/dsh/install').send({});
      expect(installed.status).toBe(200);
      const afterInstall = read(configPath.dsh());
      expect(afterInstall.startsWith(text)).toBe(true);
      expect(afterInstall).toBe(text + blockFor(PORT));
      for (const id of expectedIds) expect(idsOf(afterInstall)).toContain(id);
      expect(idsOf(afterInstall).filter((id) => id === 'agentboard-mcp')).toHaveLength(1);

      const again = await request(fixed).post('/api/system/mcp-targets/dsh/install').send({});
      expect(again.body.changed).toBe(false);
      expect(read(configPath.dsh())).toBe(afterInstall);

      const removed = await request(fixed).post('/api/system/mcp-targets/dsh/uninstall').send({});
      expect(removed.body.removed).toBe(true);
      expect(read(configPath.dsh())).toBe(text);
      expect(backups()).toHaveLength(2);
      rmSync(configPath.dsh());
      for (const name of backups()) rmSync(join(dirname(configPath.dsh()), name));
    }
  }, 60_000);
});
