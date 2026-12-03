export type IssueStatus = '待规划' | '进行中' | '待验收' | '已关闭';
export type Priority = '低' | '中' | '高';
export type CommentAuthor = string; // 'user' | 'agent:<cliId>' | 'system'
export type KnowledgeScope = { scope: 'common'; workspace_id?: null } | { scope: 'workspace'; workspace_id: string };
export interface KnowledgeSource {
  source_id: string; source_type: 'file' | 'url' | 'agent'; locator: string;
  captured_at: number; content_hash: string; snapshot?: string;
}
export interface KnowledgeEvidence { source_id: string; locator: string; snapshot?: string }
export interface KnowledgePage {
  id: string; scope: 'workspace' | 'common'; workspace_id: string | null; slug: string;
  title: string; body_md: string; status: 'active' | 'archived' | 'deleted'; revision: number;
  expires_at: number | null; created_by: string; updated_by: string; created_at: number; updated_at: number;
  sources: KnowledgeSource[]; evidence: KnowledgeEvidence[];
  /** KB-MODEL 四类内容模型；旧行/未迁移库缺省视为 legacy */
  category?: 'design' | 'solved' | 'pinned' | 'open' | 'legacy';
  /** 落地状态；与 category 独立、可任意组合（KB-LANDED）；未传时 design 记 proposed，其余为 null */
  landed?: 'landed' | 'partial' | 'proposed' | null;
  /** KB-PAGE-3：主题域（NULL=未归类）。读取路径尚未全部回填，故可选 */
  domain?: string | null;
}
export interface KnowledgeRevision {
  id: string; page_id: string; revision: number; title_snapshot: string; body_snapshot: string;
  sources: KnowledgeSource[]; evidence: KnowledgeEvidence[];
  change_kind: 'create' | 'update' | 'archive' | 'restore' | 'delete';
  status_snapshot: KnowledgePage['status']; expires_at_snapshot: number | null;
  change_note: string; actor: string; created_at: number;
}
export interface TaskKnowledge {
  enabled: boolean; query: string; warning?: 'KNOWLEDGE_UNAVAILABLE';
  items: Array<Pick<KnowledgePage, 'id' | 'scope' | 'workspace_id' | 'revision' | 'title' | 'sources' | 'evidence'> & { snippet: string }>;
}
/**
 * `kb done` / MCP `complete_task` 响应的软提醒：本任务没写过知识页时给出建议，不阻塞、不改退出码。
 * 属于 done 响应契约的一部分（CLI / MCP / 未来 web 都读），因此放在 shared，而不是各自内联。
 */
export interface KnowledgeHint {
  suggested_slug: string;
  scope: 'workspace';
  message: string;
}
export interface PageResult<T> { items: T[]; next_offset: number | null }
export interface TextWindow { content: string; truncated: boolean; next_offset_chars: number | null }
export interface TaskPreview extends Issue { description_truncated: boolean; next_description_offset_chars: number | null }
export type ManagedAppId = 'workbuddy_desktop' | 'codebuddy_desktop' | 'minimax' | 'trae' | 'qoder_cn' | 'zcode';
/** ACC-TOKEN-2：凭据状态（落库基准值；读取时按 now 与 expires_at 即时修正） */
export type CredentialStatus = 'valid' | 'expiring' | 'expired' | 'invalid' | 'unknown';
/** ACC-TOKEN-2：凭据刷新路径（平台静态表 ⊕ 载荷能力） */
export type CredentialRefreshMethod = 'refresh_token' | 'recapture' | 'relogin';
export interface ManagedAccount {
  id: string; app_id: ManagedAppId; client_instance_id: string; service_region: 'cn' | 'global' | 'unknown';
  identity_hash: string; display_name: string; identity_hint: string | null;
  client_snapshot_ref: string | null; checkin_credential_ref: string | null; client_snapshot_version: number;
  checkin_capability: 'unknown' | 'supported' | 'unsupported'; enabled: boolean;
  last_checkin_day: string | null; last_checkin_status: string | null; last_checkin_at: number | null;
  // ACC-TOKEN-2：凭据到期四列（写入点落库；老数据 NULL/unknown，读取时即时修正）。声明可选兼容既有 fixture。
  credential_expires_at?: number | null;
  credential_status?: CredentialStatus;
  credential_refresh_method?: CredentialRefreshMethod | null;
  credential_invalid_at?: number | null;
  created_at: number; updated_at: number;
}
export type PublicManagedAccount = Omit<ManagedAccount, 'identity_hash' | 'client_snapshot_ref' | 'checkin_credential_ref' | 'credential_invalid_at' | 'credential_refresh_method'> & {
  /**
   * ACC-CHECKIN：是否已有签到凭据（只暴露布尔，不返回凭据 ref/明文）。
   * 服务端恒填；声明为可选是为了让既有测试 fixture 不必逐处补齐，界面只在显式 `false` 时禁用。
   */
  has_checkin_credential?: boolean;
  /**
   * ACC-TOKEN-2：凭据状态（credential_status 列做基准 + 服务端按 now 即时修正 expired/expiring）。
   * credential_invalid_at / credential_refresh_method 两列不直接暴露：前者内部记失效时间，
   * 后者以 `refresh_method` 名义返回（字段名与设计页 §4 一致）。
   */
  credential_status?: CredentialStatus;
  credential_expires_at?: number | null;
  refresh_method?: CredentialRefreshMethod | null;
  /**
   * ACC-SW-VALID-A：逐账号真实切换能力（服务端按账号计算）。
   * 缺省（undefined）表示服务端未提供，界面回退平台级能力；显式 false 时界面不得展示可点切换。
   * 原因码：PROVIDER_UNAVAILABLE / TARGET_INSTANCE_MISMATCH / SNAPSHOT_MISSING。
   */
  switch_available?: boolean;
  switch_reason_code?: string | null;
};
// RETIRE-ACCOUNT（53f0fe3c 收尾）：CliAccountAppId / CliAppCapability / PublicCliAccount
// 随账号服务与 kb accounts 命令下线删除（cli_account 表历史行仍由 migrations 保留）。
export interface AccountOperation {
  id: string; batch_id: string | null; account_id: string | null; app_id: ManagedAppId; client_instance_id: string;
  operation: 'capture' | 'switch' | 'checkin' | 'restore';
  state: 'queued' | 'running' | 'succeeded' | 'already_done' | 'failed' | 'unknown' | 'recovery_required';
  stage: 'preflight' | 'stop' | 'snapshot' | 'validate_target' | 'write' | 'start' | 'verify' | 'rollback';
  safe_error_code: string | null; recovery_ref: string | null; created_at: number; started_at: number | null; finished_at: number | null;
  recovers_operation_id: string | null;
}
/** ACC-07：签到授权会话状态（凭据只在 vault，响应不含 ref/token） */
export type CheckinAuthorizationStatus = 'pending' | 'authorized' | 'failed' | 'expired';
export interface CheckinAuthorization {
  id: string; account_id: string; app_id: ManagedAppId; status: CheckinAuthorizationStatus;
  authorization_url: string | null; safe_error_code: string | null;
  created_at: number; updated_at: number; expires_at: number;
}
/**
 * ACC-KB-B2S：协议级「添加账号」的授权会话（不依赖客户端在跑）。
 *
 * 三段式与签到授权同构：发起 → 轮询/回调 → 落库。
 * - `authorization_url` 是要交给用户打开的授权地址；`user_code` 是需要用户手工输入的码（没有则 null）；
 * - 中间态凭据（device_code / PKCE verifier / poll token 等）只在 vault 里，**永不出现在响应与库里**；
 * - `account_id` 只有在授权成功、凭据落库并建成 managed_account 之后才有值。
 */
export type AddAccountProtocol = 'minimax_device' | 'zcode_cli' | 'qoder_device' | 'workbuddy_oneid' | 'trae_oauth';
export type AddAccountSessionStatus = 'pending' | 'authorized' | 'failed' | 'expired' | 'cancelled';
export interface AddAccountSession {
  id: string; app_id: ManagedAppId; protocol: AddAccountProtocol; status: AddAccountSessionStatus;
  service_region: 'cn' | 'global' | 'unknown';
  authorization_url: string | null; user_code: string | null;
  account_id: string | null; safe_error_code: string | null;
  created_at: number; updated_at: number; expires_at: number;
}
// RETIRE-ACCOUNT：AddAccountProtocolInfo（前端加号向导渲染用）随账号视图下线。
/** ACC-07：批次状态；profile_local_day 为本地时区日，明确不是官方服务日 */
export type CheckinBatchStatus = 'queued' | 'running' | 'succeeded' | 'partial' | 'failed' | 'cancelled';
/** ACC-07：逐账号结果；cancelled 表示未发起请求的排队项 */
export type CheckinBatchItemState = 'queued' | 'running' | 'succeeded' | 'already_done' | 'failed' | 'unknown' | 'cancelled';
export interface CheckinBatchItem {
  batch_id: string; account_id: string; seq: number; state: CheckinBatchItemState;
  operation_id: string | null; safe_error_code: string | null; updated_at: number;
}
export interface CheckinBatch {
  id: string; app_id: ManagedAppId; status: CheckinBatchStatus; total: number;
  profile_local_day: string | null; created_at: number; finished_at: number | null;
  items?: CheckinBatchItem[];
}
// RETIRE-ACCOUNT：AccountCapability 能力矩阵随账号服务下线。
/**
 * 工作空间；`sort_order` 为展示顺序（服务端恒返回）。声明为可选：既有测试夹具与旧消费者构造 `Workspace`
 * 时不带该字段仍可编译，前端按 0 兜底。
 */
export interface Workspace {
  id: string; name: string; path: string; created_at: number; sort_order?: number;
  archived_at?: number | null;
  /** HOME-SYS：当前系统 id；null = 未选。声明为可选，旧夹具不带该字段仍可编译 */
  current_system_id?: string | null;
  /** HOME-02：是否具备工作区系统管理权（owner）；仅 /api/workspaces 响应投影，缺省 false */
  can_manage?: boolean;
  /** STORE-7：服务端只读回显（客户端不能据此决定走哪个库） */
  db_mode?: 'center' | 'localizing' | 'localized' | 'failed' | string;
  /** 解析层判定后实际生效的库路径 */
  db_path?: string;
  /** 快照落后条数；null = 未导出过快照 / 快照不可读 */
  snapshot_lag?: number | null;
}
export interface Issue {
  id: string; workspace_id: string; title: string; description: string;
  priority: Priority; labels: string[]; status: IssueStatus; sort_order: number;
  parent_issue_id: string | null;
  /** HOME-SYS：任务所属系统 id；null = 未分系统（可选声明，旧夹具不带该字段仍可编译） */
  system_id?: string | null;
  claimed_by: string | null; claimed_at: number | null; session_id: string | null;
  /**
   * BORROW-0.2 租约投影（034427fa）：占用到期时刻 epoch ms；null = 无租约语义（未占用或不可抢占）。
   * 服务端恒填；声明为可选：旧消费者/夹具构造 `Issue` 不带该字段仍可编译。
   * 前端计算租约剩余用 `claim_lease_until - Date.now()` 逐渲染求差（DEC-UNDO 倒计时口径），不用共享节流时钟。
   */
  claim_lease_until?: number | null;
  /** 最近一次心跳续租时刻 epoch ms；从未心跳为 null（领取时与 claimed_at 同值起算）。服务端恒填，可选理由同上 */
  last_heartbeat_at?: number | null;
  /** 截止日期 `YYYY-MM-DD`；无截止为 null（STATUS-1 新增列，服务端恒填） */
  due_date?: string | null;
  /** 截止时间 `HH:mm`（24h）；与 due_date 独立，无时间为 null */
  due_time?: string | null;
  /** 评论总数（查询时由 issue_comment 计数，非落库列） */
  comment_count: number;
  /**
   * 依赖计数（查询期由 issue_dependency 聚合，非落库列；服务端恒填）。
   * 声明为可选：既有测试夹具与旧消费者构造 `Issue` 时不带该字段仍可编译，消费端按 0/true 兜底。
   * `resolved` = 无未解除前置（无前置时为 true），与 `apps/server/src/services/dependency.ts` 的唯一口径一致。
   */
  blocked_by_count?: number;
  blocked_by_open_count?: number;
  resolved?: boolean;
  /**
   * BORROW-2.2 依赖违规标记（查询期检测，非落库列；report-only，不改状态与依赖边）。
   * 唯一违规型：blocks 前置中有本卡的祖先卡（父卡等子卡、子卡又等祖先卡 → 流程死锁）。
   * 正常路径由 addRelation 守卫拒绝，违规只可能来自历史数据/绕过 API 的直接写库。
   */
  dependency_violation?: string | null;
  /**
   * DEC-2 只读投影（查询期由 issue_decision 派生，非落库列；字段名冻结，DEC-4/DEC-6 依赖）：
   * - `decision_locked`：是否存在 state='open' 决策（真锁）；grace 不算锁
   * - `open_decision_id`：在途决策 id（grace/open 皆有），无则 null
   * - `decision_grace_until`：宽限截止毫秒（仅 grace），其余 null
   * - `decision_waiting_seconds`：open 决策已等待秒数（取最久一条），非 open 为 null
   * 声明为可选，既有夹具不带这些字段仍可编译，消费端按 false/null 兜底。
   */
  decision_locked?: boolean;
  open_decision_id?: string | null;
  decision_grace_until?: number | null;
  decision_waiting_seconds?: number | null;
  created_at: number; updated_at: number;
}
/**
 * STATUS-2：工作区状态字典（`workspace_status`）。
 * `kind` 决定行为（关闭类 = `done` | `deprecated`），不靠名字；`is_builtin=1` 的内置状态不可删除、不可改名。
 * ARCH-02：`blocked` 只用于自定义状态，表示「阻塞」，内置五状态不变。
 */
export type WorkspaceStatusKind = 'open' | 'started' | 'review' | 'done' | 'deprecated' | 'blocked';
export interface WorkspaceStatus {
  id: string; workspace_id: string; name: string; kind: WorkspaceStatusKind;
  sort_order: number; is_builtin: number;
}
/** HOME-SYS：工作区级「系统」（任务分组；仅名称 + 排序，无描述/负责人） */
export interface WorkspaceSystem {
  id: string; workspace_id: string; name: string; sort_order: number;
  created_at: number; updated_at: number;
}
/**
 * HOME-SYS：首页系统进度（设计 §4.5 统计口径）。
 * - 计数只含叶子卡（独立任务与末级子任务各计一次，汇总父卡不计）；
 * - 已废弃（kind=deprecated）单列，排除出 `total` 与 `counts`（圆环与完成率分母）；
 * - `closed` 只计 kind=done；`counts` 按真实状态名（含自定义状态）。
 */
export interface WorkspaceSystemProgress {
  system_id: string | null; name: string; sort_order: number;
  total: number; closed: number; deprecated: number;
  counts: Record<string, number>;
}
export interface WorkspaceSystemSummary {
  workspace_id: string; current_system_id: string | null;
  total: number; closed: number; deprecated: number;
  counts: Record<string, number>;
  systems: WorkspaceSystemProgress[];
  /** 未分系统（合计进工作区总数） */
  unassigned: WorkspaceSystemProgress;
}
export interface IssueTreeItem extends Issue {
  child_count: number;
  descendant_count: number;
  descendants_closed_count: number;
}
/** HOME-FOCUS：首页跨区个人重点（服务端按调用者过滤后的投影） */
export interface HomeFocusItem {
  issue_id: string;
  workspace_id: string;
  workspace_name: string;
  title: string;
  status: string;
  system_id: string | null;
  system_name: string | null;
  priority: Priority;
  sort_order: number;
  created_at: number;
}
/** HOME-FOCUS：可加入重点的候选任务（非关闭/废弃，调用者可访问的活跃区） */
export interface HomeFocusCandidate {
  issue_id: string;
  workspace_id: string;
  workspace_name: string;
  title: string;
  status: string;
  system_id: string | null;
  system_name: string | null;
  priority: Priority;
}
export interface IssueTreePage {
  items: IssueTreeItem[];
  ancestors: Issue[];
  next_cursor: string | null;
}
export interface AttachmentMetadata { id: string; file_name: string; mime_type: 'image/png' | 'image/jpeg' | 'image/webp'; size_bytes: number; url: string; delivery_state?: 'pending' | 'sending' | 'unknown' | 'delivered' }
export interface DispatchAttachmentCandidate {
  id: string; comment_id: string; author: CommentAuthor; ts: number; snippet: string;
  file_name: string; mime_type: AttachmentMetadata['mime_type']; size_bytes: number;
  delivery_state: 'pending' | 'unknown';
}
export interface CommentAttachmentRecord { id: string; file_name: string; mime_type: AttachmentMetadata['mime_type']; size_bytes: number; delivery_state: NonNullable<AttachmentMetadata['delivery_state']> }
export interface IssueComment { id: string; issue_id: string; author: CommentAuthor; content: string; ts: number; attachments?: AttachmentMetadata[]; parent_comment_id?: string | null; thread_root_comment_id?: string | null }
/** P1-5（卡 ae77b31b）：评论触发路由结果；coalesced=true = 合并进活跃 run 而非新建 run */
export interface CommentTriggerRoute { cli: string; run_id: string; coalesced: boolean }
/** P1-6（卡 4b436266）：单收件人动作（multica core/issues/run-steering.ts:65 RecipientAction）；
 * steer 投递见 P1-7（卡 77a8bc15）run_supplement */
export type RecipientAction = 'steer' | 'after_run' | 'restart' | 'start' | 'skip';
/** trigger-preview 单收件人：action 为当前状态默认动作；blocked_reason 存在 = 本次发送该收件人不会触发 */
export interface TriggerPreviewRecipient { agent: string; action: RecipientAction; blocked_reason?: string }
/** P1-7（卡 77a8bc15）：run 补充输入回执（steer receipt）；task_id = 承接追加输入的 run id */
export interface RunSupplementReceipt {
  id: string;
  /** 回执挂靠的评论（无评论的 API 直调追加为 null，不进前端徽标） */
  comment_id: string | null;
  task_id: string;
  /** 承接 run 的 cli（徽标文案「已加入 X 的运行」用） */
  agent: string;
  status: 'pending' | 'delivering' | 'delivered' | 'failed';
  failure_reason: string | null;
  delivered_at: number | null;
}
// RETIRE-CHAT：`Session` 接口随会话 API/视图下线（session 表行仍由历史库读写，形状见 db/repos）。
/** AUDIT-SRV（F-04）：会话错误归类码（服务端按 CLI 输出/事件判定，历史 message 行仍带该列）。
 *  ITERATION_LIMIT / RESUME_OVERSIZED / RESUME_REJECTED：续接不安全或续接被拒（P0-2，见 taskQueue）。
 *  PROVIDER_NETWORK / PROCESS_CRASH：瞬态基础设施失败（P0-3 重试白名单，见 taskQueue.AUTO_RETRY_REASONS） */
export type SessionErrorCode = 'QUOTA_EXCEEDED' | 'RATE_LIMITED' | 'AUTH_FAILED' | 'CONTEXT_OVERFLOW' | 'UNKNOWN_ERROR' | 'ITERATION_LIMIT' | 'RESUME_OVERSIZED' | 'RESUME_REJECTED' | 'PROVIDER_NETWORK' | 'PROCESS_CRASH';
// RETIRE-CHAT：SessionTurnState / TurnStepState / TurnPlanStep / TurnApprovalInfo / ApprovalScope
// 随轮次运行时下线（session_turn / approval_rule 历史行形状仍由 db/repos 内部定义）。
/** CHAT-APP1（契约 #9）：`approval_rule.scope` 落库的两档；`once` 只批当前请求，不写规则 */
export type ApprovalRuleScope = 'task' | 'workspace';
/** CHAT-APP1（契约 #9）：`approval_rule` 行（`revoked_at` 非空 = 已软撤销） */
export interface ApprovalRule {
  id: string; workspace_id: string; issue_id: string | null; session_id: string | null;
  turn_id: string | null; tool_name: string; match_key: string; scope: ApprovalRuleScope;
  created_at: number; created_by: string; revoked_at: number | null;
}
// RETIRE-CHAT：TurnAwaitingInfo / TurnUsage / SessionTurn / StepLedgerStatus /
// SessionStepLedgerEntry / SessionStepRetryResult 随轮次运行时下线。
/** CHAT-TURN1（契约 #8）：meta_json.diff 的文件级条目；`patch` 已按行截断（见 `truncated`） */
export interface MessageDiffFile { path: string; add: number; del: number; patch: string | null; truncated?: boolean }
/**
 * CHAT-TURN1（契约 #8）：`message.meta_json`（工具调用观测）。
 * 口径：本卡的 `status` 表示「服务端可观测到的失败」（error 事件或非零退出落在该步期间），
 * **不是** CLI 的工具返回值；`output_summary` / `diff` 需要执行器给出工具结果后才能填真值，当前为 null。
 */
export interface MessageToolMeta {
  status: 'ok' | 'failed';
  duration_ms: number | null;
  output_summary: string | null;
  tool_call_id: string | null;
  diff?: { files: MessageDiffFile[] } | null;
}
/** CHAT-TURN1 契约 #8：`message.meta_json` 的工具调用观测 */
export type MessageMeta = MessageToolMeta;
export interface Message { id: string; session_id: string; role: 'user' | 'assistant' | 'event' | 'error'; content: string; ts: number;
  /** 服务端归类：error 消息的错误码；非 error 或未归类为 null */
  error_code?: SessionErrorCode | null;
  /** 该错误是否值得重试（额度/鉴权/上下文超限为 false，限流与未知为 true） */
  retryable?: boolean;
  /** 正文含「原始编码不可用」标记（U+FFFD 或连续 ???）：写入前已损坏，清洗不可逆 */
  encoding_lost?: boolean;
  /** 契约 #6：所属轮次（session_turn.id）；历史消息与轮次外消息为 null */
  turn_id?: string | null;
  /** 契约 #7：所属计划步骤（plan_json[].step_id）；非工具消息为 null */
  step_id?: string | null;
  /** 契约 #8：库内 meta_json 列解析后的对象；老消息 null → 前端沿用旧渲染（EventGroup） */
  meta_json?: MessageMeta | null; }
/** CHAT-STREAM-PROBE：CLI 流式输出粒度。token=逐字增量；block=按段/块输出；none=一次性输出无流式 */
export type StreamingGranularity = 'token' | 'block' | 'none';

export interface StreamingPathEvent {
  type: 'streaming';
  granularity: StreamingGranularity;
}
export interface CliInfo {
  id: string; displayName: string; installed: boolean; version: string | null;
  /** false=模型只读（由 CLI profile 配置决定，UI 禁用选择并标注，如 dsh） */
  supportsModelSelection: boolean;
  /** 流式粒度声明（适配器静态声明，codebuddy 经 --help 探测校准）；缺省=未知，UI 不提示 */
  streaming?: StreamingGranularity;
}
export interface ModelInfo { id: string; source: 'probed' | 'static' | 'manual' }

/** P0-4（卡 f905a47e）：task:message 载荷 = 适配器 UnifiedEvent 的可序列化子集（不含 ask/end/streaming） */
export interface TaskEventMessage {
  type: 'text' | 'thinking' | 'tool' | 'error';
  delta?: string;
  name?: string;
  input?: string;
  message?: string;
  /** 工具调用 ID（适配器协议 callId）：把 tool 调用与结果配对成一步 */
  call_id?: string | null;
  /** tool 事件阶段：call=发起，result=返回；缺省按 call 处理 */
  phase?: 'call' | 'result';
  /** tool 结果文本（phase='result'） */
  output?: string;
}

/**
 * P0-4：run 执行事件族。taskQueue 是唯一写入方：seq 按会话单调递增，
 * 全量落 session_event（payload=完整事件 JSON），WS 帧与 REST after_seq 回放同 payload。
 */
export interface TaskEvent {
  type: 'task:queued' | 'task:running' | 'task:message' | 'task:completed' | 'task:failed' | 'task:cancelled';
  workspace_id: string;
  issue_id: string;
  run_id: string;
  session_id: string;
  /** 会话内单调递增；落库主键 (session_id, seq) 幂等去重 */
  seq: number;
  /** 事件产生时刻（epoch 毫秒）；transcript 计算工具调用时长用 */
  created_at?: number;
  /** 仅 task:message 携带 */
  message?: TaskEventMessage;
}

export type WsEvent =
  | { type: 'issue.changed'; issue: Issue }
  | { type: 'issue.deleted'; issue_id: string; workspace_id: string }
  | { type: 'comment.added'; comment: IssueComment }
  | { type: 'comment.delivery.changed'; issue_id: string; comment_ids: string[] }
  | { type: 'supplement.changed'; issue_id: string; comment_ids: string[] }
  | { type: 'clis.changed'; clis: CliInfo[] }
  /** 知识写端点（create/revise/action/rename/import）成功后广播；前端失效知识缓存前缀族 */
  | { type: 'knowledge.changed' }
  | ChatEvent
  | TaskEvent;

/**
 * chat 私聊域（卡 3699c9e5）：流式消息与终态两事件。
 * `chat:message` 只透传适配器流式事件（不落 session_event，回放走 REST 消息列表）；
 * `chat:status` 只在终态广播，前端以它切换 live 行并失效消息缓存。
 */
export type ChatEvent =
  | {
      type: 'chat:message';
      workspace_id: string;
      chat_session_id: string;
      run_id: string;
      message: TaskEventMessage;
    }
  | {
      type: 'chat:status';
      workspace_id: string;
      chat_session_id: string;
      run_id: string;
      status: 'completed' | 'failed' | 'cancelled';
      /** 终态错误文本（failed/cancelled 时尽力携带） */
      error?: string;
    };
  // RETIRE-CHAT / 53f0fe3c：session.* / message.added / account.notice 事件随聊天与账号服务下线，
  // 已从本联合类型移除（服务端不再广播，前端不再有对应 case）。

// RETIRE-CHAT：SessionPlanEvent / SessionUsageEvent / SessionTurnEvent / SessionApprovalRequestEvent /
// SessionPauseEvent 与 TurnObservationEvent / SessionControlEvent 别名随轮次运行时下线删除。
/**
 * DEC-3 定稿的决策 WS 事件（设计 v3 §5.3，事件名不得另起）。
 *
 * 刻意**不并入 `WsEvent`**：`apps/web/src/api/ws.ts` 的 `eventToQueryKeys` 是无 default 的穷尽 switch，
 * 并入会让 `apps/web` 立刻编译失败，而 DEC-3 禁改 `apps/web/**`；前端消费（待决策视图/通知）归 DEC-6/DEC-7，
 * 届时再把事件加进 `WsEvent` 并补 case。服务端广播侧已可通过 `ServerWsEvent` 发出。
 * 卡面锁标识仍走既有 `issue.changed`（已在前端消费），不需要并入本类型。
 */
export interface DecisionEvent {
  type:
    | 'decision.grace_started'
    | 'decision.answered'
    | 'decision.expired'
    | 'decision.revised'
    | 'decision.withdrawn'
    | 'decision.extended'
    | 'decision.undone'
    | 'issue.stop_requested';
  workspace_id: string;
  issue_id: string;
  decision_id: string;
  state: 'grace' | 'open' | 'answered' | 'withdrawn';
  /** 回答/修订后的 revision；其余事件缺省 */
  revision?: number;
  /** grace 事件的宽限截止毫秒；非 grace 缺省 */
  grace_until?: number | null;
  /** issue.stop_requested 的原因（grace_zero / grace_expired） */
  reason?: string;
  /** DEC-V4-API-EXTEND：decision.extended 的累计延长秒数与次数 */
  extended_seconds?: number;
  extension_count?: number;
  /** DEC-V4-UNDO-SERVER：decision.undone 的回滚目标、墓碑版本与窗口截止 */
  reverted_to?: 'grace' | 'open';
  last_undone_revision?: number;
  undo_deadline_at?: number;
}

/**
 * DEC-V4-PERM-SERVER：决策能力投影（服务端唯一权威，前端不自行推断角色）。
 *
 * `can_undo` 只表示「有资格」，实际还受 6 秒撤销窗口与 `expected_revision` 约束。
 */
export interface DecisionCapabilities {
  can_answer: boolean;
  can_revise: boolean;
  can_undo: boolean;
  can_withdraw: boolean;
  can_extend: boolean;
}

// RETIRE-CHAT：TeamUpdateEvent / TeamMemberSnapshot / Team / TeamMemberDetail / TeamDetail
// 随专家团 REST 与编排下线；`ServerWsEvent` 收窄为 `WsEvent | DecisionEvent`。

/** 服务端实际广播的联合类型 = 前端可见的 `WsEvent` + 决策事件 */
export type ServerWsEvent = WsEvent | DecisionEvent;

/** 工作区变更日志类型；`历史` 仅由旧 CHANGELOG 导入写入，普通 UI/CLI 新增不可选 */
export type WorkspaceChangeType = '新增' | '修复' | '调整' | '历史';

/** 工作区变更日志条目；workspace 删除后 workspace_id 置空、origin 快照保留（归档） */
export interface WorkspaceChangeLog {
  id: string;
  workspace_id: string | null;
  origin_workspace_id: string;
  origin_workspace_name: string;
  origin_workspace_path: string;
  title: string;
  body_md: string;
  change_type: WorkspaceChangeType;
  occurred_at: number;
  created_by: string;
  updated_by: string;
  created_at: number;
  updated_at: number;
  revision: number;
  legacy_source_key: string | null;
  /** SK-05：可选归属卡；done 门禁据此识别「本卡已有 changelog」 */
  issue_id: string | null;
}

/** 归档工作区摘要：仍有日志的已移除工作区快照与条数 */
export interface ArchivedWorkspaceChangeLogSummary {
  origin_workspace_id: string;
  origin_workspace_name: string;
  origin_workspace_path: string;
  entry_count: number;
  last_occurred_at: number;
}

// RETIRE-ACCOUNT（53f0fe3c 收尾）：额度/余额类型（QuotaSourceId / QuotaStatus / QuotaWindow /
// QuotaResult / QuotaSnapshot）随 quotaService 与 QuotaCards 下线删除。
