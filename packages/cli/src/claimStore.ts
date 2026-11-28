/**
 * 占用代次（fence）本地持久化。
 * claim 成功 → `<工作区根>/.agentboard/claims/<issueId>.json`（落盘根取 GET /api/workspaces
 * 里 issue.workspace_id 的 path，失败回落 cwd）；done/fail 成功后自动携带并清除。
 * 读取/清除直接从 cwd 向上回溯找同一文件：读写都不依赖服务端可达，换目录仍读得到。
 * 文件缺失/损坏/身份不符按软模式处理（不带 fence），不阻塞收尾。
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Issue, Workspace } from '@agentboard/shared';
import { request } from './api.js';
import { dirname, join } from 'node:path';

export interface StoredClaim {
  issue_id: string;
  fence: number;
  agent_id: string;
  claimed_at: number | null;
  base: string;
}

/** 工作区根解析；请求失败或找不到 workspace → process.cwd()，保持旧软模式行为 */
export async function workspaceRootForIssue(base: string, workspaceId: string): Promise<string> {
  try {
    const spaces = await request<Workspace[]>(base, 'GET', '/api/workspaces');
    const root = spaces.find((space) => space.id === workspaceId)?.path;
    return root ?? process.cwd();
  } catch {
    return process.cwd();
  }
}

export async function issueWorkspaceRoot(base: string, issueId: string): Promise<string> {
  try {
    const issue = await request<Issue>(base, 'GET', `/api/issues/${encodeURIComponent(issueId)}`);
    return await workspaceRootForIssue(base, issue.workspace_id);
  } catch {
    return process.cwd();
  }
}

function claimFile(root: string, issueId: string): string {
  return join(root, '.agentboard', 'claims', `${issueId}.json`);
}

/** 从 cwd 逐级向上找 claim 文件；命中即停，不做任何 HTTP 往返 */
function findClaimFile(issueId: string): string | undefined {
  let dir = process.cwd();
  for (;;) {
    const candidate = claimFile(dir, issueId);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** claim 成功后落盘；目录不可写等失败由调用方决定是否告警（不影响领取本身） */
export async function saveClaimedFence(base: string, claim: StoredClaim): Promise<void> {
  const root = await issueWorkspaceRoot(base, claim.issue_id);
  const file = claimFile(root, claim.issue_id);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(claim, null, 2)}\n`, 'utf8');
}

/** 读回 fence；文件缺失/损坏/字段非法/身份不符 → undefined（软模式） */
export async function loadClaimedFence(_base: string, issueId: string, agentId?: string): Promise<number | undefined> {
  const file = findClaimFile(issueId);
  if (file === undefined) return undefined;
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
  try {
    const parsed = JSON.parse(raw) as { fence?: unknown; agent_id?: unknown };
    if (agentId !== undefined && parsed.agent_id !== agentId) return undefined;
    return typeof parsed.fence === 'number' && Number.isSafeInteger(parsed.fence) && parsed.fence >= 0
      ? parsed.fence
      : undefined;
  } catch {
    return undefined;
  }
}

/** 收尾成功后清除；best-effort，失败静默（下次 done 软模式重试仍可用） */
export async function clearClaimedFence(_base: string, issueId: string): Promise<void> {
  const file = findClaimFile(issueId);
  if (file === undefined) return;
  try {
    rmSync(file, { force: true });
  } catch {
    // 忽略：清理失败不影响收尾结果
  }
}
