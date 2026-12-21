import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const finish = read('executing-task/references/finish-checklist.md');
const commands = read('using-agentboard/references/commands.md');
const git = read('using-agentboard/references/workspace-and-git.md');
const ask = read('ask-user/SKILL.md');
const executing = read('executing-task/SKILL.md');
const using = read('using-agentboard/SKILL.md');
const handoff = read('handoff/SKILL.md');
const brainstorming = read('brainstorming/SKILL.md');
const grill = read('grill/SKILL.md');
const readRepo = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

for (const reason of ['NO_BASELINE', 'COMMIT_FAILED', 'ZERO_HIT', 'NO_SCOPE', 'PARALLEL_UNDECLARED']) {
  test(`done commit failure ${reason}: exit 5 after state change, never retry done`, () => {
    for (const doc of [finish, commands, git]) {
      assert.ok(doc.split('\n').some((line) => line.includes(reason) && /退出(?:码)? 5|；5 /.test(line)));
    }
    assert.match(finish, /done 已生效，只做补救与复核，不重跑 done/);
    assert.doesNotMatch(finish, /退出 1 且原因属于/);
  });
}

test('checkpoint API optional does not waive the skill recovery requirement', () => {
  assert.match(ask, /API 的 checkpoint 字段可选，本技能的恢复断点必填/);
  assert.doesNotMatch(ask, /没有断点就省略/);
  const sample = JSON.parse(ask.match(/```json\s*([\s\S]*?)\s*```/)[1]);
  assert.equal(sample.stash, null);
  for (const key of ['change_summary', 'git_status', 'diff_stat', 'completed', 'pending', 'next_step', 'pids']) {
    assert.ok(Object.hasOwn(sample, key), `missing ${key}`);
  }
  assert.ok(sample.pending.length > 0 && sample.next_step.length > 0);
  assert.deepEqual(sample.pids, []);
  assert.match(ask, /已有脏改不得写成「工作树干净」/);
  assert.match(ask, /不强制造 stash 或执行 Git 写操作/);
});

test('work startup replaces duplicate requests, not ownership or safety gates', () => {
  assert.match(executing, /kb work <完整 UUID> --raw-json/);
  assert.match(executing, /他人占用不调用 work、不抢占/);
  assert.match(executing, /没有新鲜证据时先补一次 `kb show`/);
  assert.match(executing, /已由本会话占用的进行中卡用 `kb show`/);
  assert.match(executing, /续做核对本地 fence/);
  assert.match(executing, /冲突（exit 2 \/ 409）不重试/);
  assert.match(executing, /blocker 未解除/);
  assert.match(executing, /决策锁或 open decision/);
  assert.match(executing, /work 请求失败不能推定未领取/);
  assert.match(executing, /同文件单 owner/);
  assert.doesNotMatch(executing, /成功领取后重拉 `kb show`/);
});

test('ask-user is an optional channel, never the only one', () => {
  assert.match(ask, /## 提问通道（可选）/);
  assert.doesNotMatch(ask, /优先级与互斥/);
  for (const [name, doc] of [['ask-user', ask], ['using-agentboard', using], ['handoff', handoff], ['executing-task', executing], ['brainstorming', brainstorming]]) {
    for (const banned of [/唯一通道/, /唯一提问通道/, /一律让位/, /不得混用/, /不走别的提问通道/, /其它 ask 类工具/, /唯一通道硬约束/]) {
      assert.doesNotMatch(doc, banned, `${name} 残留独占措辞：${banned}`);
    }
  }
  // 流程语义仍在：宽限、断点、LOCKED、stop-check。
  assert.match(ask, /默认宽限 180 秒/);
  assert.match(ask, /先写断点/);
  assert.match(ask, /返回 `LOCKED`：\*\*立即停止\*\*/);
  assert.match(ask, /kb stop-check/);
  // handoff 的章节引用指向存在的章节名。
  assert.match(handoff, /`ask-user` 的「提问通道（可选）」/);
});

test('grill ships with its two format companions and is routed everywhere', () => {
  assert.match(grill, /^name: grill$/m);
  assert.match(grill, /\[CONTEXT-FORMAT\.md\]\(\.\/CONTEXT-FORMAT\.md\)/);
  assert.match(grill, /\[ADR-FORMAT\.md\]\(\.\/ADR-FORMAT\.md\)/);
  assert.match(using, /\| `grill` \|/);
  assert.match(using, /开工前需求访谈、理解闸门/);
  // 便携包 / 自检 / NSIS / skills-sync 四处同源清单都含 grill。
  for (const [name, path] of [
    ['package-portable', 'scripts/package-portable.mjs'],
    ['verify-rules', 'scripts/portable/verify-rules.mjs'],
    ['skills-stage', 'scripts/desktop/skills-stage.mjs'],
    ['skillsSync', 'apps/server/src/services/skillsSync.ts'],
  ]) {
    assert.match(readRepo(path), /'grill'/, `${name} 清单缺 grill`);
  }
  // grill 目录只带运行所需三个文件，不带 .bak 与 test-prompts.json。
  for (const file of ['SKILL.md', 'ADR-FORMAT.md', 'CONTEXT-FORMAT.md']) {
    assert.ok(existsSync(new URL(`../grill/${file}`, import.meta.url)), `skills/grill/${file} 缺失`);
  }
  assert.equal(existsSync(new URL('../grill/SKILL.md.bak', import.meta.url)), false);
  assert.equal(existsSync(new URL('../grill/test-prompts.json', import.meta.url)), false);
});
