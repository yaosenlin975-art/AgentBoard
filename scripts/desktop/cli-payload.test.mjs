import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, test } from 'node:test';
import { bundleCli } from '../assemble-payload.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TEMP_DIR = mkdtempSync(join(tmpdir(), 'agentboard-cli-payload-'));
after(() => rmSync(TEMP_DIR, { recursive: true, force: true }));

test('Tauri maps the staged CLI and references the approved NSIS setup', () => {
  const config = JSON.parse(readFileSync(join(ROOT, 'desktop', 'src-tauri', 'tauri.conf.json'), 'utf8'));
  assert.equal(config.bundle.resources['bundle-stage/cli'], 'cli');
  assert.equal(config.bundle.resources['bundle-stage/package.json'], 'package.json');
  assert.equal(config.bundle.windows.nsis.installMode, 'both');
  assert.equal(config.bundle.windows.nsis.installerHooks, './windows/installer-hooks.nsh');
});

describe('bundled CLI', () => {
  const cliDir = join(TEMP_DIR, 'cli');
  const entry = join(cliDir, 'index.js');
  const { name, version } = JSON.parse(readFileSync(join(ROOT, 'packages', 'cli', 'package.json'), 'utf8'));
  before(() => {
    bundleCli(entry);
    writeFileSync(
      join(TEMP_DIR, 'package.json'),
      `${JSON.stringify({ name, version, private: true, type: 'module' }, null, 2)}\n`,
    );
    copyFileSync(join(ROOT, 'scripts', 'portable', 'kb'), join(cliDir, 'kb'));
  });

  test('shared CLI bundler produces a runnable kb entry', () => {
    const result = spawnSync(process.execPath, [entry, '--help'], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Usage: kb/);
  });

  test('NSIS sibling layout runs CLI through its bundled Node and root metadata', { skip: process.platform !== 'win32' }, () => {
    const runtimeDir = join(TEMP_DIR, 'runtime');
    mkdirSync(runtimeDir, { recursive: true });
    copyFileSync(process.execPath, join(runtimeDir, 'node.exe'));
    writeFileSync(join(cliDir, 'kb.cmd'), '@echo off\r\n"%~dp0..\\runtime\\node.exe" "%~dp0index.js" %*\r\n');

    const result = spawnSync('cmd.exe', ['/d', '/s', '/c', 'kb.cmd', '--version'], { cwd: cliDir, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), version);
  });

  test('cmd wrapper keeps the repro matrix out of cmd re-parsing', { skip: process.platform !== 'win32' }, () => {
    const runtimeDir = join(TEMP_DIR, 'runtime');
    mkdirSync(runtimeDir, { recursive: true });
    copyFileSync(process.execPath, join(runtimeDir, 'node.exe'));
    writeFileSync(join(cliDir, 'kb.cmd'), '@echo off\r\n"%~dp0..\\runtime\\node.exe" "%~dp0index.js" %*\r\n');

    const argSets = [
      ['--help'],
      ['--help', 'ascii'],
      ['--help', '中文:全角：冒号'],
      ['--help', 'D:\\Workspaces\\AgentBoard'],
      ['--help', 'a^b'],
    ];
    for (const args of argSets) {
      const result = spawnSync('cmd.exe', ['/d', '/s', '/c', 'kb.cmd', ...args], { cwd: cliDir, encoding: 'utf8' });
      assert.equal(result.status, 0, `${args.join(' ')} stderr=${result.stderr}`);
      assert.match(result.stdout, /Usage: kb/, args.join(' '));
      assert.doesNotMatch(result.stderr, /is not recognized|不是内部或外部命令/, args.join(' '));
    }
  });

  test('MSYS shim is generated and quotes its own paths', () => {
    const shim = join(cliDir, 'kb');
    const content = readFileSync(shim, 'utf8');
    assert.match(content, /^#!\/bin\/sh/);
    assert.match(content, /exec "\$node" "\$entry" "\$@"/);
    const buildSource = readFileSync(join(ROOT, 'scripts', 'desktop', 'build-windows.mjs'), 'utf8');
    assert.match(buildSource, /writeFileSync\(shim, readFileSync\(join\(ROOT, 'scripts', 'portable', 'kb'\)/);
    const portableSource = readFileSync(join(ROOT, 'scripts', 'package-portable.mjs'), 'utf8');
    assert.match(portableSource, /join\(TEMPLATES, 'kb'\), join\(appDir, 'cli', 'kb'\)/);
  });
});
