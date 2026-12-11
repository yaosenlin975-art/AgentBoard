#!/usr/bin/env node
/**
 * 便携产物 payload 组装（公共模块，B10 抽取）。
 *
 * 两个调用方共用：
 *   - scripts/package-portable.mjs（Windows 便携包：<stage>/app + runtime/node.exe）
 *   - scripts/desktop/build-macos.mjs（macOS .app：desktop/src-tauri/payload/，经 tauri.macos.conf.json
 *     的 bundle.resources 落进 Contents/Resources/payload/，.app 与 .dmg 同源）
 *
 * 组装内容（appDir 布局与 Windows 便携包一致，壳的 resolve_server_entry/resolve_node 按同一路径找）：
 *   appDir/apps/server/dist/index.js   esbuild 单文件 server 包（external: better-sqlite3 / sherpa-onnx-node）
 *   appDir/apps/mcp/dist/index.js      esbuild 单文件 MCP server 包（自包含，无外部依赖解析）
 *   appDir/apps/mcp/package.json       同包描述：入口用 createRequire('../package.json') 自报版本，缺了起不来
 *   appDir/apps/web/dist/              web 静态产物
 *   appDir/apps/server/package.json    server 包描述（bindings 解析用）
 *   appDir/node_modules/…              better-sqlite3（含原生 .node）/ bindings / file-uri-to-path /
 *                                      sherpa-onnx-node + 平台二进制包（调用方按平台传 sherpaPlatformPackages）
 *   appDir/package.json                ESM stub
 *   appDir/cli/index.js                仅 includeCli:true（Windows 便携包携带 kb CLI；mac .app 不带）
 */
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function fail(message) {
  console.error(`[payload] 失败：${message}`);
  process.exit(1);
}

function log(message) {
  console.log(`[payload] ${message}`);
}

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, {
    cwd: ROOT,
    stdio: options.quiet ? 'pipe' : 'inherit',
    encoding: 'utf8',
    shell: false,
    timeout: options.timeout ?? 600_000,
  });
  if (result.status !== 0) {
    fail(`${command} ${commandArgs.join(' ')} 退出码 ${result.status}${result.stderr ? `\n${result.stderr}` : ''}`);
  }
  return result;
}

/** CR-13：软链（含 Windows junction）处理统计，组装/打包结束统一打印。目录软链跳过防展开/环，文件软链解引用复制。 */
const symlinkStats = { dereferenced: [], skipped: [] };

function recordSymlink(kind, src, note) {
  const path = relative(ROOT, src).split('\\').join('/');
  if (kind === 'deref') symlinkStats.dereferenced.push(`${path}${note}`);
  else symlinkStats.skipped.push(`${path}${note}`);
}

export function copyTree(src, dest, filter) {
  copyTreeEntry(src, dest, filter, true);
}

/**
 * CR-13：遍历复制改用 lstatSync，软链显式决策，不再 statSync 盲目跟随：
 * - 文件软链 → 解引用复制并计数（保持既有「不漏文件」语义）；
 * - 目录软链 → 跳过并计数（根路径除外：调用方显式指定的来源目录，如技能目录是 junction 时解引用进入）；
 * - 悬空软链 → 跳过并计数。
 * 子级目录软链一律跳过后，遍历只走真实目录树，不可能因软链成环或把目标整树展开。
 */
function copyTreeEntry(src, dest, filter, isRoot) {
  let stat = lstatSync(src);
  if (stat.isSymbolicLink()) {
    let target;
    try {
      target = statSync(src);
    } catch {
      recordSymlink('skip', src, ' → 悬空软链');
      log(`跳过悬空软链：${relative(ROOT, src)}`);
      return;
    }
    if (target.isFile()) {
      recordSymlink('deref', src, ' → 文件软链解引用');
      stat = target;
    } else if (isRoot) {
      recordSymlink('deref', src, ' → 根目录软链解引用');
      stat = target;
    } else {
      recordSymlink('skip', src, ' → 目录软链');
      log(`跳过目录软链（防展开/环）：${relative(ROOT, src)}`);
      return;
    }
  }
  if (stat.isFile()) {
    if (filter && !filter(src, false)) return;
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(src, dest);
    return;
  }
  if (filter && !filter(src, true)) return;
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    copyTreeEntry(join(src, entry.name), join(dest, entry.name), filter, false);
  }
}

/** 打包结束打印软链处理统计（各列表最多展示 20 条，全部路径见逐条日志与计数）。 */
export function logSymlinkStats() {
  const { dereferenced, skipped } = symlinkStats;
  if (dereferenced.length === 0 && skipped.length === 0) return;
  log(`软链处理：解引用复制 ${dereferenced.length} 个，跳过 ${skipped.length} 个`);
  for (const item of dereferenced.slice(0, 20)) log(`  解引用：${item}`);
  for (const item of skipped.slice(0, 20)) log(`  跳过：${item}`);
  if (dereferenced.length > 20 || skipped.length > 20) log('  （仅展示前 20 条）');
}

/**
 * pnpm 虚拟仓库中按包名取一个已安装目录。
 *
 * 解析顺序（DESKTOP-WIN/D3）：
 *  1) 跟随**真实依赖链**：从 <ROOT>/node_modules/<name> 与各 workspace 包的 node_modules/<name>
 *     取 linkTarget（pnpm 符号链接指向 .pnpm/<pkg>@<ver>/node_modules/<pkg>），命中即用。
 *     这修掉了「多个版本并存时按字典序取最高版」的错选——13.1.1 曾是孤儿目录，
 *     而 apps/server 实际链接的是 12.11.1。
 *  2) 解析不到链接时回退字典序最后（最高版本），并打印警告说明可能选到非链接版本。
 */
export function pnpmPackage(name) {
  const store = join(ROOT, 'node_modules', '.pnpm');
  if (!existsSync(store)) fail('缺少 node_modules/.pnpm，请先执行 pnpm install');

  const lookups = [
    join(ROOT, 'node_modules', name),
    ...['apps/server', 'apps/web', 'apps/mcp', 'packages/cli', 'packages/adapters', 'packages/shared'].map((p) =>
      join(ROOT, p, 'node_modules', name),
    ),
    join(ROOT, 'desktop', 'node_modules', name),
  ];
  for (const candidate of lookups) {
    let target;
    try {
      target = lstatSync(candidate).isSymbolicLink() ? realpathSync(candidate) : null;
    } catch {
      continue;
    }
    if (target !== null && existsSync(join(target, 'package.json')) && target.includes(`${name}`)) {
      return target;
    }
  }

  const dirs = readdirSync(store)
    .filter((entry) => entry.startsWith(`${name}@`))
    .sort();
  if (dirs.length === 0) fail(`node_modules/.pnpm 中找不到 ${name}，请先执行 pnpm install`);
  const fallback = join(store, dirs[dirs.length - 1], 'node_modules', name);
  log(
    `[WARN] ${name} 未在依赖链中找到符号链接，回退为字典序最高版本 ${dirs[dirs.length - 1]}` +
      `（可能选到非当前依赖的版本）：${relative(ROOT, fallback)}`,
  );
  return fallback;
}

export function findEsbuild() {
  const store = join(ROOT, 'node_modules', '.pnpm');
  const dirs = readdirSync(store)
    .filter((entry) => entry.startsWith('esbuild@'))
    .sort()
    .reverse();
  for (const dir of dirs) {
    const bin = join(store, dir, 'node_modules', 'esbuild', 'bin', 'esbuild');
    if (existsSync(bin)) return bin;
  }
  fail('找不到 esbuild（pnpm 虚拟仓库），请先执行 pnpm install');
}

function bundle(entry, outfile, extra = [], { requireBanner = true } = {}) {
  const esbuild = findEsbuild();
  // mcp 入口自带 createRequire(import.meta.url)：再注入同名 require 会在解析期撞名
  const banner = requireBanner
    ? ["--banner:js=import{createRequire as __cr}from'node:module';const require=__cr(import.meta.url);"]
    : [];
  run(
    process.execPath,
    [
      esbuild,
      entry,
      '--bundle',
      '--platform=node',
      '--format=esm',
      // README 前置 Node ≥20：构建机（PATH node）与随包 node（如 mac 的 darwin 22.x）版本可能不同，
      // 取最低支持版本的语法档，产物在新旧 node 上都能跑。
      '--target=node20',
      ...banner,
      ...extra,
      `--outfile=${outfile}`,
      '--log-level=warning',
    ],
    { quiet: true },
  );
}

/** 将 CLI 打成单文件；便携包与 Windows 安装包共用同一构建入口。 */
export function bundleCli(outfile) {
  mkdirSync(dirname(outfile), { recursive: true });
  bundle(join(ROOT, 'packages', 'cli', 'dist', 'index.js'), outfile);
}

/**
 * 将 MCP server 打成单文件，落成 `<mcpDir>/dist/index.js` + `<mcpDir>/package.json`。
 *
 * 为什么 package.json 必须一起落：入口用 createRequire(import.meta.url) 读 `../package.json`
 * 的 version 做协议自报，缺文件时进程启动即 MODULE_NOT_FOUND（server 的 mcp-info 直接判「MCP 未构建」）。
 * 落位必须与 apps/mcp 源码同形（dist 的上一级），否则 '../package.json' 指向错目录。
 *
 * @param {string} mcpDir 目标 mcp 包目录（调用方给安装树里的 apps/mcp）
 * @returns {{ entry: string, packageJson: string, bytes: number }}
 */
export function bundleMcp(mcpDir) {
  const entry = join(mcpDir, 'dist', 'index.js');
  const packageJson = join(mcpDir, 'package.json');
  mkdirSync(dirname(entry), { recursive: true });
  bundle(join(ROOT, 'apps', 'mcp', 'src', 'index.ts'), entry, [], { requireBanner: false });
  copyFileSync(join(ROOT, 'apps', 'mcp', 'package.json'), packageJson);
  const bytes = statSync(entry).size;
  log(`mcp bundle ${relative(ROOT, entry)}  ${(bytes / 1024 / 1024).toFixed(2)} MB`);
  return { entry, packageJson, bytes };
}

/**
 * 组装 server payload 到 appDir（布局见文件头注释）。
 * @param {object} options
 * @param {string} options.appDir                目标 app 目录（调用方先建好或由本函数隐式创建）
 * @param {boolean} [options.includeCli=true]    是否携带 kb CLI 单文件包（Windows 便携包 true；mac .app false）
 * @param {string[]} [options.sherpaPlatformPackages=[]] sherpa 平台二进制包名（Windows: ['sherpa-onnx-win-x64']；
 *                                                mac: ['sherpa-onnx-darwin-<arm64|x64>]，由 pnpm 装平台 optionalDependencies）
 */
export function assembleAppPayload({ appDir, includeCli = true, sherpaPlatformPackages = [] }) {
  mkdirSync(join(appDir, 'apps', 'server', 'dist'), { recursive: true });
  if (includeCli) mkdirSync(join(appDir, 'cli'), { recursive: true });

  log('打包 server' + (includeCli ? ' / cli' : '') + ' …');
  bundle(
    join(ROOT, 'apps', 'server', 'dist', 'index.js'),
    join(appDir, 'apps', 'server', 'dist', 'index.js'),
    ['--external:better-sqlite3', '--external:sherpa-onnx-node'],
  );
  if (includeCli) bundleCli(join(appDir, 'cli', 'index.js'));
  log('打包 mcp server …');
  bundleMcp(join(appDir, 'apps', 'mcp'));

  log('复制 web 产物与原生依赖 …');
  copyTree(join(ROOT, 'apps', 'web', 'dist'), join(appDir, 'apps', 'web', 'dist'));
  copyFileSync(join(ROOT, 'apps', 'server', 'package.json'), join(appDir, 'apps', 'server', 'package.json'));

  const betterSqlite = pnpmPackage('better-sqlite3');

  /**
   * better-sqlite3 原生二进制的候选位置（DESKTOP-WIN/D3）。
   * 顺序按「未来更可能」排：13.x 起 npm 包自带 Node-API 预编译 prebuilds/，12.x 才是 node-gyp 的 build/Release。
   * 找不到时把全部候选逐条列出，避免只报一条让人误判目录不存在。
   */
  const NATIVE_CANDIDATES = [
    join(betterSqlite, 'prebuilds', 'win32-x64.node'),
    join(betterSqlite, 'build', 'Release', 'better_sqlite3.node'),
  ];
  const nativeNode = NATIVE_CANDIDATES.find((candidate) => existsSync(candidate));
  if (nativeNode === undefined) {
    fail(
      `找不到 better-sqlite3 原生二进制（包目录 ${relative(ROOT, betterSqlite)}）。已尝试：\n` +
        NATIVE_CANDIDATES.map((candidate) => `  - ${relative(ROOT, candidate)}`).join('\n') +
        '\n请在仓库根执行 pnpm install（12.x 会生成 build/Release，13.x 自带 prebuilds）。',
    );
  }

  mkdirSync(join(appDir, 'node_modules', 'better-sqlite3'), { recursive: true });
  copyTree(join(betterSqlite, 'lib'), join(appDir, 'node_modules', 'better-sqlite3', 'lib'));
  copyFileSync(join(betterSqlite, 'package.json'), join(appDir, 'node_modules', 'better-sqlite3', 'package.json'));
  copyFileSync(join(betterSqlite, 'binding.gyp'), join(appDir, 'node_modules', 'better-sqlite3', 'binding.gyp'));

  // 两种布局都按原相对位置复制：lib/binding.js 是按「包根下 prebuilds/ 或 build/Release/」找二进制的
  if (nativeNode.includes(`${sep}prebuilds${sep}`)) {
    mkdirSync(join(appDir, 'node_modules', 'better-sqlite3', 'prebuilds'), { recursive: true });
    copyTree(join(betterSqlite, 'prebuilds'), join(appDir, 'node_modules', 'better-sqlite3', 'prebuilds'));
  } else {
    mkdirSync(join(appDir, 'node_modules', 'better-sqlite3', 'build', 'Release'), { recursive: true });
    copyFileSync(nativeNode, join(appDir, 'node_modules', 'better-sqlite3', 'build', 'Release', 'better_sqlite3.node'));
  }
  log(`better-sqlite3 原生二进制：${relative(ROOT, nativeNode)}`);
  const depFilter = (path) => !['test', 'tests', '__tests__'].includes(basename(path)) && !/\.bak$/i.test(basename(path));
  copyTree(pnpmPackage('bindings'), join(appDir, 'node_modules', 'bindings'), depFilter);
  copyTree(pnpmPackage('file-uri-to-path'), join(appDir, 'node_modules', 'file-uri-to-path'), depFilter);
  copyTree(pnpmPackage('sherpa-onnx-node'), join(appDir, 'node_modules', 'sherpa-onnx-node'), depFilter);
  for (const platformPackage of sherpaPlatformPackages) {
    copyTree(pnpmPackage(platformPackage), join(appDir, 'node_modules', platformPackage), depFilter);
  }
  writeFileSync(
    join(appDir, 'package.json'),
    `${JSON.stringify({ name: 'agentboard', version: '0.1.0', private: true, type: 'module' }, null, 2)}\n`,
    'utf8',
  );
}

/**
 * 用指定 node 二进制加载 appDir 内的 better-sqlite3，校验原生模块与随包运行时 ABI 匹配。
 * 返回 { ok, status, stderr }；失败处置（报错文案）由调用方决定。
 */
export function verifyNativeLoad({ nodeBinary, appDir }) {
  const target = join(appDir, 'node_modules', 'better-sqlite3').replace(/\\/g, '/');
  const result = spawnSync(nodeBinary, ['-e', `require(${JSON.stringify(target)})`], {
    cwd: appDir,
    encoding: 'utf8',
  });
  return { ok: result.status === 0, status: result.status, stderr: result.stderr ?? result.error?.message ?? '(无输出)' };
}
