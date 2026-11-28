import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './helpers.js';
import { createWorkspace } from '../src/db/repos/workspace.js';
import { createIssue, getIssue } from '../src/db/repos/issue.js';
import { listCommentsByIssue } from '../src/db/repos/comment.js';
import { claimIssue } from '../src/services/claim.js';
import { addComment } from '../src/services/comments.js';
import { NotFoundError } from '../src/errors.js';

let t: TestDb;
let wsId: string;

beforeEach(() => {
  t = createTestDb();
  wsId = createWorkspace(t.db, { name: 'ws', path: 'D:\\ws' }).id;
});

afterEach(() => {
  t.cleanup();
});

function seedIssue() {
  return createIssue(t.db, { workspace_id: wsId, title: '任务' });
}

function claimWith(issueId: string) {
  claimIssue(t.db, issueId, 'agent-a', 'session-a');
}

describe('addComment 落库', () => {
  it('插入评论并触碰 issue.updated_at；返回落库的 comment（未占用不触发唤醒）', async () => {
    const issue = seedIssue();
    t.db.prepare('UPDATE issue SET updated_at = 1000').run();

    const result = await addComment(t.db, issue.id, 'user', '请补充测试范围');

    expect(result.woke).toBe(false);
    expect(result.comment).toMatchObject({
      issue_id: issue.id,
      author: 'user',
      content: '请补充测试范围',
    });
    const after = getIssue(t.db, issue.id)!;
    expect(after.updated_at).toBeGreaterThan(1000);

    const comments = listCommentsByIssue(t.db, issue.id);
    expect(comments).toHaveLength(1);
    expect(comments[0]).toMatchObject({ author: 'user', content: '请补充测试范围' });
  });

  it('issue 不存在 → NotFoundError 且不落库', async () => {
    await expect(addComment(t.db, 'nope', 'user', 'x')).rejects.toThrow(NotFoundError);
    expect(listCommentsByIssue(t.db, 'nope')).toHaveLength(0);
  });
});

// RETIRE-CHAT：唤醒 sender 相关用例（agent/system 不唤醒、sender 异常语义）随会话下线删除。
describe('评论不再唤醒（RETIRE-CHAT）', () => {
  it('占用中 user 评论：woke 恒 false、评论落库、占用保持', async () => {
    const issue = seedIssue();
    claimWith(issue.id);

    const result = await addComment(t.db, issue.id, 'user', '补充指令');

    expect(result.woke).toBe(false);
    const comments = listCommentsByIssue(t.db, issue.id);
    expect(comments).toHaveLength(1);
    expect(comments[0]).toMatchObject({ author: 'user', content: '补充指令' });
    const after = getIssue(t.db, issue.id)!;
    expect(after.claimed_by).toBe('agent-a');
  });
});
