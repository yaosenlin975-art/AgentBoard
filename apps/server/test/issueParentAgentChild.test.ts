import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './helpers.js';
import { createWorkspace } from '../src/db/repos/workspace.js';
import { getIssue } from '../src/db/repos/issue.js';
import { createIssueInHierarchy, updateIssueInHierarchy } from '../src/services/taskHierarchy.js';

let t: TestDb;
let ws: string;

beforeEach(() => {
  t = createTestDb();
  ws = createWorkspace(t.db, { name: '子任务父卡状态区', path: 'D:\\child-parent-status' }).id;
});

afterEach(() => {
  t.cleanup();
});

function createParent(status: string): string {
  const parent = createIssueInHierarchy(t.db, {
    workspace_id: ws,
    title: '父卡',
    description: '父卡正文',
    allow_empty: true,
  });
  if (status !== '待规划') updateIssueInHierarchy(t.db, parent.id, { status });
  return parent.id;
}

describe('agent 给终态父卡挂子任务', () => {
  it.each(['待验收', '已关闭', '已废弃'])('父卡 %s → 待规划', (status) => {
    const parentId = createParent(status);
    createIssueInHierarchy(t.db, {
      workspace_id: ws,
      title: '子卡',
      description: '子卡正文',
      allow_empty: true,
      parent_issue_id: parentId,
      agent_id: 'agent-x',
    });
    expect(getIssue(t.db, parentId)!.status).toBe('待规划');
  });

  it('无 agent_id（用户路径）不回退父卡状态', () => {
    const parentId = createParent('待验收');
    createIssueInHierarchy(t.db, {
      workspace_id: ws,
      title: '子卡',
      description: '子卡正文',
      allow_empty: true,
      parent_issue_id: parentId,
    });
    expect(getIssue(t.db, parentId)!.status).toBe('待验收');
  });
});
