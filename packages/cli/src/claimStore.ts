/**
 * 占用代次（fence）本地持久化。
 * claim 成功 → `<工作区根>/.agentboard/claims/<issueId>.json`（落盘根取 GET /api/workspaces
 * 里 issue.workspace_id 的 path，失败回落 cwd）；done/fail 成功后自动携带并清除。
 * 读取/清除直接从 cwd 向上回溯找同一文件：读写都不依赖服务端可达，换目录仍读得到。
 * 文件缺失/损坏/身份不符按软模式处理（不带 fence），不阻塞收尾。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fetchWorkspaces } from './api.js';
import { dirname, join } from 'node:path';

export interface StoredClaim {
  issue_id: string;
  fence: number;
  agent_id: string;
  claimed_at: number | null;
  base: string;
}

/** 本地占用记录 + 落盘路径（`kb heartbeat --all` / 退出释放用） */
export interface StoredClaimRecord extends StoredClaim {
  file: string;
}

/** 工作区根解析；查询失败时由调用方决定回退方式 */
export async function workspaceRootForIssue(base: string, workspaceId: string): Promise<string | undefined> {
  try {
    const spaces = await fetchWorkspaces(base, true);
    return spaces.find((space) => space.id === workspaceId)?.path;
  } catch {
    return undefined;
  }
}

function claimFile(root: string, issueId: string): string {
  return join(root, '.agentboard', 'claims', `${issueId}.json`);
}

/** 从 cwd 逐级向上找第一个含 `.agentboard/claims` 目录的根（与 findClaimFile 同一套回溯口径） */
function findClaimsDir(): string | undefined {
  let dir = process.cwd();
  for (;;) {
    const candidate = join(dir, '.agentboard', 'claims');
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/**
 * LEASE-EXPIRY：列出本机当前身份持有的全部占用记录（心跳 `--all` 与退出释放用）。
 * 只收**结构合法**的记录（issue_id / fence / agent_id 齐全）；损坏或他人身份的文件一律跳过，
 * 绝不因为一个坏文件去释放别人的占用。`agentId` 传了就按身份过滤。
 */
export function listStoredClaims(agentId?: string): StoredClaimRecord[] {
  const dir = findClaimsDir();
  if (dir === undefined) return [];
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const records: StoredClaimRecord[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const file = join(dir, name);
    let parsed: Partial<StoredClaim>;
    try {
      parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<StoredClaim>;
    } catch {
      continue;
    }
    if (typeof parsed.issue_id !== 'string' || parsed.issue_id === '') continue;
    if (typeof parsed.agent_id !== 'string' || parsed.agent_id === '') continue;
    if (typeof parsed.fence !== 'number' || !Number.isSafeInteger(parsed.fence) || parsed.fence < 0) continue;
    if (agentId !== undefined && parsed.agent_id !== agentId) continue;
    records.push({
      issue_id: parsed.issue_id,
      fence: parsed.fence,
      agent_id: parsed.agent_id,
      claimed_at: typeof parsed.claimed_at === 'number' ? parsed.claimed_at : null,
      base: typeof parsed.base === 'string' ? parsed.base : '',
      file,
    });
  }
  return records;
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
export function saveClaimedFence(root: string, claim: StoredClaim): void {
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
