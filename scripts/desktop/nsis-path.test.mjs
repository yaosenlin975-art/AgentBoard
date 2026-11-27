import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TEST_NSI = join(ROOT, 'scripts', 'desktop', 'nsis-path-test.nsi');
const HOOK = join(ROOT, 'desktop', 'src-tauri', 'windows', 'installer-hooks.nsh');
const LOG_DIR = join(ROOT, '.logs');
const NSIS_ROOT = join(process.env.LOCALAPPDATA ?? '', 'tauri', 'NSIS');
const MAKENSIS = join(NSIS_ROOT, 'makensis.exe');

function command(file, args, env = process.env) {
  const result = spawnSync(file, args, { encoding: 'utf8', timeout: 30000, windowsHide: true, env });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, `${file} ${args.join(' ')}\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

function registry(args, expectedStatus = 0) {
  const result = spawnSync('reg.exe', args, { encoding: 'utf8', windowsHide: true });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, expectedStatus, `reg.exe ${args.join(' ')}\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

function deleteRegistryKey(key) {
  spawnSync('reg.exe', ['delete', `HKCU\\${key}`, '/f'], { encoding: 'utf8', windowsHide: true });
}

function writeRegistryString(key, valueName, value, type = 'REG_SZ') {
  registry(['add', `HKCU\\${key}`, '/v', valueName, '/t', type, '/d', value, '/f']);
}

function readPath(key) {
  const output = registry(['query', `HKCU\\${key}`, '/v', 'Path']);
  const line = output.split(/\r?\n/).find((item) => /^\s*Path\s+REG_EXPAND_SZ(?:\s|$)/i.test(item));
  assert.ok(line, `Path registry value is not REG_EXPAND_SZ:\n${output}`);
  return line.replace(/^\s*Path\s+REG_EXPAND_SZ\s*/i, '');
}

test('NSIS PATH hooks are token exact and keep registry expansion type', { skip: process.platform !== 'win32' }, async (t) => {
  assert.ok(existsSync(MAKENSIS), `makensis not found: ${MAKENSIS}`);
  const hookText = readFileSync(HOOK, 'utf8');
  assert.match(hookText, /ReadRegStr\s+\$AgentBoardOldInstallDir\s+SHCTX\s+"\$\{MANUPRODUCTKEY\}"/);
  // AUTO-5：超长 PATH 不再经 ReadRegStr/WriteRegExpandStr，改由 PowerShell .NET Registry API 读写，
  // 类型仍必须是 REG_EXPAND_SZ，且整条链不得把完整 PATH 装进 NSIS 变量（NSIS_MAX_STRLEN=1024）。
  assert.match(hookText, /RegistryValueKind\]::ExpandString/);
  assert.match(hookText, /DoNotExpandEnvironmentNames/);
  assert.match(hookText, /!define AGENTBOARD_SYSTEM_ENVIRONMENT_KEY "SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment"/);
  assert.match(hookText, /AgentBoard_WriteEnvironmentKeyLine HANDLE[\s\S]*\$AgentBoardPathHive == "HKLM"[\s\S]*\$\{AGENTBOARD_SYSTEM_ENVIRONMENT_KEY\}[\s\S]*\$\{AGENTBOARD_ENVIRONMENT_KEY\}/);
  assert.match(hookText, /FileWrite \$\{HANDLE\}[\s\S]*FileWrite \$\{HANDLE\}/);
  assert.match(hookText, /GetTempFileName\s+\$AgentBoardPathScriptReservation\s+"\$TEMP"/);
  assert.match(hookText, /Rename\s+"\$AgentBoardPathScriptReservation"\s+"\$AgentBoardPathScript"/);
  assert.match(hookText, /GetTempFileName\s+\$AgentBoardPathArgs\s+"\$TEMP"/);
  assert.match(hookText, /FileWrite \$9[\s\S]*FileClose \$9[\s\S]*writing the isolated PowerShell script failed/);
  assert.match(hookText, /!insertmacro AgentBoard_WriteEnvironmentKeyLine \$8[\s\S]*FileClose \$8[\s\S]*writing the isolated PowerShell argument file failed/);
  assert.match(hookText, /nsExec::ExecToStack\s+'"\$SYSDIR\\WindowsPowerShell\\v1\.0\\powershell\.exe"/);
  assert.match(hookText, /AgentBoardPath(?:Script|Reservation|Args)Owned/);
  assert.doesNotMatch(hookText, /agentboard-path\.(?:ps1|args)/i);
  assert.doesNotMatch(hookText, /ReadRegStr\s+\$\w+\s+SHCTX\s+"\$\{AGENTBOARD_ENVIRONMENT_KEY\}"/);
  assert.match(hookText, /\$UpdateMode\s+!=\s+1/);
  assert.match(hookText, /!macro NSIS_HOOK_PREUNINSTALL\s+!insertmacro AgentBoard_RemoveCliPath "un\."\s+!insertmacro AgentBoard_RemoveAutostart\s+!macroend/s);
  assert.match(hookText, /SendMessageTimeoutW[\s\S]*\$\{WM_SETTINGCHANGE\}/);

  mkdirSync(LOG_DIR, { recursive: true });
  const tempDir = mkdtempSync(join(LOG_DIR, 'agentboard-nsis-path-'));
  const registryRoot = `Software\\AgentBoard-NSISPathTests-${randomUUID()}`;
  const environmentKey = `${registryRoot}\\Environment`;
  const systemEnvironmentKey = `${registryRoot}\\SystemEnvironment`;
  const productKey = `${registryRoot}\\Product`;
  const installDir = join(tempDir, 'AgentBoard Install With Spaces');
  const target = join(installDir, 'cli');
  const installer = join(tempDir, 'path-test.exe');
  const keyProbeFile = join(tempDir, 'path-key-selection.txt');

  function seedPath(value, oldInstallDir) {
    deleteRegistryKey(registryRoot);
    writeRegistryString(environmentKey, 'Path', value, 'REG_EXPAND_SZ');
    if (oldInstallDir !== undefined) writeRegistryString(productKey, '', oldInstallDir);
  }

  function runInstaller(args = ['/S'], envOverrides = {}) {
    command(installer, args, { ...process.env, ...envOverrides });
  }

  function assertPath(expected) {
    assert.equal(readPath(environmentKey), expected);
  }

  try {
    command(MAKENSIS, [
      '/V2',
      `/DNSIS_PATH_TEST_NSIS_ROOT=${NSIS_ROOT}`,
      `/DNSIS_PATH_TEST_WORKSPACE_ROOT=${ROOT}`,
      `/DNSIS_PATH_TEST_ENV_KEY=${environmentKey}`,
      `/DNSIS_PATH_TEST_SYSTEM_ENV_KEY=${systemEnvironmentKey}`,
      `/DNSIS_PATH_TEST_KEY_PROBE_FILE=${keyProbeFile}`,
      `/DNSIS_PATH_TEST_PRODUCT_KEY=${productKey}`,
      `/DNSIS_PATH_TEST_INSTALL_DIR=${installDir}`,
      `/DNSIS_PATH_TEST_OUTFILE=${installer}`,
      TEST_NSI,
    ]);

    await t.test('HKCU and HKLM select their matching isolated Environment subkeys', () => {
      seedPath('');
      runInstaller();
      assertPath(target);
      assert.equal(readFileSync(keyProbeFile, 'utf8'), `${environmentKey}\r\n${systemEnvironmentKey}\r\n`);
    });

    await t.test('empty PATH becomes one leading CLI token', () => {
      seedPath('');
      runInstaller();
      assertPath(target);
    });

    await t.test('trailing separators and empty tokens are removed', () => {
      seedPath('C:\\Tools;;');
      runInstaller();
      assertPath(`${target};C:\\Tools`);
    });

    await t.test('case variants and duplicates collapse; similar, spaced, and expandable tokens remain', () => {
      const similar = `${target}-backup`;
      seedPath(`${target.toUpperCase()};%SystemRoot%\\System32;C:\\Program Files\\Vendor;${target};${similar};${target.toLowerCase()}`);
      runInstaller();
      assertPath(`${target};%SystemRoot%\\System32;C:\\Program Files\\Vendor;${similar}`);
    });

    await t.test('upgrade removes the previous install token only', () => {
      const oldInstallDir = join(tempDir, 'Previous Install');
      const oldCli = join(oldInstallDir, 'cli');
      seedPath(`${oldCli};${target.toUpperCase()};${oldCli.toUpperCase()};C:\\Other`, oldInstallDir);
      runInstaller();
      assertPath(`${target};C:\\Other`);
    });

    await t.test('fixed legacy temp filenames are ignored and remain untouched', () => {
      const isolatedTempDir = join(tempDir, 'isolated-temp');
      mkdirSync(isolatedTempDir);
      const legacyScript = join(isolatedTempDir, 'agentboard-path.ps1');
      const legacyArgs = join(isolatedTempDir, 'agentboard-path.args');
      const sentinels = new Map([
        [legacyScript, Buffer.from("throw 'legacy fixed script executed'\\r\\n", 'utf8')],
        [legacyArgs, Buffer.from('legacy fixed arguments\\r\\n', 'utf8')],
      ]);
      for (const [file, contents] of sentinels) writeFileSync(file, contents);
      const tempEnvironment = { TEMP: isolatedTempDir, TMP: isolatedTempDir };

      seedPath('C:\\Tools');
      runInstaller(['/S'], tempEnvironment);
      assertPath(`${target};C:\\Tools`);
      for (const [file, contents] of sentinels) assert.deepEqual(readFileSync(file), contents);

      runInstaller(['/S', '/REMOVE'], tempEnvironment);
      assertPath('C:\\Tools');
      for (const [file, contents] of sentinels) assert.deepEqual(readFileSync(file), contents);
      assert.deepEqual(readdirSync(isolatedTempDir).sort(), ['agentboard-path.args', 'agentboard-path.ps1']);
    });

    // AUTO-5：HKCU PATH 超过 NSIS_MAX_STRLEN=1024 时 ReadRegStr 读空，旧钩子会整段丢弃 PATH。
    // 修复后超长 PATH 必须原样保留（含 CJK、空格、%VAR%、尾反斜杠），卸载后精确还原。
    await t.test('PATH longer than NSIS_MAX_STRLEN survives install and uninstall intact', () => {
      const segs = [];
      let len = 0;
      let i = 0;
      while (len <= 1272) {
        i += 1;
        const seg = `C:\\Long Path\\Segment-${i}-Padding`;
        segs.push(seg);
        len += seg.length + 1;
      }
      const long = `C:\\工具\\bin;%SystemRoot%\\System32;${segs.join(';')};D:\\尾杠\\`;
      assert.ok(long.length > 1272, `用例 PATH 必须超过 NSIS_MAX_STRLEN：len=${long.length}`);
      seedPath(long);
      runInstaller();
      assertPath(`${target};${long}`);

      command(installer, ['/S', '/REMOVE']);
      assertPath(long);
    });

    await t.test('uninstall preserves /UPDATE and otherwise removes only the full CLI token', () => {
      const similar = `${target}-tools`;
      seedPath(`${target};${similar};%SystemRoot%\\System32;${target.toUpperCase()}`);
      runInstaller();
      assertPath(`${target};${similar};%SystemRoot%\\System32`);

      command(installer, ['/S', '/REMOVE', '/UPDATE']);
      assertPath(`${target};${similar};%SystemRoot%\\System32`);

      command(installer, ['/S', '/REMOVE']);
      assertPath(`${similar};%SystemRoot%\\System32`);
    });
  } finally {
    deleteRegistryKey(registryRoot);
    rmSync(tempDir, { recursive: true, force: true });
  }
});
