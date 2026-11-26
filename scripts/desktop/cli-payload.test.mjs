import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { bundleCli } from '../assemble-payload.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TEMP_DIR = mkdtempSync(join(tmpdir(), 'agentboard-cli-payload-'));
after(() => rmSync(TEMP_DIR, { recursive: true, force: true }));

test('shared CLI bundler produces a runnable kb entry', () => {
  const entry = join(TEMP_DIR, 'cli', 'index.js');
  bundleCli(entry);
  const { name, version } = JSON.parse(readFileSync(join(ROOT, 'packages', 'cli', 'package.json'), 'utf8'));
  writeFileSync(
    join(TEMP_DIR, 'package.json'),
    `${JSON.stringify({ name, version, private: true, type: 'module' }, null, 2)}\n`,
  );

  const result = spawnSync(process.execPath, [entry, '--help'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Usage: kb/);
});

test('Tauri maps the staged CLI and references the approved NSIS setup', () => {
  const config = JSON.parse(readFileSync(join(ROOT, 'desktop', 'src-tauri', 'tauri.conf.json'), 'utf8'));
  assert.equal(config.bundle.resources['bundle-stage/cli'], 'cli');
  assert.equal(config.bundle.resources['bundle-stage/package.json'], 'package.json');
  assert.equal(config.bundle.windows.nsis.installMode, 'both');
  assert.equal(config.bundle.windows.nsis.installerHooks, './windows/installer-hooks.nsh');
});

test('NSIS sibling layout runs CLI through its bundled Node and root metadata', { skip: process.platform !== 'win32' }, () => {
  const installDir = join(TEMP_DIR, 'nsis-install');
  const cliDir = join(installDir, 'cli');
  const runtimeDir = join(installDir, 'runtime');
  const entry = join(cliDir, 'index.js');
  const { name, version } = JSON.parse(readFileSync(join(ROOT, 'packages', 'cli', 'package.json'), 'utf8'));
  mkdirSync(cliDir, { recursive: true });
  mkdirSync(runtimeDir, { recursive: true });
  bundleCli(entry);
  copyFileSync(process.execPath, join(runtimeDir, 'node.exe'));
  writeFileSync(
    join(installDir, 'package.json'),
    `${JSON.stringify({ name, version, private: true, type: 'module' }, null, 2)}\n`,
  );
  writeFileSync(join(cliDir, 'kb.cmd'), '@echo off\r\n"%~dp0..\\runtime\\node.exe" "%~dp0index.js" %*\r\n');

  const result = spawnSync('cmd.exe', ['/d', '/s', '/c', 'kb.cmd', '--version'], { cwd: cliDir, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), version);
});
