#!/usr/bin/env node
/**
 * Shared helpers for staging the skills shipped with the Windows desktop build.
 *
 * Keep this module side-effect free so packaging-layout tests can exercise the
 * exact copy and resource-mapping logic without starting a Tauri build.
 */
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, cpSync } from 'node:fs';
import { join, relative } from 'node:path';

export const REQUIRED_SKILLS = [
  'using-agentboard',
  'writing-task',
  'executing-task',
  'handoff',
  'swing-dev',
  'ask-user',
  'brainstorming',
  'kb-curator',
  'grill',
];

export const WINDOWS_EXTRA_RESOURCES = {
  'bundle-stage/apps/mcp': 'apps/mcp',
  'bundle-stage/rules': 'rules',
};

function walkFiles(dir, base = dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walkFiles(full, base));
    else if (entry.isFile()) files.push(relative(base, full).split('\\').join('/'));
  }
  return files;
}

/**
 * Copy the complete required skill directories, including references and
 * other supporting files, to the Windows bundle's rules/skills directory.
 */
export function copyRequiredSkills(sourceRoot, rulesRoot) {
  rmSync(rulesRoot, { recursive: true, force: true });
  mkdirSync(rulesRoot, { recursive: true });
  const skillsRoot = join(rulesRoot, 'skills');

  const records = [];
  for (const skill of REQUIRED_SKILLS) {
    const source = join(sourceRoot, skill);
    const marker = join(source, 'SKILL.md');
    if (!existsSync(marker)) {
      throw new Error(`技能缺失：${skill}（来源 ${sourceRoot}）`);
    }
    const destination = join(skillsRoot, skill);
    cpSync(source, destination, { recursive: true });
    const files = walkFiles(destination);
    records.push({
      name: skill,
      files,
      bytes: files.reduce((total, file) => total + statSync(join(destination, file)).size, 0),
    });
  }
  return records;
}

/** Merge explicit Tauri resource mappings without mutating the base object. */
export function mergeBundleResources(resources, additions) {
  if (resources !== undefined && (Array.isArray(resources) || typeof resources !== 'object' || resources === null)) {
    throw new Error('tauri.conf.json 的 bundle.resources 必须是映射表');
  }
  return { ...(resources ?? {}), ...additions };
}

export function addWindowsBundleResources(resources) {
  return mergeBundleResources(resources, WINDOWS_EXTRA_RESOURCES);
}
