/**
 * 30487c1f：覆盖安装后 apps\web\dist 不再累积旧版本 hash 资源。
 *
 * 编译一个最小 NSIS 安装包（nsis-web-dist-test.nsi），它 `!include` 真实的
 * desktop/src-tauri/windows/installer-hooks.nsh，并按 Tauri 模板顺序执行
 * NSIS_HOOK_PREINSTALL → 解包 web dist。断言用真实安装器静默安装到临时目录后的文件树：
 *   1. 目录里旧版本的 assets 被清掉，本次安装的 dist 文件集完整；
 *   2. 全新安装（目录为空）结果相同；
 *   3. 同级 apps\server、cli、package.json 不被清理波及；
 *   4. 钩子仍挂在 tauri 配置上，且清理位于停止运行实例之后。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TEST_NSI = join(ROOT, 'scripts', 'desktop', 'nsis-web-dist-test.nsi');
const HOOK = join(ROOT, 'desktop', 'src-tauri', 'windows', 'installer-hooks.nsh');
const TAURI_CONF = join(ROOT, 'desktop', 'src-tauri', 'tauri.conf.json');
const LOG_DIR = join(ROOT, '.logs');
const NSIS_ROOT = join(process.env.LOCALAPPDATA ?? '', 'tauri', 'NSIS');
const MAKENSIS = join(NSIS_ROOT, 'makensis.exe');

/** 本次安装写回的 dist（模拟 bundle-stage/apps/web/dist） */
const CURRENT = {
  'assets/index-NEW3Y6.js': 'console.log("current entry")',
  'assets/index-NEWxQf.css': 'body{color:#000}',
  'assets/ChatPage-NEWabc12.js': 'export default "current"',
  'index.html': '<script type="module" src="/assets/index-NEW3Y6.js"></script>',
  'agentboard.ico': 'ico-current',
  'agentboard.png': 'png-current',
};

/** 旧版本留在安装目录里的 hash 资源（新版载荷中已不存在） */
const STALE = {
  'assets/index-OLDaaa11.js': 'console.log("stale entry")',
  'assets/index-OLDbbb22.css': 'body{color:#999}',
  'assets/ChatPage-OLDccc33.js': 'export default "stale"',
  'assets/Legacy-OLDddd44.js': 'export default 0',
  'index.html': '<script type="module" src="/assets/index-OLDaaa11.js"></script>',
};

/** 同级文件：清理只作用于 apps\web\dist */
const SIBLINGS = {
  'apps/server/dist/index.js': 'server entry',
  'apps/server/keep.txt': 'keep',
  'cli/index.js': 'cli entry',
  'cli/kb.cmd': '@echo off',
  'package.json': '{"name":"agentboard"}',
};

function writeTree(root, files) {
  for (const [rel, body] of Object.entries(files)) {
    const full = join(root, ...rel.split('/'));
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, body);
  }
}

function listTree(root) {
  const out = [];
  const walk = (dir, prefix) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(join(dir, entry.name), rel);
      else out.push(rel);
    }
  };
  walk(root, '');
  return out.sort();
}

function run(file, args) {
  const result = spawnSync(file, args, { encoding: 'utf8', timeout: 120000, windowsHide: true });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, `${file} ${args.join(' ')}\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

function assertDistIsCurrent(installDir) {
  const distRoot = join(installDir, 'apps', 'web', 'dist');
  assert.deepEqual(listTree(distRoot), Object.keys(CURRENT).sort(), '安装后 web dist 文件集必须恰好等于本次载荷');
  for (const [rel, body] of Object.entries(CURRENT)) {
    assert.equal(readFileSync(join(distRoot, ...rel.split('/')), 'utf8'), body, `${rel} 内容必须是本次安装写回的版本`);
  }
}

test('NSIS 安装不累积旧 web dist 资源', { skip: process.platform !== 'win32' }, async (t) => {
  assert.ok(existsSync(MAKENSIS), `makensis not found: ${MAKENSIS}`);
  mkdirSync(LOG_DIR, { recursive: true });
  const work = mkdtempSync(join(LOG_DIR, 'nsis-web-dist-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));

  const payload = join(work, 'payload');
  writeTree(payload, CURRENT);
  const setup = join(work, 'web-dist-setup.exe');
  run(MAKENSIS, [
    '/V2',
    `/DNSIS_WEB_DIST_TEST_NSIS_ROOT=${NSIS_ROOT}`,
    `/DNSIS_WEB_DIST_TEST_WORKSPACE_ROOT=${ROOT}`,
    `/DNSIS_WEB_DIST_TEST_PAYLOAD=${payload}`,
    `/DNSIS_WEB_DIST_TEST_INSTALL_DIR=${join(work, 'compile-default-install')}`,
    `/DNSIS_WEB_DIST_TEST_OUTFILE=${setup}`,
    '/DNSIS_WEB_DIST_TEST_PRODUCT_KEY=Software\\AgentBoardNsisWebDistTest',
    TEST_NSI,
  ]);

  await t.test('覆盖安装：旧 hash 资源被清理，新产物完整，同级文件不受影响', () => {
    const installDir = join(work, 'upgrade-install');
    writeTree(join(installDir, 'apps', 'web', 'dist'), STALE);
    writeTree(installDir, SIBLINGS);

    run(setup, ['/S', `/D=${installDir}`]);

    assertDistIsCurrent(installDir);
    const distRoot = join(installDir, 'apps', 'web', 'dist');
    assert.deepEqual(
      listTree(distRoot).filter((rel) => rel.includes('OLD')),
      [],
      '旧版本 hash 资源必须被清理',
    );
    assert.equal(
      readFileSync(join(distRoot, 'index.html'), 'utf8'),
      CURRENT['index.html'],
      '入口必须指向本次安装的资源',
    );
    for (const [rel, body] of Object.entries(SIBLINGS)) {
      assert.equal(readFileSync(join(installDir, ...rel.split('/')), 'utf8'), body, `${rel} 不应被清理波及`);
    }
  });

  await t.test('全新安装（目录为空）得到同样完整的 web dist', () => {
    const installDir = join(work, 'fresh-install');
    mkdirSync(installDir, { recursive: true });

    run(setup, ['/S', `/D=${installDir}`]);

    assertDistIsCurrent(installDir);
  });

  await t.test('钩子清理位置与 tauri 配置接线', () => {
    const hook = readFileSync(HOOK, 'utf8');
    const preinstall = hook.match(/!macro NSIS_HOOK_PREINSTALL[\s\S]*?!macroend/)?.[0] ?? '';
    assert.notEqual(preinstall, '', '未找到 NSIS_HOOK_PREINSTALL');
    const stopAt = preinstall.indexOf('AgentBoard_StopRunningInstance');
    const cleanAt = preinstall.search(/RMDir\s+\/r\s+"\$INSTDIR\\apps\\web\\dist"/);
    assert.notEqual(stopAt, -1, 'PREINSTALL 必须先停止运行实例');
    assert.notEqual(cleanAt, -1, 'PREINSTALL 必须清理 $INSTDIR\\apps\\web\\dist');
    assert.ok(stopAt < cleanAt, '清理必须在停止实例之后，避免 Abort 时留下没有前端的半装状态');
    assert.ok(!/RMDir\s+\/r\s+"\$INSTDIR\\apps\\server"/.test(preinstall), '清理不得波及 apps\\server');

    const conf = JSON.parse(readFileSync(TAURI_CONF, 'utf8'));
    assert.equal(
      conf?.bundle?.windows?.nsis?.installerHooks,
      './windows/installer-hooks.nsh',
      'tauri 配置必须仍挂载该钩子文件',
    );
  });
});
