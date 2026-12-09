import { randomUUID } from 'node:crypto';
import type { Issue, Workspace } from '@agentboard/shared';
import { writeAgentRecord } from '../agentOutput.js';
import { fetchWorkspaces, requestWithMeta, verifyIssueStoredText } from '../api.js';
import { singleLine } from '../render.js';
import { normalizeTextInput, readUtf8File, type Ctx } from '../io.js';
import { normalizeIssueIdArg } from '../issueRef.js';
import { matchWorkspace, resolveWorkspaceRef } from '../workspace.js';

/**
 * 标签解析（TAG-HYGIENE）：逗号（半角/全角）与**任意空白**都当分隔符，逐段 trim、丢空、去重。
 * 约定：标签不含空格 —— 想表达「跨平台 文档」这种短语，请用两个标签 `跨平台,文档`。
 * 兼容：旧用法 `-l a,b` 行为不变；新用法 `-l "调研 跨平台 文档"` 会拆成三个标签（此前会被当成一个带空格的标签）。
 */
export function parseLabels(raw: string): string[] {
  const parts = raw
    .split(/[,，\s]+/u)
    .map((part) => part.trim())
    .filter((part) => part !== '');
  return [...new Set(parts)];
}

/** CARD-FACE：服务端同口径的空描述判定（CLI 只做提前提示，服务端仍是唯一权威）。 */
export function isBlankDescription(text: string | undefined): boolean {
  if (text === undefined) return true;
  const stripped = text
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/^\s*(目标|范围|验收|验收标准|边界)\s*[:：]?\s*$/gm, '')
    .replace(/^\s*[-*+]\s*$/gm, '')
    .trim();
  return stripped === '';
}

/** CREATE-STATUS：建卡允许的初始状态（不开放进行中 / 已关闭） */
export const CREATE_STATUSES = ['待规划', '待验收'] as const;
export type CreateStatus = (typeof CREATE_STATUSES)[number];

export interface CreateIssueArgs {
  /** 工作空间 id 或名称（先解析为 id）；缺省按 cwd 解析 */
  workspace?: string;
  /** C13：该 workspace 是否来自位置参数第 1 项（为 true 时才做歧义提示，--workspace 显式给出不提示） */
  workspaceFromPositional?: boolean;
  /** 标题（与 titleStdin 二选一；位置参数通道含引号/选项样式的标题会被本地拒绝） */
  title?: string;
  /** KB-CLI-1：标题走 stdin（PowerShell 引号吞参的绕行通道；不经分词，任意字符放行） */
  titleStdin?: boolean;
  description?: string;
  /** 描述走 stdin（多行、含引号时绕开 PowerShell 分词；与 -d 二选一） */
  descriptionStdin?: boolean;
  /** 从 UTF-8 文件读取描述（与 -d/--description-stdin 互斥） */
  descriptionFile?: string;
  /** CARD-FACE：跳过空描述校验（批量建卡 / 纯父卡），回执会提示已跳过 */
  allowEmpty?: boolean;
  /** CREATE-STATUS：初始状态，仅「待规划」「待验收」；待验收必须同时填验收标准 */
  status?: string;
  /** 低|中|高（非法值由服务端 400） */
  priority?: string;
  /** 逗号拆分 */
  labels?: string;
  parentIssueId?: string;
  /** `YYYY-MM-DD` 或 `YYYY-MM-DDTHH:mm`（DUE-DATE） */
  due?: string;
  requestId?: string;
}

interface CreateIssueBody {
  workspace_id: string;
  title: string;
  description?: string;
  priority?: string;
  labels?: string[];
  parent_issue_id?: string;
  /** agent 路径标记：服务端据此把终态父卡拉回待规划 */
  agent_id?: string;
  due_date?: string;
  due_time?: string;
  /** CARD-FACE：跳过服务端空描述校验 */
  allow_empty?: boolean;
  /** CREATE-STATUS：初始状态（待规划 / 待验收） */
  status?: string;
}

/**
 * `--due` 解析（DUE-DATE）：接受 `YYYY-MM-DD` 或 `YYYY-MM-DDTHH:mm`；其余格式直接报错，
 * 不发请求（服务端也会 400，但本地先挡能给出更直白的提示）。返回的两字段可独立为 null 的语义由调用方决定。
 */
export function parseDue(value: string): { due_date: string; due_time?: string } {
  const trimmed = value.trim();
  const withTime = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(trimmed);
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  const match = withTime ?? dateOnly;
  if (match === null) throw new Error(`--due 需为 YYYY-MM-DD 或 YYYY-MM-DDTHH:mm，收到「${value}」`);
  const [, year, month, day, hour, minute] = match;
  const stamp = new Date(Number(year), Number(month) - 1, Number(day), Number(hour ?? 0), Number(minute ?? 0));
  if (
    stamp.getFullYear() !== Number(year) ||
    stamp.getMonth() !== Number(month) - 1 ||
    stamp.getDate() !== Number(day) ||
    (hour !== undefined && (Number(hour) > 23 || Number(minute) > 59))
  ) {
    throw new Error(`--due 不是有效日期时间：「${value}」`);
  }
  return withTime === null
    ? { due_date: trimmed }
    : { due_date: `${year}-${month}-${day}`, due_time: `${hour}:${minute}` };
}

/**
 * KB-CLI-1：标题本地校验（全部不发请求）。
 * 1) 200 字上限（两通道同口径，服务端同样 200）；
 * 2) 位置参数通道（argv）额外拒绝引号与选项样式——PowerShell 引号吞参会静默写错数据（审查 01 P0）；
 * 3) stdin 通道（--title-stdin）只保留长度上限：管道进 stdin 不经 PowerShell 分词，
 *    引号与 `& | \` 原样到达，套用吞噬防护只会把报错指定的安全通道也一起拒掉（P3 bug）。
 */
export const ISSUE_TITLE_MAX = 200;
export type IssueTitleChannel = 'argv' | 'stdin';
export function assertIssueTitle(title: string, channel: IssueTitleChannel = 'argv'): void {
  if (title.length > ISSUE_TITLE_MAX) {
    throw new Error(`标题超长：${title.length} 字符，上限 ${ISSUE_TITLE_MAX}。请精简标题，长内容放描述（-d）`);
  }
  if (channel === 'stdin') return;
  // 字符类里的引号不需要转义：带 u 标志时 `\'` 是非法转义（Node 加载即抛 SyntaxError，
  // tsc 不校验正则语义，所以只能靠运行时/`node --check` 抓）。
  if (/["'“”‘’]/u.test(title)) {
    throw new Error(
      `标题含引号（" ' “ ” 等），PowerShell 会把这些字符后的参数吞进字符串并静默写错数据。改用 stdin 通道：Get-Content title.txt -Raw | kb create-issue <workspace> --title-stdin（--title-stdin 不走分词，引号原样保留）`,
    );
  }
  if (/^-{1,2}[A-Za-z]/.test(title)) {
    throw new Error(
      `标题以「-」开头疑似命令选项被吞参（收到「${title.slice(0, 20)}…」）；请用 --title-stdin 从 stdin 传入（Get-Content title.txt -Raw | kb create-issue <workspace> --title-stdin）`,
    );
  }
}

export async function createIssue(ctx: Ctx, args: CreateIssueArgs): Promise<void> {
  // KB-CLI-1：标题双通道互斥校验
  if (args.titleStdin === true && args.title !== undefined) {
    throw new Error('--title-stdin 与位置参数 <title> 互斥，请二选一');
  }
  if (args.descriptionStdin === true && args.description !== undefined) {
    throw new Error('--description-stdin 与 -d/--description 互斥，请二选一');
  }
  // STDIN-GUARD：stdin 只能被消费一次。两个 --*-stdin 同给时第二个读取者挂在已结束的流上永不
  // resolve，事件循环排空后进程静默 exit 0 且零输出（de4da0af 实测复现）。
  // 必须在任何 stdin 读取与网络调用之前拒绝，给出非 0 用法错误。
  if (args.titleStdin === true && args.descriptionStdin === true) {
    throw new Error('--title-stdin 与 --description-stdin 互斥：stdin 只能被消费一次，标题走 --title-stdin 时描述请用 -d/--file（反之亦然）');
  }
  if (args.descriptionFile !== undefined && (args.description !== undefined || args.descriptionStdin === true)) {
    throw new Error('--file 与 -d/--description、--description-stdin 互斥，请二选一');
  }
  // OPT-02：只给一个位置参数且它不匹配任何工作区时，按「当前工作区 + 该参数为标题」处理
  if (args.workspace !== undefined && args.title === undefined && args.titleStdin !== true) {
    let spaces: Workspace[] | undefined;
    try {
      spaces = await fetchWorkspaces(ctx.base, true);
    } catch {
      // 探测失败时不下「当标题」结论，保持原有缺标题报错
    }
    if (spaces !== undefined && spaces.length > 0) {
      let matchesWorkspace = true;
      try {
        matchWorkspace(spaces, args.workspace);
      } catch {
        matchesWorkspace = false;
      }
      if (!matchesWorkspace) {
        ctx.io.writeErr(
          `提示：位置参数「${args.workspace}」不匹配任何工作区，已按「当前工作区 + 该参数为标题」处理（跨区请用 --workspace <id|名>）\n`,
        );
        args = { ...args, title: args.workspace, workspace: undefined };
      }
    }
  }
  let title: string;
  if (args.titleStdin === true) {
    const raw = await ctx.io.readStdin();
    title = raw.replace(/\r?\n$/, '');
    if (title.trim() === '') {
      throw new Error(
        '--title-stdin 读到的标题为空；PowerShell：Get-Content title.txt -Raw | kb create-issue <workspace> --title-stdin',
      );
    }
  } else {
    if (args.title === undefined || args.title.trim() === '') {
      throw new Error('缺少标题：传位置参数 <title>，或改用 --title-stdin（PowerShell 引号吞参时）');
    }
    title = args.title;
  }
  assertIssueTitle(title, args.titleStdin === true ? 'stdin' : 'argv');
  let description = args.description;
  if (args.descriptionStdin === true) {
    const raw = await ctx.io.readStdin();
    description = normalizeTextInput(raw).replace(/\n$/, '');
  } else if (args.descriptionFile !== undefined) {
    description = readUtf8File(args.descriptionFile, '--file').replace(/\n$/, '');
  }
  // CREATE-STATUS：只放「待规划」「待验收」
  if (args.status !== undefined && !CREATE_STATUSES.includes(args.status as CreateStatus)) {
    throw new Error(`--status 仅支持「待规划」和「待验收」，收到: ${args.status}`);
  }
  /**
   * C12：`--status 待验收` 的判定收敛成**一条**可预测规则：
   * 「必须有 -d 且描述含实质内容」——不查关键词、不要求写「验收」二字，`--allow-empty` 也不豁免。
   *
   * 改前两条规则看起来在打架：`:165` 只判描述非空，`--allow-empty` 却只写在 `:170` 的空面校验里，
   * 文案又说「必须同时填写验收标准」，让人以为在查「验收」关键词。行为本身没变，只是说得清。
   */
  if (args.status === '待验收' && isBlankDescription(description)) {
    throw new Error(
      '初始状态为「待验收」时必须同时用 -d 填写验收标准（判定只看描述是否为空，不检查是否含「验收」关键词；' +
        '--allow-empty 只跳过空面校验，不豁免这一条）。' +
        '若这张卡还没到验收阶段，请去掉 --status 待验收（默认建到「待规划」），先写实现再用 kb done 进位',
    );
  }
  // CARD-FACE：空描述默认拒绝；--allow-empty 是唯一逃生口（批量建卡 / 纯父卡）
  const skipFaceCheck = args.allowEmpty === true;
  if (!skipFaceCheck && isBlankDescription(description)) {
    throw new Error(
      '描述不能为空：请用 -d 写清正文与验收标准（最小模板：目标 / 范围 / 验收 / 边界）；批量建卡或纯父卡可加 --allow-empty 跳过空面校验',
    );
  }
  // C13：位置参数第 1 项被解析成工作区时给一行提示（此前完全静默；--workspace 显式给出不提示）。
  // 复用同一次解析结果：resolveWorkspaceRef 一次 GET 即可同时拿到 id 与命中的工作区，不额外发请求。
  const resolved = await resolveWorkspaceRef(ctx.base, args.workspace);
  if (resolved.hint !== undefined) ctx.io.writeErr(`提示：${resolved.hint}\n`);
  if (args.workspaceFromPositional === true && args.title !== undefined && resolved.matched !== undefined) {
    const matched = resolved.matched;
    ctx.io.writeErr(
      `提示：已按位置参数第 1 项解析为工作区：${matched.name}（${matched.id.slice(0, 8)}），标题取第 2 项。若要把「${matched.name}」当标题、在当前工作区建卡，请改用 --workspace <工作区名|id> 显式指定工作区\n`,
    );
  }
  const workspaceId = resolved.id;
  const body: CreateIssueBody = { workspace_id: workspaceId, title };
  if (description !== undefined) body.description = description;
  if (skipFaceCheck) body.allow_empty = true;
  if (args.status !== undefined) body.status = args.status;
  if (args.priority !== undefined) body.priority = args.priority;
  if (args.labels !== undefined) {
    body.labels = parseLabels(args.labels);
  }
  if (args.parentIssueId !== undefined) body.parent_issue_id = await normalizeIssueIdArg(ctx, args.parentIssueId);
  body.agent_id = ctx.agentId;
  if (args.due !== undefined) {
    const due = parseDue(args.due);
    body.due_date = due.due_date;
    if (due.due_time !== undefined) body.due_time = due.due_time;
  }
  // KB-CLI-1：幂等重放回显——文本标「（幂等重放）」，JSON 增 replayed 字段
  const { data: issue, replayed } = await requestWithMeta<Issue>(
    ctx.base,
    'POST',
    '/api/issues',
    body,
    args.requestId ?? randomUUID(),
  );
  // MOJI-GUARD：回读实际落库文本，中文被替换成 ? 时不再静默通过
  await verifyIssueStoredText(ctx.base, issue.id, { title, description });
  if (ctx.json) {
    ctx.io.write(`${JSON.stringify({ ...issue, replayed }, null, 2)}\n`);
    return;
  }
  if (ctx.outputMode === 'agent-v1') {
    writeAgentRecord(ctx, ['OK create', `id=${issue.id}`, `status=${issue.status}`, `replayed=${replayed}`]);
    return;
  }
  const dueLine =
    issue.due_date === null || issue.due_date === undefined
      ? '截止: （未设置）'
      : `截止: ${issue.due_date}${issue.due_time === null || issue.due_time === undefined ? '' : ` ${issue.due_time}`}`;
  const skipLine = skipFaceCheck ? '已跳过空面校验（--allow-empty）\n' : '';
  // CLI-05：回显标签/优先级/父卡——标签会被空白和逗号自动拆分，建完当场核对
  const labelLine = issue.labels.length === 0 ? '标签: （无）' : `标签: ${issue.labels.join(', ')}`;
  const parentLine =
    issue.parent_issue_id === null || issue.parent_issue_id === undefined
      ? '父卡: （根任务）'
      : `父卡: ${issue.parent_issue_id}`;
  ctx.io.write(
    `${skipLine}${replayed ? '（幂等重放）' : ''}已创建任务: ${issue.id} ${singleLine(issue.title)}\n状态: ${issue.status}\n优先级: ${issue.priority}\n${labelLine}\n${parentLine}\n${dueLine}\n`,
  );
}
