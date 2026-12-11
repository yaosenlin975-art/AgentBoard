#!/usr/bin/env node
/**
 * AgentBoard MCP server 单文件打包（NSIS 安装包 / 便携包共用入口）。
 *
 * 为什么需要它：apps/mcp 的开发态产物是 tsc 的多文件 dist/（靠 node_modules 解析依赖），
 * 拷进安装树缺依赖就崩。这里用 esbuild 打成自包含单文件，落成：
 *   <out>/dist/index.js   自包含入口（server 的 resolveMcpEntry 按 apps/mcp/dist/index.js 定位）
 *   <out>/package.json    入口用 createRequire('../package.json') 自报版本，必须与 dist 同级
 *
 * 调用方：
 *   scripts/desktop/build-windows.mjs  → <bundle-stage>/apps/mcp（进 NSIS 安装包）
 *   scripts/assemble-payload.mjs       → <app>/apps/mcp（便携包 / mac payload）
 *
 * 用法：
 *   node scripts/build-mcp-bundle.mjs --out <dir>
 *   node scripts/build-mcp-bundle.mjs --help
 *
 * 退出码：0 成功 / 1 构建失败（含缺 esbuild）/ 2 参数错误
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundleMcp, findEsbuild } from './assemble-payload.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = join(ROOT, 'apps', 'mcp', 'src', 'index.ts');
/** 仓库内 apps/mcp：tsc 产物目录。写进去会污染开发态（server 会误判「已构建」） */
const REPO_MCP_DIR = join(ROOT, 'apps', 'mcp');

const USAGE = `用法：node scripts/build-mcp-bundle.mjs --out <dir>

  --out <dir>   目标 mcp 包目录，产出 <dir>/dist/index.js + <dir>/package.json
  --help, -h    打印本说明

例（Windows PowerShell）：
  node scripts/build-mcp-bundle.mjs --out "$env:TEMP\\agentboard-mcp-probe"`;

function log(message) {
  process.stdout.write(`[mcp] ${message}\n`);
}

function fail(message, code = 1) {
  process.stderr.write(`[mcp] 失败：${message}\n`);
  process.exit(code);
}

function parseOut(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--out') return argv[i + 1];
    if (argv[i].startsWith('--out=')) return argv[i].slice('--out='.length);
  }
  return undefined;
}

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  process.stdout.write(`${USAGE}\n`);
  process.exit(0);
}

const outValue = parseOut(args);
if (outValue === undefined || outValue.trim() === '') fail(`缺少 --out <dir>\n\n${USAGE}`, 2);

const outDir = resolve(outValue);
if (outDir === REPO_MCP_DIR || outDir.startsWith(`${REPO_MCP_DIR}${sep}`)) {
  fail(`--out 不能指向仓库内 ${relative(ROOT, REPO_MCP_DIR)}（那是 tsc 产物目录，写进去会污染开发态）`, 2);
}
if (!existsSync(SOURCE)) fail(`mcp 源码入口不存在：${relative(ROOT, SOURCE)}`);

// findEsbuild 缺包时自行给出「pnpm install」提示并退出；先探一次是为了把实际用的 esbuild 路径打进日志
log(`esbuild ${relative(ROOT, findEsbuild())}`);
const record = bundleMcp(outDir);
if (!existsSync(record.packageJson)) fail(`包描述未落盘：${record.packageJson}`);

const sha256 = createHash('sha256').update(readFileSync(record.entry)).digest('hex');
const packageBytes = statSync(record.packageJson).size;
log(`入口   ${record.entry}  ${record.bytes} 字节  sha256 ${sha256}`);
log(`包描述 ${record.packageJson}  ${packageBytes} 字节`);
log(`完成：${relative(process.cwd(), outDir) || '.'}`);
