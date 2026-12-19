#!/usr/bin/env node
/**
 * quick-package.mjs 单元测试。
 *
 * 原则：调用导出的真实执行入口（runStage / changeConfig / restoreConfig /
 *   archiveExistingZip / buildPlan / getShortHead …），不复制私有逻辑做假测试。
 *   临时 fixture 放 PI_SCRATCH_DIR（或 .logs，gitignored），不用裸系统 tmp。
 *
 * 覆盖：
 *   - 时间戳/版本：日历进位（跨日/月/年）、同分钟冲突、配置较未来不回退、当前时刻晚于既有
 *   - 真实执行：成功 / 非零(42) 完整日志 / ENOENT / 有限超时终止 / 不注入 CI
 *   - 配置：失败后原字节 + 原 mtime 恢复
 *   - 旧 ZIP：保留到 archive，root 清除；同名冲突加后缀
 *   - CLI：--help / --dry-run 不写配置；未知 -- 选项与位置参数 exit 2
 *   - 默认执行计划正确
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync, writeFileSync, readFileSync, existsSync, statSync, utimesSync, rmSync,
  readdirSync, openSync, writeSync, closeSync,
} from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

import {
  generateTimestamp, parseTs, nextMinuteTs, extractBaseVersion,
  readConfVersion, extractSuffix, resolveVersion, existingSuffixesWithConf, nsisPathFor, zipPathFor,
  resolvePnpmEntry, nodeScriptSpec, pnpmLaunchSpec, buildPlan,
  changeConfig, restoreConfig, archiveExistingZip, readExistingNsisSuffixes,
  runStage, getShortHead, finalizeRun,
} from './quick-package.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = join(ROOT, 'scripts', 'desktop', 'quick-package.mjs');
const CONF = join(ROOT, 'desktop', 'src-tauri', 'tauri.conf.json');

// fixture 根：优先 PI_SCRATCH_DIR，否则 .logs（gitignored）；绝不裸系统 tmp。
const FIX = process.env.PI_SCRATCH_DIR
  ? join(process.env.PI_SCRATCH_DIR, `quickpkg-${randomUUID()}`)
  : join(ROOT, '.logs', `quickpkg-fix-${randomUUID()}`);

function writeFixture(name, body) {
  mkdirSync(FIX, { recursive: true });
  const p = join(FIX, name);
  writeFileSync(p, body);
  return p;
}
function writeFixtureDir(name) {
  const d = join(FIX, name);
  mkdirSync(d, { recursive: true });
  return d;
}

// 同步日志句柄（与模块 openLog 同形：{ path, write, close }）
function newLog() {
  const p = join(FIX, `log-${randomUUID()}.log`);
  const fd = openSync(p, 'a');
  return {
    path: p,
    write: (c) => { try { writeSync(fd, c); } catch { /* 尽力 */ } },
    close: () => { try { closeSync(fd); } catch { /* 已关 */ } },
  };
}

// 真实 runStage 用的子脚本 fixture
const okJs = writeFixture('ok.mjs', `process.stdout.write('OK-OUT\\n'); process.stderr.write('OK-ERR\\n'); process.exit(0);`);
const code42Js = writeFixture('code42.mjs', `process.stdout.write('E42-OUT\\n'); process.stderr.write('E42-ERR\\n'); process.exit(42);`);
const slowJs = writeFixture('slow.mjs', `process.stdout.write('SLOW-START\\n'); setTimeout(() => process.exit(0), 30000);`);
const ciJs = writeFixture('ci-echo.mjs', `process.stdout.write('CI=' + String(process.env.CI) + '\\n'); process.exit(0);`);

after(() => { try { rmSync(FIX, { recursive: true, force: true }); } catch { /* 尽力清理 */ } });

// ─── pure: 时间戳与版本 ───────────────────────────────────────────────────────
test('generateTimestamp: 本地 10 位 yyMMddHHmm', () => {
  assert.equal(generateTimestamp(new Date(2026, 11, 19, 7, 20)), '2612190720');
  assert.equal(generateTimestamp(new Date(2026, 0, 3, 5, 7)), '2601030507');
  assert.match(generateTimestamp(new Date(2026, 11, 31, 23, 59)), /^\d{10}$/);
});

test('parseTs / nextMinuteTs: 日历进位（跨日/月/年 + 同分钟）', () => {
  assert.deepEqual(parseTs('2612192359').toJSON(), new Date(2026, 11, 19, 23, 59).toJSON());
  assert.equal(nextMinuteTs('2612192359'), '2612200000'); // 跨日
  assert.equal(nextMinuteTs('2611302359'), '2612010000'); // 跨月
  assert.equal(nextMinuteTs('2612312359'), '2701010000'); // 跨年
  assert.equal(nextMinuteTs('2612190720'), '2612190721'); // 同分钟
});

test('resolveVersion: 同分钟冲突 → +1 分钟', () => {
  assert.equal(resolveVersion(['2612190720'], '0.1.0', new Date(2026, 11, 19, 7, 20)), '0.1.0+2612190721');
});

test('resolveVersion: 既有较晚（跨日）→ 候选严格大于既有', () => {
  assert.equal(resolveVersion(['2612192359'], '0.1.0', new Date(2026, 11, 19, 23, 59)), '0.1.0+2612200000');
});

test('resolveVersion: 配置较未来 → 不回退（候选大于未来配置版本）', () => {
  assert.equal(resolveVersion(['2612310000'], '0.1.0', new Date(2026, 11, 1, 7, 20)), '0.1.0+2612310001');
});

test('resolveVersion: 当前时刻晚于既有 → 不递增', () => {
  assert.equal(resolveVersion(['2612190720'], '0.1.0', new Date(2026, 11, 19, 7, 30)), '0.1.0+2612190730');
});

test('existingSuffixesWithConf + resolveVersion: 配置版本较 NSIS 目录未来且不在其中 → 候选严格大于配置', () => {
  const nsis = ['2612190720']; // NSIS 目录既有最大后缀
  const conf = '0.1.0+2612310000'; // 当前 tauri.conf：较 NSIS 未来，且该后缀不在 NSIS 目录
  const base = '0.1.0';
  const existing = existingSuffixesWithConf(nsis, conf, base);
  assert.ok(existing.includes('2612310000'), '配置后缀应并入候选基底');
  const v = resolveVersion(existing, base, new Date(2026, 11, 19, 7, 20));
  assert.equal(v, '0.1.0+2612310001');
  assert.ok(v > conf, '新版本须严格大于当前配置版本');
});

test('resolveVersion: 过滤非法后缀', () => {
  assert.equal(resolveVersion(['garbage', '2612190720'], '0.1.0', new Date(2026, 11, 19, 7, 20)), '0.1.0+2612190721');
});

test('extractBaseVersion / extractSuffix', () => {
  assert.equal(extractBaseVersion('0.1.0+2612190720'), '0.1.0');
  assert.equal(extractSuffix('0.1.0+2612190720', '0.1.0'), '2612190720');
  assert.equal(extractSuffix('0.1.0', '0.1.0'), null);
});

test('readConfVersion: 解析 JSON 的 version 字段（不是整文本正则）', () => {
  const ok = writeFixture('conf-ok.json', JSON.stringify({ productName: 'X', version: '0.1.0+2612190720' }));
  assert.equal(readConfVersion(ok), '0.1.0+2612190720');
  const bad = writeFixture('conf-bad.json', JSON.stringify({ noVersion: true }));
  assert.throws(() => readConfVersion(bad), /缺少有效的 version/);
});

test('nsisPathFor / zipPathFor', () => {
  assert.ok(nsisPathFor('0.1.0+2612190720').endsWith(`AgentBoard_0.1.0+2612190720_x64-setup.exe`));
  assert.ok(zipPathFor('abc123').endsWith('AgentBoard-win-x64-abc123.zip'));
});

// ─── launch specs 与执行计划 ──────────────────────────────────────────────────
test('nodeScriptSpec / pnpmLaunchSpec 结构', () => {
  const n = nodeScriptSpec('s.mjs', ['--a']);
  assert.equal(n.command, process.execPath);
  assert.deepEqual(n.args, ['s.mjs', '--a']);
  const p = pnpmLaunchSpec(['-r', 'build']);
  // --config.* 选项必须放在子命令之前；否则 pnpm 会把它追加为 build 脚本的参数
  const optIdx = p.args.indexOf('--config.verify-deps-before-run=false');
  const subIdx = p.args.indexOf('-r');
  assert.ok(optIdx !== -1 && subIdx !== -1 && optIdx < subIdx, 'verify-deps 选项必须在 -r build 之前');
  assert.equal(p.command, process.execPath, '显式 node 走 corepack 入口；禁止裸 pnpm 回退');
  assert.ok(!p.args.includes('CI=true'), '不得注入 CI=true');
});

test('resolvePnpmEntry: 返回路径或 null', () => {
  const e = resolvePnpmEntry();
  assert.ok(e === null || /pnpm\.(js|mjs)$/.test(e));
});

test('buildPlan: 默认 4 步 build→nsis→zip→verify；build 带 verify-deps=false、不设 CI', () => {
  const plan = buildPlan();
  assert.deepEqual(plan.map((s) => s.name), ['build', 'nsis', 'zip', 'verify']);
  const build = plan[0];
  assert.ok(build.spec.args.includes('--config.verify-deps-before-run=false'));
  assert.ok(build.spec.args.includes('build'));
  for (const s of plan) assert.ok(!s.spec.args.includes('CI=true'), '不得注入 CI=true');
  const nsis = plan[1];
  assert.deepEqual(nsis.spec.args, ['scripts/desktop/build-windows.mjs', '--bundles', 'nsis'], 'nsis 阶段直调 build-windows（一次壳编译出 NSIS）');
  assert.ok(plan[2].spec.args.includes('--skip-shell-build'), 'zip 阶段复用刚生成的壳');
  for (const s of plan) {
    assert.ok(!s.spec.args.includes('--nsis-only') && !s.spec.args.includes('--no-bundle'), '不得出现 build-all --nsis-only（内部先独立壳编译再出 NSIS）');
  }
});

test('buildPlan: --skip-build 时跳过 build 步', () => {
  assert.deepEqual(buildPlan({ skipBuild: true }).map((s) => s.name), ['nsis', 'zip', 'verify']);
});

// ─── 配置 change/restore（真实，fixture 文件）─────────────────────────────────
test('changeConfig/restoreConfig: 原字节 + 原 mtime 恢复（失败回滚语义）', () => {
  const confPath = join(FIX, 'tauri-conf-fixture.json');
  const original = JSON.stringify({ version: '0.1.0+2612190700', identifier: 'x' }, null, 2) + '\n';
  writeFileSync(confPath, original);
  const originalMtimeMs = statSync(confPath).mtimeMs;

  const backup = changeConfig(confPath, '0.1.0+2612190800');
  assert.equal(JSON.parse(readFileSync(confPath, 'utf8')).version, '0.1.0+2612190800');
  assert.ok(Buffer.isBuffer(backup.buffer));
  assert.ok(backup.atime instanceof Date && backup.mtime instanceof Date);

  // 模拟构建把 mtime 推前，再恢复
  const forwardMs = Date.now() + 60000;
  utimesSync(confPath, new Date(forwardMs), new Date(forwardMs));
  restoreConfig(backup);

  assert.equal(readFileSync(confPath, 'utf8'), original, '字节必须与原文件完全一致');
  const restoredMtimeMs = statSync(confPath).mtimeMs;
  assert.ok(Math.abs(restoredMtimeMs - originalMtimeMs) <= 2,
    `mtime 应恢复原值（restored=${restoredMtimeMs} orig=${originalMtimeMs}）`);
  assert.ok(restoredMtimeMs < forwardMs - 1000, 'mtime 不得停留在构建后的新值');
});

// ─── 旧 ZIP 归档（真实）──────────────────────────────────────────────────────
test('archiveExistingZip: 旧包保留到 archive，root 清除；同名冲突加后缀', () => {
  const zipRoot = join(FIX, 'AgentBoard-win-x64-abc123.zip');
  const archiveDir = writeFixtureDir('archive');
  writeFileSync(zipRoot, 'OLD-ZIP-BYTES');
  const archived = archiveExistingZip(zipRoot, archiveDir);
  assert.ok(archived && existsSync(archived), '应生成归档路径');
  assert.ok(!existsSync(zipRoot), 'root 旧 ZIP 应被移走');
  assert.equal(readFileSync(archived, 'utf8'), 'OLD-ZIP-BYTES', '旧包内容保留不丢失');

  writeFileSync(zipRoot, 'SECOND-OLD');
  const archived2 = archiveExistingZip(zipRoot, archiveDir);
  assert.notEqual(archived2, archived, '同名冲突应生成不同归档名');
  assert.equal(readFileSync(archived2, 'utf8'), 'SECOND-OLD');
  assert.ok(readdirSync(archiveDir).filter((n) => n.endsWith('.zip')).length >= 2, '两个旧包都保留');
});

// ─── 既有 NSIS 后缀读取 ──────────────────────────────────────────────────────
test('readExistingNsisSuffixes: 只取同 base 的 10 位时间戳', () => {
  const d = writeFixtureDir('nsis-dir');
  writeFileSync(join(d, 'AgentBoard_0.1.0+2612190720_x64-setup.exe'), 'x');
  writeFileSync(join(d, 'AgentBoard_0.2.0+2612190700_x64-setup.exe'), 'x');
  writeFileSync(join(d, 'other.exe'), 'x');
  assert.deepEqual(readExistingNsisSuffixes(d, '0.1.0'), ['2612190720']);
  assert.deepEqual(readExistingNsisSuffixes(join(FIX, 'does-not-exist'), '0.1.0'), []);
});

// ─── runStage 真实执行 ───────────────────────────────────────────────────────
test('runStage: 成功 → 日志含 stdout/stderr/退出码/耗时/阶段名', async () => {
  const log = newLog();
  const r = await runStage('ok', { command: process.execPath, args: [okJs] }, log, { cwd: FIX });
  log.close();
  const c = readFileSync(log.path, 'utf8');
  assert.ok(r.elapsedMs > 0, '应有耗时');
  assert.match(c, /\[START\] ok/);
  assert.match(c, /OK-OUT/);
  assert.match(c, /OK-ERR/);
  assert.match(c, /\[END\] ok exit=0 .*s/);
});

test('runStage: 非零(42) → reject，日志含完整 stdout/stderr/退出码/耗时', async () => {
  const log = newLog();
  await assert.rejects(
    runStage('code42', { command: process.execPath, args: [code42Js] }, log, { cwd: FIX }),
    /退出码 42/,
  );
  log.close();
  const c = readFileSync(log.path, 'utf8');
  assert.match(c, /E42-OUT/);
  assert.match(c, /E42-ERR/);
  assert.match(c, /\[END\] code42 exit=42 .*s/);
});

test('runStage: reject 错误挂 stage/elapsedMs（失败路径耗时统计含失败阶段自身）', async () => {
  const log = newLog();
  let err = null;
  try {
    await runStage('code42', { command: process.execPath, args: [code42Js] }, log, { cwd: FIX });
  } catch (e) {
    err = e;
  }
  log.close();
  assert.ok(err, '应 reject');
  assert.match(err.message, /退出码 42/);
  assert.equal(err.stage, 'code42');
  assert.ok(typeof err.elapsedMs === 'number' && err.elapsedMs > 0, `elapsedMs>0（实际 ${err.elapsedMs}）`);
});

test('runStage: ENOENT → reject（spawn 失败、非零语义），日志记 spawn-error', async () => {
  const log = newLog();
  const missing = join(FIX, 'definitely-missing-binary-zzz.exe');
  await assert.rejects(
    runStage('enoent', { command: missing, args: [] }, log, { cwd: FIX }),
    /spawn 失败/,
  );
  log.close();
  assert.match(readFileSync(log.path, 'utf8'), /spawn-error/);
});

test('runStage: 有限超时终止挂起子进程树（不等到 30s）', async () => {
  const log = newLog();
  const t0 = Date.now();
  await assert.rejects(
    runStage('slow', { command: process.execPath, args: [slowJs] }, log, { cwd: FIX, timeoutMs: 700 }),
    /超时/,
  );
  const wall = Date.now() - t0;
  assert.ok(wall < 5000, `应在 ~0.7s 触发超时，实际 ${wall}ms`);
  log.close();
  assert.match(readFileSync(log.path, 'utf8'), /TIMEOUT/);
});

test('runStage: 不注入 CI（子进程 CI 值等于父进程）', async () => {
  const log = newLog();
  await runStage('ci', { command: process.execPath, args: [ciJs] }, log, { cwd: FIX });
  log.close();
  assert.match(readFileSync(log.path, 'utf8'), new RegExp(`CI=${String(process.env.CI)}`));
});

test('runStage: log.write 一开始就抛错 → reject（START 日志写失败即阶段失败）', async () => {
  const throwingLog = {
    write() { throw new Error('simulated ENOSPC'); },
    close() {},
  };
  await assert.rejects(
    runStage('logfail-start', { command: process.execPath, args: [okJs] }, throwingLog, { cwd: FIX }),
    /日志写入失败（START）/,
  );
});

test('runStage: stdout chunk 时 log.write 抛错 → reject（data 通道失败非静默成功）', async () => {
  let phase = 0;
  const log = {
    write(chunk) {
      phase++;
      if (phase === 1) return; // 首次（[START]）成功
      throw new Error('simulated disk full on data chunk');
    },
    close() {},
  };
  await assert.rejects(
    runStage('logfail-data', { command: process.execPath, args: [okJs] }, log, { cwd: FIX }),
    /日志写入失败（stdout 通道）/,
  );
});

// ─── getShortHead（真实 git + 失败路径）──────────────────────────────────────
test('getShortHead: 真实 git 返回非空 short HEAD', () => {
  assert.match(getShortHead(), /^\w{4,40}$/);
});

test('getShortHead: 二进制缺失 → 抛错（不再回退 unknown）', () => {
  assert.throws(() => getShortHead(join(ROOT, 'no-such-git-binary-zzz.exe')), /启动失败|退出码|为空/);
});

// ─── CLI 子进程：help/dry-run 不写配置，未知选项/位置参数 exit 2 ──────────────
function runCli(args) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 30000 });
  return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
}

test('CLI --help：exit 0、打印帮助、不改配置', () => {
  const before = readFileSync(CONF, 'utf8');
  const r = runCli(['--help']);
  assert.equal(r.code, 0);
  assert.match(r.out, /用法/);
  assert.equal(readFileSync(CONF, 'utf8'), before, 'conf 未被修改');
});

test('CLI --dry-run：exit 0、打印计划与归档意图、不改配置', () => {
  const before = readFileSync(CONF, 'utf8');
  const r = runCli(['--dry-run']);
  assert.equal(r.code, 0);
  assert.match(r.out, /将生成版本/);
  assert.match(r.out, /NSIS 目标/);
  assert.match(r.out, /build-windows\.mjs --bundles nsis/);
  assert.ok(!r.out.includes('--nsis-only') && !r.out.includes('--no-bundle'), '计划中不得有重复壳编译步骤');
  assert.equal(readFileSync(CONF, 'utf8'), before, 'conf 未被修改');
});

test('CLI 未知 -- 选项 → exit 2', () => {
  const r = runCli(['--bogus']);
  assert.equal(r.code, 2);
  assert.match(r.err, /未知选项/);
});

test('CLI 位置参数 → exit 2', () => {
  const r = runCli(['foo']);
  assert.equal(r.code, 2);
  assert.match(r.err, /位置参数/);
});

// ─── 本轮新增：end-marker 日志失败 + 清理路径 fixture ─────────────────────────
test('runStage: end-marker 日志写失败 → reject（保留 exit=0 信息，日志失败为附加原因）', async () => {
  // 子进程成功退出(0)，但 logger 在写 [END] 标记时抛错 → runStage 必须 reject，不吞掉成功信息
  const p = join(FIX, `endfail-${randomUUID()}.log`);
  const fd = openSync(p, 'a');
  const log = {
    path: p,
    write: (c) => { if (String(c).includes('[END]')) throw new Error('模拟 END 标记日志写失败'); writeSync(fd, c); },
    close: () => { try { closeSync(fd); } catch { /* 已关 */ } },
  };
  await assert.rejects(runStage('endfail', { command: process.execPath, args: [okJs] }, log, { cwd: FIX }), /exit 0.*日志写入失败|END 标记日志写入失败/s);
  log.close();
});

test('finalizeRun: log.close 抛错时仍恢复配置原字节+mtime、捕获 close 错误不外抛', () => {
  const p = writeFixture(`cfg-final-${randomUUID()}.json`, JSON.stringify({ version: '0.1.0+2612190720', productName: 'AgentBoard', main: 'main.js' }, null, 2));
  const original = readFileSync(p);
  const mtime0 = statSync(p).mtimeMs;
  const cfg = changeConfig(p, '0.1.0+2612200999');
  assert.ok(cfg.changed, '应已临时改配置');
  const badLog = { path: p, write: () => {}, close: () => { throw new Error('模拟日志句柄关闭失败'); } };
  let res;
  assert.doesNotThrow(() => { res = finalizeRun(badLog, cfg); }, '清理不应外抛');
  assert.ok(res.logCloseErr instanceof Error, 'close 错误被捕获而非抛出');
  assert.match(res.logCloseErr.message, /关闭失败/);
  assert.equal(res.cfgRestoreErr, null, '配置恢复成功无错');
  assert.deepEqual(readFileSync(p), original, '配置原字节完全恢复');
  assert.ok(Math.abs(statSync(p).mtimeMs - mtime0) <= 5, 'mtime 已恢复');
});
