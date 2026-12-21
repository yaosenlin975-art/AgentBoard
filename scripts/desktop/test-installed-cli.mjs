#!/usr/bin/env node
/**
 * NSIS 安装包真实安装/卸载验收（当前用户模式，临时目录）。
 *
 * 快照 HKCU PATH / agentboard 键 / 卸载键 / HKCU Run / 快捷方式，静默安装到 .logs 下临时目录，
 * 逐项记录 PATH、自启 Run 值与 CLI，卸载后无论成败一律恢复快照。任一检查项 FAIL 则退出码 1。
 *
 * 探针结论（详见 Docs/desktop-build-pitfalls.md）：
 * - 静默模式跳过 Page custom，`PageReinstall` 不会 ExecWait 旧卸载器，生产安装不被卸载；
 * - `RestorePreviousInstallLocation` 用 HKCU\Software\agentboard\AgentBoard 默认值覆盖 /D，
 *   所以先把该默认值预置为临时目录，把 INSTDIR 钉死在临时目录；
 * - 安装包 RequestExecutionLevel highest，必须 ShellExecute，CreateProcess 会 EACCES。
 *
 * 用法：node scripts/desktop/test-installed-cli.mjs --run [--setup <setup.exe>] [--sha256 <hex>] [--install-dir <dir>] [--backup-dir <dir>]
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const flag = (name) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
};
if (!process.argv.includes('--run')) {
  console.log('usage: node scripts/desktop/test-installed-cli.mjs --run [--setup <path>] [--sha256 <hex>] [--install-dir <path>] [--backup-dir <path>]');
  process.exit(2);
}
assert.equal(process.platform, 'win32', 'NSIS 验收只能在 Windows 跑');

const SETUP = resolve(flag('--setup') ?? join(ROOT, 'desktop', 'src-tauri', 'target', 'release', 'bundle', 'nsis', 'AgentBoard_0.1.0_x64-setup.exe'));
const EXPECT_SHA = flag('--sha256');
const INSTALL_DIR = resolve(flag('--install-dir') ?? join(ROOT, '.logs', 'nsis-cli-4-install', 'AgentBoard'));
const BACKUP = resolve(flag('--backup-dir') ?? join(ROOT, '.logs', 'nsis-cli-4-install', 'backup'));
const CLI_DIR = join(INSTALL_DIR, 'cli');
const HKCU_ENV = 'HKCU\\Environment';
const PRODUCT_KEY = 'HKCU\\Software\\agentboard\\AgentBoard';
const UNINST_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\AgentBoard';
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const HKLM_ENV = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment';
const POLICY_KEY = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System';
const PROD_DIR = 'D:\\Program Files\\AgentBoard';
// tauri 自带 makensis 的编译期字符串上限。AUTO-5 前 ReadRegStr 读超过它的 PATH 返回空串并整段丢弃；
// AUTO-5 后钩子改走 PowerShell 读写，超长 PATH 必须原样保留——本机正是超长场景（回归守卫）。
const NSIS_MAX_STRLEN = 1024;

assert.ok(INSTALL_DIR.startsWith(join(ROOT, '.logs')), `install dir 必须在 .logs 下: ${INSTALL_DIR}`);
assert.notEqual(INSTALL_DIR.toLowerCase(), PROD_DIR.toLowerCase(), 'install dir 不能是生产目录');
assert.ok(existsSync(SETUP), `找不到安装包: ${SETUP}`);

const log = (...m) => console.log(...m);
const checks = [];
function check(name, pass, detail) {
  checks.push({ name, pass, detail });
  log(`[${pass ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
}

function run(file, args, opts = {}) {
  const r = spawnSync(file, args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: opts.timeout ?? 5 * 60 * 1000,
    env: opts.env,
    cwd: opts.cwd ?? ROOT,
  });
  if (r.error) throw new Error(`${file} ${args.join(' ')} -> ${r.error.message}`);
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

function step(name, file, args, opts) {
  const r = run(file, args, opts);
  log(`[step] ${name}: ${file} ${args.join(' ')} -> exit ${r.status}`);
  return r;
}

const psQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;

/** ShellExecute 起进程：manifest 要求 highest，CreateProcess 会 EACCES。 */
function runShell(file, args, timeout) {
  const cmd = `$ErrorActionPreference='Stop'; $p = Start-Process -FilePath ${psQuote(file)} -ArgumentList ${args.map(psQuote).join(',')} -Wait -PassThru; if ($null -eq $p.ExitCode) { exit 999 } exit $p.ExitCode`;
  const r = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', cmd], { timeout });
  if (r.stdout.trim()) log(`[stdout] ${r.stdout.trim().slice(0, 1500)}`);
  if (r.stderr.trim()) log(`[stderr] ${r.stderr.trim().slice(0, 1500)}`);
  return r;
}

function reg(args, expect = 0) {
  const r = step(`reg ${args[0]} ${args[1] ?? ''}`, 'reg.exe', args);
  assert.equal(r.status, expect, `reg.exe ${args.join(' ')}\n${r.stdout}\n${r.stderr}`);
  return r.stdout;
}

function parseValueLine(out) {
  const m = out.match(/^\s*[^\s]+\s+(REG_[A-Z_]+)\s+(.*)$/m);
  return m ? { type: m[1], data: m[2] } : null;
}

function readValue(key, name) {
  const r = run('reg.exe', ['query', key, '/v', name]);
  assert.equal(r.status, 0, `注册表值不存在 ${key}\\${name}\n${r.stdout}\n${r.stderr}`);
  const v = parseValueLine(r.stdout);
  assert.ok(v, `无法解析 reg query 输出 ${key}\\${name}:\n${r.stdout}`);
  return v;
}

function tryReadValue(key, name) {
  const r = run('reg.exe', ['query', key, '/v', name]);
  return r.status === 0 ? parseValueLine(r.stdout) : null;
}

// shortcut: reg add 对含双引号的数据转义不可靠，这类值改走 .reg 文件（hex(1)/hex(2)）；含换行的值未覆盖。
function writeValue(key, name, type, data) {
  if (!data.includes('"') && !data.includes('\n')) {
    reg(['add', key, '/v', name, '/t', type, '/d', data, '/f']);
    return;
  }
  const bytes = Buffer.from(`${data}\0`, 'utf16le');
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0').toUpperCase());
  const rows = [];
  for (let i = 0; i < hex.length; i += 64) rows.push(hex.slice(i, i + 64).join(','));
  const file = join(BACKUP, `write-${name.replace(/[^a-z0-9]/gi, '') || 'default'}.reg`);
  const body = [
    'Windows Registry Editor Version 5.00\r\n',
    `\r\n[${key.replace(/^HKCU/, 'HKEY_CURRENT_USER')}]\r\n`,
    `"${name}"=hex(${type === 'REG_EXPAND_SZ' ? 2 : 1}):${rows.join(',\\\r\n  ')}\r\n`,
  ].join('');
  writeFileSync(file, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(body, 'utf16le')]));
  reg(['import', file]);
}

function hashIf(path) {
  return existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : null;
}

function desktopDir() {
  const v = readValue('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders', 'Desktop');
  return resolve(v.data.replace(/%([^%]+)%/g, (_, n) => process.env[n] ?? ''));
}

/** 新进程读注册表组出的 PATH（-UseNewEnvironment），验证 PATH 写入对外部进程生效。 */
function freshProcess(pathContains) {
  const out = join(BACKUP, 'fresh-path.txt');
  rmSync(out, { force: true });
  run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Start-Process -FilePath ${psQuote(join(process.env.SystemRoot, 'System32\\cmd.exe'))} -ArgumentList '/c','echo','%PATH%' -UseNewEnvironment -RedirectStandardOutput ${psQuote(out)} -Wait`]);
  assert.ok(existsSync(out), '新进程 PATH 采样失败');
  const text = readFileSync(out, 'utf8').trim();
  return pathContains ? text.toLowerCase().includes(pathContains.toLowerCase()) : text;
}

if (EXPECT_SHA) {
  const h = createHash('sha256').update(readFileSync(SETUP)).digest('hex');
  assert.equal(h.toUpperCase(), EXPECT_SHA.toUpperCase(), `安装包 SHA256 不符: ${h}`);
  log(`[step] sha256 ${h.toUpperCase()}`);
}

const consent = readValue(POLICY_KEY, 'ConsentPromptBehaviorAdmin');
assert.equal(parseInt(consent.data, 16), 0, `ConsentPromptBehaviorAdmin=${consent.data}：静默提权不可用，ShellExecute 会卡在 UAC 交互`);

rmSync(BACKUP, { recursive: true, force: true });
mkdirSync(BACKUP, { recursive: true });

const snapshot = {
  hkcuPath: readValue(HKCU_ENV, 'Path'),
  hklmPath: readValue(HKLM_ENV, 'Path').data,
  productKeyReg: run('reg.exe', ['query', PRODUCT_KEY]).status === 0 ? join(BACKUP, 'product.reg') : null,
  uninstKeyReg: run('reg.exe', ['query', UNINST_KEY]).status === 0 ? join(BACKUP, 'uninst.reg') : null,
  runValue: tryReadValue(RUN_KEY, 'AgentBoard'),
  lnks: [],
};
if (snapshot.productKeyReg) reg(['export', PRODUCT_KEY, snapshot.productKeyReg, '/y']);
if (snapshot.uninstKeyReg) reg(['export', UNINST_KEY, snapshot.uninstKeyReg, '/y']);
for (const lnk of [join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'AgentBoard.lnk'), join(desktopDir(), 'AgentBoard.lnk')]) {
  if (existsSync(lnk)) {
    const bak = join(BACKUP, `${snapshot.lnks.length}-${dirname(lnk).split(/[\\/]/).pop()}.lnk`);
    copyFileSync(lnk, bak);
    snapshot.lnks.push({ lnk, bak });
  } else snapshot.lnks.push({ lnk, bak: null });
}
const prodBefore = { exe: hashIf(join(PROD_DIR, 'agentboard-desktop.exe')), uninstall: hashIf(join(PROD_DIR, 'uninstall.exe')) };
const startMenuBefore = existsSync(join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'AgentBoard.lnk'));
log(`[snapshot] hkcuPath type=${snapshot.hkcuPath.type} len=${snapshot.hkcuPath.data.length} productKey=${Boolean(snapshot.productKeyReg)} uninstKey=${Boolean(snapshot.uninstKeyReg)} run=${Boolean(snapshot.runValue)} lnk=${snapshot.lnks.filter((l) => l.bak).length}`);
// AUTO-5 前这项是「PATH 必须 ≤ NSIS_MAX_STRLEN」的缺陷前提；修复后超长 PATH 属受支持的回归场景，
// 前置只校验快照可读且类型正确，超长无损由「安装后 PATH 保留原有内容」「卸载后 PATH 等于快照」断言。
check('前置：HKCU PATH 快照可读且为 REG_EXPAND_SZ', snapshot.hkcuPath.type === 'REG_EXPAND_SZ', `len=${snapshot.hkcuPath.data.length}（> ${NSIS_MAX_STRLEN} 为 AUTO-5 回归场景）`);

let restored = false;
function restore(opts = {}) {
  if (restored) return;
  restored = true;
  const failures = [];
  const guard = (what, fn) => {
    try {
      fn();
    } catch (err) {
      failures.push(`${what}: ${err.message}`);
    }
  };
  guard('HKCU PATH', () => writeValue(HKCU_ENV, 'Path', snapshot.hkcuPath.type, snapshot.hkcuPath.data));
  for (const [key, file] of [
    [PRODUCT_KEY, snapshot.productKeyReg],
    [UNINST_KEY, snapshot.uninstKeyReg],
  ]) {
    guard(key, () => {
      run('reg.exe', ['delete', key, '/f']);
      if (file) reg(['import', file]);
    });
  }
  guard('HKCU Run', () => {
    run('reg.exe', ['delete', RUN_KEY, '/v', 'AgentBoard', '/f']);
    if (snapshot.runValue) writeValue(RUN_KEY, 'AgentBoard', snapshot.runValue.type, snapshot.runValue.data);
  });
  for (const { lnk, bak } of snapshot.lnks) guard(lnk, () => (bak ? copyFileSync(bak, lnk) : rmSync(lnk, { force: true })));
  guard('临时安装目录', () => {
    if (!opts.keepInstallDir && existsSync(INSTALL_DIR)) rmSync(INSTALL_DIR, { recursive: true, force: true });
  });
  if (failures.length) log(`[restore] FAILED ${failures.join(' | ')}`);
  else log('[restore] 快照回灌完成');
}

const installArgs = ['/S', '/CurrentUser', `/D=${INSTALL_DIR}`];
try {
  // 把 INSTDIR 钉死在临时目录：安装器会优先用该默认值覆盖 /D。
  reg(['add', PRODUCT_KEY, '/ve', '/t', 'REG_SZ', '/d', INSTALL_DIR, '/f']);

  let res = runShell(SETUP, installArgs, 20 * 60 * 1000);
  writeFileSync(join(BACKUP, 'install1.log'), `${res.stdout}\n${res.stderr}`);
  check('静默安装 #1 退出码 0', res.status === 0, `exit=${res.status}`);
  check('安装落进临时目录（/D 未被劫持）', existsSync(join(INSTALL_DIR, 'uninstall.exe')), INSTALL_DIR);
  check('cli\\kb.cmd 与 runtime\\node.exe 就位', existsSync(join(CLI_DIR, 'kb.cmd')) && existsSync(join(INSTALL_DIR, 'runtime', 'node.exe')));
  check('cli\\kb（MSYS shim）就位', existsSync(join(CLI_DIR, 'kb')));
  const expectedRun = `"${join(INSTALL_DIR, 'agentboard-desktop.exe')}" --autostart`;
  const runAfterInstall = tryReadValue(RUN_KEY, 'AgentBoard');
  check('安装后 Run 指向临时桌面 exe 并带 --autostart', runAfterInstall?.type === 'REG_SZ' && runAfterInstall.data.toLowerCase() === expectedRun.toLowerCase(), `type=${runAfterInstall?.type ?? 'missing'} data=${runAfterInstall?.data ?? ''}`);

  const path1 = readValue(HKCU_ENV, 'Path');
  const tokens1 = path1.data.split(';');
  const cliLower = CLI_DIR.toLowerCase();
  check('安装后 PATH 仍为 REG_EXPAND_SZ', path1.type === 'REG_EXPAND_SZ', `type=${path1.type}`);
  check('cli 目录在 PATH 首位', tokens1[0]?.toLowerCase() === cliLower, `first=${tokens1[0]}`);
  check('cli 目录在 PATH 中唯一', tokens1.filter((t) => t.toLowerCase() === cliLower).length === 1);
  check('安装后 PATH 保留原有内容', tokens1.slice(1).join(';') === snapshot.hkcuPath.data, `实际余下 ${tokens1.length - 1} 项，快照 ${snapshot.hkcuPath.data.split(';').length} 项`);
  check('新进程可见 cli 目录（PATH 生效）', freshProcess(CLI_DIR) === true);

  res = runShell(SETUP, installArgs, 20 * 60 * 1000);
  writeFileSync(join(BACKUP, 'install2.log'), `${res.stdout}\n${res.stderr}`);
  check('静默安装 #2 退出码 0', res.status === 0, `exit=${res.status}`);
  const path2 = readValue(HKCU_ENV, 'Path');
  check('重复安装 PATH 幂等（无重复 token）', path2.data === path1.data, `#1=${path1.data.length} #2=${path2.data.length}`);
  const runAfterReinstall = tryReadValue(RUN_KEY, 'AgentBoard');
  check('重复安装保留临时桌面 Run 值', runAfterReinstall?.type === 'REG_SZ' && runAfterReinstall.data.toLowerCase() === expectedRun.toLowerCase(), runAfterReinstall?.data ?? 'missing');

  const w = step('where kb', 'where.exe', ['kb'], { env: { ...process.env, PATH: [CLI_DIR, join(process.env.SystemRoot, 'System32'), process.env.SystemRoot].join(';') } });
  check('where kb 指向临时安装目录', w.status === 0 && w.stdout.trim().split(/\r?\n/)[0].toLowerCase() === join(CLI_DIR, 'kb.cmd').toLowerCase(), w.stdout.trim() || `exit=${w.status}`);

  const k = step('kb agent-v1', process.env.ComSpec, ['/d', '/c', join(CLI_DIR, 'kb.cmd'), 'list-spaces', '--current'], { env: { ...process.env, PATH: [CLI_DIR, join(process.env.SystemRoot, 'System32'), process.env.SystemRoot].join(';') } });
  check('kb agent-v1 输出格式', k.status === 0 && /^SPACES \d+/m.test(k.stdout), `exit=${k.status} ${k.stdout.split(/\r?\n/)[0] ?? ''}`);

  const j = step('kb raw-json', process.env.ComSpec, ['/d', '/c', join(CLI_DIR, 'kb.cmd'), 'list-spaces', '--current', '--raw-json'], { env: { ...process.env, PATH: [CLI_DIR, join(process.env.SystemRoot, 'System32'), process.env.SystemRoot].join(';') } });
  let itemCount = -1;
  try {
    const parsed = JSON.parse(j.stdout);
    itemCount = Array.isArray(parsed.items) ? parsed.items.length : -1;
  } catch {
    /* 记录在下面 */
  }
  check('kb --raw-json 可 JSON.parse', j.status === 0 && itemCount >= 0, `exit=${j.status} items=${itemCount}`);

  // 不提前回灌：卸载按真实顺序观察安装器留下的 PATH，缺陷后果一并记录。
  res = runShell(join(INSTALL_DIR, 'uninstall.exe'), ['/S', '/CurrentUser'], 20 * 60 * 1000);
  writeFileSync(join(BACKUP, 'uninstall.log'), `${res.stdout}\n${res.stderr}`);
  check('静默卸载退出码 0', res.status === 0, `exit=${res.status}`);
  check('卸载后 cli 目录被移除', !existsSync(CLI_DIR));
  const runAfterUninstall = tryReadValue(RUN_KEY, 'AgentBoard');
  check('卸载后删除指向临时安装目录的 Run 值', runAfterUninstall === null, runAfterUninstall?.data ?? 'AgentBoard 值不存在');
  const pathAfterUn = readValue(HKCU_ENV, 'Path');
  check('卸载后 PATH 不含 cli 目录', !pathAfterUn.data.toLowerCase().includes(cliLower), `data="${pathAfterUn.data}"`);
  check('卸载后 PATH 等于快照', pathAfterUn.data === snapshot.hkcuPath.data, `实际 "${pathAfterUn.data.slice(0, 80)}" len=${pathAfterUn.data.length}`);

  restored = false;
  restore();

  check('回灌后 HKCU PATH 等于快照', readValue(HKCU_ENV, 'Path').data === snapshot.hkcuPath.data);
  check('回灌后 HKCU Run 值一致', tryReadValue(RUN_KEY, 'AgentBoard')?.data === snapshot.runValue?.data);
  const uninstExistsAfter = run('reg.exe', ['query', UNINST_KEY]).status === 0;
  check('回灌后卸载键一致', uninstExistsAfter === Boolean(snapshot.uninstKeyReg), `快照=${Boolean(snapshot.uninstKeyReg)} 当前=${uninstExistsAfter}`);
  check('回灌后开始菜单快捷方式一致', existsSync(join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'AgentBoard.lnk')) === startMenuBefore);
  for (const { lnk, bak } of snapshot.lnks) check(`回灌后快捷方式 ${lnk}`, existsSync(lnk) === Boolean(bak));
  check('HKLM PATH 未被改动', readValue(HKLM_ENV, 'Path').data === snapshot.hklmPath);
  check('生产目录文件未被触碰', hashIf(join(PROD_DIR, 'agentboard-desktop.exe')) === prodBefore.exe && hashIf(join(PROD_DIR, 'uninstall.exe')) === prodBefore.uninstall);
} catch (err) {
  check('脚本执行未抛异常', false, err.message);
  restore();
}

const failed = checks.filter((c) => !c.pass);
log(`\n[summary] ${checks.length - failed.length}/${checks.length} PASS`);
for (const f of failed) log(`  FAIL ${f.name}${f.detail ? ` — ${f.detail}` : ''}`);
process.exit(failed.length ? 1 : 0);
