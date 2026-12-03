/**
 * 已下沉工作区库的 schema 升级：服务端升级新增列后，老工作区库在 getDbForWorkspace 打开时
 * 自动补齐（initSchema 幂等），kb comment 写线程列不再 500。
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeWorkspaceDbs, getDbForWorkspace, resetResolverState, workspaceDbPath } from '../src/db/resolver.js';
import { createTestDb, type TestDb } from './helpers.js';
import { createWorkspace } from '../src/db/repos/workspace.js';

describe('已下沉工作区库打开时自动补齐升级新列（卡 4328e64d）', () => {
  let t: TestDb;
  let root: string;
  let wsPath: string;
  let ws: string;

  beforeEach(() => {
    t = createTestDb();
    root = mkdtempSync(join(tmpdir(), 'agentboard-wsdb-migrate-'));
    wsPath = join(root, 'ws');
    mkdirSync(join(wsPath, '.agentboard'), { recursive: true });
    ws = createWorkspace(t.db, { name: '老库区', path: wsPath }).id;
  });
  afterEach(() => {
    closeWorkspaceDbs('ws-migrate');
    resetResolverState();
    t.cleanup();
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });

  /** 手工建老结构库：只有 meta + 5 列 issue_comment（缺 parent_comment_id / thread_root_comment_id），不跑 initSchema */
  const seedOldDb = (): { commentId: string } => {
    const dbPath = workspaceDbPath(wsPath);
    const db = new Database(dbPath);
    db.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    db.prepare("INSERT INTO meta (key, value) VALUES ('workspace_id', ?), ('localized','1')").run(ws);
    db.exec(`CREATE TABLE issue_comment (
      id TEXT PRIMARY KEY, issue_id TEXT NOT NULL, author TEXT NOT NULL,
      content TEXT NOT NULL, ts INTEGER NOT NULL)`);
    const commentId = 'c-old-1';
    db.prepare('INSERT INTO issue_comment (id, issue_id, author, content, ts) VALUES (?, ?, ?, ?, ?)')
      .run(commentId, 'i-1', 'user', '老评论内容', 1000);
    db.close();
    t.db.prepare("UPDATE workspace SET db_mode='localized', path=? WHERE id=?").run(wsPath, ws);
    return { commentId };
  };

  const deps = () => ({ centerDb: t.db, instanceId: 'ws-migrate', port: 0, openWorkspaceDbs: true });
  const columns = (db: Database.Database, table: string): string[] =>
    (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(c => c.name);

  it('打开老结构库 → 线程两列自动补齐，既有行内容不变', () => {
    const { commentId } = seedOldDb();
    const { db } = getDbForWorkspace(deps(), { id: ws, path: wsPath, dbMode: 'localized' });
    const names = columns(db as unknown as Database.Database, 'issue_comment');
    expect(names).toContain('parent_comment_id');
    expect(names).toContain('thread_root_comment_id');
    const row = (db as unknown as Database.Database).prepare('SELECT id, issue_id, author, content, ts, parent_comment_id, thread_root_comment_id FROM issue_comment WHERE id=?').get(commentId) as Record<string, unknown>;
    expect(row).toMatchObject({ id: commentId, issue_id: 'i-1', author: 'user', content: '老评论内容', ts: 1000, parent_comment_id: null, thread_root_comment_id: null });
  });

  it('重复打开不报错、列不重复、数据不丢', () => {
    seedOldDb();
    const first = getDbForWorkspace(deps(), { id: ws, path: wsPath, dbMode: 'localized' });
    first.db.close();
    closeWorkspaceDbs('ws-migrate');
    resetResolverState();

    const second = getDbForWorkspace(deps(), { id: ws, path: wsPath, dbMode: 'localized' });
    const names = columns(second.db as unknown as Database.Database, 'issue_comment');
    expect(names.filter(n => n === 'parent_comment_id')).toHaveLength(1);
    expect(names.filter(n => n === 'thread_root_comment_id')).toHaveLength(1);
    const count = (second.db as unknown as Database.Database).prepare('SELECT COUNT(*) AS n FROM issue_comment').get() as { n: number };
    expect(count.n).toBe(1);
  });
});
