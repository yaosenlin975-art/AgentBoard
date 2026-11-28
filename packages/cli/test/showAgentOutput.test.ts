import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Issue, IssueComment } from '@agentboard/shared';
import type { Ctx } from '../src/io.js';
import { show } from '../src/commands/show.js';

function issue(extra: Record<string, unknown> = {}) {
  return {
    id: 'card-1', workspace_id: 'workspace-1', title: 'A|B\nC\\D', description: 'first\n文|\\', priority: '中' as const,
    labels: ['cli|one', 'docs'], status: '待规划' as const, sort_order: 4, parent_issue_id: null,
    claimed_by: 'owner|one', claimed_at: 1, session_id: null, comment_count: 2, created_at: 1, updated_at: 111,
    due_date: '2026-11-27', due_time: '10:30', open_decision_id: 'decision-1', decision_locked: true,
    decision_waiting_seconds: 12, children_total: 2, children_closed: 1, ...extra,
  };
}

function context() {
  let output = '';
  const ctx: Ctx = {
    base: 'http://agentboard.test', outputMode: 'agent-v1', json: false, agentId: 'codex', allowCrossWorkspace: false,
    io: { write: text => { output += text; }, writeErr: () => {}, readStdin: async () => '' },
  };
  return { ctx, get output() { return output; } };
}

function stubFetch(current: Issue & Record<string, unknown>, comments: IssueComment[]) {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    const headers = { 'x-agentboard-version': '0.1.0' };
    if (url.pathname === '/api/issues/card-1/comments') return Response.json(comments, { headers });
    if (url.pathname === '/api/issues') {
      return Response.json([
        { id: 'child-1', parent_issue_id: 'card-1', status: '进行中' },
        { id: 'child-2', parent_issue_id: 'card-1', status: '待验收' },
      ], { headers });
    }
    if (url.pathname === '/api/issues/card-1') return Response.json(current, { headers });
    return Response.json({ error: { code: 'NOT_FOUND', message: `mock 未匹配：${url}` } }, { status: 404, headers });
  }));
}

afterEach(() => vi.unstubAllGlobals());

describe('kb show agent-v1', () => {
  it('emits escaped metadata, raw length blocks, state, decisions, child progress, then full comments', async () => {
    const current = issue() as Issue & Record<string, unknown>;
    const comments: IssueComment[] = [
      { id: 'comment-1', issue_id: 'card-1', author: 'agent:codex', content: 'reply\n文|\\尾', ts: 100, attachments: [
        { id: 'attachment-1', file_name: 'screen.png', mime_type: 'image/png', size_bytes: 123, url: '/api/issues/card-1/attachments/attachment-1' },
      ] },
      { id: 'comment-2', issue_id: 'card-1', author: 'user', content: 'second', ts: 200 },
    ];
    stubFetch(current, comments);
    const harness = context();
    expect(await show(harness.ctx, 'card-1', { comments: 'all' })).toBe(0);

    const stableEnd = harness.output.indexOf('STATE ');
    expect(harness.output.slice(0, stableEnd)).toBe([
      'ISSUE card-1',
      String.raw`TITLE A\|B\nC\\D`,
      String.raw`META priority=中 labels=cli\|one,docs parent=- due=2026-11-27 10:30 sort=4`,
      'DESC 9',
      'first',
      '文|\\',
      '',
    ].join('\n'));
    expect(harness.output).toContain('STATE status=待规划 owner=owner\\|one comments=2 updated_at=1970-01-01 08:00 updated_ms=111\n');
    expect(harness.output).toContain('COMMENT comment-1 agent:codex 100 new=false 10\nreply\n文|\\尾\n');
    expect(harness.output).toContain('ATTACHMENT | comment=comment-1 | file=screen.png | mime=image/png | bytes=123 | url=/api/issues/card-1/attachments/attachment-1 | delivery=unverified\n');
    expect(harness.output).toContain('COMMENT comment-2 user 200 new=false 6\nsecond\n');
    expect(harness.output.indexOf('决策: LOCKED')).toBeGreaterThan(stableEnd);
    expect(harness.output.indexOf('子卡：')).toBeGreaterThan(harness.output.indexOf('决策: LOCKED'));
    expect(harness.output.indexOf('COMMENT comment-1')).toBeGreaterThan(harness.output.indexOf('子卡：'));

    const firstPrefix = harness.output.slice(0, harness.output.indexOf('STATE '));
    const changed = context();
    stubFetch(issue({ status: '进行中', claimed_by: 'new-owner', comment_count: 8, updated_at: 222 }) as Issue & Record<string, unknown>, comments);
    expect(await show(changed.ctx, 'card-1', { comments: 'all' })).toBe(0);
    expect(changed.output.slice(0, changed.output.indexOf('STATE '))).toBe(firstPrefix);
  });

  it('uses the 500 code point preview by default', async () => {
    const current = issue({ children_total: 0, comment_count: 1 }) as Issue & Record<string, unknown>;
    stubFetch(current, [{ id: 'long-comment', issue_id: 'card-1', author: 'user', content: 'x'.repeat(501), ts: 1 }]);
    const harness = context();
    expect(await show(harness.ctx, 'card-1')).toBe(0);
    expect(harness.output).toContain(`全文 501 字符`);
    expect(harness.output).toContain('x'.repeat(500));
    expect(harness.output).not.toContain('x'.repeat(501));
  });

  it('reports consumed new comments in the COMMENT header', async () => {
    stubFetch(issue({ children_total: 0, comment_count: 1 }) as Issue & Record<string, unknown>, [
      { id: 'new-comment', issue_id: 'card-1', author: 'user', content: 'new', ts: 1, is_new: true } as IssueComment & { is_new: boolean },
    ]);
    const harness = context();
    expect(await show(harness.ctx, 'card-1')).toBe(0);
    expect(harness.output).toContain('COMMENT new-comment user 1 new=true 3\nnew\n');
  });
});
