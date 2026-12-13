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
 * - dsh      `~/.dsh/profiles/desktop/cordis.patch.yml` cordis profile 补丁：追加独立的
 *            `- insert:` 块，内含一条 `@deepseek-ai/dsh-mcp-client`（id `agentboard-mcp`，
 *            transport stdio，command/args/env 指向本仓 MCP 入口）。**只文本级追加/替换本块**，
 *            不重写其余任何行；写前留带时间戳备份，临时文件 + rename 原子写，失败回滚，
 *            写后回读做结构级校验（原文前缀/非本块字节不变、既有 id 数量不变、本块与模板逐行一致）。
 *            运行时不引入 YAML parser；原文件可能含宿主 !!js 标签，不声称对整份 YAML 做语义验证。
 *            挂载生效需用户自行重启 DeepSeek Harness，服务端不重启、不代为验证。
 *
 * 写入约束：
 * - **幂等**：同名条目已存在则覆盖其键（其他条目、其他顶层键一律不动），重跑产物字节相同，
 *   此时返回 `changed: false` 且不再落盘。
 * - **备份**：首次写入前留 `<file>.bak-agentboard`；备份已存在则不覆盖，保留最原始的可回滚版本。
 *   dsh 例外（用户拍板）：每次落盘前留 `<file>.bak-agentboard-<yyyyMMddHHmmss>`，同秒冲突追加 `-<n>`。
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
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { readSettings } from '../../config.js';
import { ApiError, NotFoundError } from '../../errors.js';
import { resolveMcpEntry } from '../../services/mcpInfo.js';

/** 写入的 MCP server 名：各 Harness 共用，也是 configured 判定与 uninstall 的目标键 */
export const MCP_SERVER_NAME = 'agentboard';
/** 写前备份后缀（`<file>.bak-agentboard`） */
export const BACKUP_SUFFIX = '.bak-agentboard';

export type McpTargetId = 'pi' | 'codex' | 'deepseek' | 'zcode' | 'workbuddy' | 'qoder' | 'trae' | 'dsh';
export type McpTargetFormat = 'json' | 'toml' | 'cordis';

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
  { id: 'dsh', label: 'DeepSeek Harness', format: 'cordis', relPath: ['.dsh', 'profiles', 'desktop', 'cordis.patch.yml'] },
];

/** dsh profile 补丁里本条目的固定 id 与插件名（照抄本机 magpie 的 dsh-mcp-client 行形态） */
const DSH_ENTRY_ID = 'agentboard-mcp';
const DSH_PLUGIN_NAME = '@deepseek-ai/dsh-mcp-client';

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
  /** 时钟覆盖（仅测试注入；生产 new Date()，用于 dsh 带时间戳备份名） */
  now?: () => Date;
  /** rename 覆盖（仅测试注入失败路径；生产 fs.renameSync，临时文件 + rename 原子写） */
  renameImpl?: (from: string, to: string) => void;
  /** YAML 解析器（写后回读校验「可解析」；缺省只做结构级校验） */
  parseYaml?: (text: string) => unknown;
}

export interface McpTargetStatus {
  id: McpTargetId;
  label: string;
  configPath: string;
  format: McpTargetFormat;
  exists: boolean;
  /** 是否已有 agentboard 条目（JSON 看容器下的键，TOML 看 `[mcp_servers.agentboard]` 段，cordis 看本块） */
  configured: boolean;
  /** 本目标自身的问题（读取/解析失败）或入口缺失提示；null = 正常 */
  error: string | null;
  /** cordis 目标：将写入的补丁片段原文（UI 展示） */
  preview?: string;
  /** cordis 目标：写入后需用户自行重启宿主才挂载生效 */
  requiresRestart?: boolean;
}

interface SetupContext {
  home: string;
  appData: string;
  entryPath: string;
  port: number;
  server: McpServerSpec;
  now: () => Date;
  renameImpl: (from: string, to: string) => void;
  parseYaml?: (text: string) => unknown;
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

// ---- cordis profile 补丁（dsh：文本级块追加/替换，原子写 + 失败回滚 + 回读校验） ----

/** YAML 双引号标量：JSON.stringify 的转义是 YAML 双引号风格的子集，可直接用 */
function yamlScalar(value: string): string {
  return JSON.stringify(value);
}

/** 将写入的补丁块：独立 insert op + 单条 dsh-mcp-client（形态照抄本机 magpie 行），末尾带一个换行 */
export function dshPatchBlock(server: McpServerSpec): string {
  const lines = [
    '- insert:',
    `    - id: ${DSH_ENTRY_ID}`,
    `      name: ${yamlScalar(DSH_PLUGIN_NAME)}`,
    '      config:',
    `        serverName: ${yamlScalar(MCP_SERVER_NAME)}`,
    '        transport: "stdio"',
    `        command: ${yamlScalar(server.command)}`,
    `        args: [ ${server.args.map(yamlScalar).join(', ')} ]`,
    '        env:',
    ...Object.entries(server.env).map(([key, value]) => `          ${key}: ${yamlScalar(value)}`),
  ];
  return `${lines.join('\n')}\n`;
}

interface DshBlock {
  /** 块首行（顶层 `- insert:`）在按 \n 切分数组中的下标 */
  start: number;
  /** 块尾（不含）：下一个顶层项下标，或数组长度 */
  end: number;
  lines: string[];
}

/** 定位本块：顶层 `- insert:` 且只含 id 为 agentboard-mcp 的一条；其他形态 422 拒绝改 */
function findDshBlock(text: string, configPath: string): DshBlock | null {
  const lines = text.split('\n');
  const starts: number[] = [];
  lines.forEach((line, index) => {
    if (/^- /.test(line)) starts.push(index);
  });
  // 只认本工具生成的规范块；同名 id 被手工引用、搬到别处或重复时拒绝写，避免追加第二份/误删别人的块。
  const ownedIds = lines.filter((line) => /^\s*(?:-\s+)?id:\s*(?:agentboard-mcp|"agentboard-mcp"|'agentboard-mcp')(?:\s+#.*)?\s*$/.test(line));
  if (ownedIds.length > 1) {
    throw new ApiError(422, 'CONFIG_SHAPE_CONFLICT', `${configPath} 中 ${DSH_ENTRY_ID} 重复，拒绝改动（请手工处理后重试）`);
  }
  for (let k = 0; k < starts.length; k += 1) {
    const start = starts[k];
    if (start === undefined) continue;
    const end = k + 1 < starts.length ? starts[k + 1] ?? lines.length : lines.length;
    const body = lines.slice(start, end);
    const entries = body.filter((line) => /^\s*- id: /.test(line));
    if (!entries.some((line) => new RegExp(`^\\s*- id: ${DSH_ENTRY_ID}\\s*$`).test(line))) continue;
    if (!/^- insert:\s*$/.test(lines[start] ?? '') || entries.length !== 1) {
      throw new ApiError(
        422,
        'CONFIG_SHAPE_CONFLICT',
        `${configPath} 中 ${DSH_ENTRY_ID} 所在块不是独立的单条 insert，拒绝改动（请手工处理后重试）`,
      );
    }
    return { start, end, lines: body };
  }
  if (ownedIds.length !== 0) {
    throw new ApiError(422, 'CONFIG_SHAPE_CONFLICT', `${configPath} 中 ${DSH_ENTRY_ID} 不是本工具的独立 insert 块，拒绝改动`);
  }
  return null;
}

/** 块文本归一：去掉行尾 \r 与末尾空行，只比较内容 */
function normalizeBlock(lines: string[]): string {
  const trimmed = lines.map((line) => line.replace(/\r$/, ''));
  while (trimmed.length > 0 && trimmed[trimmed.length - 1] === '') trimmed.pop();
  return trimmed.join('\n');
}

/** 安装：无本块则追加到文件末尾（缺末尾换行先补一个）；有本块则只替换本块，其余行逐字节不动 */
export function applyDshInstall(before: string | null, server: McpServerSpec, configPath: string): { after: string; changed: boolean } {
  const text = before ?? '';
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const block = dshPatchBlock(server);
  const blockText = eol === '\n' ? block : block.replace(/\n/g, '\r\n');
  const found = findDshBlock(text, configPath);
  if (found === null) {
    const prefix = text === '' || text.endsWith('\n') ? text : `${text}\n`;
    const after = prefix + blockText;
    return { after, changed: after !== text };
  }
  if (normalizeBlock(found.lines) === normalizeBlock(block.split('\n'))) return { after: text, changed: false };
  const lines = text.split('\n');
  const blockLines = blockText.split('\n');
  // 本块在文件末尾时，末尾空元素是块自己的收尾换行；在中间时不带，避免给下一块前塞空行
  const replacement = found.end === lines.length ? blockLines : blockLines.slice(0, -1);
  const after = [...lines.slice(0, found.start), ...replacement, ...lines.slice(found.end)].join('\n');
  return { after, changed: after !== text };
}

/** 卸载：只删本块；本块在末尾时保留文件原有的收尾换行 */
export function applyDshUninstall(text: string, configPath: string): { after: string; changed: boolean } {
  const found = findDshBlock(text, configPath);
  if (found === null) return { after: text, changed: false };
  const lines = text.split('\n');
  const rest = [...lines.slice(0, found.start), ...lines.slice(found.end)];
  if (found.end === lines.length && rest.length > 0 && rest[rest.length - 1] !== '' && text.endsWith('\n')) rest.push('');
  const after = rest.join('\n');
  return { after, changed: after !== text };
}

/** 收集补丁里全部 id（顶层行与 insert 条目；含配置内同名键，取超集做保留校验） */
function collectPatchIds(text: string): string[] {
  const ids: string[] = [];
  for (const raw of text.split('\n')) {
    const match = /^\s*(?:- )?id:\s*(\S.*?)\s*$/.exec(raw.replace(/\r$/, ''));
    if (match !== null && match[1] !== undefined) ids.push(match[1]);
  }
  return ids;
}

/** 回读校验：产物与预期逐字节一致、既有 id 全保留、本块 command/args/env 正确、YAML 可解析（若提供解析器） */
function verifyDshWrite(
  before: string | null,
  after: string,
  mode: 'install' | 'uninstall',
  server: McpServerSpec,
  configPath: string,
  parseYaml?: (text: string) => unknown,
): void {
  const expected = mode === 'install'
    ? applyDshInstall(before, server, configPath).after
    : applyDshUninstall(before ?? '', configPath).after;
  if (after !== expected) {
    throw new ApiError(500, 'CONFIG_WRITE_VERIFY_FAILED', `${configPath} 回读内容与预期不一致`);
  }
  if (mode === 'install' && findDshBlock(before ?? '', configPath) === null && !after.startsWith(before ?? '')) {
    throw new ApiError(500, 'CONFIG_WRITE_VERIFY_FAILED', `${configPath} 追加写入改变了原文前缀`);
  }
  const count = (ids: string[]): Map<string, number> => {
    const map = new Map<string, number>();
    for (const id of ids) {
      if (id !== DSH_ENTRY_ID) map.set(id, (map.get(id) ?? 0) + 1);
    }
    return map;
  };
  const beforeCounts = count(collectPatchIds(before ?? ''));
  const afterCounts = count(collectPatchIds(after));
  for (const id of new Set([...beforeCounts.keys(), ...afterCounts.keys()])) {
    if (afterCounts.get(id) !== beforeCounts.get(id)) {
      throw new ApiError(500, 'CONFIG_WRITE_VERIFY_FAILED', `${configPath} 回读后既有 id 数量改变：${id}`);
    }
  }
  const block = findDshBlock(after, configPath);
  if (mode === 'install') {
    if (block === null || normalizeBlock(block.lines) !== normalizeBlock(dshPatchBlock(server).split('\n'))) {
      throw new ApiError(500, 'CONFIG_WRITE_VERIFY_FAILED', `${configPath} 回读后 ${DSH_ENTRY_ID} 的 command/args/env 与预期不符，已回滚`);
    }
  } else if (block !== null) {
    throw new ApiError(500, 'CONFIG_WRITE_VERIFY_FAILED', `${configPath} 回读后 ${DSH_ENTRY_ID} 仍在，已回滚`);
  }
  if (parseYaml !== undefined) {
    try {
      parseYaml(after);
    } catch (err) {
      throw new ApiError(500, 'CONFIG_WRITE_VERIFY_FAILED', `${configPath} 回读 YAML 解析失败：${errorMessage(err)}，已回滚`);
    }
  }
}

function timestampOf(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

/** dsh 专用：每次落盘前留带时间戳备份；同秒冲突追加 -<n>，不覆盖已有备份 */
function backupWithTimestamp(configPath: string, now: Date): string {
  const base = `${configPath}.bak-agentboard-${timestampOf(now)}`;
  let backupPath = base;
  for (let n = 1; existsSync(backupPath); n += 1) backupPath = `${base}-${n}`;
  copyFileSync(configPath, backupPath);
  return backupPath;
}

/** 原子写：同目录临时文件 + rename；rename 失败清掉临时文件再抛 */
function atomicWrite(configPath: string, text: string, renameImpl: (from: string, to: string) => void): void {
  const tmp = `${configPath}.tmp-agentboard-${process.pid}`;
  writeFileSync(tmp, text, 'utf8');
  try {
    renameImpl(tmp, configPath);
  } catch (err) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // 临时文件清理失败不掩盖原错误
    }
    throw err;
  }
}

/** 回滚：原文不存在则删掉新文件；存在则把原文原子写回 */
function restoreOriginal(configPath: string, before: string | null, renameImpl: (from: string, to: string) => void): void {
  if (before === null) {
    rmSync(configPath, { force: true });
    return;
  }
  atomicWrite(configPath, before, renameImpl);
}

function mutateDsh(spec: TargetSpec, ctx: SetupContext, mode: 'install' | 'uninstall'): MutateResult {
  const configPath = configPathOf(spec, ctx);
  const file = readTargetFile(configPath);
  if (file.error !== null) throw new ApiError(422, 'CONFIG_READ_ERROR', file.error);
  const before = file.text;
  const { after, changed } = mode === 'install'
    ? applyDshInstall(before, ctx.server, configPath)
    : applyDshUninstall(before ?? '', configPath);
  if (!changed) {
    return { status: statusOf(spec, ctx), changed: false, backupPath: null, backupCreated: false };
  }
  verifyDshWrite(before, after, mode, ctx.server, configPath, ctx.parseYaml);
  // 宿主进程（DeepSeek Harness）自己也写这个文件：落盘前再读一次，内容已变则放弃本次写入
  const reread = readTargetFile(configPath);
  if (reread.text !== before) {
    throw new ApiError(409, 'CONFIG_CHANGED', `${configPath} 在写入前被其他进程修改，已放弃本次写入（请重试）`);
  }
  const backupPath = file.exists ? backupWithTimestamp(configPath, ctx.now()) : null;
  try {
    mkdirSync(dirname(configPath), { recursive: true });
    atomicWrite(configPath, after, ctx.renameImpl);
    verifyDshWrite(before, readFileSync(configPath, 'utf8'), mode, ctx.server, configPath, ctx.parseYaml);
  } catch (err) {
    try {
      restoreOriginal(configPath, before, ctx.renameImpl);
    } catch (rollbackErr) {
      throw new ApiError(
        500,
        'CONFIG_ROLLBACK_FAILED',
        `${configPath} 写入失败且回滚失败：${errorMessage(err)} / ${errorMessage(rollbackErr)}；备份：${backupPath ?? '无'}`,
      );
    }
    if (err instanceof ApiError) throw err;
    throw new ApiError(500, 'CONFIG_WRITE_FAILED', `${configPath} 写入失败，已回滚：${errorMessage(err)}`);
  }
  return { status: { ...statusOf(spec, ctx), exists: true }, changed: true, backupPath, backupCreated: backupPath !== null };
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
  if (spec.format === 'cordis') return findDshBlock(text, configPath) !== null;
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
  const base = {
    id: spec.id,
    label: spec.label,
    configPath,
    format: spec.format,
    ...(spec.format === 'cordis' ? { preview: dshPatchBlock(ctx.server), requiresRestart: true } : {}),
  };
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
  if (spec.format === 'cordis') return mutateDsh(spec, ctx, 'install');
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
  if (spec.format === 'cordis') return mutateDsh(spec, ctx, 'uninstall');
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
      now: deps.now ?? ((): Date => new Date()),
      renameImpl: deps.renameImpl ?? renameSync,
      parseYaml: deps.parseYaml,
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
