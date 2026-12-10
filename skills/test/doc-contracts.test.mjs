import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const finish = read('executing-task/references/finish-checklist.md');
const commands = read('using-agentboard/references/commands.md');
const git = read('using-agentboard/references/workspace-and-git.md');
const ask = read('ask-user/SKILL.md');
const executing = read('executing-task/SKILL.md');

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
