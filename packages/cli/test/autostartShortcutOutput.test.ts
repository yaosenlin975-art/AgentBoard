import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyVbsConstants, installAutostart, resolveAutostartPaths, statusAutostart, uninstallAutostart, type AutostartPaths } from '../src/commands/autostart.js';
import { createShortcut, DESKTOP_PS, removeShortcut, SHORTCUT_NAME } from '../src/commands/shortcut.js';
import type { Ctx, Io } from '../src/io.js';
import type { Runner } from '../src/winrun.js';

const VBS_TEMPLATE = [
  'Const NODE_PATH = "%NODE_PATH%"',
  'Const REPO_ROOT = "%REPO_ROOT%"',
  'Const LOG_DIR = "%LOG_DIR%"',
  'Const PORT = "%PORT%"',
].join('\n');

let root = '';
let previousOutput: string | undefined;

beforeEach(() => {
  previousOutput = process.env.KB_OUTPUT;
  delete process.env.KB_OUTPUT;
  root = mkdtempSync(join(tmpdir(), 'kb-local-output-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  if (previousOutput === undefined) delete process.env.KB_OUTPUT;
  else process.env.KB_OUTPUT = previousOutput;
});

function makeIo(): { io: Io; out: () => string; err: () => string } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    io: { write: text => stdout.push(text), writeErr: text => stderr.push(text), readStdin: async () => '' },
    out: () => stdout.join(''),
    err: () => stderr.join(''),
  };
}

function setupPaths(): { paths: AutostartPaths; desktop: string } {
  const repo = join(root, 'repo');
  const appData = join(root, 'appdata');
  const desktop = join(root, 'desktop');
  const paths = resolveAutostartPaths(repo, appData);
  mkdirSync(dirname(paths.serverEntry), { recursive: true });
  mkdirSync(dirname(paths.vbsPath), { recursive: true });
  mkdirSync(dirname(paths.configPath), { recursive: true });
  mkdirSync(dirname(paths.iconPath), { recursive: true });
  mkdirSync(desktop, { recursive: true });
  writeFileSync(paths.serverEntry, '// server', 'utf8');
  writeFileSync(paths.configPath, JSON.stringify({ port: 8787 }), 'utf8');
  writeFileSync(paths.vbsPath, applyVbsConstants(VBS_TEMPLATE, { nodePath: 'node.exe', repoRoot: repo, logDir: paths.logDir, port: 8787 }), 'utf8');
  writeFileSync(paths.iconPath, 'icon', 'utf8');
  return { paths, desktop };
}

function windowsRunner(desktop: string): Runner {
  let value: string | null = null;
  return async (command, args) => {
    if (command === 'reg.exe' && args[0] === 'query') {
      return value === null
        ? { code: 1, stdout: '', stderr: 'not found' }
        : { code: 0, stdout: `HKEY_CURRENT_USER\\...\\Run\r\n    AgentBoard    REG_SZ    ${value}\r\n`, stderr: '' };
    }
    if (command === 'reg.exe' && args[0] === 'add') {
      value = args[args.indexOf('/d') + 1] ?? null;
      return { code: 0, stdout: '', stderr: '' };
    }
    if (command === 'reg.exe' && args[0] === 'delete') {
      value = null;
      return { code: 0, stdout: '', stderr: '' };
    }
    if (command === 'powershell.exe' && args.at(-1) === DESKTOP_PS) return { code: 0, stdout: `${desktop}\n`, stderr: '' };
    if (command === 'powershell.exe' && args.at(-1)?.includes('WScript.Shell')) return { code: 0, stdout: join(desktop, SHORTCUT_NAME), stderr: '' };
    throw new Error(`unexpected runner call: ${command} ${args.join(' ')}`);
  };
}

function ctx(io: Io, outputMode: Ctx['outputMode'] = 'agent-v1'): Ctx {
  return { base: '', outputMode, json: outputMode === 'raw-json', agentId: 'test', allowCrossWorkspace: false, io };
}

describe('autostart and shortcut agent-v1 output', () => {
  it('install 权限失败保留原因且不伪造成功回执', async () => {
    const { paths, desktop } = setupPaths();
    const runner = windowsRunner(desktop);
    const denyWrite: Runner = async (command, args) => (
      command === 'reg.exe' && args[0] === 'add'
        ? { code: 1, stdout: '', stderr: 'Access is denied.' }
        : runner(command, args)
    );
    const result = makeIo();
    await expect(installAutostart(result.io, { runner: denyWrite, paths, nodePath: 'node.exe', platform: 'win32' }))
      .rejects.toThrow('写入注册表失败：Access is denied.');
    expect(result.out()).toBe('');
  });

  it('install defaults to one AUTOSTART receipt; KB_OUTPUT=legacy keeps the old text', async () => {
    const { paths, desktop } = setupPaths();
    const runner = windowsRunner(desktop);
    const installed = makeIo();
    await installAutostart(installed.io, { runner, paths, nodePath: 'node.exe', platform: 'win32' });
    expect(installed.out()).toMatch(/^AUTOSTART \| provider=hkcu-run \| id=AgentBoard \| path=HKCU/);
    expect(installed.out()).toContain('status=installed');
    expect(installed.out()).toContain(`log=${paths.logFile.split('\\').join('\\\\')}`);
    expect(installed.out().split('\n')).toHaveLength(2);

    const originalArgv = process.argv.slice();
    process.argv.push('--raw-json');
    const raw = makeIo();
    try {
      await installAutostart(raw.io, { runner, paths, nodePath: 'node.exe', platform: 'win32' });
    } finally {
      process.argv.splice(0, process.argv.length, ...originalArgv);
    }
    expect(raw.out()).toContain('开机自启已安装（Run 键值一致，无需变更）');
    expect(raw.out()).toContain(`日志: ${paths.logFile}`);

    process.env.KB_OUTPUT = 'legacy';
    const removed = makeIo();
    await uninstallAutostart(removed.io, { runner, paths, platform: 'win32' });
    expect(removed.out()).toBe('已移除开机自启（scripts/agentboard.vbs 文件保留）\n');
  });

  it('status and shortcut outputs use fixed records with path and provider first', async () => {
    const { paths, desktop } = setupPaths();
    const runner = windowsRunner(desktop);
    const statusIo = makeIo();
    await statusAutostart(ctx(statusIo.io), {
      runner,
      paths,
      platform: 'win32',
    });
    expect(statusIo.out()).toMatch(/^AUTOSTART \| provider=hkcu-run \| id=AgentBoard \| path=HKCU/);
    expect(statusIo.out()).toContain('service=服务: ');

    const created = makeIo();
    await createShortcut(ctx(created.io), { runner, paths });
    const shortcutPath = join(desktop, SHORTCUT_NAME);
    const encodedShortcutPath = shortcutPath.split('\\').join('\\\\');
    expect(created.out()).toBe(`SHORTCUT | path=${encodedShortcutPath} | id=${SHORTCUT_NAME} | provider=desktop | status=已创建桌面快捷方式 | replaced=false\n`);

    writeFileSync(shortcutPath, 'shortcut', 'utf8');
    const removed = makeIo();
    await removeShortcut(ctx(removed.io), { runner, paths });
    expect(removed.out()).toBe(`SHORTCUT | path=${encodedShortcutPath} | id=${SHORTCUT_NAME} | provider=desktop | status=已移除\n`);
  });
});
