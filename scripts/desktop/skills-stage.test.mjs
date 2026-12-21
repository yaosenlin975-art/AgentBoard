import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { addWindowsBundleResources, copyRequiredSkills, REQUIRED_SKILLS } from './skills-stage.mjs';

const root = mkdtempSync(join(tmpdir(), 'agentboard-skills-stage-'));
after(() => rmSync(root, { recursive: true, force: true }));

test('copies every required skill directory, including supporting files', () => {
  const source = join(root, 'source');
  const rules = join(root, 'rules');
  mkdirSync(join(rules, 'stale'), { recursive: true });
  writeFileSync(join(rules, 'stale', 'old.txt'), 'old build residue');
  for (const skill of REQUIRED_SKILLS) {
    mkdirSync(join(source, skill, 'references'), { recursive: true });
    writeFileSync(join(source, skill, 'SKILL.md'), `# ${skill}\n`);
    writeFileSync(join(source, skill, 'references', 'guide.md'), `${skill} guide\n`);
  }
  const records = copyRequiredSkills(source, rules);
  assert.equal(existsSync(join(rules, 'stale')), false);
  assert.deepEqual(
    records.map(({ name }) => name),
    REQUIRED_SKILLS,
  );
  for (const skill of REQUIRED_SKILLS) {
    assert.equal(readFileSync(join(rules, 'skills', skill, 'SKILL.md'), 'utf8'), `# ${skill}\n`);
    assert.equal(readFileSync(join(rules, 'skills', skill, 'references', 'guide.md'), 'utf8'), `${skill} guide\n`);
  }
});

test('fails closed when one required skill is absent', () => {
  const source = join(root, 'incomplete');
  mkdirSync(join(source, REQUIRED_SKILLS[0]), { recursive: true });
  writeFileSync(join(source, REQUIRED_SKILLS[0], 'SKILL.md'), 'ok\n');
  assert.throws(() => copyRequiredSkills(source, join(root, 'incomplete-rules')), /技能缺失/);
});

test('adds MCP and rules mappings without dropping existing Tauri resources', () => {
  const existing = { 'bundle-stage/apps/server': 'apps/server' };
  const merged = addWindowsBundleResources(existing);
  assert.deepEqual(merged, {
    'bundle-stage/apps/server': 'apps/server',
    'bundle-stage/apps/mcp': 'apps/mcp',
    'bundle-stage/rules': 'rules',
  });
  assert.deepEqual(existing, { 'bundle-stage/apps/server': 'apps/server' });
});
