import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const HOOK = join(ROOT, 'desktop', 'src-tauri', 'windows', 'installer-hooks.nsh');
const NSIS_ROOT = join(process.env.LOCALAPPDATA ?? '', 'tauri', 'NSIS');
const MAKENSIS = join(NSIS_ROOT, 'makensis.exe');

function command(file, args, expectedStatus = 0) {
  const result = spawnSync(file, args, { encoding: 'utf8', timeout: 30000, windowsHide: true });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, expectedStatus, `${file} ${args.join(' ')}\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

function runShell(file, args) {
  const psQuote = (value) => `'${String(value).replace(/'/g, "''")}'`;
  const script = `$ErrorActionPreference='Stop'; $process = Start-Process -FilePath ${psQuote(file)} -ArgumentList ${args.map(psQuote).join(',')} -Wait -PassThru; if ($null -eq $process.ExitCode) { exit 999 } exit $process.ExitCode`;
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
    encoding: 'utf8',
    timeout: 120000,
    windowsHide: true,
  });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, `${file} ${args.join(' ')}\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

function registry(args, expectedStatus = 0) {
  return command('reg.exe', args, expectedStatus);
}

function deleteRegistryKey(key) {
  spawnSync('reg.exe', ['delete', `HKCU\\${key}`, '/f'], { encoding: 'utf8', windowsHide: true });
}

function writeRegistryString(key, valueName, value) {
  registry(['add', `HKCU\\${key}`, '/v', valueName, '/t', 'REG_SZ', '/d', value, '/f']);
}

function readAutostart(key) {
  const output = registry(['query', `HKCU\\${key}`, '/v', 'AgentBoard']);
  const line = output.split(/\r?\n/).find((item) => /^\s*AgentBoard\s+REG_SZ(?:\s|$)/i.test(item));
  assert.ok(line, `AgentBoard registry value is not REG_SZ:\n${output}`);
  return line.replace(/^\s*AgentBoard\s+REG_SZ\s*/i, '');
}

function assertNoAutostart(key) {
  const result = spawnSync('reg.exe', ['query', `HKCU\\${key}`, '/v', 'AgentBoard'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  assert.doesNotMatch(result.stdout, /^\s*AgentBoard\s+REG_SZ/m);
}

function compileHarness(tempDir, name) {
  const registryRoot = `Software\\AgentBoard\\NSISAutostartTests\\${randomUUID()}`;
  const runKey = `${registryRoot}\\Run`;
  const productKey = `${registryRoot}\\Product`;
  const installDir = join(tempDir, `${name} Install With Spaces`);
  const installer = join(tempDir, `${name}-test.exe`);
  const uninstallExe = join(installDir, 'uninstall.exe');
  const scriptPath = join(tempDir, `${name}-test.nsi`);
  const script = `Unicode true
!addincludedir "${NSIS_ROOT}\\Include"
!addplugindir "${NSIS_ROOT}\\Plugins\\x86-unicode"
!include "${NSIS_ROOT}\\Contrib\\Modern UI 2\\MUI2.nsh"
!include FileFunc.nsh
!include LogicLib.nsh
!define AGENTBOARD_AUTOSTART_KEY "${runKey}"
!define MANUPRODUCTKEY "${productKey}"
!include "\u0024{NSIS_AUTOSTART_TEST_WORKSPACE_ROOT}\\desktop\\src-tauri\\windows\\installer-hooks.nsh"

Name "AgentBoard NSIS autostart test"
OutFile "${installer}"
RequestExecutionLevel user
InstallDir "${installDir}"
Var PassiveMode
Var UpdateMode
Var AppStartMenuFolder

!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
!insertmacro MUI_PAGE_DIRECTORY
!define MUI_PAGE_CUSTOMFUNCTION_PRE Skip
!insertmacro MUI_PAGE_STARTMENU Application $AppStartMenuFolder
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  SetShellVarContext current
  SetRegView 64
  StrCpy $INSTDIR "${installDir}"
  StrCpy $UpdateMode 0
  ClearErrors
  \${GetOptions} $CMDLINE "/UPDATE" $0
  \${IfNot} \${Errors}
    StrCpy $UpdateMode 1
  \${EndIf}
  ClearErrors
  \${GetOptions} $CMDLINE "/UNCHECKED" $0
  \${IfNot} \${Errors}
    StrCpy $AgentBoardAutostartSelected "0"
  \${EndIf}
FunctionEnd

Function un.onInit
  SetShellVarContext current
  SetRegView 64
  StrCpy $INSTDIR "${installDir}"
  StrCpy $UpdateMode 0
  ClearErrors
  \${GetOptions} $CMDLINE "/UPDATE" $0
  \${IfNot} \${Errors}
    StrCpy $UpdateMode 1
  \${EndIf}
FunctionEnd

Function SkipIfPassive
  \${IfThen} $PassiveMode = 1 \${|} Abort \${|}
FunctionEnd

Function Skip
  Abort
FunctionEnd

Section "Install"
  CreateDirectory "$INSTDIR"
  !insertmacro AgentBoard_DefaultAutostartSelection
  !insertmacro AgentBoard_WriteAutostart
  WriteUninstaller "$INSTDIR\\uninstall.exe"
SectionEnd

Section Uninstall
  !insertmacro AgentBoard_RemoveAutostart
SectionEnd
`;

  writeFileSync(scriptPath, script, 'utf8');
  command(MAKENSIS, ['/V2', `/DNSIS_AUTOSTART_TEST_WORKSPACE_ROOT=${ROOT}`, scriptPath]);
  return {
    registryRoot,
    runKey,
    installDir,
    installer,
    uninstallExe,
    desktopCommand: `"${join(installDir, 'agentboard-desktop.exe')}" --autostart`,
  };
}

test('NSIS autostart page writes and removes only its own Run value', { skip: process.platform !== 'win32' }, () => {
  assert.ok(existsSync(MAKENSIS), `makensis not found: ${MAKENSIS}`);
  const hookText = readFileSync(HOOK, 'utf8');
  assert.match(hookText, /!macro \/redef MUI_PAGE_DIRECTORY[\s\S]*PageCallbacks AgentBoard_AutostartPage AgentBoard_AutostartPageLeave/);
  assert.match(hookText, /\$\{NSD_CreateCheckbox\}[\s\S]*\$\{NSD_SetState\} \$AgentBoardAutostartCheckbox \$AgentBoardAutostartSelected/);
  assert.match(hookText, /\$\{NSD_GetState\} \$AgentBoardAutostartCheckbox \$AgentBoardAutostartSelected/);
  assert.match(hookText, /Function AgentBoard_AutostartPage[\s\S]*\$UpdateMode == 1\s+Abort[\s\S]*nsDialogs::Create/);
  assert.match(hookText, /WriteRegStr SHCTX "\$\{AGENTBOARD_AUTOSTART_KEY\}" "AgentBoard" "\$\\"\$INSTDIR\\agentboard-desktop\.exe\$\\" --autostart"/);
  assert.match(hookText, /!macro AgentBoard_WriteAutostart\s+\$\{If\} \$UpdateMode != 1[\s\S]*WriteRegStr SHCTX/);
  assert.match(hookText, /\$UpdateMode != 1[\s\S]*ReadRegStr \$0 SHCTX "\$\{AGENTBOARD_AUTOSTART_KEY\}" "AgentBoard"[\s\S]*DeleteRegValue SHCTX "\$\{AGENTBOARD_AUTOSTART_KEY\}" "AgentBoard"/);
  assert.match(hookText, /!macro NSIS_HOOK_POSTINSTALL[\s\S]*AgentBoard_WriteAutostart[\s\S]*AgentBoard_NotifyEnvironment/);
  assert.match(hookText, /!macro NSIS_HOOK_PREUNINSTALL[\s\S]*AgentBoard_RemoveAutostart/);

  const tempDir = mkdtempSync(join(tmpdir(), 'agentboard-nsis-autostart-'));
  const cases = [];
  const runUninstaller = (item, args = ['/S']) => runShell(item.uninstallExe, args);
  try {
    const defaults = compileHarness(tempDir, 'Default');
    cases.push(defaults);
    command(defaults.installer, ['/S']);
    assert.equal(readAutostart(defaults.runKey), defaults.desktopCommand);
    runUninstaller(defaults, ['/S', '/UPDATE']);
    assert.equal(readAutostart(defaults.runKey), defaults.desktopCommand);

    const cliCommand = 'wscript.exe "C:\\AgentBoard\\scripts\\agentboard.vbs" autostart';
    const updateCli = compileHarness(tempDir, 'UpdateCli');
    cases.push(updateCli);
    writeRegistryString(updateCli.runKey, 'AgentBoard', cliCommand);
    command(updateCli.installer, ['/S', '/UPDATE']);
    assert.equal(readAutostart(updateCli.runKey), cliCommand);
    runUninstaller(updateCli);
    assert.equal(readAutostart(updateCli.runKey), cliCommand);

    const otherDesktopCommand = `"${join(tempDir, 'Other Install', 'agentboard-desktop.exe')}" --autostart`;
    const updateOther = compileHarness(tempDir, 'UpdateOther');
    cases.push(updateOther);
    writeRegistryString(updateOther.runKey, 'AgentBoard', otherDesktopCommand);
    command(updateOther.installer, ['/S', '/UPDATE']);
    assert.equal(readAutostart(updateOther.runKey), otherDesktopCommand);
    runUninstaller(updateOther);
    assert.equal(readAutostart(updateOther.runKey), otherDesktopCommand);

    const updateEmpty = compileHarness(tempDir, 'UpdateEmpty');
    cases.push(updateEmpty);
    command(updateEmpty.installer, ['/S', '/UPDATE']);
    assertNoAutostart(updateEmpty.runKey);

    const unchecked = compileHarness(tempDir, 'Unchecked');
    cases.push(unchecked);
    command(unchecked.installer, ['/S', '/UNCHECKED']);
    assertNoAutostart(unchecked.runKey);

    const uninstall = compileHarness(tempDir, 'Uninstall');
    cases.push(uninstall);
    command(uninstall.installer, ['/S']);
    assert.equal(readAutostart(uninstall.runKey), uninstall.desktopCommand);
    runUninstaller(uninstall);
    assertNoAutostart(uninstall.runKey);
  } finally {
    for (const item of cases) deleteRegistryKey(item.registryRoot);
    rmSync(tempDir, { recursive: true, force: true });
  }
});
