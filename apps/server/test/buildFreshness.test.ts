import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertBuildFresh } from './helpers.js';

function createFixture(): { packageDir: string; cleanup(): void } {
  const packageDir = mkdtempSync(join(tmpdir(), 'agentboard-build-freshness-'));
  const sourceDir = join(packageDir, 'src');
  const distDir = join(packageDir, 'dist');
  mkdirSync(sourceDir, { recursive: true });
  mkdirSync(distDir, { recursive: true });
  writeFileSync(join(sourceDir, 'a.ts'), 'export {};\n', 'utf8');
  writeFileSync(join(distDir, 'index.js'), 'export {};\n', 'utf8');
  return {
    packageDir,
    cleanup() {
      rmSync(packageDir, { recursive: true, force: true });
    },
  };
}

describe('assertBuildFresh', () => {
  it('入口缺失时报构建命令', () => {
    const fixture = createFixture();
    try {
      rmSync(join(fixture.packageDir, 'dist', 'index.js'));
      expect(() => assertBuildFresh(fixture.packageDir, 'build command')).toThrow('build command');
    } finally {
      fixture.cleanup();
    }
  });

  it('src 晚于入口时拒绝', () => {
    const fixture = createFixture();
    try {
      utimesSync(join(fixture.packageDir, 'src', 'a.ts'), new Date('2099-01-01T00:00:00Z'), new Date('2099-01-01T00:00:00Z'));
      expect(() => assertBuildFresh(fixture.packageDir, 'build command')).toThrow('构建产物缺失或落后于 src');
    } finally {
      fixture.cleanup();
    }
  });

  it('src 子目录内文件晚于入口时拒绝', () => {
    const fixture = createFixture();
    try {
      const nested = join(fixture.packageDir, 'src', 'commands');
      mkdirSync(nested, { recursive: true });
      writeFileSync(join(nested, 'b.ts'), 'export {};\n', 'utf8');
      utimesSync(join(nested, 'b.ts'), new Date('2099-01-01T00:00:00Z'), new Date('2099-01-01T00:00:00Z'));
      expect(() => assertBuildFresh(fixture.packageDir, 'build command')).toThrow('构建产物缺失或落后于 src');
    } finally {
      fixture.cleanup();
    }
  });

  it('产物更新后放行', () => {
    const fixture = createFixture();
    try {
      utimesSync(join(fixture.packageDir, 'dist', 'index.js'), new Date('2099-01-01T00:00:00Z'), new Date('2099-01-01T00:00:00Z'));
      expect(() => assertBuildFresh(fixture.packageDir, 'build command')).not.toThrow();
    } finally {
      fixture.cleanup();
    }
  });
});
