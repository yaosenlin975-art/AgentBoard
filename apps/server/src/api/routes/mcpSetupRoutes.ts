/**
 * MCP-HARNESS：Harness MCP 快速配置（把 AgentBoard 的 MCP server 一键写进本机 Harness 客户端配置文件）。
 *
 * 端点：
 * - `GET  /api/system/mcp-targets`                各目标的路径/是否存在/是否已配置/错误
 * - `POST /api/system/mcp-targets/:id/install`    幂等写入（已配置则覆盖 agentboard 条目，其余内容不动）
 * - `POST /api/system/mcp-targets/:id/uninstall`  移除 agentboard 条目（其余内容不动）
 *
 * 目标格式（路径一律按 home / 应用数据目录动态解析，不硬编码用户目录）：
 * - pi       `~/.pi/agent/mcp.json`      JSON `{"mcpServers": {name: {type,command,args,env}}}`
 * - codex    `~/.codex/config.toml`      TOML `[mcp_servers.<name>]` command / args（数组）/ env（内联表）
 * - deepseek `~/.deepseek/mcp.json`      JSON（deepseek-tui 的 `mcp add` 管同一文件；容器按现文件探测）
 * - zcode    `~/.zcode/cli/config.json`  JSON `{"mcp": {"servers": {name: {type,command,args,env}}}}`
 *            —— 该文件还有 plugins / skills 等键，必须原样保留（JSON 合并只动 `mcp.servers.<name>`）
 * - workbuddy `~/.workbuddy/mcp.json`    JSON `{"mcpServers": {name: {type,command,args,env}}}`
 * - qoder    `~/.qoder-cn/settings.json` JSON 顶层 `mcpServers`（现有 stdio 条目不带 type，照此写）
 * - trae     `<应用数据目录>/Trae CN/User/mcp.json` JSON 顶层 `mcpServers`（同 qoder，不带 type）
 *
 * 写入约束：
 * - **幂等**：同名条目已存在则覆盖其键（其他条目、其他顶层键一律不动），重跑产物字节相同，
 *   此时返回 `changed: false` 且不再落盘。
 * - **备份**：首次写入前留 `<file>.bak-agentboard`；备份已存在则不覆盖，保留最原始的可回滚版本。
 * - **无新依赖**：JSON 走 `JSON.parse`/`JSON.stringify`，TOML 走文本级段落替换（不引 TOML parser）。
 * - **入口缺失**：`apps/mcp` 未构建时 GET 返回 `entry_missing` 提示，install 直接 400
 *   （MCP_ENTRY_MISSING），不写出指向不存在文件的空壳配置。
 * - **不覆盖看不懂的文件**：JSON 解析失败、或容器键已存在但不是对象 → 422 拒绝写，
 *   而不是把用户数据冲掉。
 *
 * server 入口：`node <apps/mcp/dist/index.js>`，env `AGENTBOARD_BASE_URL=http://127.0.0.1:<port>`
 * （口径同 GET /api/system/mcp-info：入口由 resolveMcpEntry 按仓库布局解析、端口取服务设置）。
 */
import { Router } from 'express';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { readSettings } from '../../config.js';
import { ApiError, NotFoundError } from '../../errors.js';
import { resolveMcpEntry } from '../../services/mcpInfo.js';

/** 写入的 MCP server 名：各 Harness 共用，也是 configured 判定与 uninstall 的目标键 */
export const MCP_SERVER_NAME = 'agentboard';
/** 写前备份后缀（`<file>.bak-agentboard`） */
export const BACKUP_SUFFIX = '.bak-agentboard';

export type McpTargetId = 'pi' | 'codex' | 'deepseek' | 'zcode' | 'workbuddy' | 'qoder' | 'trae';
export type McpTargetFormat = 'json' | 'toml';

interface TargetSpec {
  id: McpTargetId;
  label: string;
  format: McpTargetFormat;
  /** 路径基准：home（默认）或用户应用数据目录（Windows %APPDATA% / macOS Application Support / XDG） */
  base?: 'home' | 'appdata';
  /** 相对基准目录的路径片段（join 拼接，Windows/POSIX 同一份声明） */
  relPath: string[];
  /**
   * JSON 容器候选路径：取第一个**已存在且为对象**的；都不命中时用第一条新建。
   * deepseek 由 deepseek-tui 管理同一文件，先读现文件探实际字段名，避免写出 CLI 不认的结构。
   */
  jsonPaths?: string[][];
  /** 条目是否带 `type: "stdio"`：Qoder / Trae 现有 stdio 条目均不带，按各自文件里的形状写 */
  stdioType?: boolean;
}

const TARGETS: TargetSpec[] = [
  { id: 'pi', label: 'Pi Desktop', format: 'json', relPath: ['.pi', 'agent', 'mcp.json'], jsonPaths: [['mcpServers']] },
  { id: 'codex', label: 'Codex', format: 'toml', relPath: ['.codex', 'config.toml'] },
  {
    id: 'deepseek',
    label: 'Deepseek',
    format: 'json',
    relPath: ['.deepseek', 'mcp.json'],
    jsonPaths: [['mcpServers'], ['mcp', 'servers'], ['servers']],
  },
  { id: 'zcode', label: 'ZCode', format: 'json', relPath: ['.zcode', 'cli', 'config.json'], jsonPaths: [['mcp', 'servers']] },
  { id: 'workbuddy', label: 'WorkBuddy', format: 'json', relPath: ['.workbuddy', 'mcp.json'], jsonPaths: [['mcpServers']] },
  { id: 'qoder', label: 'Qoder CN', format: 'json', relPath: ['.qoder-cn', 'settings.json'], jsonPaths: [['mcpServers']], stdioType: false },
  { id: 'trae', label: 'Trae CN', format: 'json', base: 'appdata', relPath: ['Trae CN', 'User', 'mcp.json'], jsonPaths: [['mcpServers']], stdioType: false },
];

/** server 入口（写进配置的 command/args/env 三件套） */
export interface McpServerSpec {
  /** 统一写 `node`：不绑定具体安装路径，用户换 Node 版本不必改 4 个文件 */
  command: string;
  args: string[];
  env: Record<string, string>;
}

export interface McpSetupRouterDeps {
  /** home 目录覆盖（仅测试注入；生产 os.homedir()） */
  homeDir?: string;
  /** 用户应用数据目录覆盖（仅测试注入；生产按平台解析） */
  appDataDir?: string;
  /** MCP 入口绝对路径覆盖（仅测试注入；生产 resolveMcpEntry 按仓库布局解析） */
  entryPath?: string;
  /** 端口覆盖（仅测试注入；生产读服务设置） */
  port?: number;
}

export interface McpTargetStatus {
  id: McpTargetId;
  label: string;
  configPath: string;
  format: McpTargetFormat;
  exists: boolean;
  /** 是否已有 agentboard 条目（JSON 看容器下的键，TOML 看 `[mcp_servers.agentboard]` 段） */
  configured: boolean;
  /** 本目标自身的问题（读取/解析失败）或入口缺失提示；null = 正常 */
  error: string | null;
}

interface SetupContext {
  home: string;
  appData: string;
  entryPath: string;
  port: number;
  server: McpServerSpec;
}

type JsonObject = Record<string, unknown>;

// ---- 通用小工具 ----

function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function entryMissingMessage(entryPath: string): string {
  return `MCP 未构建（先 pnpm --filter @agentboard/mcp build）：${entryPath}`;
}

function configPathOf(spec: TargetSpec, ctx: SetupContext): string {
  return join(spec.base === 'appdata' ? ctx.appData : ctx.home, ...spec.relPath);
}

/** 用户应用数据目录：Windows %APPDATA%、macOS Application Support、其余 XDG 配置目录 */
function defaultAppDataDir(home: string): string {
  if (process.platform === 'win32') return process.env.APPDATA ?? join(home, 'AppData', 'Roaming');
  if (process.platform === 'darwin') return join(home, 'Library', 'Application Support');
  return process.env.XDG_CONFIG_HOME ?? join(home, '.config');
}

/** 写进 JSON 容器的条目：形状跟随各客户端现有 stdio 条目（`stdioType: false` 时不带 type） */
function jsonEntry(spec: TargetSpec, server: McpServerSpec): JsonObject {
  const entry: JsonObject = {};
  if (spec.stdioType !== false) entry.type = 'stdio';
  entry.command = server.command;
  entry.args = [...server.args];
  entry.env = { ...server.env };
  return entry;
}

function containerLabel(path: string[]): string {
  return path.join('.');
}

/** 取容器对象（不存在返回 null；存在但不是对象 → 抛 422，拒绝覆盖用户数据） */
function getContainer(root: JsonObject, path: string[], configPath: string, create: boolean): JsonObject | null {
  let cursor = root;
  for (const key of path) {
    const next = cursor[key];
    if (next === undefined) {
      if (!create) return null;
      const created: JsonObject = {};
      cursor[key] = created;
      cursor = created;
      continue;
    }
    if (!isPlainObject(next)) {
      throw new ApiError(
        422,
        'CONFIG_SHAPE_CONFLICT',
        `${configPath} 中 ${containerLabel(path)} 不是对象，拒绝覆盖（请手工处理该键后重试）`,
      );
    }
    cursor = next;
  }
  return cursor;
}

/** 按候选顺序选容器路径：已存在且为对象者优先，否则用第一条新建 */
function pickJsonPath(spec: TargetSpec, root: JsonObject, configPath: string): string[] {
  const candidates = spec.jsonPaths ?? [['mcpServers']];
  for (const candidate of candidates) {
    if (getContainer(root, candidate, configPath, false) !== null) return candidate;
  }
  const first = candidates[0];
  return first === undefined ? ['mcpServers'] : first;
}

function loadJsonObject(text: string, configPath: string): JsonObject {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new ApiError(422, 'CONFIG_PARSE_ERROR', `${configPath} 不是合法 JSON：${errorMessage(err)}`);
  }
  if (!isPlainObject(parsed)) {
    throw new ApiError(422, 'CONFIG_PARSE_ERROR', `${configPath} 顶层不是 JSON 对象，拒绝覆盖`);
  }
  return parsed;
}

// ---- TOML（文本级最小处理：只认段落头，不解析用户内容） ----

/** TOML 基本字符串：转义反斜杠/引号/控制字符（Windows 路径必须转义反斜杠） */
function tomlString(value: string): string {
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t');
  return `"${escaped}"`;
}

/** 裸键（安全字符集）或引号键 */
function tomlKey(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : tomlString(key);
}

const TOML_HEADER = /^\s*\[([^[\]]+)\]\s*(?:#.*)?$/;

function headerOf(line: string): string | null {
  const matched = TOML_HEADER.exec(line);
  return matched?.[1] ?? null;
}

/** 目标段判定：`[mcp_servers.<name>]` 及其子表 `[mcp_servers.<name>.xxx]` 同属一段 */
function isTargetHeader(header: string): boolean {
  const prefix = `mcp_servers.${MCP_SERVER_NAME}`;
  return header === prefix || header.startsWith(`${prefix}.`);
}

/** 删除既有 agentboard 段（含子表），返回剩余行与段首插入位置 */
function stripTargetSection(text: string): { head: string[]; tail: string[]; hadSection: boolean } {
  const lines = text.split(/\r?\n/);
  const kept: string[] = [];
  let insertAt = -1;
  let skipping = false;
  let hadSection = false;
  for (const line of lines) {
    const header = headerOf(line);
    if (header !== null) {
      skipping = isTargetHeader(header);
      if (skipping) {
        hadSection = true;
        if (insertAt === -1) insertAt = kept.length;
        continue;
      }
    }
    if (skipping) continue;
    kept.push(line);
  }
  const at = insertAt === -1 ? kept.length : insertAt;
  return { head: trimTrailingBlank(kept.slice(0, at)), tail: trimLeadingBlank(kept.slice(at)), hadSection };
}

function trimTrailingBlank(lines: string[]): string[] {
  const out = [...lines];
  while (out.length > 0 && (out[out.length - 1] ?? '').trim() === '') out.pop();
  return out;
}

function trimLeadingBlank(lines: string[]): string[] {
  let start = 0;
  while (start < lines.length && (lines[start] ?? '').trim() === '') start += 1;
  return lines.slice(start);
}

/** 拼行：块与相邻内容之间恰好一个空行，文件以单个换行结尾（幂等的关键） */
function joinTomlBlocks(...blocks: string[][]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    if (block.length === 0) continue;
    if (parts.length > 0) parts.push('');
    parts.push(...block);
  }
  return parts.length === 0 ? '' : `${parts.join('\n')}\n`;
}

/** 渲染 `[mcp_servers.agentboard]` 段（不含尾随空行） */
export function renderTomlServerBlock(server: McpServerSpec): string[] {
  const args = server.args.map(tomlString).join(', ');
  const env = Object.entries(server.env)
    .map(([key, value]) => `${tomlKey(key)} = ${tomlString(value)}`)
    .join(', ');
  return [
    `[mcp_servers.${MCP_SERVER_NAME}]`,
    `command = ${tomlString(server.command)}`,
    `args = [${args}]`,
    `env = { ${env} }`,
  ];
}

/** 幂等写段：删旧段 → 在首次出现处插回；无旧段则追加到文件末尾。其他内容逐行保留。 */
export function applyTomlServerSection(text: string, server: McpServerSpec): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const { head, tail } = stripTargetSection(text);
  const out = joinTomlBlocks(head, renderTomlServerBlock(server), tail);
  return eol === '\n' ? out : out.replace(/\n/g, eol);
}

/** 卸载：只删段，其余行保留（段两侧多余空行收敛为一个） */
export function removeTomlServerSection(text: string): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const { head, tail } = stripTargetSection(text);
  const out = head.length === 0 && tail.length === 0 ? '' : joinTomlBlocks(head, tail);
  return eol === '\n' ? out : out.replace(/\n/g, eol);
}

// ---- 状态与写入 ----

function readTargetFile(configPath: string): { exists: boolean; text: string | null; error: string | null } {
  if (!existsSync(configPath)) return { exists: false, text: null, error: null };
  try {
    return { exists: true, text: readFileSync(configPath, 'utf8'), error: null };
  } catch (err) {
    return { exists: true, text: null, error: `读取失败：${errorMessage(err)}` };
  }
}

function isConfigured(spec: TargetSpec, text: string, configPath: string): boolean {
  if (spec.format === 'toml') {
    return text.split(/\r?\n/).some((line) => {
      const header = headerOf(line);
      return header !== null && header === `mcp_servers.${MCP_SERVER_NAME}`;
    });
  }
  if (text.trim() === '') return false;
  const root = loadJsonObject(text, configPath);
  const container = getContainer(root, pickJsonPath(spec, root, configPath), configPath, false);
  return container !== null && Object.hasOwn(container, MCP_SERVER_NAME);
}

function statusOf(spec: TargetSpec, ctx: SetupContext): McpTargetStatus {
  const configPath = configPathOf(spec, ctx);
  const base = { id: spec.id, label: spec.label, configPath, format: spec.format };
  const entryHint = existsSync(ctx.entryPath) ? null : entryMissingMessage(ctx.entryPath);
  const file = readTargetFile(configPath);
  if (file.text === null) {
    return { ...base, exists: file.exists, configured: false, error: file.error ?? entryHint };
  }
  try {
    const configured = isConfigured(spec, file.text, configPath);
    return { ...base, exists: file.exists, configured, error: entryHint };
  } catch (err) {
    return { ...base, exists: file.exists, configured: false, error: errorMessage(err) };
  }
}

interface MutateResult {
  status: McpTargetStatus;
  changed: boolean;
  backupPath: string | null;
  backupCreated: boolean;
}

function backupOnce(configPath: string): { backupPath: string; backupCreated: boolean } {
  const backupPath = `${configPath}${BACKUP_SUFFIX}`;
  if (existsSync(backupPath)) return { backupPath, backupCreated: false };
  copyFileSync(configPath, backupPath);
  return { backupPath, backupCreated: true };
}

function installTarget(spec: TargetSpec, ctx: SetupContext): MutateResult {
  const configPath = configPathOf(spec, ctx);
  const file = readTargetFile(configPath);
  if (file.error !== null) throw new ApiError(422, 'CONFIG_READ_ERROR', file.error);
  const before = file.text;

  let after: string;
  if (spec.format === 'toml') {
    after = applyTomlServerSection(before ?? '', ctx.server);
  } else {
    const root = before === null || before.trim() === '' ? {} : loadJsonObject(before, configPath);
    const container = getContainer(root, pickJsonPath(spec, root, configPath), configPath, true);
    // getContainer(create=true) 在路径新建时必然返回对象；兜底仅为类型收窄
    if (container === null) throw new ApiError(500, 'CONFIG_CONTAINER_MISSING', `${configPath} 容器创建失败`);
    container[MCP_SERVER_NAME] = jsonEntry(spec, ctx.server);
    after = `${JSON.stringify(root, null, 2)}\n`;
  }

  const changed = before !== after;
  let backupPath: string | null = null;
  let backupCreated = false;
  if (file.exists) {
    ({ backupPath, backupCreated } = backupOnce(configPath));
  }
  if (changed) {
    mkdirSync(dirname(configPath), { recursive: true });
    writeFileSync(configPath, after, 'utf8');
  }
  return {
    status: { ...statusOf(spec, ctx), exists: true },
    changed,
    backupPath,
    backupCreated,
  };
}

function uninstallTarget(spec: TargetSpec, ctx: SetupContext): MutateResult {
  const configPath = configPathOf(spec, ctx);
  const file = readTargetFile(configPath);
  if (file.error !== null) throw new ApiError(422, 'CONFIG_READ_ERROR', file.error);
  if (file.text === null) {
    return { status: statusOf(spec, ctx), changed: false, backupPath: null, backupCreated: false };
  }

  let after: string;
  if (spec.format === 'toml') {
    after = removeTomlServerSection(file.text);
  } else {
    const root = file.text.trim() === '' ? {} : loadJsonObject(file.text, configPath);
    const container = getContainer(root, pickJsonPath(spec, root, configPath), configPath, false);
    if (container === null || !Object.hasOwn(container, MCP_SERVER_NAME)) {
      return { status: statusOf(spec, ctx), changed: false, backupPath: null, backupCreated: false };
    }
    delete container[MCP_SERVER_NAME];
    after = `${JSON.stringify(root, null, 2)}\n`;
  }

  const changed = file.text !== after;
  let backupPath: string | null = null;
  let backupCreated = false;
  if (changed) {
    ({ backupPath, backupCreated } = backupOnce(configPath));
    writeFileSync(configPath, after, 'utf8');
  }
  return { status: statusOf(spec, ctx), changed, backupPath, backupCreated };
}

function buildServerSpec(port: number, entryPath: string): McpServerSpec {
  return {
    command: 'node',
    args: [entryPath],
    env: { AGENTBOARD_BASE_URL: `http://127.0.0.1:${port}` },
  };
}

function findTarget(rawId: string): TargetSpec {
  const spec = TARGETS.find((candidate) => candidate.id === rawId);
  if (spec === undefined) {
    throw new NotFoundError(`未知 Harness 目标: ${rawId}（可选 ${TARGETS.map((t) => t.id).join(' / ')}）`);
  }
  return spec;
}

export function createMcpSetupRouter(deps: McpSetupRouterDeps = {}): Router {
  const router = Router();

  const context = (): SetupContext => {
    const entryPath = deps.entryPath ?? resolveMcpEntry();
    const port = deps.port ?? readSettings().port;
    return {
      home: deps.homeDir ?? homedir(),
      appData: deps.appDataDir ?? defaultAppDataDir(deps.homeDir ?? homedir()),
      entryPath,
      port,
      server: buildServerSpec(port, entryPath),
    };
  };

  router.get('/system/mcp-targets', (_req, res) => {
    const ctx = context();
    const entryMissing = !existsSync(ctx.entryPath);
    res.json({
      server_name: MCP_SERVER_NAME,
      mcp: {
        entry_path: ctx.entryPath,
        entry_missing: entryMissing,
        ...(entryMissing ? { error: entryMissingMessage(ctx.entryPath) } : {}),
        command: ctx.server.command,
        args: ctx.server.args,
        env: ctx.server.env,
      },
      targets: TARGETS.map((spec) => statusOf(spec, ctx)),
    });
  });

  router.post('/system/mcp-targets/:id/install', (req, res) => {
    const spec = findTarget(req.params.id ?? '');
    const ctx = context();
    if (!existsSync(ctx.entryPath)) {
      throw new ApiError(400, 'MCP_ENTRY_MISSING', entryMissingMessage(ctx.entryPath));
    }
    const done = installTarget(spec, ctx);
    res.json({
      ok: true,
      target: done.status,
      changed: done.changed,
      backup_path: done.backupPath,
      backup_created: done.backupCreated,
    });
  });

  router.post('/system/mcp-targets/:id/uninstall', (req, res) => {
    const spec = findTarget(req.params.id ?? '');
    const done = uninstallTarget(spec, context());
    res.json({
      ok: true,
      removed: done.changed,
      target: done.status,
      backup_path: done.backupPath,
      backup_created: done.backupCreated,
    });
  });

  return router;
}
