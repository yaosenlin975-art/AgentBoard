# AgentBoard HTTP API 参考

本文件是 REST + WebSocket 接口的完整参考，以 `apps/server/src/api/routes.ts`（及其中挂载的 `knowledgeRoutes.ts` 等）当前实现为准；表内 `routes.ts:n` / `knowledgeRoutes.ts:n` 为行号锚点。设计概要见 `Docs/设计文档.md` §6.1。

> **W2 下线说明（f339eb31 / 53f0fe3c / ee9f1bd8）**：聊天会话（`/api/sessions*`）、派发（dispatch 模板与 `POST /api/sessions` 起轮）、智能体人设（`/api/personas*`、`/api/cli-capabilities`）、专家团与专家包（`/api/teams*`、`/api/expert-packages/*`）、账号管理（`/api/managed-accounts*`、`/api/account-operations*`、`/api/cli-accounts*`、`/api/checkin*`、`/api/add-account-*`、`/api/managed-account-quotas`、`/api/cli-account-quotas`、`/api/browser/open-incognito`、`/api/travel-recoveries`、设备身份/安全快照）与 `kb accounts` 命令已全部下线：端点返回 404 `NOT_FOUND`，WS 不再广播 `session.*` / `message.added` / `team_update` / `account.notice`。历史库表与读写兼容保留（migrations 不动，`issue.session_id` 列与 session/message/teams/personas 等表仍在库中，仅作历史数据）。

## 0b. 静态资源缓存口径（CHUNK-CACHE）

- `/assets/<带 hash 的构建产物>`：`Cache-Control: public, max-age=31536000, immutable`（内容寻址，重建后文件名变）；保留 `ETag`。
- `/assets/*` 未命中：**真 404 + `Content-Type: text/plain`**，响应体 `Asset not found`，**不会被 SPA fallback 兜成 index.html**（否则浏览器把 HTML 当 JS 解析，报错形态误导）。
- `/`、`/index.html` 及其它非 hash 静态资源与 SPA 路由：`Cache-Control: no-cache`（允许 304），避免旧页面长期引用已被重建替换的旧 chunk。
## 1. 服务与配置

- 启动命令、后台常驻：见 `README.md`「启动」节。
- 监听地址：仅 `127.0.0.1:<port>`（`index.ts:122`），REST 前缀 `/api`，WebSocket 路径 `/ws`。
- 默认：端口 8787，并发上限 3，图片配额 1 GiB、暂存 TTL 24h、清理周期 1h，DB `%APPDATA%\AgentBoard\agentboard.db`（`config.ts`）。
- 端口误判：DSH 桌面端插件经 DSH web server 暴露独立数据源，对其请求返回 401 时见 `README.md`「与 DSH 任务看板插件的边界」。
- 配置文件 `%APPDATA%\AgentBoard\config.json`（非 Windows 回退 `~/.config/AgentBoard/`），字段 `port` / `dbPath` / `maxConcurrentTurns` / `attachmentQuotaBytes` / `attachmentStagedTtlMs` / `attachmentCleanupIntervalMs`；首次启动写回默认值，文件损坏按默认处理且不覆盖原文件（`config.ts`）。`dbPath` 是兼容持久化键，`loadConfig` 已忽略该字段（残留非默认值时启动打一次性 warning，数据不丢）；实际库路径恒为中心默认 `configDir()/agentboard.db`（Windows 即 `%APPDATA%\AgentBoard\agentboard.db`），仅只读环境变量 `AGENTBOARD_DB` 可覆盖。
- 环境变量 `AGENTBOARD_PORT`（正整数）、`AGENTBOARD_DB`（非空路径）：仅启动期覆盖，不写回 config.json；`GET /api/settings` 不回显 env 覆盖值（`config.ts:88-95, 98-105`）。
- ~~环境变量 `AGENTBOARD_WORKBUDDY_REGION`~~：随账号/签到服务下线（53f0fe3c），不再读取。
- `PATCH /api/settings` 写回 config.json：附件设置即时生效，`port` 重启生效（`routes.ts`）；`maxConcurrentTurns` 仍持久化但无运行时消费方（会话并发随 f339eb31 下线）。

### 派发 prompt 模板（ARCH-05）——已下线（f339eb31）

`services/dispatchTemplate.ts` / `services/dispatch.ts` 与 `POST /api/sessions` 派发路径已随聊天服务移除；`AGENTBOARD_DISPATCH_PROMPT` 与 `dispatch-prompt.md` 不再被读取，模板占位符与拒绝启动口径作废。

## 2. 通用约定

> CLI-UX（2026-11-03）：`400 VALIDATION_ERROR` 的 message 已中文化并附可用值（如 `priority: 取值必须是：低 / 中 / 高`）；`kb done` 支持 `--notes-stdin`，`kb list-tasks --full` 只对 `--raw-json` 生效，`kb changelog` 时间按本地时区展示。
>
> ARCH-04：`kb done` 前置检查本卡（含父链）在 `issue:<uuid>` 来源/证据里关联的 `category=design` 知识页；若仍有 `landed=proposed`（非 pending/archived），报错退出 1 并列出页 id 与两个选项：`kb knowledge revise <页 id> --landed landed|partial`，或 `kb done ... --design-not-advanced`（声明写入 notes，跳过门禁）。


- 请求/响应均为 JSON；时间戳为 Unix 毫秒整数。错误信封统一为 `{ "error": { "code", "message", "details"? } }`（`routes.ts:508`）。
- 状态码：`ValidationError`→400（code `VALIDATION_ERROR`）、`NotFoundError`→404（`NOT_FOUND`）、`ConflictError`→409（`CONFLICT`）、未处理→500（`INTERNAL`）（`errors.ts:14-30`）。端点专属 code 见各行：`TASK_NOT_FOUND` 404、`TASK_REVISION_CONFLICT` 409、`NOT_TASK_OWNER` 409、`COMMENT_NOT_FOUND` 404、`PICK_FOLDER_BUSY` 409、`PICK_FOLDER_FAILED` 500、`IDEMPOTENCY_KEY_REUSED` 409、`OPERATION_UNKNOWN` 409、`KNOWLEDGE_*` 404/409、`INVALID_FAIL_TARGET` 400、`CROSS_WORKSPACE_WRITE` 409。
- 跨工作区写闸门（KB-FIX-SRV-2 / CLI-5）：CLI 对「方法非 GET 且路径以 /api/issues 开头」的请求带请求头 `X-AgentBoard-CWD-Workspace: <cwd 所在工作区 id>`（cwd 解析失败或不属于任何工作区则不带）；`kb --allow-cross-workspace`（仅当轮授权后使用）追加 `X-AgentBoard-Allow-Cross-Workspace: 1`。服务端对 `/issues/:id` 前缀（含 /claim、/comments、/dependencies 等子路径；`POST /issues` 建卡除外）的非 GET 请求比对请求头与卡所属工作区：不一致且无放行头 → 409 `CROSS_WORKSPACE_WRITE`（文案点名两侧工作区），未带头 → 放行。
- `/api` 未匹配路由 → 404 `NOT_FOUND`（`routes.ts:522`）；请求体非法 JSON → 400 `INVALID_JSON`（`routes.ts:513`）。
- 分页：query `limit`（1..100，缺省 50）、`offset`（≥0，缺省 0）；带任一参数即启用分页，否则返回全量数组。分页响应 `PageResult<T> = { items: T[], next_offset: number|null }`（`pagination.ts:7`）。
- 正文窗口：query/body `*_offset_chars`（≥0，默认 0）、`*_max_chars`（1..40000，默认 12000），按 Unicode 字符截取；响应附 `*_truncated` 与 `next_*_offset_chars`（`pagination.ts:9`）。
- `workspace_id` 守卫（`routes.ts:189-198`）：`/api/issues/:id` 及其全部子路由，query 或 body 带 `workspace_id` 时校验任务归属，不匹配 → 404 `TASK_NOT_FOUND`；query 与 body 同时给出且不一致 → 400；省略时不做归属校验。`workspace_id` 在 query 与 body 均可提供（取值等价）。
- Idempotency-Key（`idempotency.ts:15-39`）：请求头 `Idempotency-Key`（须为 UUID）+ actor（`body.actor ?? body.agent_id ?? 'user'`，非空且 ≤100 字符）。适用于表中标注"幂等"的端点：POST /api/issues、PATCH /api/issues/:id、claim/release/done/fail、POST comments、knowledge POST/PUT/actions。非 UUID key → 400；同 key 复用于不同 payload（body+query）/actor/方法/路径 → 409 `IDEMPOTENCY_KEY_REUSED`；记录保留 24h（评论唤醒已随 f339eb31 下线，`OPERATION_UNKNOWN` 的唤醒待定语义作废）。重放返回首次结果，不重复广播 WS。幂等的 release/done/fail 必须提供 `workspace_id`（`routes.ts:384`）。
- 版本协商：所有 `/api` 响应带 `x-agentboard-version: <version>` 头（含 404/错误响应，`index.ts:101-104`），值取 `apps/server/package.json`（`version.ts`）。CLI 每次请求读该头与自身版本比对：major 不同、双方 0.x 且 minor 不同、头缺失或不可解析 → stderr 警告一次（仅警告不阻断，patch 差异不警告；`packages/cli/src/api.ts`）。

### 响应对象字段（`packages/shared/src/types.ts`）

| 对象 | 字段 |
| --- | --- |
| Workspace | `id, name, path, created_at` |
| Issue | `id, workspace_id, title, description, priority, labels: string[], status, sort_order: int, claimed_by: string\|null, claimed_at: number\|null, session_id: string\|null, comment_count: int, blocked_by_count: int, blocked_by_open_count: int, resolved: boolean, created_at, updated_at`；`comment_count` 查询时由 issue_comment 计数，`blocked_by_count`/`blocked_by_open_count` 由 issue_dependency 单次预聚合、`resolved` 由 `isBlockerResolved` 推出（无前置时 0/0/true），三者都不是落库列（`issue.ts:29-40`、`dependency.ts:86-105`） |
| IssueComment | `id, issue_id, author, content, ts, attachments?: AttachmentMetadata[]`；author 取值 `'user' \| 'agent:<id>' \| 'system'` |
| AttachmentMetadata | `id, file_name, mime_type: 'image/png'\|'image/jpeg'\|'image/webp', size_bytes, url`；不包含服务器存储路径 |
| ~~Session~~ | 已随聊天服务下线（f339eb31）：shared 类型与 `/api/sessions*` 均移除；`session` 表历史行仍由 migrations 保留 |
| Message | `id, session_id, role: 'user'\|'assistant'\|'event'\|'error', content, ts`；AUDIT-SRV 追加字段：`error_code?: 'QUOTA_EXCEEDED'\|'RATE_LIMITED'\|'AUTH_FAILED'\|'CONTEXT_OVERFLOW'\|'UNKNOWN_ERROR'\|null`（error 消息的错误归类，非 error 为 null）、`retryable?: boolean`（该错误是否值得重试：额度/鉴权/上下文超限为 false，限流与未知为 true）、`encoding_lost?: boolean`（正文含 U+FFFD 或连续 `?...` → 「原始编码不可用」，读取时派生、不落库） |
| CliInfo | `id, displayName, installed: boolean, version: string\|null, supportsModelSelection: boolean` |
| ModelInfo | `id, source: 'probed'\|'static'\|'manual'` |
| TaskKnowledge | `enabled: boolean, query: string, warning?: 'KNOWLEDGE_UNAVAILABLE', items: Array<{ id, scope, workspace_id, revision, title, sources, evidence, snippet }>`（`taskKnowledge.ts:5`） |

## 3. workspaces

| 方法 路径 | 请求 | 响应 | 错误 | 源 |
| --- | --- | --- | --- | --- |
| `GET /api/workspaces` | query：`include_archived?`（`true` 时包含归档）、`limit? offset?` | 默认只返回活跃工作区；显式 `include_archived=true` 返回活跃与归档，并以 `archived_at` 区分。`Workspace[]`（created_at,id 升序）；带分页参数时 `PageResult<Workspace>`（id 升序）。每项额外带**只读** `db_mode`（center/localizing/localized/failed）、`db_path`（实际生效库）、`snapshot_lag`（整数，快照落后条数；`null` = 未导出过快照或不可读），客户端不得据此改写走库决策 | 400 分页参数非法 | workspaceRoutes.ts |
| `POST /api/workspaces` | body：`name: string`（键必填，可空串）、`path: string`（非空，须为已存在目录） | `Workspace`；name 空串时取 path 去尾部 `/` `\` 后的最后一段 | 400 path 为空 / 路径不存在或不是目录；path 重复（`workspace.path` UNIQUE，`schema.ts:9`）未映射为业务错误 → 500 `INTERNAL`（以实现为准） | routes.ts:206 |
| `PATCH /api/workspaces/:id` | body 三选一：`{ name }`、`{ archived: true, reason? }`、`{ archived: false }`。`reason` 去首尾空白后限 1–500 字符 | 200 `Workspace`。确认即可归档，选填备注写入 `archived_reason`，恢复清除 `archived_at` 和 `archived_reason`。归档与恢复保留原 UUID、目录、排序和关联数据 | 400 参数非法；404 工作区不存在 | workspaceRoutes.ts |
| `DELETE /api/workspaces/:id` | — | 204。自动处理父子外键，级联删除工作区中心库数据并回收附件。旧库知识页及历史删除计数由 `X-Knowledge-Purged` 返回，目录中的 Markdown 知识页保留。已下沉库及附件移入 `<中心库目录>/archive/<id>/`，目录由 `X-Workspace-Archived` 返回（URI 编码） | 404 工作空间不存在；409 `WORKSPACE_DB_MIGRATING` 表示有数据库写入任务正在执行。CLI 使用 `kb delete-space <id\|名> --yes` | workspaceRoutes.ts |

### 评论图片附件

单图上限 10 MiB，单评论最多 5 张；允许纯图片评论。仅支持 PNG/JPEG/WebP，服务端核对 MIME 与文件签名。暂存默认 24 小时，私有存储配额默认 1 GiB。

| 方法 路径 | 请求 | 响应 | 错误 | 源 |
| --- | --- | --- | --- | --- |
| `POST /api/workspaces/:workspaceId/attachments` | raw bytes；`Content-Type: image/png\|image/jpeg\|image/webp`；可选 `X-File-Name`（仅保存清理后的文件名） | 201 `{ id, workspace_id, file_name, mime_type, size_bytes, status: 'staged', expires_at, download_url }`；响应不含存储键或路径 | 404 工作空间不存在；400 `ATTACHMENT_INVALID_IMAGE`；413 `ATTACHMENT_TOO_LARGE` / `ATTACHMENT_QUOTA_EXCEEDED` | routes.ts |
| `GET /api/workspaces/:workspaceId/attachments/:attachmentId` | — | staged / attached 附件原始字节；同 Workspace 且 staged 未过期时可读取（聊天消息 markdown URL 绑定会话后仍可显示，78654cab） | 404 图片/工作空间不存在；410 `ATTACHMENT_EXPIRED` | routes.ts |
| `GET /api/issues/:id/attachments/:attachmentId` | — | attached 图片原始字节；附件必须关联此 Issue 的评论 | 404 任务或图片不存在 | routes.ts |

### 工作区库下沉（STORE-2a/3a，`/api/workspaces/:id/db*`，类型 `packages/shared/src/workspaceLocalize.ts`）

- jobId 模型：POST 立即 **202** 回任务创建时快照，`GET /api/workspaces/:id/db/localize/:jobId` 轮询到终态（快照 `status` 已非 `running` 时无需轮询）；localize / cleanup / revert 共用一张进程内存任务表（进程重启即失，旧 jobId → 404），每工作区同一时间只允许一个 running 任务（不分 kind）。
- 跨进程事实源：`<ws>/.agentboard/localize.json`（中间态，resume 落点）与工作区库 `<ws>/.agentboard/agentboard.db` 的 meta。
- POST 同步只返回 404（工作空间不存在）、400（body 非法，strict）、409 `MIGRATION_BUSY`（任务互斥）；预检拒绝与执行失败一律落在 job 终态 `status:'failed'` + `lastError`（标准文案，不带 code）。
- 紧急开关 `AGENTBOARD_WORKSPACE_DB=disabled`：已下沉工作区的请求回中心库（不打开工作区库、不自动搬回）；`GET .../db` 以 `disabled` + `needsRevert` + `reason` 暴露，需 revert 收口。

| 方法 路径 | 请求 | 响应 | 错误 | 源 |
| --- | --- | --- | --- | --- |
| `POST /api/workspaces/:id/db/localize` | body：`dryRun?: boolean`、`overwrite?: boolean`、`resume?: boolean`（strict）；`dryRun=true` 时忽略 `resume`，`resume=true` 时忽略 `overwrite` | 202 `WorkspaceLocalizeJobView`（`kind:'localize'`、`status:'running'`、`stage:'preflight'`；resume 的续跑落点以 `GET .../db` 的 `localizeState.stage` 为准）；真实迁移开跑即置中心 `db_mode=localizing`，该区写请求 409 `WORKSPACE_DB_MIGRATING` | 404；400；409 `MIGRATION_BUSY`；job failed 见下方错误码表 | routes.ts:648 |
| `GET /api/workspaces/:id/db/localize/:jobId` | — | 三类任务共用：`WorkspaceLocalizeJobView`（`kind` 缺省 = localize）或 `WorkspaceDbOpJobView`（`kind:'cleanup'\|'revert'`） | 404 `NOT_FOUND`（`迁移任务不存在`：jobId 不存在 / 不属于该区 / 进程已重启） | routes.ts:663 |
| `POST /api/workspaces/:id/db/localize/cleanup` | body 严格 `{}` | 202 `WorkspaceDbOpJobView`（`kind:'cleanup'`，同步执行，快照通常已是终态）；成功 `result:'cleaned'`、`stage:null`、`counts:{ center_rows_before, removed }`；只删工作区侧半成品（目标库及 `-wal`/`-shm`、附件目录、残留 `*.center-backup-*` 快照、localize.json），中心库数据不动；db_mode failed / localizing → center（写闸门释放） | 404；400；409 `MIGRATION_BUSY`；job failed：`WORKSPACE_DB_NOTHING_TO_CLEAN` / `WORKSPACE_DB_CLEANUP_NOT_ALLOWED` / `WORKSPACE_DB_CLEANUP_UNSAFE` | routes.ts:675 |
| `POST /api/workspaces/:id/db/localize/revert` | body 严格 `{}` | 202 `WorkspaceDbOpJobView`（`kind:'revert'`，`stage` 为当前阶段）；成功 `result:'reverted'`、`stage:'finalize'`、`counts` = 回迁到中心库的逐表行数（无 `rows_total`）、`backupPath` = `<ws>/.agentboard/backup/agentboard.db-reverted-<ts>`（工作区库移入处）；db_mode → center | 404；400；409 `MIGRATION_BUSY`；job failed（`stage` 置 null，中心库数据不变）：`WORKSPACE_DB_REVERT_NOT_LOCALIZED` / `WORKSPACE_DB_REVERT_CENTER_ROWS` / `WORKSPACE_DB_ID_MISMATCH` / `WORKSPACE_DB_UNREADABLE` / `CENTER_DB_UNHEALTHY` / `REVERT_ATTACHMENT_MISMATCH` / `REVERT_VERIFY_FAILED` | routes.ts:693 |
| `GET /api/workspaces/:id/db` | — | `WorkspaceDbStatusView`（只读汇总） | 404 工作空间不存在 | routes.ts:709 |

| 对象 | 字段 |
| --- | --- |
| WorkspaceLocalizeJobView | `jobId`（`loc-<8 位>`）、`workspaceId`、`kind?: 'localize'`、`dryRun`、`status: 'running'\|'done'\|'failed'\|'already_localized'`、`stage`（running = 当前阶段；done = `finalize`；failed = 失败所在阶段；already_localized / dry-run 完成 = null）、`counts: Record<string, number>`（dry-run 含 `rows_total` / `attachment_files` / `attachment_bytes` / `estimated_bytes`；真实迁移只有逐表键，copy 起逐步填充）、`lastError`、`result: 'localized'\|'already_localized'\|'dry_run'\|null`、`targetDbPath`、`backupPath`（中心库 VACUUM INTO 快照；dry-run / already_localized = null）、`startedAt`、`finishedAt` |
| WorkspaceDbOpJobView | `jobId`（`cleanup-<8 位>` / `revert-<8 位>`）、`workspaceId`、`kind: 'cleanup'\|'revert'`、`status: 'running'\|'done'\|'failed'`、`stage: string\|null`、`counts`、`lastError`、`result: 'cleaned'\|'reverted'\|null`、`backupPath`（cleanup = null）、`startedAt`、`finishedAt` |
| WorkspaceDbStatusView | `workspaceId`、`dbMode: 'center'\|'localizing'\|'localized'\|'failed'`、`writeGate: 'open'\|'frozen'`（frozen = 该区写请求 409 `WORKSPACE_DB_MIGRATING`）、`disabled`（紧急开关生效）、`needsRevert`（disabled 且 db_mode=localized）、`centerDbPath`、`workspaceDbPath: string\|null`（工作区 path 缺失 = null）、`workspaceDbExists`、`effectiveDbPath`（解析层判定后实际落库路径，含 disabled 语义）、`counts`（数据所在库逐表行数 + `rows_total`）、`attachments: { rows, files, bytes, dir }`、`snapshotLagRows: number\|null`（localized = 中心库该区残留行数，>0 时 revert 拒绝；localizing / failed = Σ max(0, 中心 − 工作区库)；工作区库不存在或打不开 = null）、`localizeState: { migrationId, stage, lastError, backupPath, startedAt }\|null`（localize.json）、`activeJob: { jobId, kind, status, stage }\|null`（本进程该区 running 任务）、`error: string\|null`（解析层错误码）、`reason`（解析层判定依据） |

| 任务 | 阶段顺序 | 续跑 / 失败语义 |
| --- | --- | --- |
| localize | `preflight → backup → create → copy → copy_attachments → verify → switch → finalize` | `resume` 落点 = localize.json 的 `stage`：preflight / backup 整段重跑；create ~ copy_attachments 删半成品后从 create 重建；verify 重跑校验 → switch → finalize；switch 幂等重跑；已提交（db_mode=localized）→ `already_localized` |
| revert | `preflight → copy_attachments_back → copy_back → finalize` | 预检通过后置 localizing 冻结该区写；copy_back 单事务（删中心残留 + 反向插行 + 逐表守恒 + db_mode=center）；之后的失败回滚并还原 localized |
| cleanup | 无（`stage` 恒 null） | — |

错误码（`状态` 为服务端 ApiError 口径；除 POST 同步的 `MIGRATION_BUSY` 外，客户端见到的是 job failed + `lastError` 标准文案）：

| code | 状态 | 场景 |
| --- | --- | --- |
| `MIGRATION_BUSY` | 409 | POST 同步：该区已有任务在跑（`本进程已有任务 <jobId>（<kind>）在跑`）；job 内：非 resume 且已有 localize.json 中间态（上次迁移未收尾，需 `overwrite=true` 或 `resume=true`） |
| `TARGET_DB_EXISTS` | 409 | 预检：目标库已存在（需 `overwrite=true`） |
| `ALREADY_LOCALIZED` | 409 | 预检：db_mode 已是 localized（工作区库完好时真实迁移先幂等返回 `already_localized`，不到此码） |
| `WORKSPACE_PATH_NOT_LOCAL` / `INSUFFICIENT_SPACE` / `WORKSPACE_BUSY` | 409 | 预检：工作区目录不在本机磁盘 / 剩余空间 < (数据 + 附件) × 1.2 或目标目录不可写 / 有运行中会话 |
| `CENTER_DB_UNHEALTHY` | 500 | 中心库 integrity_check 未通过（localize / revert 预检） |
| `NO_LOCALIZE_STATE` / `LOCALIZE_STATE_INVALID` | 409 | resume：localize.json 不存在 / 与工作区或中心库不一致、阶段非法（先 cleanup） |
| `WORKSPACE_DB_NOTHING_TO_CLEAN` | 409 | cleanup：db_mode=center 且无半成品 |
| `WORKSPACE_DB_CLEANUP_NOT_ALLOWED` / `WORKSPACE_DB_CLEANUP_UNSAFE` | 409 | cleanup：db_mode=localized（活库）/ 中心库无该区行且工作区库是唯一数据副本（先 revert） |
| `WORKSPACE_DB_REVERT_NOT_LOCALIZED` / `WORKSPACE_DB_REVERT_CENTER_ROWS` | 409 | revert：db_mode 不在 localized / failed、工作区库缺失或未完成迁移 / 中心库已有该区数据（分叉，核对 `snapshotLagRows`） |
| `WORKSPACE_DB_ID_MISMATCH` | 409 | 工作区库 meta 的 workspace_id 与目录绑定不一致（revert 拒绝；解析层拒绝打开） |
| `WORKSPACE_DB_UNREADABLE` | 500 | 工作区库存在但打不开（revert 拒绝；解析层不回退中心库，文案附迁移前中心库快照路径） |
| `REVERT_ATTACHMENT_MISMATCH` / `REVERT_VERIFY_FAILED` | 500 | revert：附件 sha256 不一致 / 逐表行数不守恒（事务回滚） |
| `WORKSPACE_DB_MIGRATING` | 409 | 本族之外的写请求：db_mode=localizing / failed（或工作区库 meta.localized=0）期间该区写被闸门拒绝，读走中心库 |
| `WORKSPACE_DB_MISSING` | 500 | 解析层：中心 db_mode=localized 但工作区库文件缺失（不回退中心库） |

### 工作区库下沉 CLI（`kb workspace-db *`，`packages/cli/src/commands/workspaceDb.ts`）

| 端点 | CLI | 必填 | 备注 |
| --- | --- | --- | --- |
| `POST .../db/localize` + 轮询 | `kb workspace-db enable [workspace]` | `[workspace]`（id 或名称；缺省按 cwd 解析，「当前目录不在任何工作区且全库只有一个工作区」时回退到它并在 stderr 提示；也可用 `--workspace`） | `--dry-run` 只统计；`--overwrite` 清理后重来；`--resume` 透传 `resume:true`，先读 `GET .../db` 的 `localizeState.stage` 打印 `从<阶段>阶段继续`（同给 `--dry-run` 时不读不打印） |
| `GET .../db` | `kb workspace-db status` | — | `--workspace <id\|名>`（缺省按 cwd 解析）；中文渲染模式（中心库 / 迁移中 / 已下沉 / 失败）、写闸门、生效库、行数合计与附件、快照落后、中间态、活动任务、解析依据；`disabled && needsRevert` 首行 `【警告】紧急开关已启用：该工作区数据在工作区库中，需 revert 才能回中心库`（`--raw-json` 时该提示写 stderr）；failed 态末行提示 `enable --resume` / `cleanup` |
| `POST .../db/localize/cleanup` + 轮询 | `kb workspace-db cleanup` | `--workspace <id\|名>` | 终态打印删除项数与中心库该区行数；`WORKSPACE_DB_NOTHING_TO_CLEAN`（job failed 或 POST 409）→ stderr `无可清理的半成品：<服务端文案>` |
| `POST .../db/localize/revert` + 轮询 | `kb workspace-db revert` | `--workspace <id\|名>` | 进度按四阶段中文渲染（预检 / 回拷附件 / 回拷数据 / 收尾）；终态打印反向拷贝行数合计与 `工作区库已移入 .agentboard/backup/：<path>` |

- 轮询：间隔 2s、总超时 10 分钟；超时退出码 1，stderr 给 jobId 与 GET 重查路径；网络抖动连续 15 次内重试，服务端明确应答（如 404）直接失败。
- `--raw-json`：stdout 只输出终态 JobView / StatusView 原文，进度行写 stderr；POST 409 走全局错误体，退出码不变。

| 码 | 含义 |
| --- | --- |
| 0 | enable 完成 / dry-run / `already_localized` 幂等回显；status 查询成功（不论模式）；cleanup / revert 完成 |
| 1 | job failed（`lastError` 原文透出，含预检拒绝：目标库已存在、上次迁移未收尾、无中间态可恢复、清理被拒、回迁被拒）；工作区不存在；400；轮询超时；cleanup / revert 缺 `--workspace` |
| 2 | POST 409（该区已有任务在跑，服务端文案原样透出）；cleanup 无可清理的半成品 |

### 工作区文本快照（STORE-5/6，`/api/workspaces/:id/db/snapshot*`，`apps/server/src/services/workspaceSnapshot.ts`）

- `export` 对两种形态都可用：已 localized 读工作区库；未 enable 时从**中心库按 `workspace_id` 过滤**导出同一行集（STORE-6，行集与迁移/status 共用 `workspaceScopedQueries.ts`），因此「没 enable 也能把看板提交进 git」。迁移进行中（`db_mode=localizing`）回答 409 `SNAPSHOT_MIGRATING`。任务、评论、依赖与变更日志随快照进入 Git；附件本体、会话正文、SQLite 与 WAL/SHM 默认不进入 Git。
- `import` 仍只对 **localized** 工作区库生效；中心库模式回答 409 `SNAPSHOT_NOT_LOCALIZED`。`validate` 只读快照文件、不碰库。
- 格式：目录下 `manifest.json` + 每表一个 `<文件复数名>.jsonl`（`issues` / `issue_comments` / `issue_dependencies` / `issue_git_baseline` / `issue_draft_audit` / `workspace_status` / `workspace_change_log` / `sessions`，可选 `attachments` / `comment_attachments`（`--include-attachments`）与 `messages`（`--include-messages`））。一期缩表（P1-03）：知识页/revision/链接/附件四表不再进快照导出——知识表仍在库中正常读写，二期才由 `Docs/*.md` 承载。
- manifest：`format:'agentboard.workspace-snapshot/1'`、`workspace_id`、`schema_version:1`、`exported_at`（ISO）、`generator_version`、`source_db`、`included_tables`（库内单数表名）、`files:[{ file, table, rows, sha256 }]`、可选 `attachments:[{ storage_key, file, bytes, sha256 }]`；JSONL 每行一个对象，列序固定、按主键升序，保证同样数据两次导出除 `exported_at` 外逐字节一致。
- 时间列（`ts` 与 `*_at`）导出为 ISO 字符串，导入时还原为 epoch ms；列已存在则忽略导出侧多出的列，缺列 / 字段不一致 / 哈希或行数不符一律 422。
- 附件（STORE-6）：`--include-attachments` 把 `attachment` 行引用的本体复制到 `snapshot/attachments/<storage_key>` 并记 sha256；导入前逐个校验，缺文件 → 422 `SNAPSHOT_ATTACHMENT_MISSING` 并列出 storage_key；通过后落到 `<ws>/.agentboard/attachments/`，图片路由即可 200。
- 目录边界：缺省 `<ws>/.agentboard/snapshot`；`dir` 允许相对工作区根或绝对路径，但必须落在工作区内，否则 400 `SNAPSHOT_PATH_OUTSIDE_WORKSPACE`。导出替换看板 JSONL 时保留 `snapshot/knowledge/` 下的知识页快照。
- git 接线（STORE-6）：导出（含 enable 后自动导出）会同时写 `<ws>/.agentboard/.gitignore`（`*.db`、`*.db-wal`、`*.db-shm`、`localize.json`、`attachments/`）与 `<ws>/.agentboard/README.md`（事实源、恢复命令、附件开关说明）；内容不变不重写。根 `.gitignore` 不改（已有 `*.db`）。默认导出替换看板 JSONL 时保留 `snapshot/knowledge/` 下的知识页快照。
- 同步口径：任务、评论、依赖与变更日志随快照进入 Git；附件本体、会话正文、SQLite 与 WAL/SHM 默认不进入 Git。拉取或合并后本地库存在时以本地库为准，不自动用快照覆盖；只有本地库缺失时才校验并导入。

| 方法 路径 | 请求 | 响应 | 错误 | 源 |
| --- | --- | --- | --- | --- |
| `POST /api/workspaces/:id/db/snapshot/export` | body 严格 `{ includeMessages?: boolean, includeAttachments?: boolean }` | `{ dir, manifest: SnapshotManifest }`；单写事务读行 → 临时目录 → rename 覆盖，导出后回读自校验 | 404；400；409 `SNAPSHOT_MIGRATING`；500 `SNAPSHOT_SCHEMA_MISSING` / `SNAPSHOT_SELF_CHECK_FAILED` / `SNAPSHOT_ATTACHMENT_SOURCE_MISSING` | routes.ts:886 |
| `GET /api/workspaces/:id/db/snapshot/validate?dir=` | query `dir?`（缺省 `.agentboard/snapshot`） | `{ ok: true, dir, manifest, tables: [{ table, rows }] }`；只读 | 404；400 `SNAPSHOT_PATH_OUTSIDE_WORKSPACE`；422 `SNAPSHOT_INVALID` / `SNAPSHOT_ATTACHMENT_MISSING` | routes.ts:928 |
| `POST /api/workspaces/:id/db/snapshot/import` | body 严格 `{ dir?: string, replace?: boolean }` | `ImportSnapshotResult`：`{ dir, tables: [{ table, rows }], rows, backupPath }`；`replace=true` 先 `VACUUM INTO <ws>/.agentboard/backup/snapshot-import-<ts>.db` 再覆盖；单事务插入、逐表行数守恒，失败整体 ROLLBACK | 404；400；409 `SNAPSHOT_NOT_LOCALIZED` / `SNAPSHOT_TARGET_NOT_EMPTY`；422 `SNAPSHOT_INVALID` / `SNAPSHOT_WORKSPACE_MISMATCH` / `SNAPSHOT_ATTACHMENT_MISSING` | routes.ts:944 |

`SNAPSHOT_TARGET_NOT_EMPTY` 判定只看 `workspace_status` 之外的业务表（内置状态字典非空不算）；`SNAPSHOT_WORKSPACE_MISMATCH` 是快照 `workspace_id` 与目标工作区不一致（不做跨库重映射）。导入使用 `PRAGMA foreign_key_check` 兜底，库内断链可导出但不可导入。

| 端点 | CLI | 备注 |
| --- | --- | --- |
| `POST .../db/snapshot/export` | `kb workspace-db snapshot export [workspace]` | `[workspace]` 缺省按 cwd 解析（同 enable 的单工作区回退），也可用 `--workspace`；`--include-messages`、`--include-attachments`；文本输出「快照已导出 / 行数合计 / 附件 / 未包含」 |
| `GET .../db/snapshot/validate` | `kb workspace-db snapshot validate <workspace>` | `--file <dir>`；输出「快照校验通过 / 文件 N 个 / 行数合计」 |
| `POST .../db/snapshot/import` | `kb workspace-db snapshot import <workspace>` | `--file <dir>`、`--replace`；输出「快照已导入 / 导入行数 / 覆盖前备份」 |

退出码沿用本族口径：0 成功；1 校验不通过（`SNAPSHOT_INVALID` / 附件缺失）、工作区不存在、400；2 409（迁移中 / 未下沉导入 / 目标库非空）。

#### 中心库全局快照（STORE-6，`/api/system/center-snapshot/*`，`apps/server/src/services/centerSnapshot.ts`）

- 内容：`workspaces`（注册表）、`workspace_members`、`managed_accounts`（账号元数据）、`account_operations`（签到/切换等操作元数据）。一期缩表：common 知识页/revision 两表不再进中心快照（P1-03）。
- 位置：**中心库同级的 `center-snapshot/`**（不跟随单个工作区仓库）；格式 `agentboard.center-snapshot/1`，manifest 多一个 `scope:'center'`、无 `workspace_id`。
- 脱敏：`managed_account.client_snapshot_ref` / `checkin_credential_ref` 与 `account_operation.recovery_ref` 一律写 `***`；导出后自检，发现非空未脱敏值直接 500 `CENTER_SNAPSHOT_SECRET_LEAK`（防未来改列名后静默泄露）。
- 只导出 + 校验，不提供导入（中心库重建走库备份）。

| 方法 路径 | 请求 | 响应 | 错误 |
| --- | --- | --- | --- |
| `POST /api/system/center-snapshot/export` | — | `{ dir, manifest: CenterSnapshotManifest }` | 500 `SNAPSHOT_SCHEMA_MISSING` / `CENTER_SNAPSHOT_SECRET_LEAK` |
| `GET /api/system/center-snapshot/validate` | — | `{ ok: true, dir, manifest, tables: [{ table, rows }] }`（含脱敏自检） | 422 `SNAPSHOT_INVALID` |

CLI：`kb workspace-db snapshot center-export` / `center-validate`（不带 `<workspace>`，退出码 0 成功、1 校验/脱敏失败）。

## 4. system

| 方法 路径 | 请求 | 响应 | 错误 | 源 |
| --- | --- | --- | --- | --- |
| `GET /api/version` | — | `{ name: 'agentboard-server', version: string, pid: number }`；version 取 `apps/server/package.json`（`version.ts`）；`pid` 供重启后区分「新进程已接管」与「已回退旧进程」；web 顶栏与设置弹窗经 `apps/web/src/api/version.ts` 展示 | — | routes.ts:239 |
| `POST /api/system/pick-folder` | — | `{ path: string\|null }`；null=用户取消；Windows 原生 FolderBrowserDialog（powershell.exe），同一时刻仅允许一个窗口 | 409 `PICK_FOLDER_BUSY` 已有选择窗口打开；500 `PICK_FOLDER_FAILED` 打开窗口失败 | routes.ts:228 |
| `POST /api/client-diagnostics` | body（`.strict()`，未知字段 → 400）：`instance_id: string ≤200`、`kind: 'error'\|'rejection'\|'react'`、`message: string 1-2000`、`stack?: ≤20000`、`source?: ≤500`、`url?: ≤2000`、`user_agent?: ≤500`、`client_ts: int ≥0`（客户端 epoch ms）、`app_version?: ≤100`、`context?: Record<string,string ≤200>` 最多 10 键 | `{ ok: true }`；不返回敏感信息 | 400 `VALIDATION_ERROR` 字段非法/超长/未知字段（不落盘）；429 `CLIENT_DIAGNOSTICS_RATE_LIMITED` 同 instance 每分钟超 20 条 | routes/clientDiagnosticsRoutes.ts |

### G4 客户端错误取证（`POST /api/client-diagnostics`）

桌面端白屏（React 无 ErrorBoundary → 整树卸载）复发时的取证通道：release 未启 devtools、`window.onerror` 未挂，客户端错误只此一条路径可落盘。

- **`instance_id` 来源**：复用 `GET /api/version` 已返回的 `instance_id`，前端不另生成。
- **限流**：同 `instance_id` 每 60s 窗口最多 20 条。第 21 次起 `429`，且**每窗口只记一条**「限流触发」行、不记被丢弃的内容（否则限流记录自己成为刷屏源）。实现为内存 Map，进程重启清零，不持久化。
- **日志路径**：`<configDir>/logs/client-error.log`，即 `%APPDATA%\AgentBoard\logs\client-error.log`。**不写 `server.log`**（服务端视角与客户端错误混在一起会两边都不可读），**不落安装根**（D6 回归护栏）。
- **格式**：JSONL，每行一条，字段 `received_at`（服务端 ISO 时间）+ 全部请求字段（缺省为 `null`）。
- **轮转**：单文件超 5 MB → 固定名 `.1`（只保留一个，与 D14 的 `main.log → main.log.1` 同口径，不带时间戳，便于预测磁盘占用）。
- **不鉴权**：本地服务，与 `/api/version` 同级。

## 5. settings

| 方法 路径 | 请求 | 响应 | 错误 | 源 |
| --- | --- | --- | --- | --- |
| `GET /api/settings` | — | `{ port, dbPath, db_path, maxConcurrentTurns, attachmentQuotaBytes, attachmentStagedTtlMs, attachmentCleanupIntervalMs }`（仅 config.json 持久化值；`db_path` 为**只读回显**（排障用，与 `dbPath` 同值），不可经 PATCH 修改；`dbPath` 为兼容持久化键，`loadConfig` 已忽略；`db_path` 语义为**中心库路径**，不代表工作区库） | — | settingsRoutes.ts |
| `PATCH /api/settings` | body：`port?: int 1-65535`、`maxConcurrentTurns?: int ≥1`、附件数值设置均为安全正整数（至少一个字段）；`db_path` / `dbPath` 已从可写设置下线——schema 为 `.strict()`，传入这两个键或任何未知键 → 400 `VALIDATION_ERROR` | 与 `GET /api/settings` **同形**的新配置（仍带 `db_path` 只读回显，避免同一资源两种形状）；并发、附件设置即时生效（ticker 每轮实时读取）；`port` 重启生效；校验失败时整个 PATCH 拒绝 | 400 `VALIDATION_ERROR` 未提供字段 / 取值非法 / 传入已下线键 | settingsRoutes.ts |

### SKILLS-SYNC 配套技能复制到本机 agent 目录

把仓库 `skills/` 下 9 份配套技能（`using-agentboard` / `writing-task` / `executing-task` / `handoff` / `swing-dev` / `ask-user` / `brainstorming` / `kb-curator` / `grill`）复制到本机常见 agent skills 目录。**目标目录只由服务端固定枚举，接口只收 `target_id`，不接受任意路径**；写入/删除范围仅限 `<目标>/<9 个技能名>`。

| 方法 路径 | 请求 | 响应 | 错误 |
| --- | --- | --- | --- |
| `GET /api/settings/skills-sync/targets` | query：`workspace_id?`（传入时才枚举 `<工作区>/.agentboard/skills`） | `{ source: { root, skill_count, file_count, skills:[{name,files}], hash }, targets:[{ id, label, path, resolved_path, exists, creatable, shared_with:[id], is_source, status, skills_present, synced_at }] }`；`status`：`synced`（9 技能内容与源逐文件一致）｜`stale`（有同名技能但内容不同/不全）｜`never`（不存在或没有同名技能）｜`unavailable`（不存在且祖先生效目录不可用）；`resolved_path` 按 junction/软链接实体路径解析，多个目标同物理目录时互相列进 `shared_with`；`is_source=true` 表示该目标就是技能来源（禁止复制/移除）；`synced_at` 来自 `<configDir>/skills-sync.json`，无记录为 `null` | 404 工作区不存在 |
| `POST /api/settings/skills-sync` | body（strict）：`target_ids: string[]`（1–16，必须是枚举 id）、`conflict?: 'overwrite'\|'skip'\|'backup'`、`workspace_id?: string` | `{ results:[{ target_id, path, resolved_path, action: 'copied'\|'skipped'\|'nothing', backup_dir, skills:[{name,files,bytes,status: copied\|overwritten\|backup_overwritten\|unchanged\|skipped}], errors:[{skill,file,message}] }], summary:{ targets, copied, skipped, errors, total_files } }`；`backup` 把冲突技能先备份到 `<目标>/.agentboard-backup-<yyyyMMdd-HHmmss>/` 再覆盖；复制后逐文件校验数量/大小/sha256，错误精确到技能与文件；只有整目标无错误才写同步时间 | 400 `VALIDATION_ERROR`（未知 id / 空数组 / 路径穿越式 id）；409 `SKILLS_SYNC_CONFLICT`（目标已有同名技能且未传 `conflict`，details.conflicts 列 `{target_id,skill,reason}`）；409 `SKILLS_SYNC_SOURCE_INCOMPLETE`（源缺任一 `SKILL.md`） |
| `DELETE /api/settings/skills-sync/:targetId` | query：`workspace_id?` | `{ target_id, path, removed:[技能名], errors:[{skill,file,message}], also_cleared:[同物理目录的其它目标 id], state_cleared }`；只删除本工具真实写入过的技能（记录在 `<configDir>/skills-sync.json` 的 `written` 里），目标里用户原有的 junction / 手工安装不动 | 400 未知目标；409 `SKILLS_SYNC_SOURCE_TARGET` 目标是技能来源目录（拒绝删除） |

口径：

- 目标清单（实测本机）：`~/.agents/skills`、`~/.claude/skills`、`~/.cursor/skills-cursor`（本机 Cursor 实际目录，实测为 junction → `~/.agents/skills`；不是网传的 `~/.cursor/skills`）、`~/.trae-cn/skills`、`~/.trae/skills`、`~/.codex/skills`、`~/.qoder/skills`、`~/.codeium/windsurf/skills`，以及传 `workspace_id` 时的 `<工作区>/.agentboard/skills`。
- 技能来源解析顺序：`AGENTBOARD_SKILLS_SRC` → 仓库 `skills/` → 便携包 `rules/skills` → `~/.agents/skills`。
- 安全：不写工作区外未声明位置（只写枚举目标）；源/目标同一实体路径时**直接拒绝**，绝不先删后拷；复制前校验源 9 技能齐全。
- junction/软链接：本机 `~/.agents/skills` 里 7 个技能本身就是指向仓库 `skills/` 的 junction。目标技能目录是链接时，覆盖/备份只删链接本身（不跟进去删真实目录），随后落真实复制；移除只删本工具写入过的条目。

### 后端改动上线口径（源码新 ≠ 运行新）

后端改动必须 **重建 dist + 重启服务**，否则端口上跑的仍是旧代码（RESTART-PROXY 的起因就是 8787 上跑旧 dist，`/api/version` 连 `instance_id` / `proxy_env` 都没有）。

| 步骤 | 命令 |
| --- | --- |
| 构建 | `pnpm --filter @agentboard/server build`（或 `pnpm -r build`） |
| 自检 | `pnpm check:stale`：5 条 `--help` 冒烟（含 `knowledge`）+ 各包 `dist` 与 `src` 的 mtime 比对；陈旧或冒烟失败 → exit 1 并给出重建命令 |
| 重启 | `pnpm server:ensure`（未监听会拉起；已监听但 dist 早于 src、或运行进程早于 dist／未上报 `started_at` → 打印「需重启（dist 陈旧）」并 exit 4；其余情况复用，**不会**自动换代码）→ 需要换代时用 `POST /api/system/restart` |

可复核判据（三项都变才算真的换上新代码）：`GET /api/version` 的 `instance_id` 变化、`started_at` 变化、`pid` 变化；字段本身的出现/取值（如 `proxy_env.enabled`）用来确认这版行为已生效。
## 5aa. 后台服务单例（SERVER-SINGLETON）

`pnpm server:ensure` 原来是「probe → spawn」，没有锁：两个 ensure 同时跑会都 spawn，其中一个子进程 `EADDRINUSE` 崩掉，脚本只看到健康超时。

| 项 | 口径 |
| --- | --- |
| 锁文件 | `<configDir>/server.lock`，内容 `{ pid, port, dbPath, startedAt, instanceId }`；**由服务进程持有**（生命周期 = 服务生命周期），不是启动器 |
| 获取 | `open(lock, 'wx')` 原子创建；已有活持有者 → 拒绝启动并打印持有者（`pid / 端口 / 库 / 起始时间 / 实例`），**不静默双开**；持有者 pid 已死或文件损坏 → 接管并写一行日志 |
| 释放 | `process.on('exit')` 里删锁，且只有 `pid + instanceId` 都对上才删（不误删接管者的锁） |
| 启动器行为 | 端口健康 → 复用 exit 0；锁被活实例持有且端口不同 → **拒绝** exit 2；自家子进程因锁退出（code 4）→ 继续等已有实例健康，健康则 exit 0（并发 ensure 不再误报失败） |
| `GET /api/version` | 增 `instance_id` / `db_path` / `started_at`（未注入时 null） |
| 重启交棒 | `POST /api/system/restart` 的接班进程带 `AGENTBOARD_RESTART_FROM=<旧 pid>`，其 `acquireServerLock({ takeoverFrom })` 允许受让「前任还活着但正在退出」的锁；普通 `server:ensure` 不带该变量，仍拒绝双开 |
| 终止与释放 | `process.on('exit')` + `SIGINT`/`SIGTERM` 里释放（`pid + instanceId` 都对上才删）。Windows 的 `Stop-Process -Force` 走 TerminateProcess，JS 捕获不到 → 锁残留，由**下一次启动的陈旧锁接管**兜底（残留不会导致起不来） |
| 多开 | 同 DB / 同 configDir 只能一个实例；需要多开请换 `APPDATA`（configDir）**和** `AGENTBOARD_DB`，并监听不同端口 |

## 5a. 出站代理（PROXY-ENV）

Node 24 的内置 `fetch` **默认不读** `HTTPS_PROXY`：必须 `NODE_USE_ENV_PROXY=1` 才会按环境代理出站。缺这个变量时访问 HuggingFace 等外网会 10000ms 连接超时，对外只看到裸 `fetch failed`。

| 项 | 口径 |
| --- | --- |
| 谁注入 | `scripts/server-detached.mjs`（`pnpm server:ensure`）拉起子进程前：宿主有 `HTTPS_PROXY`/`HTTP_PROXY`（含小写）且 `NODE_USE_ENV_PROXY` 未显式设为 `0` → 注入 `NODE_USE_ENV_PROXY=1` |
| 关闭 | 宿主设 `NODE_USE_ENV_PROXY=0` → **不覆盖**（尊重显式关闭） |
| 日志 | `[server] proxy_env=on host=127.0.0.1:7897（源 HTTPS_PROXY，已注入 NODE_USE_ENV_PROXY=1）`；只打 host:port，**丢 userinfo、不打印凭据** |
| `GET /api/version` | 新增只读 `proxy_env: { enabled, proxy_var, proxy_host, node_env_proxy }`；`proxy_host` 已脱敏 |
| 两条拉起路径 | `pnpm server:ensure`（启动器）与 `POST /api/system/restart`（服务内 `performRestart` → `spawnDetached` → `restartChildEnv`）**共用 `@agentboard/shared` 的 `ensureProxyEnv`**：宿主有代理变量且未显式设 `NODE_USE_ENV_PROXY=0` → 子进程 env 注入 `=1`。RESTART-PROXY（`8d0bb480`）之前只有启动器注入，任何一次 restart 都会丢代理 |
| `enabled` 语义 | `proxy_env.enabled` 只有 `NODE_USE_ENV_PROXY=1` 且存在代理变量时才为 true（Node 缺省/为 0 都直连，实测三态）；每次请求实时解析，**不是启动快照** |
| 手工启动 | 直接 `node apps/server/dist/index.js` 起的实例**不会**带该变量（启动器才注入；此时 `/api/version.proxy_env.enabled=false`）；该实例**经 `POST /api/system/restart` 换代后**，新进程会被注入 `=1`（RESTART-PROXY）。其它出站请求（额度等）同样受益于这次注入 |
| 唯一实现 | `packages/shared/src/proxyEnv.ts`（`resolveProxyEnv` / `ensureProxyEnv` / `maskProxyHost`）：启动器与服务端共用，不各写一份 |

### KB-PAGE-3 `domain`（域词表）与回填状态

| 项 | 口径 |
| --- | --- |
| 列 | `knowledge_page.domain TEXT`（**幂等 ADD COLUMN**，NULL = 未归类；不加 CHECK，词表校验在服务层，便于扩展） |
| 词表 | `accounts / knowledge / board / chat / ui / infra`（`db/migrations/knowledge.ts` 的 `KNOWLEDGE_DOMAINS`，单一来源） |
| 写入 | `POST /pages`（create）与 `PUT /pages/:id`（revise）都接受 `domain`；非法值 → **400** `domain 只能是：accounts / knowledge / board / chat / ui / infra（当前：xxx）`；revise 未传则保持原值 |
| 读取 | 页面响应与列表/搜索**新增** `domain` 字段（加法，既有字段语义不变） |
| CLI | `kb knowledge create|revise --domain <域>`；`list` 输出含 domain |

### KB-PAGE-2 统一 resolve 与 link

| 端点 | 请求 | 响应 | 错误 |
| --- | --- | --- | --- |
| `GET /api/knowledge/resolve` | `ref`（**完整 id / ≥8 位 id 前缀 / slug**）、`scope?`=`workspace\|common\|both`（**缺省 both**，需 `workspace_id`） | 200 `{ state:'resolved', id, title, scope, workspace_id, status, revision, link, redirect_to:null }` | 404 `KNOWLEDGE_NOT_FOUND` / 403 `KNOWLEDGE_SCOPE_FORBIDDEN`（跨范围/跨工作区，**不回显标题**）/ 409 `KNOWLEDGE_REF_AMBIGUOUS`（附 `details.candidates`，**不猜第一条**）/ 410 `KNOWLEDGE_DELETED` |

- **稳定标识是 page.id（uuid）**；slug 是 wikilink 主键的输入别名。**新引用的输出口径是 `[[wikilink]]`（M5，`kb knowledge link` 默认）**；`knowledge:<uuid>` 保留作跨改名稳定标识与输入别名（历史正文里的 `knowledge:` 引用不批量改写，照常解析）。
- `link` 形状（show / search / resolve 三处同源产出，前端与 CLI 不再拼串）：
  ```json
  { "id": "<uuid>", "scope": "common|workspace", "workspace_id": null, "slug": "cache-policy",
    "ref": "knowledge:<uuid>", "markdown": "[知识卡：标题](knowledge:<uuid>)" }
  ```
- CLI：`kb knowledge resolve <ref>`（默认 both）/ `kb knowledge link <id|slug> --format wikilink|token|markdown|plain`（**默认 wikilink**，输出 `[[slug]]`）；退出码沿用既有约定 **404→1、409/403→2**（实现走 `CommanderError`，与 `kb dep` 同一套）。

### KB-PAGE-2b link 全覆盖 / find-source / show 省略 --scope

| 端点 | 请求 | 响应 | 说明 |
| --- | --- | --- | --- |
| `GET /api/knowledge/pages` | 同列表 | 每个列表项**新增** `link`（形状同上） | 原始响应含 `link`；CLI agent-v1 列表精简为 id/slug/title/revision/landed，需完整条目时用 `--raw-json` |
| `POST /api/knowledge/pages`、`PUT /api/knowledge/pages/:id` | 同创建/修订 | 响应新增 `link` | CLI 文本输出在标题后补一行 `link: knowledge:<uuid>` |
| `GET /api/knowledge/find-source` | `path`（必填，精确匹配 `sources[].locator` / `content_hash` / `source_id`）、`scope?`=`workspace\|common\|both`（默认 both，需 `workspace_id`） | 200 `{ path, items: [{ id, slug, title, scope, workspace_id, revision, status, link }] }` | **只读**：扫 front matter `sources[]`（文件事实源，P2-04）；归档页排除（软删即文件已撤）；不建表 |

- CLI：`kb knowledge find-source <path>`（默认 both）；`kb knowledge show <page-id>` 的 `--scope` **可省略**——省略时先调 `resolve`（both + 当前工作区）再按解析结果取页，显式给出 `--scope` 时行为与旧版逐字一致。
- `show` 省略 scope 的退出码沿用 resolve 约定：404→1、409 歧义/403 跨范围→2。

### KB-PAGE-1 知识页读语义与 slug 解析（缺陷修复）

> P2-04 文件事实源下的现状：软删即撤文件（文件不存在 → 404 `KNOWLEDGE_NOT_FOUND`，**不再是 410**；`410 KNOWLEDGE_DELETED` 仅保留给 id 前缀解析到唯一已删页的兼容路径）；归档页 200 带 `status='archived'`。下表保留历史口径供对照旧库只读层。

| 项 | 变化 |
| --- | --- |
| `GET /api/knowledge/pages/:id` | 软删页（`status='deleted'`）→ **410 `KNOWLEDGE_DELETED`**（附 `details.revision`，提示可看历史）；不存在 → 仍 404 `KNOWLEDGE_NOT_FOUND`；归档页 → 200 且响应带 `status='archived'` |
| `GET /api/knowledge/search` | 每条结果**新增** `slug` 与 `status`（只加字段，既有 `page_id/scope/revision/title/snippet/sources/evidence/score` 不变）；当前 SQL 仍只返回 `active` 页 |
| 仓储 `getKnowledgePage` | 默认**不再返回软删页**（`options.includeDeleted: true` 才返回）；`GET /pages/:id` 用它区分 404 与 410 |
| 前端 `knowledge:<slug>` 解析 | 不再用 `?? rows[0]` 兜底：只接受 **slug 完全相等且唯一**的搜索结果；无命中/歧义一律降级为灰文本（`data-link-state="denied"`），不再静默打开错页 |

### IMPORT-LIMIT-S 导入上限（单文件 10MB / 单页正文 200 万字符）

| 项 | 口径 |
| --- | --- |
| 请求体上限（导入路径） | `12 MiB`（`apps/server/src/index.ts` 的路径级 parser + `knowledgeRoutes.ts` 路由级 parser 同一值）；10MB 文件经 JSON 转义膨胀 1.1–1.4 倍留余量。其余端点仍 100kb |
| 单文件上限 | `10MB`（`services/knowledgeImport.ts` 的 `IMPORT_MAX_BYTES`）→ 超限 `413 IMPORT_TOO_LARGE`，文案写明「10MB」 |
| 单页正文上限 | `2,000,000` 字符（唯一来源 `services/knowledge.ts` 的 `KNOWLEDGE_BODY_MAX_CHARS`；`IMPORT_MAX_BODY_CHARS` 引用它，create/revise 的 zod 上限也引用它）→ 超限 `413 IMPORT_BODY_TOO_LONG`，文案给「当前 N 字符 / 上限 2,000,000 字符」 |
| 超限语义 | parser 层（请求体超 12MiB）→ `413 IMPORT_TOO_LARGE`（不落到 `ATTACHMENT_TOO_LARGE`）；业务层（文件 >10MB / 单页 >200 万字符）→ 各自的 413 |
| 大正文读回 | `GET /api/knowledge/pages/:id` 整篇返回；实测 2,000,000 字符页响应 2,000,661 字节、`body_md.length` 一致（不截断）。超大页建议前端分窗渲染 |

### KBIMP-1B2 json 数组逐条 `category` / `landed`

`format: 'json'` 的数组逐条取值，**逐条字段优先于请求顶层**：

| 情形 | 结果 |
| --- | --- |
| 本条有 `category` / `landed` | 用本条的值 |
| 本条 `category: null` / `''` | 本条未指定（不继承顶层）→ 归一为 `legacy` |
| 本条 `landed: null` / `''` | 本条「未落地」（不继承顶层）→ `design` 归一为 `proposed`，其它分类 `null` |
| 本条没有这两个键 | 继承请求顶层的 `category` / `landed` |
| 本条值非法 | **400** `VALIDATION_ERROR`，message 指明第几条与可选值（例：`第 2 条 landed 非法：done（可选 landed / partial / proposed；null 表示未落地）`） |

缺省归一规则：缺失/未知 `category` → `legacy`；`design` 缺 `landed` → `proposed`；非 `design` 类未显式传 `landed` 时为 `null`。

> KB-LANDED（卡 `e0f324d0`）：`category` 与 `landed` 相互独立、可任意组合。显式传入合法 `landed`（`landed`/`partial`/`proposed`）时，**任何分类都原样落库**（`open` / `solved` / `pinned` / `legacy` 也可以带落地进度）；不再把非 `design` 的 `landed` 强制置 `null`。上文的缺省规则只在未传 `landed` 时生效。

### VOICE-DL-FAIL 语音模型下载：代理 / 可读错误 / 断点续传

| 项 | 口径 |
| --- | --- |
| 代理 | Node 24 只在 `NODE_USE_ENV_PROXY=1` 时让内置 `fetch` 走 `HTTPS_PROXY`/`HTTP_PROXY`；直连 HuggingFace 多数网络会在 10000ms 连接超时（对外只看到裸 `fetch failed`）。服务端在**首次下载请求前**开启该支持（已显式设 `NODE_USE_ENV_PROXY=0` 时尊重用户，不改） |
| `GET /api/voice/models` / `/models/:id` | 新增只读 `download_env: { proxy_detected, proxy_var, proxy_host, node_env_proxy, no_proxy }`；`proxy_host` **只留 host:port，丢弃 userinfo**（不打印凭据） |
| 错误文案 | `cause.code` 映射成中文（`ECONNRESET`→连接被重置、`ENOTFOUND`→域名解析失败、`UND_ERR_CONNECT_TIMEOUT`→连接超时（多为没走代理）等），并附「已下载 X/Y」与代理提示；不再是裸 `fetch failed` |
| 断点续传 | 失败**保留** `.part`；下次带 `Range: bytes=<size>-`，响应 206 追加写、200 表示服务端不支持则从头写；完成后再验 sha256（校验的是整份文件） |
| 空闲超时 / 重试 | 单文件 `VOICE_DOWNLOAD_IDLE_MS = 60000` 内无数据即中断（`VOICE_DOWNLOAD_IDLE_TIMEOUT`）；单文件最多 `VOICE_DOWNLOAD_RETRIES = 2` 次退避重试，每次从 `.part` 续传；sha256 不符与主动中断不重试 |
| 失败态 | 只重下未就绪的文件（`fileReady` 过滤），重试即「只补失败文件」 |

## 6. issues

| 方法 路径 | 请求 | 响应 | 错误 | 源 |
| --- | --- | --- | --- | --- |
| `GET /api/issues` | query：`workspace`（必填）、`status?`（**该工作区已定义的任意状态名**：内置五状态 + 自定义；分页与非分页都生效）、`kinds?`（OPT-01：逗号分隔的 kind 白名单 `open/started/review/done/deprecated/blocked`，比对状态字典的 `kind`，自定义状态同样生效；`blocked` 自 ARCH-02 起可用）、`unclaimed?`（OPT-01：`1`/`true` 只返回 `claimed_by IS NULL` 的无主卡，`0`/`false` 显式关闭）、`limit? offset?`、`fields?`（PERF-4a：逗号分隔字段白名单，字段名与 `Issue` 同名；未传时非分页=完整字段兼容旧契约，分页=精简列表字段（不含 description，PERF-4 起）） | `Issue[]`（sort_order,created_at,id 升序）；分页模式 `PageResult<TaskPreview>`（id 升序；缺省不含 description；显式 `fields=description` 时截取默认 12000 字符并附 `description_truncated` `next_description_offset_chars`）；带 `fields` 时只返回所列字段，未请求 `description` 则响应不含正文与截断标记；完整字段模式含 `claim_lease_until`（占用到期 epoch ms，null=无租约语义）与 `last_heartbeat_at`（最近心跳续租时刻，null=未心跳）——BORROW-0.2 租约投影（034427fa），`GET /api/issues/:id` 同带；租约剩余由调用方 `claim_lease_until - now` 求差，服务端不下发倒计时 | 400 缺 workspace / 分页非法 / `fields` 含未知字段（列出可用值）/ `status` 不属于该工作区（文案列出可用状态）/ `kinds` 为空或含未知 kind（列出可用 kind）/ `unclaimed` 非 `1|0`；404 工作空间不存在 | routes.ts（`api/routes/issueRoutes.ts`） |
| `GET /api/issues/counts`（PERF-4a） | query：`workspace_ids`（必填，逗号分隔或重复参数；去重后 ≤50，重复项 400） | `{ items: [{ workspace_id, total, counts: Record<状态名, 数量> }] }`，顺序与入参一致；按目标库分组 `GROUP BY workspace_id, status` 聚合，无卡工作区返回 `total=0` | 400 缺参 / 超 50 / 重复项；404 工作空间不存在；开关 `AGENTBOARD_ISSUES_V2=off\|0` 时 404 | routes.ts（`api/issuePayloadRoutes.ts`） |
| `POST /api/issues`（幂等） | body：`workspace_id: string`、`title: string 非空`、`description: string`（CARD-FACE：去标题/模板段名/空白后为空 → 400，错误文案含「验收标准」与最小模板）、`allow_empty?: boolean`（批量建卡 / 纯父卡跳过空面校验）、`status?: '待规划'\|'待验收'`（CREATE-STATUS：缺省 待规划；待验收必须同时填验收标准，其它值 400 并点名允许值）、`priority?: '低'\|'中'\|'高'`（缺省 中）、`labels?: string[]`（缺省 []）、`system_id?: string\|null`（HOME-SYS：建卡即归类到本区系统；缺省/null=未分系统；跨区系统 409 `SYSTEM_WORKSPACE_MISMATCH`，不存在 404） | `Issue`（缺省 status=待规划、sort_order=0；status=待验收时无占用、无 done 评论、无 baseline）；WS issue.changed | 400 校验失败（空描述 / 待验收缺验收标准 / status 非允许值）；404 工作空间不存在 | routes.ts:268 |
| `POST /api/issues/draft` | body：`workspace_id`、`requirement: string 1-4000`、`adapter: 'dsh'\|'codex'\|'opencode'`、`priority?: '低'\|'中'\|'高'` | **不落库**：`{ cards: [{ local_id, title, description, labels, warnings }], title, description, labels, warnings }`（MULTI-DRAFT：多条需求按原话分条，1 条 1 张卡，最多 10 张；顶层字段镜像 `cards[0]` 以兼容旧单读法；`splitRequirementItems` 只切分不推断，模型条数不符时按原文逐条兜底）。`description` 固定三段（`## 背景` / `## 要求` / `## 验收`），模型没给的段落写「未提供」，**不补需求、不编验收条件**；`labels` 只保留工作区已有标签，自造的丢弃并进 `warnings`；一次性适配器调用（不建会话/不占 claim），超时 120s；审计写 `issue_draft_audit`（只记 adapter/耗时/成败/warning 数，不记需求原文） | 400 参数非法（adapter 不在三家内、requirement 空/超长）；404 工作空间不存在；422 `DRAFT_INVALID_OUTPUT`（JSON 不合法，已重试 1 次）；502 `DRAFT_ADAPTER_FAILED`；504 `DRAFT_TIMEOUT` | routes.ts（`services/smartCreateDraft.ts`） |
| `GET /api/issues/:id` | query：`description_offset_chars?` `description_max_chars?` | `Issue`；带窗口参数时 description 为窗口内容并附 `description_truncated` `next_description_offset_chars` | 404 任务不存在（归属不匹配同为 404） | routes.ts:276 |
| `PATCH /api/issues/:id`（幂等） | body：`title? description? priority? labels? status? sort_order?: int`（至少一个）；`system_id?: string\|null`（HOME-SYS：改/取消归类，null=未分系统；跨区 409 `SYSTEM_WORKSPACE_MISMATCH`，不存在 404）；`workspace_id?`；`agent_id?: string`（KB-FIX-SRV-1，不参与「至少一个更新字段」判定）；`expected_updated_at?: int ≥0`（CAS，须同时提供 workspace_id） | `Issue`（`updated_at` 单调递增：`MAX(now, 旧值+1)`，`issue.ts:145` + `schema.ts:42` 触发器，CAS 调用方依赖）；WS issue.changed | 400 未提供更新字段 / CAS 缺 workspace_id / 参数非法；404 任务不存在；409 `CONFLICT` 占用中禁改 status；409 `NOT_TASK_OWNER`（KB-FIX-SRV-1：卡被占用且 `agent_id` ∉ {`user`, `claimed_by`} 且 patch 含内容字段 title/description/priority/labels/sort_order/parent_issue_id/system_id/due_date/due_time 任一，不带 agent_id 或占用者本人放行，CAS 分支同样适用）；409 `TASK_REVISION_CONFLICT` CAS 过期（details `current_updated_at`） | routes.ts:284 |
| `DELETE /api/issues/:id` | — | 204；同事务级联删除该卡绑定的会话与消息历史行（f339eb31：会话运行时已下线，仅历史数据清理，不再停在途轮次、不再广播 `session.deleted`）；同事务内对每个被本卡阻塞的卡追加 system 评论「前置 X(short id) 已删除，依赖自动解除」；WS issue.deleted + 每条解锁评论 comment.added | 404 任务不存在；409 `CONFLICT` 占用中禁止删除；含子任务时 409 `CONFLICT`（子任务先处理） | routes.ts:447；CLI `kb delete-issue <id> --yes`（缺 `--yes` 只打印标题/状态、非 0 退出、不发请求）；MCP `delete_task` |

**id_prefix 查询参数（MCP 简化 C）**：`GET /api/issues` 可选 `id_prefix`（8–36 位十六进制，大小写不敏感，匹配 id 开头；非法值 400 `VALIDATION_ERROR`），与 `workspace` 同用，命中多行时按 id 升序全量返回，不猜测第一条；缺省时既有列表行为不变。MCP `get_task` / `list_dependencies` 等按短 id 前缀解析时发一次带 `id_prefix` 的列表请求（旧服务端 400/404 时回落一次整区分页扫描，错误码与候选清单文案不变）。

**CLI 状态入口（CLI-STATUS-SET）**：`kb update <issue-id> --status <状态>` 直接走本端点的 `status` 字段，可把卡置入本工作区任意已定义状态（含 `kb status add` 的自定义状态与内置「已废弃」）；非法状态仍由服务端 400 并列出可用状态（exit 1），占用中的卡仍 409 `占用中禁止修改状态`（exit 2，先 done/fail/release）。内置流转仍优先用 `kb claim` / `done` / `close` / `reopen` / `fail`；幂等沿用 `--request-id`。

### 依赖（DEP-1，`services/dependency.ts`）

| `POST /api/issues/:id/dependencies` | — | — | 400 `DEPENDENCY_SELF`（依赖自身）/ `CROSS_WORKSPACE_DEPENDENCY`（跨工作区）；409 `DEPENDENCY_EXISTS`（重复）/ `ISSUE_CLAIMED`（被阻塞卡占用中）/ **`DEPENDENCY_PARENT_CYCLE`**（被阻塞卡是前置卡的**子孙**：父卡要等子卡全完才 done，再让子卡依赖父卡会双向互等 → 流程死锁）/ `DEPENDENCY_CYCLE`（依赖环，含多跳与长链） |

- **允许方向**：**父卡依赖子卡**（`blocked` 是 `blocker` 的祖先）语义合理，放行；只有「子卡依赖父/祖先卡」被拒（`DEPENDENCY_PARENT_CYCLE`）。
- 祖先判定与父子改挂共用同一实现：`services/taskHierarchy.ts` 的 `isIssueDescendant`（递归 CTE），不在依赖模块里另写一份。
- 多跳/长链成环：`wouldCreateCycle` 从 blocker 沿「前置的前置」上溯，A→B→C→A 与 5 跳以上同样拒绝（`DEPENDENCY_CYCLE`），DB 触发器兜底直接写库。


边方向：`blocked_issue_id` ← `blocker_issue_id`（blocker 完成后 blocked 才可开工）。解除判定唯一口径：blocker 状态 ∈ {`待验收`, `已关闭`}；`resolved` 由服务端算好，消费端不再判断。写通道强制 `workspace_id`（POST 走 body、DELETE 走 query，缺省 400），用 `requireIssueInWorkspace` 校验，不按 issue 自身工作区放行。

| 方法 路径 | 请求 | 响应 | 错误 | 源 |
| --- | --- | --- | --- | --- |
| `GET /api/issues/:id/dependencies` | query：`workspace_id`（必填） | `{ blockers: DependencyRef[], blocked: DependencyRef[] }`，`DependencyRef = { issue_id, title, status, resolved }` | 400 缺 `workspace_id`；404 `TASK_NOT_FOUND` | routes.ts |
| `POST /api/issues/:id/dependencies`（幂等） | body：`workspace_id: string`、`blocker_issue_id: string` | 201 `{ blockers, blocked }`；WS issue.changed（被阻塞卡与前置卡各一条） | 400 缺 `workspace_id` / `DEPENDENCY_SELF` 自环 / `CROSS_WORKSPACE_DEPENDENCY` 跨区；404 `TASK_NOT_FOUND` / `NOT_FOUND`（blocker 不存在）；409 `DEPENDENCY_EXISTS` 重复 / `DEPENDENCY_CYCLE` 成环 / `ISSUE_CLAIMED` 被阻塞卡已占用须先 release | routes.ts |
| `DELETE /api/issues/:id/dependencies/:blockerId` | query：`workspace_id`（必填） | 204；WS issue.changed | 400 缺 `workspace_id`；404 `TASK_NOT_FOUND` / `NOT_FOUND`（边不存在） | routes.ts |

约束：同工作区与防环由服务层先判错误码，表上另有 `BEFORE INSERT` 触发器兜底（直接写库绕不过）；自环由 `CHECK` + 服务层 400 负责；单卡前置上限 50（`MAX_DEPENDENCY_EDGES`）。`claimed_by IS NOT NULL` 的卡不得新增前置（409 `ISSUE_CLAIMED`，含"进行中但已释放"除外）。`done`/`fail`/`release` 不受依赖影响。

**CLI（DEP-2，`packages/cli/src/commands/dep.ts`）**

```
kb dep ls <issue-id>                 # 前置与被阻塞者（状态 + 解除标记），--raw-json 出完整响应
kb dep add <issue-id> <blocker-id>   # 建边；blocker 解除后本卡才可 claim
kb dep rm <issue-id> <blocker-id>    # 删边；缺边 404
```

workspace 解析：先 `GET /api/issues/:id` 取 `workspace_id` 再上送（同 `kb claim` 手法），写通道因此恒带 `workspace_id`。`--raw-json` 输出完整响应。退出码**由本子命令自带映射，不改全局 `toExit`**：0 成功；2 `DEPENDENCY_CYCLE` / `DEPENDENCY_PARENT_CYCLE` / `DEPENDENCY_EXISTS` / `ISSUE_CLAIMED`；3 `CROSS_WORKSPACE_DEPENDENCY` / `DEPENDENCY_SELF` / `VALIDATION_ERROR`；**4 只用于 `dep rm` 的「依赖边不存在」**（任务不存在 `NOT_FOUND` / `TASK_NOT_FOUND` 交回全局口径落 **1**，与 `show` / `claim` 一致）；未映射的码交回全局 `toExit`（409 → 2、其余 → 1，用服务端原文）。每个已映射码一句中文文案，不会被包装成「已被占用（…）」：

| 错误码 | 退出码 | 文案 |
| --- | --- | --- |
| `DEPENDENCY_CYCLE` | 2 | 该依赖会让任务成环，已拒绝 |
| `DEPENDENCY_PARENT_CYCLE` | 2 | 子卡不能依赖其父/祖先卡：父卡要等子卡全完才 done，会形成流程死锁 |
| `DEPENDENCY_EXISTS` | 2 | 该依赖已存在 |
| `ISSUE_CLAIMED` | 2 | 任务已被占用：请先 kb release <issue-id> 再新增前置 |
| `CROSS_WORKSPACE_DEPENDENCY` | 3 | 不支持跨工作区依赖（依赖边两端必须属于同一工作区） |
| `DEPENDENCY_SELF` | 3 | 不能依赖自身：被阻塞卡与前置卡是同一张 |
| `VALIDATION_ERROR` | 3 | 参数不合法（缺少 workspace_id 或前置 id 为空） |
| `NOT_FOUND` / `TASK_NOT_FOUND` | 1 | 任务不存在或不属于该工作区（附 id 与查 id 提示） |
| `NOT_FOUND`（仅 `dep rm` 的边缺失） | 4 | 依赖边不存在：<issue-id> ← <blocker-id> |

**MCP（DEP-2，`apps/mcp/src/tools/dependencies.ts`）**

| 工具 | 入参 | 语义 |
| --- | --- | --- |
| `list_dependencies` | `task_id`、`workspace_id?`（绑定工作区优先，越界 `WORKSPACE_BOUND`） | 返回 `{ blockers, blocked, workspace_id }`，`resolved` 由服务端给 |
| `add_dependency` | `task_id`、`blocker_task_id`、`request_id`（UUID，作 `Idempotency-Key`）、`workspace_id?` | 建边，返回同 `list` 的视图 |
| `remove_dependency` | `task_id`、`blocker_task_id`、`workspace_id?` | 删边，返回 `{ removed: true, task_id, blocker_task_id, workspace_id }` |

错误走 `structuredContent.error.code`：依赖码原样透传（`DEPENDENCY_CYCLE` / `DEPENDENCY_EXISTS` / `ISSUE_CLAIMED` / `CROSS_WORKSPACE_DEPENDENCY` / `DEPENDENCY_SELF`），404 `NOT_FOUND` 按 `apiClient` 既有约定落成 `TASK_NOT_FOUND`；`message` 用本地安全文案，不回传服务端原文。

> **命名与兼容（MCP-NAMING）**：MCP server 名为 `agentboard`，工具名不带 `agentboard_` 前缀（客户端显示为 `mcp__agentboard__list_tasks` 这类形式）。`@agentboard/mcp` 1.0.0 已移除全部 `agentboard_<name>` alias；旧客户端 prompt 或配置必须把 `agentboard_<name>` 改为 `<name>`，旧名调用返回 `-32602 Tool <name> not found` 协议错误。

**MCP（MCP-C2，`apps/mcp/src/tools/changelog.ts`）**：`list_changelog`（`workspace_id?`、`limit` 1–100、`offset`、`change_type?`、`q?`；正文只回 300 字摘要）、`get_changelog`（`changelog_id`、`body_offset`、`body_max_chars` 默认 12000，截断回 `next_offset_chars`）、`create_changelog`（`title`、`body_md`、`change_type` 新增/修复/调整、`occurred_at?`、`issue_id?`（归属任务 UUID，done 门禁据此识别本卡日志）、`request_id` 作 `Idempotency-Key`，`actor` 取 `AGENTBOARD_AGENT_ID`）。三者复用 `GET/POST /api/workspaces/:workspaceId/changelog`（POST 另接受可选 `issue_id`，写入 `workspace_change_log.issue_id`；服务端校验它必须是本工作区的真实任务，不存在或跨区返回 400 `VALIDATION_ERROR`，不落库；列表/详情响应均回显 `issue_id`，无归属为 `null`），404 落 `CHANGELOG_NOT_FOUND` / `WORKSPACE_NOT_FOUND`，不新增路由。CLI `kb changelog list/show` 文本模式以 `归属:<id|->` 展示该字段。`list_changelog` 可选 `id_prefix`（8–36 位十六进制，对应 `GET /api/workspaces/:workspaceId/changelog?id_prefix=`；非法 400，缺省行为不变）；`get_changelog` 的 `changelog_id` 传短前缀时先按 `id_prefix` 列表解析再取详情，旧服务端 400/404 回落整区扫描。

**MCP（MCP-K1，`apps/mcp/src/tools/knowledge.ts`）**：`list_knowledge`（`scope` workspace/common/both、`workspace_id?`、`status` active/archived/deleted/all、`include_expired`、`offset`、`limit` 1–100 默认 20）→ `GET /api/knowledge/pages`，只回元数据摘要（无正文、无 `link_info`）；`find_knowledge_sources`（`path`、`scope` 默认 both）→ `GET /api/knowledge/find-source`，结果最多回 100 条并带 `total` / `truncated`。两工具只读，scope 越界沿用 `INVALID_ARGUMENT`（common 带 workspace_id）/ `WORKSPACE_REQUIRED`（workspace 缺绑定）。

**MCP 知识分类字段（TRIAL-FIX-MCP，`apps/mcp/src/tools/knowledge.ts`）**：`create_knowledge` 增 `domain`（**必填**，服务端词表 `accounts / knowledge / board / chat / ui / infra`，非法 → 400 `VALIDATION_ERROR`）、`category`（`design|solved|pinned|open|legacy`，缺省由服务端归一 `open`）、`landed`（`landed|partial|proposed|null`，`null` 交给服务端按分类归一，如 `design+null` → `proposed`）；`revise_knowledge` 三者均可选——`domain` 省略=不改、`null`/`''`=显式清空，`landed` 不限定分类。MCP **不复制词表**，判定与归一一律由服务端 `requireKnowledgeDomain` / `normalizePageCategory` 承担；写回执 `mutationSummary` 回显 `category` / `landed` / `domain`，不额外 GET。

**MCP 任务截止字段（DUE-PARITY，`apps/mcp/src/tools/tasks.ts`）**：`create_task` / `update_task` 接受 `due_date`（`YYYY-MM-DD`）与 `due_time`（`HH:mm` 24 小时制），与 REST `POST/PATCH /api/issues` 同名字段同语义：省略=不改、`null`=清除；只校验**形状**，不校验日历合法性、不做日期时间耦合；`update_task` 的「至少一字段」白名单含这两项（只改截止时间也合法）；`list_tasks` / `next_tasks` 的紧凑行（`TASK_PREVIEW_FIELDS`）与写工具回执白名单均带出这两字段，保持可观测。

**MCP 错误文本（ERR-TEXT-CODE，两类边界不混称）**：
- **HTTP/API 业务错误**（服务端返回码经 `apiClient` 映射，如 `VALIDATION_ERROR` / `TASK_NOT_FOUND` / `KNOWLEDGE_REVISION_CONFLICT` / `STALE_FENCE`，以及本地生成的 `OPERATION_UNKNOWN` 等）：结果 `isError=true`，`content[0].text` 为 `<CODE>: <安全文案>`（部分宿主只把 text 喂给模型，需能直接判定 code）；`structuredContent.error` 原形不变（`code` / `message` / `retryable`，按需附 `operation_state`、`current_revision` 等），不回传堆栈或服务端原始 payload。
- **SDK 参数校验失败**（入参不合工具 schema，由 MCP SDK 在进入工具处理函数之前拦截）：沿用 SDK 原生返回，`isError=true` 且 `content[0].text` 形如 `Input validation error: …`，**不带 `<CODE>:` 前缀、也不新增 `structuredContent`**——本轮不为此加 SDK 错误包装。

### 状态字典（STATUS-1/2，`workspace_status` + `services/workspaceStatus.ts`）

`issue.status` 落库是名字字符串，合法值 = 该卡所属工作区的 `workspace_status.name`；写入不在字典里的值 → 400 `VALIDATION_ERROR` 且文案列出可用状态（DDL 已无 CHECK 枚举，STATUS-1 迁移把校验挪到服务层）。

**kind 语义（ARCH-02）**：`kind` 可取 `open/started/review/done/deprecated/blocked`，行为只看 kind、不看名字。关闭类仍是 `done` 与 `deprecated`（`kb close` 的「所有后代已关闭」判定不变）；新增的 `blocked` 表示「阻塞待解除」，只允许自定义状态使用，**不新增第六个内置状态**，内置五状态与列集合不变。存量库的 `workspace_status` 还是五 kind 的旧 CHECK（SQLite 不能改 CHECK），服务启动时由 `migrateWorkspaceStatusKinds` 重建表并把旧行（id/name/kind/sort_order/is_builtin/created_at）原样搬入新表；重建幂等，已是新 CHECK 时不做任何事。前端 `statusAccent` 把 `blocked` 归入石墨档（不占用强调色），状态设置里的「行为类别」可选「阻塞」。

| 方法 路径 | 请求 | 响应 | 错误 | 源 |
| --- | --- | --- | --- | --- |
| `GET /api/workspaces/:workspaceId/statuses` | — | `WorkspaceStatus[]`（`{ id, workspace_id, name, kind, sort_order, is_builtin }`，`sort_order`,`name`,`id` 升序）；5 条内置恒在（`is_builtin=1`，`kind` = open/started/review/done/deprecated，sort_order 0/10/20/30/40）；`kind` 的完整取值另含 `blocked`（仅自定义状态使用，不新增内置状态） | 404 工作空间不存在；400 body/query 的 `workspace_id` 与路径不一致 | workspaceStatusRoutes.ts |
| `POST /api/workspaces/:workspaceId/statuses` | body：`name: string 1-50`、`kind: 'open'\|'started'\|'review'\|'done'\|'deprecated'\|'blocked'`、`sort_order?: int`（缺省 = 当前最大值 +10）、`workspace_id?`（一致性校验） | 201 `WorkspaceStatus`（`is_builtin=0`） | 400 名空 / kind 非法（文案列出可用 kind，含 `blocked`） / workspace_id 与路径不一致；409 `WORKSPACE_STATUS_EXISTS` 同区重名（含内置名）；404 工作空间不存在 | workspaceStatusRoutes.ts |
| `DELETE /api/workspaces/:workspaceId/statuses/:statusId` | query：`migrate_to`（**必填**，目标状态名）、`workspace_id?` | 200 `{ removed, migrate_to, migrated_issue_count }`；同事务把该状态下的卡全部改成 `migrate_to` 再删行。`migrated_issue_count` = **实际迁移卡数**：先 `SELECT COUNT(*)` 该状态卡数再 UPDATE，两者不等则 500 `MIGRATION_COUNT_MISMATCH` 回滚（宁可报错也不谎报 0）；该状态本来没卡时为真实的 `0` | 400 `MIGRATION_TARGET_REQUIRED` 缺 migrate_to / `MIGRATION_TARGET_INVALID` 目标不存在或等于自身 / `workspace_id` 不一致；409 `WORKSPACE_STATUS_BUILTIN` 内置不可删；500 `MIGRATION_COUNT_MISMATCH` 计数不一致（已回滚）；404 `NOT_FOUND` 状态或工作空间不存在 | workspaceStatusRoutes.ts |

**CLI**：`kb status ls [workspace]`、`kb status add [workspace] [name] [--kind …] [--sort-order N]`、`kb status rm [workspace] [status] --migrate-to <name>`。workspace 支持 id 或名称，缺省按 cwd 解析（`--workspace` 与位置参数等价，显式给出时优先）；只给一个位置参数时按状态名处理（缺省工作区）。409 的状态字典错误（`WORKSPACE_STATUS_*`）由子命令原样打印文案并退出 **2**（不被全局包装成「已被占用（…）」），其余失败退出 1。

**CLI 列表口径（CLI-LIST-GUARD）**：`kb list-tasks --status <状态>` 先按该工作区（未指定 workspace 时按「任一工作区」）的状态字典校验，非法值 → 非 0 退出并列出可用状态（不再静默返回「（无任务）」）；`--raw-json` **默认裁掉 `description` 正文**并标记 `description_omitted: true`，需要正文时显式 `--raw-json --full`；agent-v1 列表本身不输出正文。

**CLI 缺省工作区（OPT-02）**：`kb create-issue`、`kb status ls/add/rm`、`kb workspace-db enable`、`kb workspace-db snapshot export` 的工作区参数均可省略，缺省按 cwd 解析，并可用 `--workspace <id|名>` 显式指定（与位置参数等价，显式优先）。cwd 不属于任何工作区且全库只有一个工作区时回退到该区并在 stderr 提示；存在多个工作区时报错并列出候选（不猜）。`kb create-issue` 只给一个位置参数且它不匹配任何工作区时，按「当前工作区 + 该参数为标题」处理并在 stderr 提示。显式工作区推荐写成 `kb create-issue --workspace <id|名> '<标题>' ...`；位置参数形式 `kb create-issue <workspace> '<标题>' ...` 仍兼容。

**CLI 默认收敛（OPT-01 / ARCH-02）**：`kb list-tasks` 不带 `--status` / `--tree` 时，缺省只取「未完成（`kind ∈ open/started/review/blocked`）且无主（`claimed_by IS NULL`）」的卡，并在 stderr 首行提示 `默认已收敛为未完成无主卡，全量用 --all-status`；过滤通过 `GET /api/issues?kinds=open,started,review,blocked&unclaimed=1` 在服务端完成，CLI 不拉全量后本地筛。**口径写死：`kind=blocked` 的自定义状态卡归入「未完成」并展示**（阻塞仍需人处理，不隐藏）；`kb next` 仍只取「待规划」，行为不变。旧服务端不认 `kind=blocked`（400）时 CLI 自动回落到 `kinds=open,started,review`。`--all-status` 恢复改造前口径（整区全状态、含他人占用与已关闭，单次体量约 2.6 MB）；`--tree` 为保留整树上下文不做收敛；`--all` 跨区盘点同样适用缺省收敛，需要全量时配 `--all-status`。

**CLI 派生状态「被阻塞」（491ff81d）**：`kb list-tasks --status 被阻塞` 是 CLI 本地派生筛选，不经服务端 `status=`：按 `kinds=open,started,review` 取数后本地过滤「状态 ∈ 待规划/进行中/待验收 且 `blocked_by_open_count > 0`」，口径与 `kb stats` 的「被阻塞」（blocked_open）一致；`--json` / `--full` / `--all` 照常可用；不支持与 `--tree` 组合（报错并指引扁平模式）；`--status` 传未知值时的报错会附派生状态提示。

**CLI `--limit` 本地截断（3de60a24）**：`kb list-tasks --limit <n>`（1–500 整数）在取数完成后按现有排序本地截断到前 n 行——省的是输出量，不是服务端流量；`--raw-json` 的 `items[]` 与 agent-v1 的 `TASKS <n>` 计数同样按截断后计；截断无 `NEXT` 续页语义，要更多就调大 n 或换 `--offset` 型命令（`kb next`）。非法值报错并回显原值；与 `--tree` 组合被显式拒绝（树需要整树上下文，截断会破坏层级）。

三条精确取数口径（①② 随 FETCHC-1 落地，③ 随 FETCHC-2 落地；落地前 CLI/MCP 仍按整区取回后本地筛）：

1. **`--status` 不叠加 `unclaimed`**：`--status <状态>` 走服务端 `status=<状态>` 过滤，返回该状态**全貌**（含他人占用），不叠加 `kinds` / `unclaimed`。叠加会让 `--status 进行中` 恒空（进行中的卡都被占着），agent 会误判「没人干活」。
2. **树两段式**：`--tree --status <状态>` 分两段取数——① `status=<状态>` 服务端过滤取命中集；② 对命中集缺失的祖先 id 逐个 `GET /api/issues/:id?workspace_id=` 补链，输出层级路径完整（祖先行标 `tree_context`）；② 任一步失败（404 / 服务不可达）回落一次整区全量，输出与改前逐行一致。
3. **MCP `list_tasks` 缺省收敛（FETCHC-2）**：`list_tasks` 缺省等价 `kinds=open,started,review,blocked&unclaimed=1`（未完成无主），首页 50 行即含待规划，首屏 ≤ 40 KB；`all_status: true` 为全量逃生口（等价 CLI `--all-status`，整区全状态）；`unfinished` / `kinds` / `unclaimed` 可单独覆盖缺省收敛。该口径随 FETCHC-2 落地；未落地前 `list_tasks` 仍按不分状态的整区分页返回。

**MCP**：`list_statuses` / `add_status`（`request_id` 作幂等键） / `remove_status`（`migrate_to` 走 query，无幂等键，与 REST 一致）；强制 `resolveWorkspaceId`，错误码透传（`WORKSPACE_STATUS_BUILTIN` / `WORKSPACE_STATUS_EXISTS` / `MIGRATION_TARGET_REQUIRED` / `MIGRATION_TARGET_INVALID`）。

### 系统（HOME-SYS，`system` 表 + `api/systemScopeRoutes.ts`）

工作区级「系统」是任务时的一层归属：每张卡最多一个系统，`issue.system_id IS NULL` = 未分系统；`workspace.current_system_id` 记首页当前选中的系统。同区系统名唯一（`ux_system_workspace_name`），跨区引用一律 409。系统属于用户数据：随工作区下沉一起搬迁，删除工作区时一并清除。

| 方法 路径 | 请求 | 响应 | 错误 | 源 |
| --- | --- | --- | --- | --- |
| `GET /api/workspaces/:workspaceId/systems` | `workspace_id?`（一致性校验） | `WorkspaceSystem[]`（`{ id, workspace_id, name, sort_order, created_at, updated_at }`，`sort_order`,`name`,`id` 升序） | 404 工作空间不存在；400 workspace_id 与路径不一致 | systemScopeRoutes.ts |
| `POST /api/workspaces/:workspaceId/systems` | body：`name: string 1-100`、`sort_order?: int`（缺省 = 当前最大值 +10）、`workspace_id?` | 201 `WorkspaceSystem` | 400 名空/超长；409 `SYSTEM_EXISTS` 同区重名；404 工作空间不存在；409/503 该区库不可写（下沉迁移中） | systemScopeRoutes.ts |
| `PATCH /api/workspaces/:workspaceId/systems/:systemId` | body：`name?`、`sort_order?`（至少一个）、`workspace_id?` | `WorkspaceSystem` | 400 无可更新字段；409 `SYSTEM_EXISTS` 改名撞名；404 系统/工作空间不存在 | systemScopeRoutes.ts |
| `DELETE /api/workspaces/:workspaceId/systems/:systemId` | — | `{ id, unassigned_issues }`：同事务把该系统下的卡置未分（`system_id=NULL`）、清空 `workspace.current_system_id`、删行；`unassigned_issues` = 实际被置空的卡数 | 404 系统/工作空间不存在；写闸门 409/503 | systemScopeRoutes.ts |
| `PUT /api/workspaces/:workspaceId/systems/current` | body：`system_id: string \| null`（null=清空）、`workspace_id?` | `{ workspace_id, current_system_id }` | 400 参数非法；404 系统或工作空间不存在；409 `SYSTEM_WORKSPACE_MISMATCH` 系统不属于该区 | systemScopeRoutes.ts |
| `GET /api/workspaces/:workspaceId/systems/summary` | `workspace_id?` | `WorkspaceSystemSummary`：`{ workspace_id, current_system_id, total, closed, deprecated, counts, systems: WorkspaceSystemProgress[], unassigned: WorkspaceSystemProgress }`，`WorkspaceSystemProgress = { system_id, name, sort_order, total, closed, deprecated, counts }` | 404 工作空间不存在 | services/systemSummary.ts |
| `GET /api/systems/summary?workspace_ids=` | query：`workspace_ids`（逗号分隔或重复参数；去重后 ≤200，重复项 400） | `{ items: WorkspaceSystemSummary[] }`，顺序与入参一致 | 400 缺参 / 超 200 / 重复项；404 工作空间不存在 | systemScopeRoutes.ts |

**计数口径（单一事实源 `computeSystemSummary`）**：只计叶子卡（独立卡 + 末级子任务，汇总父卡不计）；状态按 `workspace_status.kind` 分类而非名字——`done` 计入 `closed`，`deprecated` 单列并从 `total`/`counts`（完成率分母）中排除；「未分系统」与各系统同口径，且计入工作区总数：`total = Σ systems.total + unassigned.total`。`unassigned` 恒返回（可能全 0），`systems` 按 `sort_order` 升序。

## 6a. 转换工作区（WORKSPACE-TRANSFER，`services/workspaceTransfer.ts`）

把一张卡从当前工作区**搬到**另一个工作区（误建到错误工作区时的纠正动作）。不是复制：卡会从源工作区移走。

| 方法 路径 | 请求 | 响应 | 错误 | 源 |
| --- | --- | --- | --- | --- |
| `POST /api/issues/:id/workspace-transfer` | body：`target_workspace_id: string`（必填，目标工作区 id；不能等于源工作区）、`status_fallback?: 'by_kind'\|'reject'`（缺省 `by_kind`：目标区无同名状态时按 `kind` 找同 kind 状态；`reject` 表示找不到就 409 拒绝转移） | `WorkspaceTransferResult`：`{ moved: true, issueId, sourceWorkspaceId, targetWorkspaceId, issueIds, crossDatabase, attachmentsCopied, statusMapping, dropped, droppedDependencies }` | 400 `VALIDATION_ERROR` 源目标同区或参数非法；403 `WORKSPACE_FORBIDDEN`/`ROLE_FORBIDDEN` 源区或目标区非 owner；404 卡或目标工作区不存在；409 `WS_TRANSFER_TARGET_CONFLICT` 目标区已有同名卡 / `WS_TRANSFER_STATUS_MISSING` 目标区无对应状态；500 `WS_TRANSFER_COPY_FAILED`/`WS_TRANSFER_VERIFY_FAILED`/`WS_TRANSFER_ATTACHMENT_MISSING`/`WS_TRANSFER_ATTACHMENT_CORRUPT`/`WS_TRANSFER_NO_STATUS`/`WS_TRANSFER_SCHEMA`/`WS_TRANSFER_ATTACH_FAILED` | services/workspaceTransfer.ts |

**搬运范围**：目标卡 + **整棵子树**（递归收集子卡）。父卡不在搬运集内 → 目标卡的 `parent_issue_id` 置 NULL。

**跟着搬**：issue、issue_comment、attachment、comment_attachment、issue_decision、issue_decision_option、issue_decision_answer、issue_dependency（**仅两端都在搬运集内**的边）。

**不搬（记入响应 `dropped`，源区解绑而非删除）**：session（`issue_id`→NULL）、agent_run（解绑）、run_supplement（解绑）、approval_rule（解绑）。**issue_git_baseline 直接删行**（跨区后 Git 基线语义失效）。

**跨区依赖边**：一端在搬运集内、另一端不在的边会被丢弃，计入 `droppedDependencies`，并写进两个工作区的变更记录（`workspace_change_log`，`change_type='调整'`）。

**状态映射**：源状态名在目标区存在 → 同名；否则按 `kind` 找目标区同 kind 状态；再否则落目标区第一个 open 类状态。`status_fallback='reject'` 时改为 409 `WS_TRANSFER_STATUS_MISSING`。

**同库 vs 跨库**：两个工作区共享同一个库（`db_mode='center'`）时不搬文件，只 UPDATE `issue.workspace_id` / `attachment.workspace_id` / `issue_decision.workspace_id`，删跨区依赖边，改状态，重排 `sort_order`，一个事务完成。跨库（中心库 ↔ 已下沉工作区库）时在目标连接上 `ATTACH` 源库为 `wst_src`，单事务内「写目标库 + 删源库」；附件物理文件先复制到目标工作区的附件目录，源目录文件由附件清理队列回收。

**占用字段**：搬入后 `claim_lease_until=NULL`、`last_heartbeat_at=NULL`（不继承源卡的占用）。

## 7. comments

| 方法 路径 | 请求 | 响应 | 错误 | 源 |
| --- | --- | --- | --- | --- |
| `GET /api/issues/:id/comments` | query：`limit? offset?` | `IssueComment[]`（ts,id 升序）；分页模式 `PageResult<{ id, author, ts, snippet(≤500 字符), has_more, attachments? }>`；图片元数据带 `delivery_state?: pending\|sending\|unknown\|delivered` | 404 任务不存在；400 分页参数非法 | routes.ts |
| `GET /api/issues/:id/pending-attachments` | query：`limit? offset?`（默认 50、最大 100） | `PageResult<DispatchAttachmentCandidate>`：仅返回该 Issue 的 pending/unknown 图片元数据，按评论时间、评论 ID、附件位置升序；每项含作者、500 code point 评论片段，不含路径 | 404 任务不存在；400 分页参数非法 | routes.ts |
| `GET /api/issues/:id/comments/:commentId` | query：`content_offset_chars?` `content_max_chars?` | 单条评论窗口及 `truncated`、续读 offset；含 `attachments?` | 404 任务不存在；404 `COMMENT_NOT_FOUND` 评论不存在 | routes.ts |
| `POST /api/issues/:id/comments` | body：`content: string`（可空，仅当有图片）、`workspace_id?`、`attachment_ids?: UUID[]`（唯一，最多 5；有图时 workspace_id 必填）、`agent_id?: string`、`parent_comment_id?: UUID`（回复的父评论；不存在 → 400 `COMMENT_PARENT_NOT_FOUND`）。幂等 | `{ comment: IssueComment, woke: false, triggers: CommentTriggerRoute[], warning?: 'IMAGE_DELIVERY_UNVERIFIED' }`。`woke` 恒 `false`（RETIRE-CHAT 兼容保留）；`CommentTriggerRoute = { cli, run_id, coalesced }`（P1-5 卡 ae77b31b）：仅 `user` 作者评论触发路由——显式 `@cli`（可执行 cli：dsh/codex/opencode/codebuddy，去重保序，`@` 前须为行首或非词字符）优先；隐式回落 assignee（占用者）→ thread-parent（父评论作者）→ conversation（线程内 agent 参与者），纯人对人回复与顶层无占用者不触发；首 token 为 `/note` 不触发；`agent:*`/`system` 作者评论一律不触发（防自激）。命中且该 (issue, cli) 有活跃 run → 合并追评（`coalesced: true`，`agent_run.coalesced_comment_ids` 记账）；否则新建 queued run（`coalesced: false`，`agent_run.trigger_comment_id` 记账）。工作区未绑定本地路径时 `triggers` 为空（评论照常落库）。带图评论仍标 `IMAGE_DELIVERY_UNVERIFIED`。附件元数据带 `delivery_state`：pending、sending、unknown、delivered（历史列，无运行时投递方）。WS comment.added + issue.changed | 400 内容与图片同时空 / 字段非法 / `COMMENT_PARENT_NOT_FOUND`；404 图片或任务不在指定空间；409 `ATTACHMENT_ALREADY_BOUND`；410 `ATTACHMENT_EXPIRED` | routes.ts |
| `POST /api/issues/:id/comments/trigger-preview` | body：`content: string`、`workspace_id?`、`agent_id?: string`、`parent_comment_id?: UUID` | `{ recipients: TriggerPreviewRecipient[] }`，`TriggerPreviewRecipient = { agent, action, blocked_reason? }`（P1-6 卡 4b436266）：草稿发送前收件人判定，与写路径共用同一判定函数（不落库不派发）；action：无活跃 run 或 queued run → `start`、dispatched/running → `after_run`（`steer`/`restart` 待 p1-steer 卡执行器投递支持后下发）；工作区未绑本地路径时该收件人带 `blocked_reason: 'WORKSPACE_PATH_MISSING'`（写路径同状态会跳过触发） | 404 任务不存在；400 字段非法 | issueRoutes.ts |
| `POST /api/issues/:id/comments/consume` | — | `{ comments: IssueComment[], new_comment_ids: string[] }`。含附件的首条待读评论在 `delivered_at` 为空时阻止游标前进；`new_comment_ids` 不含该图片评论及其后的评论，也不含当前占用者（`agent:<claimed_by>`）自身的评论（未占用时不过滤）。无图片阻塞时沿用原有恰好一次游标语义 | 404 任务不存在 | routes.ts |

### run 队列（执行域，08c3cc81 / 29a24f3 / 1c1596d2 / b5ae94b）

- `POST /api/issues/:id/dispatch` | body：`cli: 'dsh'|'codex'|'opencode'|'codebuddy'`、`prompt: string 1-100000`、`model?: string`、`workspace_id?: string`、`fresh?: boolean`（true=不续接历史 adapter session，忽略会话复用四件套） | `201 { run: AgentRunRow }`（status=queued，attempt=1，max_attempts=2），由常驻执行器泵到 running；完成回写 issue 评论（author=`agent:<cli>`）。同 (issue,cli) 串行，全局并发上限 4 / 每 CLI 上限 2。续接：非 fresh 时按 lastResumableSession 取该 (issue,cli) 最新可续接终态 run 的 adapter_session_id（毒化/退役/降级失败会话跳过）；瞬态失败（PROCESS_CRASH / PROVIDER_NETWORK / RATE_LIMITED）attempt<max_attempts 自动重试同 run 行（dsh 路径续接原会话），auth/quota/context 等终局失败不重试；续接不安全（RESUME_OVERSIZED / RESUME_REJECTED 等）降级 attempt+1 换新会话并落 system 评论。终局 failed 且无活跃 run、issue=进行中且无占用时回滚 待规划 + system 评论 | 400 字段非法；404 任务不存在；409 `WORKSPACE_PATH_MISSING` | schemas.ts:253、taskQueue.ts |
- `GET /api/issues/:id/runs` | — | `{ runs: AgentRunRow[] }` 倒序；`result` 列解析为 `{ text, exit_code, adapter_session_id }` | 404 任务不存在 | taskQueue.listRuns |
- `POST /api/issues/:id/runs/:runId/kill` | — | `{ run }`：queued→cancelled；running 杀子进程后由执行器落终态（零输出会话同时置 retired） | 404 run 不存在 | taskQueue.kill |
- `GET /api/issues/:id/runs/:runId/events?after_seq=` | query：`after_seq?: number`（默认 0） | `{ events: TaskEvent[] }`，payload 为完整 TaskEvent JSON（含 per-session 单调 seq）；`json_extract(payload,'$.run_id')` 过滤同会话多 run。与 WS 帧逐字段一致，终端事件已强制落库，REST 回放不滞后 | 404 run 不存在 / run 不归属该 issue | runEvents.ts、issueRoutes.ts |
- WS `task:*` 事件族：`task:queued / task:running / task:message / task:completed / task:failed / task:cancelled`，payload 含 `workspace_id / issue_id / run_id / session_id / seq`；web 端 ws.ts 按事件失效 `['runs', issueId]` 查询缓存 | shared types.ts:282 |

### steer：运行中追加输入与回执（P1-7，77a8bc15）

- `POST /api/issues/:id/runs/:runId/supplements` | body：`content: string 1-100000`、`comment_id?: UUID`（回执挂评论徽标用，须属该 issue） | `RunSupplementReceipt`：`{ id, comment_id, task_id（承接 run id）, agent（承接 run 的 cli）, status: 'pending'|'delivering'|'delivered'|'failed', failure_reason, delivered_at }`。适配器支持 `TurnHandle.supplement` → 回执 `delivering`，异步注入成功转 `delivered`、失败转 `failed`（带 failure_reason）；不支持 → 回执 `pending`（after_run 降级：排队下一轮 run，run start 时并入 prompt 并转 `delivered`）。run 行记 `supplement_capability`（`steer` / `after_run`） | 400 字段非法；404 run 不存在 / run 不归属该 issue / 评论不存在；409 run 已结束（非 running/dispatched） | taskQueue.supplement |
- `GET /api/issues/:id/supplements` | — | `{ supplements: RunSupplementReceipt[] }` 按创建时间正序 | 404 任务不存在 | taskQueue.listSupplements |
- `POST /api/issues/:id/supplements/:supplementId/retry` | — | `RunSupplementReceipt`：`failed` 回执重投（attempt_count+1）；非 failed 状态 409 | 404 回执不存在；409 状态不可重投 / run 已结束 | taskQueue.retrySupplement |
- 评论 @cli 追评（run 为 dispatched/running）自动走本通道：回执 `comment_id` 指向该评论，前端 SteerBadge 渲染「已加入 X 的运行」；`pending` 显示等待下一轮，`failed` 显示失败原因 + 重投按钮。
- WS `supplement.changed`：`{ issue_id, comment_ids }`；web 端 ws.ts 失效 `['supplements', issueId]` 查询缓存 | shared types.ts |

### 验收记录 CLI（ACCEPT-1，`kb accept`）

```
kb accept <issue-id> --verdict pass|fail --note "<验收依据>" [--reviewer <name>] [--request-id <uuid>]
```

- 只写一条固定格式评论，**不改卡片状态**：`【验收记录】verdict=<pass|fail>; reviewer=<name>; at=<ISO8601>`，第二行起为 `--note` 原文（固定格式供检索与审计，改动即破坏可读性）。
- 仅「待验收」卡可写；其它状态 exit 2 且不发评论（待规划用 `kb done` 提交验收，关闭用 `kb close`）。
- `reviewer` 缺省取 `KB_AGENT`，再缺省 `kb-cli`；`--request-id` 复用评论幂等通道，同一 id 重放不重复写评论。
- 退出码：0 成功；1 缺 `--verdict` / `--note` 或取值非法；2 当前状态不是「待验收」；服务端 409 等按全局退出码表。
- 与 `kb done` 的关系：`done` 是执行者提交（进行中 → 待验收，notes 落评论）；`accept` 是验收者留痕（状态不变）。要推进状态请显式执行 `kb close <issue-id>`（待验收 → 已关闭）。
- MCP 对应工具（MCP-C1）：`close_task`（`workspace_id`/`task_id`/`request_id`，可选 `fence`）、`reopen_task`（多 `status?`）、`accept_task`（`verdict` 默认 `pass`、`note?`、`reviewer?`，reviewer 缺省 `AGENTBOARD_AGENT_ID`）。三者与 CLI 同语义；`accept_task` 在非「待验收」卡上直接返回 `ACCEPT_STATUS_NOT_ACCEPTABLE` 且不发写请求。生命周期写工具必须显式或绑定 `workspace_id`，缺省返回 `WORKSPACE_REQUIRED`。

## 8. 占用事务（claim / release / done / fail）

响应均为平铺：`{ ...issue, comment: IssueComment \| null }`（claim 为 `{ ...issue, knowledge: TaskKnowledge }`；done 额外带 `git_commit`，见下方 GIT-OBSERVABLE）。四个端点均幂等；comment 非空时 WS 先 comment.added 后 issue.changed。

release / done / fail 按是否携带 `workspace_id`（query 或 body）走两条实现路径，错误语义不同（`routes.ts:381-397`）：

| 路径 | 实现 | 任务缺失 | 未占用 | 占用者≠agent_id | agent_id='user' |
| --- | --- | --- | --- | --- | --- |
| 不带 workspace_id | `releaseIssue` / `doneIssue` / `failIssue`（`claim.ts:71-149`） | 404 `NOT_FOUND` | done/fail → 409 `CONFLICT`；release 任何状态可释放 | 409 `NOT_TASK_OWNER` | done/fail 豁免所有者校验 |
| 带 workspace_id | `scopedFinish`（`claim.ts:22-35`） | 404 `TASK_NOT_FOUND` | 409 `NOT_TASK_OWNER` | 409 `NOT_TASK_OWNER` | 不豁免（须与 claimed_by 完全相等） |

带 `Idempotency-Key` 时必须携带 `workspace_id`（`routes.ts:384`），即只走第二条路径。

| 方法 路径 | 请求 | 响应 | 错误 | 源 |
| --- | --- | --- | --- | --- |
| `POST /api/issues/:id/claim` | body：`agent_id: string 非空`、`knowledge_enabled?: boolean`（默认 true）、`knowledge_query?: string 1-500` | `{ ...issue, knowledge }`。原子占用（status→进行中、session_id=null 纯登记不建会话；仅未占用且 status∈{待规划,进行中} 可领取），并发领取仅一个成功；留言游标置为领取前最新评论；存在未验证图片时停在首条图片评论之前。**依赖门禁（DEP-1）**：前置未解除时 409，文案 `存在未完成的前置任务：<title>(<short id>)…；完成后可领取`，守卫与占用更新在同一 IMMEDIATE 事务内；（原 `services/dispatch.ts` 派发路径的拦截已随 f339eb31 下线） | 400 agent_id 为空；**409 `ISSUE_CLAIMED`** 已被占（文案 `已被 <agent> 占用；先 release 或换卡，勿重复 claim`）/ **409 `ISSUE_STATUS_NOT_CLAIMABLE`** 无人占用但 status∉{待规划,进行中}（文案 `状态不可领取（当前=<status>，需=待规划 或 进行中）；无人占用，待验收卡由 owner 验收或由父代理退回待规划`）/ 409 前置未解除（DEP-1）；404 `TASK_NOT_FOUND`（带 workspace_id 且任务缺失/不归属） | routes.ts、`claim.ts:83-91`（CLAIM-MSG） |
| `POST /api/issues/:id/transfer` | body 严格 `{ from_agent, to_agent, reason?, fence?, workspace_id? }`（`workspace_id` 缺省走已解析的工作区上下文） | `{ ...issue, comment, claim_fence }`：当前占用者把占用交给另一个 agent，`claimed_by=to_agent`、`claim_fence+1`（旧占用者 fence 立即失效，收尾落 `STALE_FENCE`）、租约/心跳按领取重新起算、`session_id` 与留言游标解绑；写一条 `author=system` 的 `任务交接：<from> → <to>（原因）` 评论并广播 `comment.added` + `issue.changed`。状态保持「进行中」 | 400 缺 `workspace_id` / `from_agent`=`to_agent` / 字段非法；404 `TASK_NOT_FOUND`；409 `NOT_TASK_OWNER`（非当前占用者）/ `STALE_FENCE` / 无人占用或状态非「进行中」（`CONFLICT`） | routes.ts:1465 |
| `POST /api/issues/:id/heartbeat` | body：`agent_id: string 非空`、`fence?: 非负整数`（或 `x-claim-fence` 头；缺席=软模式） | `{ claimed_by, claim_fence, claim_lease_until, last_heartbeat_at, stop_requested }`。仅当前占用者可续租；`stop_requested` 与 `GET /api/issues/:id/stop` 同源（同一个 `getStopState`、同一个 db），心跳一次即可知道是否被要求停止；新增字段向后兼容，`/stop` 端点保留。不进幂等表（重放无意义）。WS issue.changed | 400 `agent_id` 为空 / fence 非法；404 任务不存在；409 未占用 / `NOT_TASK_OWNER` / `STALE_FENCE`。**LEASE-EXPIRY（周期自动释放）**：服务端常驻扫描（中心库 + 全部已下沉工作区库，1 分钟一轮）对**带租约的占用**在「租约到期 + 固定 15 分钟宽限期」后自动释放——退回「待规划」、清占用、`claim_fence+1`、只写一条 system 评论、**保留 `issue_git_baseline`**、跳过 grace/open 在途决策卡；宽限期内与心跳续租后的占用不释放（`apps/server/src/services/leaseExpirySweep.ts`）。**LEASE-GAP**（历史口径，仅 `sweepExpiredLeases` 直接调用时保留）：占用清空、任务保留「进行中」时，原代次仍可用本地 fence 调 `done` / `fail` 收尾（`fence` 必须显式传且等于当前 `claim_fence`；抢占会自增 fence → `STALE_FENCE`），`fence` 缺席不享受该口子。**清扫保留 git 基线**（卡 9fa0d16f）：租约过期不删 `issue_git_baseline`，原代次 done 仍能按基线自动提交 | routes.ts:1203 |
| `POST /api/issues/:id/release` | 不带 workspace_id：无需 body（用户强制释放）；带 workspace_id：body `agent_id: string 非空` | `{ ...issue, comment }`。状态→待规划、清空占用。不带 workspace_id：comment author=`system` 内容「用户强制释放」、任何状态可释放；带 workspace_id：comment author=`agent:<agent_id>` 内容「占用者释放任务」 | 不带 workspace_id：404 任务不存在。带 workspace_id：404 `TASK_NOT_FOUND`；409 `NOT_TASK_OWNER` 未占用或占用者≠agent_id | routes.ts:398 |
| `POST /api/issues/:id/done` | body：`agent_id: string 非空`、`notes?: string`、`scope_paths?: string[]`（最多 200 项；业务文件或目录前缀）、`client?: 'cli'\|'mcp'`、`changelog_ack?: boolean`、`board_only?: boolean`（纯看板任务；与 `scope_paths` 互斥）、`changelog_id?: uuid`（SK-05 门禁：`changelog_ack=true`、本卡 claim 后日志或已有 `changelog_id` 任一放行） | `{ ...issue, comment, git_commit: IssueCommitResult \| null }`；状态→待验收、清空占用。GIT-ON-DONE 提交声明范围，并自动追加 `.agentboard/snapshot`、`.agentboard/.gitignore`、`.agentboard/README.md`。CLI / MCP 未声明业务 scope 或 `board_only=true` 时固定提交这组快照路径，不提交业务代码。`claim` 前已脏文件仅在声明范围内提交；范围外只列清单与补救命令。`git_commit = { status: 'committed'\|'nothing'\|'not-committed'\|'unavailable'\|'skipped', reason, note, pending } \| null`；同 key 重放返回首次结果。**knowledge_hint**：无可用主题页时返回 `{ message, suggested_slug }`，否则 `null`。 | 400 `BOARD_ONLY_SCOPE_CONFLICT` / `CHANGELOG_ACK_REQUIRED` / `CHANGELOG_NOT_FOUND`；404 / 409 占用与 owner 口径同其它 owner 写操作 | routes.ts:399 |
| `POST /api/issues/:id/close`（幂等） | body：`agent_id`（可选）、`workspace_id?` | `Issue`（status→`已关闭`）。只允许「待验收」→「已关闭」；已关闭再调幂等返回；占用中拒绝 | 409 `ISSUE_CLAIMED`（先 release）/ `INVALID_TRANSITION`（当前不是待验收）；404 `NOT_FOUND` | routes.ts（`services/issueTransitions.ts`） |
| `POST /api/issues/:id/reopen`（幂等） | body：`status?`（默认 `待规划`）、`agent_id`（可选）、`workspace_id?` | `Issue`（status→目标）。只允许关闭类（kind `done`/`deprecated`）→ 目标状态；目标必须命中本工作区状态字典（含自定义状态） | 400 目标状态非法（文案列出可用状态）；409 `ISSUE_CLAIMED` / `INVALID_TRANSITION`（当前不是关闭态）；404 `NOT_FOUND` | routes.ts |
| `POST /api/issues/:id/fail` | body：`agent_id: string 非空`、`reason: string 非空`、`to_status?: string`（KB-FIX-SRV-1） | `{ ...issue, comment }`。状态→`to_status`（缺省 `待规划`，行为与改前一致）、清空占用；reason 落评论（author=`agent:<agent_id>`）。`to_status` 须命中本工作区状态字典且 kind ∈ {open, blocked}（需要人介入的卡可用自定义 open/blocked 状态，避免被 `kb next` 再次捞出） | 400 agent_id / reason 为空；400 `INVALID_FAIL_TARGET`（目标非法，文案列出可用状态，零写入）；其余按两条路径同 done | routes.ts:400 |

### KB-FIX 轮 CLI 增量（`packages/cli`，逐命令选项以 `kb <cmd> --help` 为准）

- 全局参数：`--server`、`--raw-json`、`--allow-cross-workspace` 可放子命令前后；未知选项的近似建议统一输出中文「你是否想用 …？」。
- `kb work <issue-id>`（CLI-1）：开工热路径一次取齐卡面（有界描述）、依赖、知识提示、评论预览与 fence；`kb start <issue-id>` 是等价别名；本 agent 已占用且进行中时不再发 claim、回执 `resumed=1`；`--raw-json` 输出 `{ issue, fence, blockers, blocked, comments }`。claim 回执追加 `fence= / workspace= / path=` 与 KNOWLEDGE 段。claim 文件落 `<工作区根>/.agentboard/claims/<issueId>.json`（不进 git，agent_id 不符视为无记录）；未设 `KB_AGENT` 时 claim/work 向 stderr 警告公共身份 `kb-cli`。
- `kb doctor`：只读诊断 CLI 版本、`KB_AGENT` 来源、`GET /api/version` 与 cwd 工作区；`--raw-json` 输出 `{ ok, cli, server, workspace, issues, warnings }`。全部检查通过退出 0；服务不可达、版本不匹配或工作区无法唯一解析时退出 1，仍输出结构化诊断。
- `kb show`（CLI-2）：`--comment <评论id> [--offset n] [--max-chars n]` 续读单条截断评论（走 `GET /api/issues/:id/comments/:commentId` 窗口端点，agent-v1 出 `COMMENT`/`CONTENT`/`NEXT_OFFSET`）；`--since <epoch-ms>` 卡未更新时只回单行 `UNCHANGED <uuid> updated_at=… updated_ms=…`，不请求评论；STATE 行时间为 `YYYY-MM-DD HH:mm` 并附 `updated_ms`。
- `kb finish <id> --preview --scope <path>` 请求 `POST /api/issues/:id/finish-preview`（body `{ scope_paths: string[] }`），返回 `{ paths, pending, reason }`。预览复用自动提交的路径筛选，读取当前工作树，`paths` 为候选文件，`pending` 为当前提交规则排除或因缺基线而待处理的文件，`reason` 可为 `NO_BASELINE`、`ZERO_HIT` 或 `null`。真正收尾时生成看板快照并重新计算提交范围。
- `kb next`（CLI-3）：agent-v1 表头 `READY <shown>`、行 id 8 位、还有更多时 `NEXT <offset>` 配 `--offset <n>` 续读、候选含未解除前置时出 `BLOCKED <n>` 段；`kb list-tasks` 行 id/父 id 改 8 位前缀（`--raw-json` 仍完整 UUID）；`kb stats` 行含 `at=YYYY-MM-DD HH:mm`；`kb changelog list` 缺省 10 条、行含可读时间。
- 收尾（CLI-4）：`done` / `finish` / `fail` / `release` 支持 `--fence <n>`（显式值优先于本地 claim 文件；`--ids-file` 批量路径拒绝）；`kb fail <id> --reason x --to <状态>` 请求体带 `to_status`；退出码 5 见 11.2。
- 闸门与易用性（CLI-5/6）：全局 `--allow-cross-workspace`（见 §2 跨工作区写闸门）；`kb create-issue <ws> <标题> --description-stdin`（与 `-d` 互斥；剥 BOM、CRLF→LF、去末尾单个换行）；`kb dep` agent-v1 错误统一 `ERROR DEP_INVALID`（退出 3）/ `ERROR DEP_EDGE_NOT_FOUND`（退出 4），`dep ls` 头行 `BLOCKERS open=<n> resolved=<m>`；`kb update --status` 时 stderr 提示不经 claim/done 门禁；`kb knowledge create` 的 file 来源可省略 `captured_at`（自动取当前时刻）与 `content_hash`（locator 为 cwd 下存在文件时自动算 sha256），显式值不被覆盖。
- 文件输入：`kb create-issue --workspace <id|名> '<标题>' --file <desc.md>` 读取 UTF-8 描述；`kb done <id> --notes-file <notes.md>` 读取 UTF-8 完成备注。两者均剥 BOM、CRLF→LF、去末尾单个换行；`--file` 与 `-d/--description`、`--description-stdin` 互斥，`--notes-file` 与 `--notes`、`--notes-stdin` 互斥；文件不存在或读取失败退出 1 且不发写请求。

## 9. clis

| 方法 路径 | 请求 | 响应 | 错误 | 源 |
| --- | --- | --- | --- | --- |
| `GET /api/clis` | — | `CliInfo[]`；启动时并行探测的内存缓存 | — | routes.ts:403 |
| `GET /api/clis/:id/models` | — | `ModelInfo[]`；CLI 未安装返回 `[]` | 404 id 不在四家适配器内 | routes.ts:407 |

## 10. sessions —— 已下线（f339eb31）

`/api/sessions*` 全部端点、sessionManager 运行时、暂停/恢复（BORROW-4.3）与轮次底座（CHAT-TURN1 的 `session_turn` / `message.turn_id|step_id|meta_json` 写入方）已移除：请求一律 404 `NOT_FOUND`，WS 不再广播 `session.*` / `message.added`。历史库表（session / message / session_turn / session_event / session_step_ledger 等）与 `issue.session_id` 列保留，仅作为历史数据读写兼容（migrations 不动）；`message.signals` 列与错误归类码（`SessionErrorCode`）仍由 `db/repos/message.ts` 消费。


### 知识页图片（KB-IMG-1，`services/knowledgeImages.ts`）

存储：`<db 目录>/attachments/knowledge/<pageId>/<attachmentId>.<ext>`（`storage_key` 只由服务端生成，不接受客户端文件名 → 防路径穿越）；表 `knowledge_attachment`。

| 方法 路径 | 请求 | 响应 | 错误 | 源 |
| --- | --- | --- | --- | --- |
| `POST /api/knowledge/pages/:id/images` | `multipart/form-data`：任意文件字段（须带 filename）+ 可选文本字段 `scope` / `workspace_id` / `original_bytes` | 201 `{ id, url, bytes, width, height, mime }`；`url` = `/api/knowledge/images/<id>` | 400 body 非 multipart / 缺 boundary / 无文件；**413 `IMAGE_TOO_LARGE`** 单张 >5 MiB；**415 `IMAGE_TYPE_UNSUPPORTED`** 非 png/jpeg/webp/gif（按文件签名判定）；**409 `IMAGE_LIMIT_EXCEEDED`** 每页 >20 张或合计 >50 MiB；404 `PAGE_NOT_FOUND`；403 `KNOWLEDGE_SCOPE_FORBIDDEN` | knowledgeRoutes.ts |
| `GET /api/knowledge/images/:attachmentId` | query：`scope`、`workspace_id`（workspace 页必填） | 图片原始字节，`Cache-Control: private, max-age=31536000, immutable` | 404 `IMAGE_NOT_FOUND`；403 跨工作区 | knowledgeRoutes.ts |
| `DELETE /api/knowledge/images/:attachmentId` | query 同上 | 204；**不改写 `body_md`**（正文引用留给作者处理） | 404 `IMAGE_NOT_FOUND`；403 跨工作区 | knowledgeRoutes.ts |

可见性：`scope=common` 的知识页图片对**任意**工作区可读；`scope=workspace` 的图片只对同工作区可读，跨区 → 403。
回收：知识页执行 `action=delete`（软删）时同事务删掉该页 `knowledge_attachment` 行并移除图片目录；工作区级硬删由 FK `ON DELETE CASCADE` 兜底；服务启动后还会做一次孤儿文件扫描（无行引用的文件被删除）。

## 11. knowledge（`/api/knowledge`，routes.ts:188 挂载）

**文件事实源（P2-01/P2-04，方向 B）**：知识页的唯一事实源是 markdown 文件——工作区页 `<工作区>/.agentboard/Docs/<slug 归一>.md`、公共页 `~/.agentboard/Docs/<slug 归一>.md`；SQLite 知识表不再读写（旧库只读保留，`export-legacy` 兜底迁移）。要点：

- **front matter 契约**（`packages/shared/src/knowledgeFile.ts`）：字段固定顺序 `id/slug/title/revision/scope/workspace_id/status/domain/category/landed/sources/evidence/content_hash/expires_at/created_at/updated_at/created_by/updated_by/change_note`；`id` 是稳定 uuid（改名不变）；`content_hash = sha256(去掉 content_hash 行的完整文档)`，外部编辑（Obsidian 手改）后不符即写路径 409。正文原样落盘（不自动补尾换行）。
- **主键形态 `[[wikilink]]`**（M5）：slug（文件名）是 wikilink 主键；`knowledge:<uuid>` 是稳定标识，输入别名照常解析到同一页；历史正文里的 `knowledge:` 引用**不批量改写**。`[[...]]` 语法表：

| 语法 | 解析 |
| --- | --- |
| `[[a]]` | 跳 `a`（slug 归一：NFKC → trim → 空白折叠 `-` → 小写，与文件名同一函数） |
| `[[a\|b]]` | 显示别名 `b`，跳 `a` |
| `[[a#h]]` / `[[a#h\|b]]` | 边归一到页级 `a`，`h` 只用于展示 |
| `![[a]]` | 页嵌入；`![[x.png]]` 附件（`<Docs>/_attachments/`，P2-03） |
| 代码块 / 行内代码内 `[[` | 不解析、不产生边、web 不转换 |
| 自链接、未闭合、`[[a]]]`、超长（>200） | 不解析 |
| `knowledge:<uuid>` | 兼容 scheme：web 渲染与 resolve 输入别名照常解析，不再是新引用的输出口径 |

- **uuid→文件路径映射**由内存索引维护（启动扫两目录建 `id→{path,slug,scope,revision,content_hash}`，每请求 readdir+stat 差量刷新；索引非事实源，`.index.json` 落盘可全量重建承载检索）。
- **错误码**：在 `KNOWLEDGE_NOT_FOUND / REVISION_CONFLICT / REF_AMBIGUOUS / DELETED / SCOPE_FORBIDDEN / STATE_CONFLICT / EXISTS` 基础上新增 **`KNOWLEDGE_FILE_CONFLICT`（409；CLI 退出码 2）**——外部编辑 content_hash 不符、文件解析失败、跨进程写锁等待超时；提示先跑 `kb knowledge reconcile`（或 `GET /api/knowledge/reconcile`）定位冲突，冲突由人裁决。
- **单页历史退役**（§8 #5）：`GET /pages/:id/revisions` 返回空集；`GET /pages/:id/revisions/:revision` 404 `KNOWLEDGE_REVISION_NOT_FOUND`；旧库历史走 `kb knowledge export-legacy` 只读导出。
- **每页 git 快照（page_commit）与「快照没进 git 即失败」（BORROW-5.1）整体退役**：文件写成功即端点成功；响应中的 `page_commit` 仅作兼容形状（恒 `committed=false, skipped=true`），客户端不再读取。
- **reconcile**（M12）：逐目录**只读**报告；入口两条——`GET /api/knowledge/reconcile`（见下表）与 `kb knowledge reconcile`。检查项：front matter 必填/类型、文件名 vs slug 不一致（`file_name_mismatch`）、id 重复（`duplicate_id`）、content_hash 不符（`content_hash`）、`[[...]]` 目标缺失（`missing_link_target`）、残留 tmp/lock（另列 `stale_tmp`/`stale_locks`）。**只读：不改任何 `.md`**（sha256 与 mtime 不变）；`reconcileDocsDir` 内部的 `fix` 分支（清残留 tmp/lock/索引）**尚无命令入口**，需人工清理。直接改文件名（不走 rename 命令）→ reconcile 报「slug 与文件名不一致」冲突，冲突由人裁决。
- **检索评分语义（bm25，P2-01 偏离项登记）**：`GET /search` 的 `score` 为**负值、越小越相关**（对齐 FTS5 bm25 的 `ORDER BY score ASC` 口径），但**数值与旧 FTS5 不逐字节相等**：新实现是文件索引上的 bm25（title 权重 5 / body 权重 1，k1=1.2 b=0.75），短查询在负值上加一项「完整子串加权」保持精确命中优先；1–2 码点查询走大小写不敏感子串（title 命中 score=-1）。客户端只应比较同一次请求内 score 的相对大小，不得对 score 绝对值做语义判断。

| 方法 路径 | 请求 | 响应 | 错误 | 源 |
| --- | --- | --- | --- | --- |
| `GET /api/knowledge/search` | query：`scope: common\|workspace\|both`、`q: string`（trim 后非空、≤500 字符）、`workspace_id?`（scope=common 时禁止提供，其余必填）、`limit? 1-20`（默认 5）；未知 query 键 strip（忽略，不报错） | `KnowledgeSearchResult[]`（page_id/scope/workspace_id/revision/title/snippet(≤1200 字符)/sources/evidence/**score 负值，越小越相关，见上**）；仅 status=active 且未过期页；≥3 码点走文件索引 bm25（trigram 预筛 + 子串确认），1–2 码点走子串；`scope=both` 时响应头带 `X-Knowledge-Truncated: true\|false`（该 scope 合并后是否被 limit 截断） | 400 校验失败 | knowledgeRoutes.ts |
| `GET /api/knowledge/pages` | query：`scope`、`workspace_id?`、`status? active\|archived\|deleted\|all`（默认 active；deleted 恒空集——软删即撤文件）、`include_expired? true\|false`（默认 false）、`invalid_only? true\|false`（默认 false；仅返回坏页清单，`items` 恒空）、`offset?`、`limit? 1-100`（默认 20）；未知 query 键 strip（忽略，不报错） | `{ items: 摘要行[], next_offset: number\|null, invalid_count: number, invalid: { slug: string\|null, file_name: string, issues: string[] }[] }`；`items` 跨目录合并 (updated_at DESC, id)；`invalid[]` 是本范围内解析/校验失败的文件（只给 slug/文件名/issues，不返回正文），`invalid_count` 为其长度；坏页不会进 `items`，也不会被静默吞掉 | 400 scope=both 缺 workspace_id 等 | knowledgeRoutes.ts |
| `GET /api/knowledge/pages/:id/revisions` | query：`scope`、`workspace_id?`（兼容保留） | `{ items: [], next_offset: null }`（单页历史已退役，§8 #5） | — | knowledgeRoutes.ts |
| `GET /api/knowledge/pages/:id/revisions/:revision` | query：`scope`、`workspace_id?` | — | 404 `KNOWLEDGE_REVISION_NOT_FOUND`（文件事实源不保留单页历史；旧库历史走 export-legacy） | knowledgeRoutes.ts |
| `GET /api/knowledge/pages/:id` | query：`scope`、`workspace_id?` | `KnowledgePage` 全量（软删页文件已撤 → 404 `KNOWLEDGE_NOT_FOUND`；归档页 200 带 `status='archived'`） | 404 `KNOWLEDGE_NOT_FOUND`；坏文件（解析失败/外部编辑）同 404，reconcile 报告 | knowledgeRoutes.ts |
| `POST /api/knowledge/pages`（幂等） | body：`scope`、`workspace_id?`、`slug: string`（1-200，`/^[\p{L}\p{N}][\p{L}\p{N}._/-]{0,199}$/`，禁 `..`）、`title`（1-300）、`body_md`（1-100000）、`sources: 1-100`、`evidence: 1-100`、`actor`（1-100）、`change_note?`（≤2000）、`expires_at?: number\|null` | `KnowledgePage`（status=active、revision=1）。sources/evidence 规则：来源 id 唯一、证据须引用本版本来源、非 file 来源必须带 snapshot 摘录（≤2 KiB）、file 来源只存路径与 sha256 | 400 校验 / slug 非法 / 工作空间不存在；409 `KNOWLEDGE_EXISTS` 范围内 slug 重复 | knowledgeRoutes.ts |
| `PUT /api/knowledge/pages/:id`（幂等） | body：`scope`、`workspace_id?`、`expected_revision: int ≥1`（CAS 比对 front matter `revision`）、`title? body_md? sources? evidence? expires_at?`（至少一个）、`actor`、`change_note?` | `KnowledgePage`（revision+1，front matter 重写落盘） | 400 校验（含合并后内容规则复验）；404 `KNOWLEDGE_NOT_FOUND`；409 `KNOWLEDGE_REVISION_CONFLICT`（details `current_revision`）；409 `KNOWLEDGE_STATE_CONFLICT`；409 `KNOWLEDGE_FILE_CONFLICT` 外部编辑/锁冲突（**CLI 409 → exit 2**） | knowledgeRoutes.ts |
| `POST /api/knowledge/pages/:id/actions`（幂等） | body：`scope`、`workspace_id?`、`action: archive\|restore\|delete`、`expected_revision: int ≥1`、`actor` | `KnowledgePage`。archive/restore 重写 front matter `status`；**delete 撤文件**（删除 `Docs/<slug>.md`，软删即文件消失，不可寻址） | 400 未知操作；404；409 `KNOWLEDGE_REVISION_CONFLICT` / `KNOWLEDGE_STATE_CONFLICT` / `KNOWLEDGE_FILE_CONFLICT`（前置：archive←active、restore←archived、delete←active\|archived） | knowledgeRoutes.ts |
| `POST /api/knowledge/pages/:id/rename`（幂等；P2-04 M10） | body：`scope`、`workspace_id?`、`expected_revision: int ≥1`、`new_slug: string`（1-200，同 create 规则）、`actor` | 改名后的 `KnowledgePage` + `old_slug` + `rewritten: [{ dir, file_name, page_id, slug }]`（全库扫描重写 `[[old]]→[[new]]` 的文件清单，含 alias/heading 形态与页嵌入；id 不变；跨目录只在目标区无同名页时重写）。目标区已有自己的同名页时不改写（指向不归本页管） | 400 校验；404；409 `KNOWLEDGE_REVISION_CONFLICT` / `KNOWLEDGE_EXISTS`（新 slug 已占用）/ `KNOWLEDGE_STATE_CONFLICT`（归一后相同）/ `KNOWLEDGE_FILE_CONFLICT` | knowledgeRoutes.ts |
| `GET /api/knowledge/resolve` | `ref`（完整 id / ≥8 位 id 前缀 / slug）、`scope?`=`workspace\|common\|both`（缺省 both，需 `workspace_id`）；`knowledge:<uuid>` 去掉前缀后按 uuid 解析（输入别名兼容） | 200 `{ state:'resolved', id, title, scope, workspace_id, slug, status, revision, link, redirect_to:null }` | 404 `KNOWLEDGE_NOT_FOUND` / 403 `KNOWLEDGE_SCOPE_FORBIDDEN`（跨范围/跨工作区，**不回显标题**）/ 409 `KNOWLEDGE_REF_AMBIGUOUS`（附 `details.candidates`，**不猜第一条**；同 slug 在 workspace 与 common 都命中时 409）/ 410 `KNOWLEDGE_DELETED` | knowledgeRoutes.ts |
| `GET /api/knowledge/find-source` | `path`（必填，精确匹配 `sources[].locator` / `content_hash` / `source_id`）、`scope?`（默认 both，需 `workspace_id`） | 200 `{ path, items: [{ id, slug, title, scope, workspace_id, revision, status, link }] }` | 400 校验 | knowledgeRoutes.ts |

**MCP `page_id` 短前缀（MCP 简化 C）**：`read_knowledge` / `revise_knowledge` / archive / restore 的 `page_id` 传 8+ 位十六进制前缀时，先走 `GET /api/knowledge/resolve` 解析成完整 id 再调详情/写端点；完整 UUID 直接透传，<8 位由本地 `INVALID_ARGUMENT` 拒绝，零请求。四态映射保持既有错误码：`KNOWLEDGE_REF_AMBIGUOUS` → `INVALID_ARGUMENT`（message 含候选清单）、`KNOWLEDGE_DELETED` → `KNOWLEDGE_DELETED`、`KNOWLEDGE_INVALID` → `KNOWLEDGE_INVALID`、跨范围 → `KNOWLEDGE_SCOPE_FORBIDDEN`。

| `GET /api/knowledge/reconcile` | query：`scope: common\|workspace\|both`、`workspace_id?`（`workspace`/`both` 必填，`common` 禁止）；未知 query 键 strip | 200 `{ scope, workspace_id, checked, valid, issues: [{ fileName, kind, detail, suggestion?, docs_dir }], stale_tmp: [{ name, docs_dir }], stale_locks: [{ name, docs_dir }], docs_dirs: string[], duration_ms }`。`kind` ∈ `front_matter` / `file_name_mismatch` / `duplicate_id` / `content_hash` / `missing_link_target`。`scope=both` 跨两目录合并 issues、计数相加 | 400 缺 `workspace_id` / `common` 带 `workspace_id`；404 工作区不存在 | knowledgeRoutes.ts |

#### 普通项目文档只读来源索引（KB-DOC-SOURCES-S，`knowledge/sourceIndex.ts`）

索引 `<workspacePath>/Docs/**/*.md`（普通项目文档；**不并入** `.agentboard/Docs` managed 知识页，互不写）。只收普通 `*.md`：跳过隐藏项、symlink/junction、非 `.md`；`mtime+size` 未变不重读；每次请求前差量刷新（索引非事实源）。只读：无写副作用，不提供 revise/rename/delete。`workspace_id` 必须对应真实工作区，Docs 根由服务端从工作区行推导，**不接受客户端传绝对路径**。

`DocSource`：`{ id, workspace_id, rel_path, title, bytes, mtime_ms, content_hash }`——`id` = `sha256(rel_path)` 前 16 位十六进制（路径变才变，内容变不变）；`rel_path` 为 POSIX 相对路径；`title` = 正文首个 H1，无则文件名去 `.md`；`content_hash` = `sha256(文件内容)`。

| 方法 路径 | 请求 | 响应 | 错误 | 源 |
| --- | --- | --- | --- | --- |
| `GET /api/knowledge/sources` | query：`workspace_id`（必填）、`q?`（可选；非空时按标题+正文检索，与 `/search` 同一套 trigram+bm25 相关度：≥3 码点 trigram，1–2 码点子串；空串/缺省 = 全量列表按 `rel_path` 排序）、`limit? 1-200`（默认 50）、`offset? 0-1000000`（默认 0）；未知 query 键 strip | `{ items: DocSource[], total, limit, offset }`；`total` 为检索/全量命中总数（分页前），`items` = `all.slice(offset, offset+limit)` | 400 校验失败；404 `WORKSPACE_NOT_FOUND`（工作区不存在） | knowledgeRoutes.ts |
| `GET /api/knowledge/sources/detail` | query：`workspace_id`（必填）、`id`（必填，`/sources` 返回的 `id`） | `{ source: DocSource, body_md: string }`；`body_md` 为文件全文。读取前按 realpath 复核：候选路径与 realpath 目标都必须严格位于真实 Docs 根内、扩展名 `.md`、普通文件 | 400 校验失败；404 `WORKSPACE_NOT_FOUND`；404 `KNOWLEDGE_SOURCE_NOT_FOUND`（未知 `id`，或读取前文件被删除/替换为指向根外的 symlink/junction/非普通文件——统一 404，**不回显绝对路径**） | knowledgeRoutes.ts |

#### 项目文档只读合并进知识视图（卡 572e632d）

`<workspacePath>/Docs` 下的普通 `*.md` 在 `scope=workspace|both` 时作为**只读项目文档**并入知识库读路径，与 `.agentboard/Docs` managed 知识卡（`source_kind:'managed'`）区分：项目文档 `source_kind:'project_doc'`、`path:'Docs/<rel_path>'`（POSIX）、`scope:'workspace'`、`status:'active'`、`revision:1`、`title` 取正文首个 H1（缺省文件名去 `.md`）、`slug` 为 Docs 相对路径去 `.md`（保留子目录斜杠）、`id=sha256('docs\n<rel_path>')` 前 16 位（与 `/sources` 来源 id 一致）、`created_at/updated_at=mtime_ms`。`scope=common` 不含项目文档；工作区根目录其它 `.md` 不提升。

- `/pages`：项目文档行与 managed 行合并，按 `updated_at desc, id asc` 排序，统一 `offset/limit/next_offset`；`status=active|all` 才含项目文档（`archived/deleted` 不含），`invalid_only` 仅 managed。
- `/search`：项目文档命中沿用 managed 口径（≥3 码点 trigram+bm25 负值；1–2 码点 title 命中 `score=-1`、body 命中 `score=0`），合并按 `score` 升序、同分保持既有顺序；无项目命中时保持旧 managed 排序与 `X-Knowledge-Truncated` 口径。项目命中额外带 `source_kind`、`path`。
- `/pages/:id`：项目文档返回 `body_md`、`sources: []`、`link_info` 与反链/出链/未解析统计。
- `/resolve`：managed 四态未命中后兜底项目文档，支持 `knowledge:<id>`、≥8 位 id 前缀、slug（剥 `Docs/` 前缀与 `.md`）；歧义 409 `KNOWLEDGE_REF_AMBIGUOUS`。
- `/backlinks`、`/unresolved`：支持项目文档 id 与引用；managed 与项目文档互链双向合并（同一源页只一行）。
- `/graph`：项目文档成为页节点，managed↔项目文档互链生成 link 边（双向合并为一条边、weight 求和，与既有图语义一致）。节点带来源标记：项目文档节点 `source_kind:'project_doc'` 且 `path:'Docs/<rel_path>'`，managed 页节点 `source_kind:'managed'`，合成节点（tag/attachment/unresolved）缺省。
- 写入口只有 `PUT /api/knowledge/sources/detail`（body `workspace_id/id/body_md/expected_mtime_ms`）；其它知识写端点不作用于项目文档。
- Magpie 插件兼容：项目文档 `score` 恒 `<=0`，`link_info.markdown` 为 `[项目文档：<title>](knowledge:<id>)`（managed 仍为 `[知识卡：...]`），`knowledge:<id>` 必须 resolve 成功。

> `link` 形状（show / search / resolve / 列表同源产出）：`{ id, scope, workspace_id, slug, ref: "knowledge:<uuid>", markdown: "[知识卡：标题](knowledge:<uuid>)", text }`。**新引用的输出口径是 `[[wikilink]]`（`kb knowledge link` 默认）**；`knowledge:<uuid>` 保留作稳定标识（改名不变）。

**P2-04 兼容层与写语义（M5/M10/M11）**：

- **page_commit 退役（BORROW-5.1 随文件事实源退出）**：`POST /pages`、`PUT /pages/:id`、`POST /pages/:id/actions` 的响应里 `page_commit` 仅作兼容形状（`{ path, relative_path, committed: false, commit: null, reason, skipped: true }`），**客户端不读取、不报警**；写文件成败即端点成败（工作区页带标记、common 页为 `null`）。历史上「快照没进 git 即失败」（KB-SNAP-SILENT exit 1）语义同步删除。
- **CAS 基线**：`expected_revision` 比对的是 front matter `revision`（文件真值，锁内直读），不再是库内行 revision；旧值 → 409 `KNOWLEDGE_REVISION_CONFLICT`（details `current_revision`），CLI 退出码 2。
- **rename（M10）**：唯一合法的 slug 变更入口是 `POST /pages/:id/rename`（`kb knowledge rename`）——原子换文件 + 全库扫描批量重写 `[[old]]→[[new]]`（`[[a|b]]` / `[[a#h]]` / `[[a#h|b]]` / 页嵌入 `![[a]]` 形态都跟随；代码块/行内代码不重写；`![[x.png]]` 附件不重写），页面 `id` 不变，被重写引用的文件仅更新正文与 `content_hash`、revision 不动。**直接改文件名（手动 rename 文件）→ reconcile 报「slug 与文件名不一致」（`file_name_mismatch`）冲突，由人裁决**。
- **双轨引用**：历史正文里的 `knowledge:<uuid>` 引用**不批量改写**，web 渲染与 resolve 输入别名照常解析到同一页；新产出引用一律 `[[wikilink]]`（M5）。


### 11.1 CLI 对应命令（`kb knowledge *`，`packages/cli/src/commands/knowledge.ts`）

数据源随文件事实源切换（P2-04）：`list/show/search` 读文件扫描（经 REST，响应形状不变）；`create/revise/action` 的 `--expected-revision` 比对 front matter `revision`；`--stdin`/`--sources-file`/`--evidence-file`/`--domain`/`--category`/`--landed` 参数面不变；`resolve/find-source` 保留（`find-source` 扫 front matter `sources[]`）；`link` **默认输出 `[[wikilink]]`**（`--format wikilink|token|markdown|plain`）；`action delete` 撤文件；新增 `rename`；新增 `reconcile`（只读报告，`--scope` 缺省 workspace、`--raw-json` 出完整响应；有冲突 exit 0，冲突本身不是命令失败）。

| 端点 | CLI | 必填 | 备注 |
| --- | --- | --- | --- |
| `GET /api/knowledge/search` | `kb knowledge search <query>` | `<query>` | `--scope both` 默认；`--limit` 1-20 |
| `GET /api/knowledge/pages` | `kb knowledge list` | 无（`--scope` 可省略：缺省 workspace 并按 cwd 解析当前工作区，可用 `--workspace` 覆盖；显式给时必须是 workspace\|common，非法值 exit 1） | 默认 agent-v1 每页一行，有下一页时打印 `NEXT <offset>`；`--raw-json` 输出完整分页响应 |
| `GET /api/knowledge/pages/:id` | `kb knowledge show <page-id>` | 无（`--scope` 可省略，省略时先 `resolve` 再取页） | `--history` 输出空历史（单页历史已退役）；显式 `--scope` 时行为与旧版一致 |
| `POST /api/knowledge/pages` | `kb knowledge create` | `--scope`、`--title`、`--slug`、`--domain`（必填）、`--stdin`、`--sources`/`--sources-file`、`--evidence`/`--evidence-file` | 缺项一次列全；字段级中文报错 |
| `PUT /api/knowledge/pages/:id` | `kb knowledge revise <page-id>` | `--scope`、`--expected-revision`、至少一个改动字段 | revision 冲突 / 文件冲突退出码 2 |
| `POST /api/knowledge/pages/:id/actions` | `kb knowledge action <page-id> <action>` | `--scope`、`--expected-revision` | `action` ∈ `archive\|restore\|delete`；delete 撤文件不可逆 |
| `POST /api/knowledge/pages/:id/rename` | `kb knowledge rename <page-id> <new-slug>` | `--scope`、`--expected-revision` | 全库重写 `[[old]]→[[new]]`（含 alias/heading 形态），id 不变；文本输出重写文件清单；409 → exit 2 |
| `GET /api/knowledge/resolve` | `kb knowledge resolve <ref>` | `--scope` 可省（默认 both） | 退出码 404→1、409/403→2 |
| `GET /api/knowledge/find-source` | `kb knowledge find-source <path>` | `--scope` 可省（默认 both） | 只读反查 front matter `sources[]` |
| `GET /api/knowledge/reconcile` | `kb knowledge reconcile` | 无（`--scope` 缺省 workspace，按 cwd 解析；`both` 需 `--workspace`） | **只读**，不改任何 `.md`；文本模式 `N 页检查完成，M 处冲突` + 逐条 `[kind] slug / 文件 / 详情 / 建议`，无冲突打印 `（无冲突）`；有冲突仍 exit 0（冲突不是命令失败）；`--raw-json` 输出完整响应 |

create 最小用法（PowerShell 复制可用；`sources.json`/`evidence.json` 见 `kb knowledge create --help`）：

```powershell
Get-Content body.md -Raw | kb knowledge create --scope common --title '缓存策略' --slug cache-policy --domain knowledge --stdin --sources-file sources.json --evidence-file evidence.json
kb knowledge show <page-id> --scope common
Get-Content body.md -Raw | kb knowledge revise <page-id> --scope common --expected-revision 1 --stdin --title '缓存策略 v2'
kb knowledge action <page-id> archive --scope common --expected-revision 2
kb knowledge rename <page-id> cache-policy-v2 --scope common --expected-revision 3
kb knowledge link cache-policy --scope common   # 默认输出 [[cache-policy]]；--format token 取 knowledge:<uuid>
```

`--sources[].content_hash` 取文件 sha256：`(Get-FileHash README.md -Algorithm SHA256).Hash.ToLower()`；或用 `--hash-from-file <source_id>=<path>`（可重复）自动按 source_id 精确回填，未匹配/文件不存在退出码 1 并点名。`captured_at` 取 `[DateTimeOffset]::Now.ToUnixTimeMilliseconds()`。

`--sources-file` / `--evidence-file` 读文件时先按字节剥 UTF-8 BOM 再 `JSON.parse`，命中时 stderr 打印「检测到 UTF-8 BOM，已剥离后解析」。

`--domain`（知识领域：accounts/knowledge/board/chat/ui/infra，create/import 必填）与 `--scope`（页归属：workspace/common）是两个独立维度，互不替代；示例 `--scope common --domain infra`。

`import`（M11 语义反转）与 `export-legacy` 见 §18 与对应 `--help`：import 把外部 md 规范化为 `Docs/<slug>.md` 并补齐 front matter；`page_commit` 相关输出（KB-SNAP-SILENT / KB-SNAP-IMPORT）已整体删除，写文件成败即命令成败。

### 11.1a CLI 默认输出（agent-v1）

- 模式选择：默认 agent-v1；全局 `--raw-json` 输出完整 JSON；`KB_OUTPUT=legacy` 恢复迁移前文本，且 `--raw-json` 优先。`--raw-json` 可放在子命令前或后。
- agent-v1 结果写 stdout，协议编码为 UTF-8/LF；命令定义记录类型与字段顺序，不插入 ANSI 颜色或列宽填充。
- 标准记录行与列表行以 ` | ` 分隔字段。字段值中的反斜杠、竖线、TAB、CR、LF 分别转义为 `\\`、`\|`、`\t`、`\r`、`\n`；null、undefined、空字符串写为 `-`。独立汇总行（如 `STATS`）按该命令列出的字段名与顺序输出。
- 列表格式为 `<KIND> <count>` 头、记录行、可选 `NEXT <offset>`。`list-tasks` 行字段依次为 id/title/status/priority/parent/owner/labels/comment_count；`next` 行字段为 id/title/status/priority/parent；知识页行为 id/slug/title/revision/landed；变更日志行为 id/type/issue_id/title。`STATS` 单行字段依次为 workspace、五个内置状态计数、无主、被阻塞、总数。
- 长度块格式为 `<SECTION> <Unicode code point 数>`、LF、未转义的原文内容、LF；长度按 Unicode code point 计，不含块尾分隔 LF。`show` 依次输出 `ISSUE`、`TITLE`、`META` 记录，`DESC` 长度块，`STATE` 记录、决策与子卡进度、评论数量行和 `COMMENT` 长度块；知识页详情用 `PAGE` / `TITLE` / `SLUG` / `META` 记录与 `BODY` 长度块。
- 默认错误写 stderr，格式为 `ERROR <code> <message>`（agent-v1 统一机器可匹配标记）；错误消息中的 TAB、CR、LF 转义为 `\\t`、`\\r`、`\\n`。标准运行期错误在 `--raw-json` 模式写 stdout JSON error envelope（stderr 保持空，计数用 JSON 的 error.code）；`KB_OUTPUT=legacy` 模式错误行与命令用法错误统一 `KBERR: ` 前缀。命令用法错误仍写 stderr。退出码不变。
- `KB_METRICS=1` 时在 stderr 追加 `[kb] cmd=<顶层命令名> out=<stdout UTF-8 字节数>B lines=<行数>`，不污染 stdout。

### 11.1b CLI `--raw-json` 完整 JSON 输出形状（KB-CLI-3c，契约 knowledge:bb929054-1d44-4542-bb96-4530e42b0546）

- **列表类命令**（`list-tasks` / `list-spaces` / `knowledge list` / `changelog list` / `status ls` / `dep ls` / `accounts list`）→ `{ "items": [...], "next_offset": number | null }`；空结果是 `{"items": [], "next_offset": null}`，两个字段都出现，不省略。`dep ls` 的四组视图（blockers / blocked / related / duplicate）摊平成一条 `items`，每项多一个 `direction` 标明方向。`list-spaces --current` 同为该信封，`items` 恰为 1 条（不是裸数组）。`knowledge list` 额外带 `invalid_count: number` 与 `invalid: { slug, file_name, issues: string[] }[]`（K3：只列「文件存在但校验失败」的坏页，坏页不进 `items`；`--invalid` 时 `items` 恒空）。
- `list-spaces` 默认只列活跃区；`--include-archived` 请求 `include_archived=true`，文本与 agent-v1 输出增加 `archived_at` 列，JSON 原样保留服务端字段。`--current` 命中归档目录时默认报错并提示 `--include-archived`；显式带该参数后回显归档工作区。
- **非 `items` 信封的特例**：`decisions` → `{ decisions: [...], counts: {...}, capabilities: {...} }`。它不是分页列表（`limit ≤ 500`、无游标），`counts` 是跨区逐区之和，改造成 `items` 会丢载荷且破坏 `apps/server` 与 CLI 的既有 shaping（`packages/cli/src/commands/decision.ts` 逐条覆写 `capabilities`，N3-05）。复算用 `.decisions.length`，不要用 `.items.length`。同形的还有 `knowledge search` / `knowledge revisions` / `changelog list`——它们本就返回分页视图并原样透传。
- **单对象命令**（`show` / `claim` / `done` / `close` / `settings` / `knowledge show` / `decision` / `changelog show` / `workspace-db *`）→ 对象直出，不套 `items`。
- 服务端本就返回 `{ items, next_offset }` 的分页视图（`knowledge search`、`knowledge revisions`、`changelog list`）原样透传，`next_offset` 缺省补 `null`；`decisions` 透传的是它自己的 `{ decisions, counts, capabilities }`（见上一条特例）。
- stdout 只放 JSON；提示/警告一律走 stderr。精确计数示例（兼容 PowerShell 管道可能带入的 UTF-8 BOM）：`kb list-tasks --raw-json | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8').replace(/^\uFEFF/, '')).items.length"`。
- 输出体积观测（ARCH-06，环境变量 `KB_METRICS`）：设为 `1` 时命令结束前向 **stderr** 追加一行 `[kb] cmd=<顶层命令名> out=<写入 stdout 的 UTF-8 字节数>B lines=<行数>`；`0`/未设完全不输出。该行只走 stderr，不污染 `--raw-json` 文档，不改变退出码；嵌套命令取顶层名（如 `kb knowledge search` → `knowledge`）。

### 11.2 CLI 退出码表（`kb --help` 末尾同源，`index.ts` `EXIT_CODE_HELP`）

| 码 | 含义 | 典型命令与实测 |
| --- | --- | --- |
| 0 | 成功（`--help` / `--version` 同样 0） | `kb --version` / `kb done …` |
| 1 | 参数或用法错误、服务端非冲突错误（400/404/500）、看板服务不可达；命令未改动数据。含 `kb dep` 的「任务不存在」（`NOT_FOUND` / `TASK_NOT_FOUND`）与 `kb answer` 的 403 `DECISION_HUMAN_ONLY` | `kb done <不存在 id>` → `任务不存在`；`kb dep add <不存在 id> <前置>` → `任务不存在或不属于该工作区`；`kb answer <决策> --option 1`（agent 身份）→ `仅人类可回答决策…`；`kb delete-issue <id>` 缺 `--yes` → 只回显标题/状态、不发 DELETE；`kb delete-space <空间>` 缺 `--yes` → 只回显名称/路径；`kb nope` → `unknown command` |
| 2 | 冲突，命令未改动数据：占用（`已被 <agent> 占用`）/ `未被占用` / 非当前占用者 / 状态不可领取 / 决策锁（`DECISION_LOCKED`）/ 知识页 revision 冲突与文件冲突（`KNOWLEDGE_FILE_CONFLICT`：外部编辑、改名 slug 冲突、锁等待超时）/ 幂等键复用 / 删除被阻塞（占用中、含子任务、仍有知识页或运行中会话）/ 任务 id 前缀多命中 / **结构环（`DEPENDENCY_PARENT_CYCLE`）** | `kb claim <已被占>`、`kb claim <待验收>`、`kb claim <有 open 决策的卡>`、`kb done <未占用>`、`kb delete-space <有知识页> --yes`、`kb dep add <子卡> <其祖先>`、`kb knowledge rename <页> <已占用 slug>` |
| 3 | `kb dep` 与待决策族（`kb ask` / `kb answer` / `kb ask-extend`）专用：依赖或决策参数错误（自环 / 跨工作区 / `VALIDATION_ERROR` / 选项不足 / 非法 grace 或 seconds） | `kb dep add <id> <同一 id>` → `不能依赖自身…`；`kb ask <id> --grace abc` → 参数非法 |
| 4 | `kb dep` 专用：依赖边不存在（仅 `dep rm`） | `kb dep rm <id> <无该边的前置>` → `依赖边不存在…` |
| 5 | `kb done` / `kb finish` 专用（KB-FIX-CLI-4）：done 已生效（状态→待验收；`--close` 时→已关闭）但自动提交未完成（`NO_BASELINE` / `COMMIT_FAILED` / `ZERO_HIT` / `NO_SCOPE` / `PARALLEL_UNDECLARED`） | `kb done <id> --scope __no_such_dir__ --no-changelog`（mock 回 not-committed）→ 完整回执后退出 5 |

**`kb done` 退出码例外（GIT-OBSERVABLE，卡 9fa0d16f；KB-FIX-CLI-4 起改 5）**：done 已生效（状态→待验收；`--close` 时→已关闭）但自动提交未完成时，CLI 把「未提交 + 原因 + 可照抄补救命令」写 stderr 并以 **5** 退出；`--raw-json` 仍只输出单个 issue JSON（读 `git_commit.status/reason`），不改变 stdout 结构。agent-v1 记录行带 `pending=<n|->`（git_commit.pending 长度），`git_commit.note` 非空时输出 `COMMIT_NOTE <码点数>` 长度块（claim 前已脏文件的强制提交清单因此可见）。`git_commit.status='unavailable'`（未装 git / 非仓库 / 仓库损坏）只警告、退出码 0。**纯看板任务用 `kb done --board-only`（MCP `board_only: true`）只提交看板快照**；未声明业务 scope 的普通 done 同样只提交 `.agentboard/snapshot`、`.agentboard/.gitignore`、`.agentboard/README.md`。`done --close` 遇到阻断性提交缺口会**跳过 close**（退出码 5），修复后执行 `kb close <id>`。`--close-record` 的 changelog 已创建而 done 请求被 4xx 拒绝时自动删除该日志（stderr「close-record 已回滚」）；done 无响应/5xx 时保留日志并给手工删除命令。
受影响面：仓库内 `scripts/` 没有解析 `kb done` 退出码的脚本；需要改判的是外部编排（把 `kb done` 放在 `&&` 链里、或把退出码 0 当作「工作树已干净」的 cron / CI / agent 工作流）——改为读 `git_commit.status`。MCP 工具直连 REST（`apps/mcp/src/tools/tasks.ts`），不经 CLI，退出码不变，可直接使用新增的 `git_commit` 字段。

约定：原因一律写 stderr（`kb done` 的自动提交警告可多行，含补救命令）；`--raw-json` 只改 stdout 结构，不改退出码。`done` 的「占用 2」与「参数 2」都以 2 上报，区别在文案（`未被占用：如需推进请先 kb claim…` vs 参数错误列表），脚本只按 2 判「当前不可完成」即可。

**`kb done` 收尾选项与变更日志门禁（SK-05）**：`--close-record`（CLI 先写一条带本卡 `issue_id` 的 changelog，再 done，子步骤失败不落 done）、`--no-changelog`（显式声明没有用户可见变更，与 `--close-record` 互斥）、`--board-only`（纯看板任务只提交看板快照，与 `--scope` / `--all` 互斥）、`--all`（显式纳入全部未提交改动）。CLI 调 `POST /api/issues/:id/done` 时带 `client:'cli'` 与 `changelog_ack`（`--close-record` / `--no-changelog` 时为 true）。不带 ack 时服务端按顺序检查：请求里的 `changelog_id`（不存在 → 400 `CHANGELOG_NOT_FOUND`）、库中 `issue_id=本卡` 且 claim 之后创建的日志；都不满足 → 400 `CHANGELOG_ACK_REQUIRED`（CLI 退出码 1，done 未执行、状态不变）。先写日志走 `kb changelog create --issue <卡 id> --title … --type 修复 --stdin`。MCP 对应 `create_changelog` 的 `issue_id`、`complete_task` 的 `changelog_id` / `skip_changelog`。

## 12. WebSocket 事件（`/ws`，`packages/shared/src/types.ts:73-82`）

单行 JSON 广播给全部 OPEN 客户端；连接时不推快照，初始态经 REST 拉取（`hub.ts:20`）。

| type | 载荷 | 触发时机 |
| --- | --- | --- |
| `issue.changed` | `{ issue: Issue }` | 任务创建、PATCH、claim、done/fail/release、派发占用后 |
| `issue.deleted` | `{ issue_id, workspace_id }` | DELETE /api/issues/:id |
| `comment.added` | `{ comment: IssueComment }` | 任意新评论落库（手动评论、done notes、fail reason、release 评论、重启恢复 system 评论）；同一事务内先于 issue.changed |
| `clis.changed` | `{ clis: CliInfo[] }` | 服务启动探测完成后一次（`index.ts:67`）；运行期无刷新端点 |
| `knowledge.changed` | 无载荷 | 知识页写端点成功后（POST /pages、PUT /pages/:id、POST /pages/:id/actions、POST /pages/:id/rename、POST /pages/import）；前端失效知识列表/星图/详情缓存 |

已下线事件（f339eb31 / 53f0fe3c，不再广播且已从 `WsEvent`/`ServerWsEvent` 联合类型移除）：`session.changed`、`session.deleted`、`session.event`、`session.runtime`、`session.paused`、`session.resumed`、`session.plan`、`session.usage`、`session.turn`、`session.approval_request`、`message.added`、`team_update`、`account.notice`。当前 `ServerWsEvent = WsEvent | DecisionEvent`（`packages/shared/src/types.ts`）。

## 13. 枚举汇总

| 枚举 | 取值 |
| --- | --- |
| IssueStatus | `待规划 \| 进行中 \| 待验收 \| 已关闭`（types.ts:1） |
| Priority | `低 \| 中 \| 高`（types.ts:2） |
| ModelInfo.source | `probed \| static \| manual`（types.ts:72） |
| Message.role | `user \| assistant \| event \| error`（types.ts:66） |
| CLI id（CliInfo.id） | `codebuddy \| codex \| opencode \| dsh`（adapters/src/index.ts:14） |

状态流转：issue 由 claim（→进行中）/done（→待验收）/fail、release（→待规划）驱动；PATCH 可直接改 status，但占用中禁改。~~session 由轮次生命周期驱动~~（SessionStatus / SessionTurnState / TurnStepState 枚举已随 f339eb31 从 shared 移除，session 表历史行状态不再变化）。

## 14. accounts —— 已下线（53f0fe3c）

`/api/managed-accounts*`、`/api/account-operations*`、`/api/cli-accounts*`、`/api/managed-account-capabilities`、`/api/accounts/import-credentials`、`/api/checkin-authorizations*`、`/api/checkin-runs*`、`/api/travel-recoveries` 与账号 provider / operationRunner / vault 装配已全部移除：请求一律 404 `NOT_FOUND`，WS 不再广播 `account.notice`。历史库表（managed_account / account_operation / checkin_* / cli_account / workbuddy_travel_round 等）与 shared 的 `PublicManagedAccount` / `AccountOperation` / `CheckinAuthorization` / `CheckinBatch*` / `AddAccountSession*` 类型保留，仅供历史数据读写与快照兼容（`db/repos/managedAccount.ts` 等只读引用）。











## 14b. 额度与余额 —— 已下线（53f0fe3c）

`GET /api/managed-account-quotas`、`GET /api/cli-account-quotas` 与 `quotaService` / `QuotaResult` 类型已移除（404）；DeepSeek/OpenCode Go/Codex/Command Code 取证细节随实现删除，历史取证记录见 `Docs/research/accounts/`。



## 14c. 添加账号 —— 已下线（53f0fe3c）

`/api/add-account-protocols`、`/api/add-account-sessions*` 与账号授权 provider（device grant / PKCE / 回调监听）已移除（404）。`add_account_session` 表与 `AddAccountProtocol` / `AddAccountSession*` 类型保留作历史数据兼容（`db/repos/addAccountSession.ts`）。

## 14d. 无痕打开授权地址 —— 已下线（53f0fe3c）

`POST /api/browser/open-incognito` 与 `services/browser/openIncognito.ts` 已随账号授权向导移除（404）。

## 15. system（`/api/system`，systemRoutes.ts，SYSTEM-RESTART）

服务自重启，供设置页「重启服务器」按钮调用。**无鉴权**，因此只允许本机回环地址触发（`req.ip` ∈ `127.0.0.1` / `::1` / `::ffff:127.0.0.1`，本项目无反向代理，不读 `X-Forwarded-For`）。

| 方法 路径 | 请求 | 响应 | 错误 | 源 |
| --- | --- | --- | --- | --- |
| `POST /api/system/restart` | 无 body | `202 { restarting: true, old_pid, new_pid, log_path, started_at }`；新进程 stdout/stderr 重定向到 `log_path`；**先回 202**，再延迟约 200ms 关闭监听，轮询 `/api/version`（≤15s，须由 `new_pid` 应答）确认接管后才退出旧进程；不健康则重新监听并继续服务（前端据 `pid !== new_pid` 显示「已回退」） | 403 `RESTART_FORBIDDEN`（非回环）；409 `RESTART_PORT_CONFLICT`（目标端口被其它进程/另一个看板实例占用——未重启，旧进程继续服务，日志留「重启已拒绝」一行）；500 `RESTART_ENTRY_MISSING`（入口脚本不存在）/ `RESTART_SPAWN_FAILED`（新进程 spawn 失败——旧进程继续服务，监听未动）；503 `RESTART_UNAVAILABLE`（当前装配未启用重启，仅测试/非生产） | systemRoutes.ts |

顺序：回环校验 → 目标端口前置检查（409 时不动旧进程）→ 入口存在性 → `spawn`（`detached` / stdout+stderr 重定向到 `log_path` / `unref`）并等 `'spawn'` 事件 → 回 202 → 200ms 后 `server.close()` 停监听 → 轮询 `/api/version`（≤15s，须由 `new_pid` 应答）→ 健康则 `process.exit(0)`，不健康则重新 `listen()` 继续服务并写日志。新进程启动时对 `EADDRINUSE` 以 250ms 间隔重试最多 20 次（等旧进程让出端口）。

## 16. voice（`/api/voice`，voiceRoutes.ts，VOICE-1）

本地语音模型管理。候选清单在 `packages/shared/src/voiceModels.ts`（前后端共用），**不预置、绝不自动下载**：只有显式 `POST .../download` 才发起网络请求。模型目录 `dirname(db)/models/<model-id>/`（容器只挂 `/data`）；下载写 `model.bin.part`，完成后写 `model.meta.json` 再原子改名 `model.bin`；`sha256` 边下边算，不符则保留 `.part`。

| 方法 路径 | 请求 | 响应 | 错误 |
| --- | --- | --- | --- |
| `GET /api/voice/models` | — | `{ models: VoiceModelStatus[] }`；每项 `{ id, name, languages, streaming, note, dir, bytes_total, state, downloaded_bytes, present_files, missing_files, sha256_verified, error, error_message }`，`state ∈ not_downloaded / downloading / verifying / downloaded / failed` | — |
| `POST /api/voice/models/:id/download` | 无 body | `202 { model_id, task_id, reused, state }`；**按文件下载**（HF `resolve/<revision>/<path>`，先写 `<file>.part` 再原子改名）；同 id 重复调用**幂等复用**进行中的任务（`reused: true`、`task_id` 相同）；已下载完成同样 202（`state: downloaded`）；重试时**只补缺失/失败的文件**（已就绪文件跳过） | 404 未知模型；409 `VOICE_MODEL_URL_MISSING`（候选未配置 HF 仓库）/ `VOICE_MODEL_INCOMPLETE`（必需文件清单为空） |
| `GET /api/voice/models/:id/progress` | `?poll=1` 走一次性 JSON | SSE（`text/event-stream`）逐条 `data: { model_id, task_id, state, bytes, total, current_file, error, error_message }`（`bytes` 是**各文件总字节聚合**，`current_file` 为正在下载的文件），到 `downloaded` / `failed` 自动 `end`；`?poll=1` 返回同一结构 | 404 未知模型 |
| `DELETE /api/voice/models/:id` | — | `{ deleted: true, freed_bytes }`，删掉整个 `models/<id>/` | 404 未知模型；409 `VOICE_MODEL_BUSY`（该模型正在下载） |

### 聊天图片投递的适配器支持矩阵（CHAT-IMG-ADAPTER）—— 已下线（f339eb31）

`POST /api/sessions/:id/messages` 与 `services/imageDeliveryHint.ts` 已随会话运行时移除（404）。适配器图片入参实测记录保留在 `Docs/research/`；`GET /api/clis` 的 `supportsImageInput` / `imageInputSource` 能力字段仍由 `packages/adapters` 提供。

### 识别会话（VOICE-2，`services/voiceSessions.ts`）

| 方法 路径 | 请求 | 响应 | 错误 |
| --- | --- | --- | --- |
| `POST /api/voice/session` | `{ model_id?, language? }`（`language` 形如 `zh-CN`，归一成 `zh`；缺省取第一个已下载模型、语言 `zh`） | `201 { session_id, sample_rate: 16000, model_id, language, state, queue_position }` | 409 `VOICE_MODEL_MISSING`（没有已下载模型——**此时不加载原生模块**）/ `VOICE_LANGUAGE_UNSUPPORTED`（模型不支持该语言）/ `VOICE_MODEL_NOT_STREAMING`（非流式模型）/ `VOICE_MODEL_INCOMPLETE`（模型目录缺 encoder/decoder/joiner/tokens） |
| `WS /api/voice/session/:id` | 上行**二进制帧**：16kHz 单声道 **Float32 小端**（4 字节/采样，一帧任意长度）；文本帧 `{"type":"end"}` 等价于 stop | 下行 JSON：`{ type: 'state', state }`、`{ type: 'queued', position }`、`{ type: 'partial', text }`、`{ type: 'final', text, frames, reason }`、`{ type: 'error', code, message }` | 未知会话 → `error VOICE_SESSION_NOT_FOUND` + close 1008；重复连接 → `VOICE_SESSION_BUSY` |
| `POST /api/voice/session/:id/stop` | 无 body | `{ session_id, text, frames, state: 'ended' }`（WS 不可用时的回退路径） | 404 会话不存在 |

- 识别器**串行**（并发上限 1，`maxConcurrency` 可配）：同一时刻只有一个会话在跑，其余收到 `queued` 事件并带排队位次；前一个结束后自动 `state: running`。
- 会话空转 **15s** 自动结束（`idleTimeoutMs` 可配），下行最后一条是 `final` 且 `reason: 'idle'`。
- 原生模块 `sherpa-onnx-node` **延迟加载**：只有「模型已下载 + 真正要开流」时才 `import()`；无模型时创建会话直接 409，进程启动不碰原生模块。

下载错误码：`VOICE_DOWNLOAD_FAILED`（网络/HTTP 错误）、`VOICE_NO_SPACE`（`statfs` 预检剩余空间不足，未发请求）、`VOICE_CHECKSUM_MISMATCH`（该文件 sha256 不符——**删掉该文件的 `.part`，其它已成功文件保留**，重试只补这一个）、`VOICE_MODEL_INCOMPLETE`（必需文件缺失或校验不通过，不标 `downloaded`）。

校验强度：`encoder/decoder/joiner/model.int8.onnx` 按 HuggingFace LFS sha256 校验（值固定写在 `packages/shared/src/voiceModels.ts`，revision 已 pin 到具体 commit）；`tokens.txt` 上游只发 git blob、**没有 sha256**，采用**弱校验**（字节数相等 + 内容非空 + 首行含空格或 `<`，见 `weakFileLooksValid`）——弱校验只挡明显损坏/占位文件，不是密码学校验。`model.meta.json` 里逐文件记 `verified: 'sha256' | 'weak'`。

## 17. 设备身份与安全快照 —— 已下线（53f0fe3c）

`services/accounts/deviceIdentity.ts` 与安全快照写入已随账号服务移除；`managed_account` 的 `device_identity_*` 列与 `security/<account-id>/` 目录仅作为历史数据保留（migrations 不动，无运行时读写方）。

## CLI 标签规范（TAG-HYGIENE）

`kb create-issue -l` 的标签分隔规则：

- **逗号与空白都是分隔符**：`-l "调研 跨平台 文档"` 会拆成 `调研` / `跨平台` / `文档` 三个标签；`-l "web,server"` 与 `-l "web server"` 等价。
- **全角逗号 `，` 视同半角**；连续分隔符与首尾空白会被丢掉（`-l "  测试 ,,  测试  ,文档  "` → `测试` / `文档`）。
- **重复标签自动去重**（保留首次出现顺序）。
- **标签本身不含空格**：这是硬约定。历史上把多个词塞进一个 label（如 `调研 跨平台 文档`）会被当作带空格的单个标签，是标签体系脏掉的主因；现在一律拆分。若要表达短语概念，请用有检索价值的领域词（`跨平台`、`文档`），不要拼多词短语。
- 标签规范（写入侧）：**≤4 个**、用领域词（`web` / `server` / `cli` / `知识库` / `账号管理` / `依赖` / `技能` / `测试` / `文档` / `调研` / `跨平台`）、**不写日期**（时间信息用 `due_date`/`created_at`）、**不写「父卡」**（层级用 `parent_issue_id`）、**不加空格**。

### 服务端 labels 规范化（TAG-CLEANUP-EXEC）

`POST /api/issues` 与 `PATCH /api/issues/:id` 的 `labels` 在**请求边界**统一走 `apps/server/src/services/labelNormalize.ts`：

- 与 CLI `parseLabels`（`packages/cli/src/commands/createIssue.ts`）同一套规则：按 `[,，\s]+` 拆分、trim、丢空、去重（保留首次出现顺序）。
- 直接 `PATCH {"labels":["功能  web，UI"]}` 会落库为 `["功能","web","UI"]`；`{"labels":[]}` 清空标签。
- 规则单一来源：服务端实现文件顶注释指向 CLI 实现，改动需两处同步（本卡已收口「非 CLI 写入路径能落进带空格标签」的缺口）。

## 18. 知识页文本导入（`/api/knowledge/pages/import`，`services/knowledgeImport.ts`，KBIMP-1）

`POST /api/knowledge/pages/import`

请求体（`application/json`，`strict`，多余字段 400）：

| 字段 | 类型 | 说明 |
|---|---|---|
| `scope` | `workspace` \| `common` | 必填 |
| `workspace_id` | string | `scope=workspace` 时必填 |
| `format` | `md` \| `txt` \| `json` | 必填 |
| `content` | string | 文件原文（前端读文件后原样上传） |
| `filename` | string? | 作为 `sources[0].locator` 与标题兜底 |
| `title` / `slug` | string? | 显式指定，优先于自动推导 |
| `category` / `landed` | enum? | 与知识页同一套枚举 |
| `labels` | string[]? | 知识页无 labels 字段，导入时忽略并回 `warnings` |
| `domain` | string | **必填**（KB-CR-1）：知识领域词表 `accounts/knowledge/board/chat/ui/infra`，写入 front matter；非法值 400 且文案列出可选域 |
| `actor` / `change_note` | string? | 审计字段（front matter `created_by`/`updated_by` 与 `change_note`） |

响应：`{ pages: KnowledgePage[], warnings: string[] }`（json 数组会返回多条）。**P2-04（M11）语义反转**：导入不再是「建 DB 行」，而是把每条内容规范化为 `Docs/<slug 归一>.md` 并补齐 front matter（sources/evidence/revision/content_hash 由服务端生成）；落盘成功即导入成功，无每页快照语义（历史上本端点响应里的 `page_commit` 跳过信号已随 BORROW-5.1 退役）。`domain` **必填**（KB-CR-1，写入 front matter；json 条目内可逐条覆盖）。

推导规则：

- `md`：`body_md` = 原文；标题取**首个 `# ` 一级标题**（首个非空行不是标题则不继续找），再退 `filename`（去扩展名），最后 `导入的 Markdown 页`；
- `txt`：`body_md` = 原文；标题取**首个非空行（≤80 字符）**，再退 `filename`；
- `json`：支持**单个对象**或**对象数组**（≤100 条）。每条映射 `{ title?, body|body_md, slug?, labels?, category?, landed? }`；
  缺 `title` 时用首行/`导入的知识页`；多余字段不写入正文，只进 `warnings`；**绝不把整段 JSON 当正文**。
- `slug`：未显式给出时由标题推导（保留 Unicode 字母数字，空白→`-`，非法字符折叠；空则 `import-<hash8>`）。

来源与证据（服务端必填，自动构造）：

- `sources: [{ source_id: 'import:<sha256 前 12 位>', source_type: 'file', locator: filename ?? '<import:{format}>', captured_at, content_hash: <sha256 hex 64> }]`
- `evidence: [{ source_id, locator }]`
- **`file` 来源不写 `snapshot`**（`validateKnowledgeContent` 会拒：本地代码来源只保存路径和 hash）；`content_hash` 必须是纯 64 位 hex（不能带 `sha256:` 前缀）。

限额与错误：

| 场景 | 状态码 | 错误码 |
|---|---|---|
| 正文 > 100000 字符 | 413 | `IMPORT_BODY_TOO_LONG` |
| 内容为空 | 400 | `VALIDATION_ERROR` |
| `scope=workspace` 缺 `workspace_id` | 400 | `VALIDATION_ERROR` |
| json 非对象/缺 body/数组空/超 100 条 | 400 | `VALIDATION_ERROR` |
| slug 冲突 | 409 | `KNOWLEDGE_EXISTS`（消息里给 `slug-2` 之类建议） |
| 请求体超过全局 JSON 上限 | 413 | 由 `express.json()` 默认 100kb 先拒（见下「已知限制」） |

落盘：逐条走文件仓储 `create`（写 `<Docs>/<slug>.md`，front matter 契约见 §11「文件事实源」），失败不留半成品；slug 冲突按 `suggestSlug`（`x` → `x-2`…）给建议。

**已知限制（KBIMP-1B 实测）**：本路由已挂**路由级** `express.json({ limit: '2mb' })`，但 >100kb 仍会被**先执行的全局 parser** 拒：

- 挂载顺序 `app.use(express.json())`（`index.ts:154`，默认 100kb）→ 之后才 `/api` 路由（`:160`）；
- `express.json()` 对已解析请求会跳过，但**超限拒绝发生在先执行的那个 parser**，所以路由级 parser 放不大上限；
- 实测：导入端点 50kb → 200；**500kb → 413**（全局，码 `ATTACHMENT_TOO_LARGE`、文案「单张图片不能超过 10 MiB」）；>1MB → 同样 413；对照 `POST /api/issues/draft` 200kb → 413（全局 100kb 未放宽）。

### 18.1 `POST /api/knowledge/export-legacy` 报告形状（`api/knowledgeExportRoutes.ts`）

旧库 → 文件事实源的一次性迁移。请求体（`.strict()`）：`dry_run?: boolean`、`to?: string`（重定向输出根）、`scope?: 'all'|'center'|'workspace'`、`workspace_id?`。

响应 `ExportReport`：

| 字段 | 类型 | 说明 |
|---|---|---|
| `format` / `schema_version` | string / number | 清单格式标识 |
| `dry_run` | boolean | true 时只报告不写盘 |
| `scope` / `workspace_id` | — | 回显请求范围 |
| `exported_at` | string | ISO 时间戳 |
| `sources` | `{ source_db, path, pages }[]` | 参与迁移的源库分布 |
| `targets` | `{ dir, create, unchanged, conflicts, skipped }[]` | 按目标目录的分项计数 |
| `pages` | `ExportPageEntry[]` | **每项 `id` 非空**；逐页动作见下 |
| `conflicts` | `{ dir, file, page_id, source_db, existing_sha256, incoming_sha256, backup_path? }[]` | 目标已存在且内容不同（暂停导出） |
| `manifests` | `{ dir, file, files, written }[]` | 每目录 `.export-manifest.json` |
| `summary` | `{ total, create, unchanged, conflicts, skipped, duplicates }` | 见下 |

`pages[].action` 取值：`create`（新增）｜`skip-unchanged`（目标已存在且逐字节一致，幂等跳过）｜`conflict`（目标存在且内容不同，不静默覆盖）｜`skip-deleted`（软删页不落盘）｜`skip-invalid`（不符合文件契约，`reason` 点名原因）。

算术口径：
- `total = create + unchanged + conflicts + skipped` **恒成立**（`total` 为去重后的旧库行集大小；`skipped = skip-deleted + skip-invalid`）。
- `duplicates` 是**行集之外的独立计数**：混合态（C8）下同一 `id` 在多个源库出现时，以 localized 工作区库副本为准，其余副本跳过。这些页不进入 `pages[]`，也不计入上面四项。
- 正文含 CRLF 的页按契约归一为 LF 落盘，`reason` 会标注「正文含 CRLF，已按契约归一为 LF 落盘（内容未丢失）」——**不是失败**。

零丢失口径：写盘前先在内存内完成全量 `render → parse → 比对`，任一页不合格则**不写入任何文件**（500 `KNOWLEDGE_EXPORT_VERIFY_FAILED`）；行集内 slug 归一冲突整体拒绝（409 `KNOWLEDGE_EXPORT_CONFLICT`）。

要真正支持 1MB，需在 `index.ts` 里把该路径 parser 挂在全局之前（board-server 的文件，未改）：

```ts
app.use('/api/knowledge/pages/import', express.json({ limit: '2mb' }));
app.use(express.json());
```

替代：把导入上限调成 100kb，并把全局 `entity.too.large` 的文案改成中性描述。本接口自身的 `assertContentLimits`（>1MB → `IMPORT_TOO_LARGE`）与 `planImport`（>100k 字符 → `IMPORT_BODY_TOO_LONG`）已就位，只有在请求体能到达 handler 时才触发。

## 19. 并发语义（CLAIM-RACE）

**占用/流转全部是「单个 `IMMEDIATE` 事务内的条件 UPDATE」，并发安全由 SQLite 写锁 + `changes===1` 判定保证**：

| 操作 | 事务 | 条件 | 冲突返回 |
|---|---|---|---|
| `POST /api/issues/:id/claim` | `IMMEDIATE` | `WHERE id=? AND claimed_by IS NULL AND status IN ('待规划','进行中')` | 409 `ISSUE_CLAIMED`（已被占用，文案带占用者）/ `ISSUE_STATUS_NOT_CLAIMABLE`（状态不可领取） |
| `POST /api/issues/:id/done` | `IMMEDIATE`（读+写+评论同一事务，**事务内无 await**） | `WHERE id=? AND claimed_by=?` | 409 `NOT_TASK_OWNER`（占用已改变） |
| `POST /api/issues/:id/fail` | 同上 | `WHERE id=? AND claimed_by=? AND session_id IS ?` | 409 `NOT_TASK_OWNER` |
| `POST /api/issues/:id/release` | 同上 | `WHERE id=?`（用户强制释放） | 404（任务不存在） |
| `POST /api/issues/:id/close` / `reopen` | `IMMEDIATE` | 状态机前置判断 + `updateIssueInHierarchy` 的 CAS | 409 `ISSUE_CLAIMED` / `INVALID_TRANSITION` |

- **评论原子性**：done/fail/release 的自动评论用同步 `insertCommentRow` 在**同一事务**内落库（不再串 `addComment` 的异步段），因此「状态流转 + 评论」要么都成功要么都不写。
- **多实例/多进程**：`busy_timeout = 5000`（`db/connection.ts`）；写锁等待超时不再是 500，映射为 **409 `DB_BUSY`**「数据库正被其它操作占用（写锁等待超时），请稍后重试」。
- **测试证据**：`apps/server/test/claimRace.test.ts` —— 同进程 10 路 claim（1×200 + 9×409）、2 路 done（1+1）、done↔release（1+1）、**双进程同 DB** claim（仍 1 成功）、close/reopen（close 幂等、reopen 1×200+1×409），每类跑 3 次结果一致。
- **给 agent 的约定**：并发 claim 由服务端原子保证；遇 409 直接换卡或等释放，不要重试同一张卡的 claim。
## 附：知识图接口的正文摘要口径（GRAPH-API-PERF，2026-11-04）

`GET /api/knowledge/graph` 的节点里，`body_md` **不再是整篇正文**，而是正文前 **2000 字符**的摘要（常量 `GRAPH_TEXT_EXCERPT`，`db/repos/knowledge.ts`）；另外新增 `body_chars` 给全文长度。
关键词边只按此摘要计算（标题 + 前 2000 字符），全文不参与。

原因（实测）：库里存在 200 万字符级页面时，原实现把全文取回再对每页做 `entityTerms` + `trigrams`，24 节点的图接口耗时 **22–23 秒**；改为摘要 + `(status,scope,id)` 索引后同规模 **22ms**（夹具实测，200 页 78ms）。

## 20. 待决策（`/api/decisions`，decisionRoutes.ts，DEC-V4-API-EXTEND / DEC-V4-UNDO-SERVER / PERM-2）

| 方法 路径 | 请求 | 响应 | 错误 |
| --- | --- | --- | --- |
| `GET /api/decisions` | query：`workspace_id`（单区，兼容旧调用）；或 `scope=accessible`（有成员关系的全部工作区）；或 `workspace_ids=a,b`（逗号分隔，逐区校验、无权限的区静默跳过）。另支持 `state?`、`issue_id?`、`stale?`、`limit?`（≤500）、`id_prefix?`（8–36 位十六进制，过滤决策 id 前缀，大小写不敏感；非法 400，缺省行为不变） | `{ decisions: DecisionListItem[], counts, capabilities }`；列表项含 `workspace_name` / `options[]` / `issue_priority` / `issue_system_id` / `blocked_downstream_count` 与逐条 `capabilities`；跨区时 `counts` = 可访问区逐区之和 | 400 缺 `workspace_id`（且未给 `scope`/`workspace_ids`）/ `workspace_ids` 为空；401 `UNAUTHENTICATED`；403 `WORKSPACE_FORBIDDEN`（单区非成员 / `scope=accessible` 但零成员关系） |
| `GET /api/decisions/:id` | — | `{ decision, options, answers[] }`，`decision.capabilities` 按调用者角色投影 | 404 `NOT_FOUND`；401 `UNAUTHENTICATED`；403 `WORKSPACE_FORBIDDEN`（非成员） |
| `POST /api/decisions/:id/answer` | body：`option_id` / `option_ord` / `answer_text` 三选一，可带 `expected_revision` 修订 | 200 `{ decision }` | 401/403（见下方权限矩阵）；400 `VALIDATION_ERROR`；409 决策状态冲突 |
| `POST /api/decisions/:id/withdraw` | body：`by?`（缺省 `user`）、`reason`（必填） | 200 `{ decision }` | 401；403 `WORKSPACE_FORBIDDEN` / `ROLE_FORBIDDEN`（仅 owner 可撤回）；409 `DECISION_NOT_OPEN` 等 |
| `POST /api/decisions/:id/undo` | body：`by`（必填）、`expected_revision`（必填，≥0 整数） | 200 `{ decision, reverted_to: 'grace'\|'open', undo_window_ms: 6000, already_undone }` | 400 `VALIDATION_ERROR`；404 `DECISION_NOT_FOUND`；409 `UNDO_WINDOW_EXPIRED` / `UNDO_NOT_ANSWERED` / `DECISION_REVISION_CONFLICT` / `UNDO_CLAIMED_AFTER_LOCK` / `UNDO_FORBIDDEN_ACTOR` / `DECISION_WITHDRAWN` |
| `POST /api/decisions/:id/extend` | body：`seconds`（1–300 整数，必填）、`by?`（缺省 `user`）、`fence?`（传了就校验）、`workspace_id?`（显式传入即做跨区守卫） | 200 `{ decision_id, state: 'grace', grace_until, remaining_grace_seconds, extended_seconds, extension_count, max_extend_seconds }` | 400 `INVALID_SECONDS`；404 `DECISION_NOT_FOUND`；409 `DECISION_NOT_GRACE` / `EXTEND_LIMIT_EXCEEDED`（details `{ extended_seconds, max_extend_seconds }`）/ `STALE_FENCE`；403 `FORBIDDEN`（`workspace_id` 与决策工作区不一致） |

### 20.1 身份与权限（PERM-2）

**身份解析**：只认请求头 `X-AgentBoard-Actor`；没有该头 → 缺省 `user`（单机行为不变）。头存在但为空 / 超过 100 字符 / 含控制字符 / `agent:` 后名字为空 → **401 `UNAUTHENTICATED`**，绝不降级成 `user`。`user` 原样保留，其他值规范化为 `agent:<name>`。body 的 `by` / `answered_by` / `agent_id` 只保留原有业务语义（撤回人 / 回答人 / claim 的 agent），**不再用于反推权限身份**。

**错误分工**：

| HTTP | code | 触发 |
| --- | --- | --- |
| 401 | `UNAUTHENTICATED` | 身份头非法（空 / 超长 / 控制字符） |
| 403 | `WORKSPACE_FORBIDDEN` | 身份有效，但不是目标工作区成员 |
| 403 | `ROLE_FORBIDDEN` | 是成员，但角色不够 |
| 403 | `DECISION_HUMAN_ONLY` | **回答口径：仅人类可答**。`POST /api/decisions/:id/answer` 的 body `answered_by` 不等于 `user`（agent 自答）时拒绝；CLI `kb answer` 默认发 `answered_by=<KB_AGENT 或 kb-cli>`、MCP 在配了 `AGENTBOARD_AGENT_ID` 时干脆不注册 `answer_decision`（见 §21 工具面裁剪），调用直接返回 `Tool not found`；未配身份（人类/CLI 场景）时同样发 agent 身份也会被拒 |

**仅人类可答（DEC-HUMAN-ONLY）**：唯一放行条件是 `answered_by=user`。agent 的合法出口只有「等人回答」与 `kb decision withdraw <id> --reason …`；两端错误文案同义（**都是中文**，MCP 侧另带 `DECISION_HUMAN_ONLY` 码），都指向「由人在看板『待决策』回答，或 withdraw 后重新 claim」。MCP 在带 `AGENTBOARD_AGENT_ID` 时把 `list/get` 的 `capabilities.can_answer` 覆写为 `false`，并在注册层不注册 `answer_decision` / `extend_decision_grace`（TOOL-SURFACE），双保险让模型看不到也调不到。

**决策锁（`DECISION_LOCKED`）**：卡上有 open 决策（宽限超时已落锁）时，`kb claim` / `kb dep add` 等写操作返回 **409 `DECISION_LOCKED`**（CLI 退出码 2，文案说明「占用已释放、卡已回待规划、fence +1」与解锁路径）。它与 `ISSUE_CLAIMED` 不同：不是别人占着，而是必须等人类回答或撤回。

**角色矩阵**（`workspace_member`；迁移期既有工作区均已 seed 为 `user/owner`）：

| 动作 | owner | member | viewer | 非成员 |
| --- | --- | --- | --- | --- |
| 查看列表 / 详情 | ✓ | ✓ | ✓ | 403 |
| 回答决策 | ✓ | ✓ | 403 | 403 |
| 修订答案 | 本人 + 他人 | 仅本人 | 403 | 403 |
| 撤销回答（6 秒 undo） | 本人 + 他人 | 仅本人 | 403 | 403 |
| 撤回决策 | ✓ | 403 | 403 | 403 |
| 延长宽限 | ✓ | ✓ | 403 | 403 |
| 提问 `POST /api/issues/:id/ask` | 需持有效 claim | 需持有效 claim | 403 | 403 |

- 上表角色只对**人类**（`answered_by=user` / 身份头缺省 `user`）生效；agent 自答一律 403 `DECISION_HUMAN_ONLY`，不进入角色判断。
- `capabilities`（`can_answer` / `can_revise` / `can_undo` / `can_withdraw` / `can_extend`）由服务端按「角色 + 当前答案归属」计算，前端只按能力渲染；`can_undo` 只表示有资格，实际还受 6 秒窗口与 `expected_revision` 约束。
- 权限校验先于状态校验：403 路径不写库、不广播（`apps/server/test/decisionPermission.test.ts` 用逐字段快照 + broadcast spy 作证）。

撤销回答语义（DEC-V4-UNDO-SERVER）：

- 窗口固定 `6000ms`（服务端常量 `DECISION_UNDO_WINDOW_MS`），请求体不能覆盖；从最近一次回答/修订时刻起算，过期一律 409 `UNDO_WINDOW_EXPIRED`。
- 回滚目标取回答时快照 `answered_from_state`：回 `grace` 沿用原 `grace_until`（已过期则立即复用落锁逻辑，**宽限不因撤销续命**）；回 `open` 时卡保持「待规划」。
- 答案行只打 `revoked_at` / `revoked_by` 墓碑，**不物理删除**；`current_answer_id` 置空、`answer_revision` 不回退；`undone_at` / `undone_by` / `last_undone_revision` 记录最后撤销。
- `claimed_by` 不恢复、`claim_fence` 不回退；open 场景若已有人重新 claim → 409 `UNDO_CLAIMED_AFTER_LOCK`。
- 幂等：同一 `by` + 同一 `expected_revision` 在窗口内重复调用返回 200 `already_undone: true`，不写库、不重复广播。
- 广播 `decision.undone`（带 `reverted_to` / `last_undone_revision` / `undo_deadline_at`）与 `issue.changed`；幂等重放不广播。

延长语义：

- `grace_until = max(now, 原 grace_until) + seconds × 1000`：已过旧截止但尚未落锁的决策从 `now` 起续，不会被压缩；
- 累计 `extended_seconds` / `extension_count`，记录 `extended_by` / `extended_at`；**不改** `grace_seconds`、**不续** `claim_fence`、不改卡状态（落锁仍由 ticker 按新截止执行）；
- 上限 `max_extend_seconds = min(300, max(0, 600 - grace_seconds))`：原宽限 600 秒时不可延；
- WS 广播 `decision.extended`（带 `grace_until` / `extended_seconds` / `extension_count`）与 `issue.changed`。

CLI：

```
kb ask-extend <decision-id|≥8 位前缀> [--seconds 60] [--by <actor>] [--fence <n>] [--raw-json]
```

退出码：`0` 成功；`1` 决策不存在 / 服务不可达 / 其它；`2` 非宽限中、超上限（409）、跨区（403）；`3` `--seconds` 或 id 前缀非法（不发请求）。

## 21. CLI / MCP 能力对照（ARCH-01）

口径：`有` = 有等价 MCP 工具（可能一个 CLI 命令对应多个工具）；`无` = 当前没有 MCP 版，但语义上不排斥；`永不提供` = MCP 是**远程语义**，该命令只操作本机文件 / 本机库 / 本机凭据 / 本机操作系统，远程调用没有意义或越权。

**MCP 工具可见性**：代理身份下，`accept_task`、`archive_workspace`、`restore_workspace`、`add_status`、`remove_status`、`delete_task`、`answer_decision`、`extend_decision_grace` 不注册；`find_knowledge_sources` 与 `get_changelog` 也不注册。未配置代理身份时这些工具保留。

新增或删除 `kb` 顶层命令时**必须同步本表**：`apps/mcp/test/cliMcpParity.test.ts` 会解析 `packages/cli/src/index.ts`（含 `register*Commands` 模块）与本表并断言命令集合一致，缺行 / 未登记 / 「MCP 版」列取值非法都会失败。演练记录见该用例所在卡 ARCH-01 的完成备注。

| CLI 顶层命令 | MCP 版 | MCP 工具 | 说明 / 不提供原因 |
| --- | --- | --- | --- |
| `kb list-spaces` | 有 | `list_workspaces` | 默认只列活跃区；`--include-archived` / `include_archived=true` 可包含归档并返回 `archived_at`；本机 path 刻意不暴露 |
| `kb archive-space` | 有 | `archive_workspace` | 保留任务与数据；未完成任务或 localizing 时需非空 reason 强制 |
| `kb restore-space` | 有 | `restore_workspace` | 恢复归档工作区，保留原 UUID、目录、顺序与数据 |
| `kb doctor` | 无 | — | CLI 本机版本、服务与 cwd 工作区聚合诊断；MCP 暂无等价工具 |
| `kb list-tasks` | 有 | `list_tasks` | 平铺/树两种读法；列表不含正文（正文走 `get_task`） |
| `kb next` | 有 | `next_tasks` | 与 `kb next --raw-json` 同形，共用 shared boardViews；查询带 `dispatchable=true`，旧服务不支持时回落 |
| `kb stats` | 有 | `workspace_stats` | 与 `kb stats --raw-json` 同形，共用 shared boardViews |
| `kb grep` | 永不提供 | — | 本机文件内容检索：需要本地路径与文件系统遍历，MCP 远程调用无意义 |
| `kb show` | 有 | `get_task` / `get_task_comments` | 任务正文与评论分别提供窗口化读取 |
| `kb claim` | 有 | `claim_task` | 原子领取，审计标签为 MCP 配置的 agent |
| `kb work` | 有 | `start_task` | 原子领取后返回有界卡面、依赖与最近评论；claimed 后读取失败不回滚占用 |
| `kb release` | 有 | `release_task` | 释放占用 → 待规划 |
| `kb heartbeat` | 无 | — | 占用续租（心跳）与 `--watch` 退出释放；MCP 侧由进程自动心跳 + 退出释放（`claimHeartbeats`），不需要显式工具（LEASE-EXPIRY） |
| `kb comment` | 有 | `add_task_comment` | 文本评论；图片附件仅 CLI/HTTP 提供 |
| `kb accept` | 有 | `accept_task` | 结构化验收记录，不改卡状态 |
| `kb done` | 有 | `complete_task` | 完成 → 待验收；`scope`（string[]）同 CLI `--scope`；未声明 scope 或 `board_only=true` 时只提交 `.agentboard` 看板快照，不提交业务代码；`board_only` 与 `scope` 互斥（同传 400 `BOARD_ONLY_SCOPE_CONFLICT`）；收尾门禁同 CLI：`changelog_id` 引用本工作区已有日志（**不等价** `--close-record`——后者是新建一条）、`skip_changelog` 等价 `--no-changelog` |
| `kb finish` | 有 | `finish_task` | 默认先写归属本卡的 changelog，再复用 done；`no_changelog=true` 走无日志出口，提交与门禁同 `complete_task` |
| `kb close` | 有 | `close_task` | 待验收 → 已关闭 |
| `kb reopen` | 有 | `reopen_task` | 已关闭/已废弃 → 指定状态 |
| `kb update` | 有 | `update_task` | 字段与状态更新，带 CAS |
| `kb delete-issue` | 有 | `delete_task` | 不可逆删除，占用中/含子卡拒绝 |
| `kb fail` | 有 | `fail_task` | 退回待规划并写失败原因 |
| `kb create-space` | 无 | — | MCP 以绑定工作区为运行前提，不负责登记工作区 |
| `kb delete-space` | 无 | — | 同上：工作区管理属本地/管理面操作 |
| `kb create-issue` | 有 | `create_task` | 建卡（含父卡、标签、优先级） |
| `kb move-issue` | 有 | `update_task` | 通过 `parent_issue_id` 改父卡（传 null 恢复根卡） |
| `kb knowledge` | 有 | `list_knowledge` / `read_knowledge` / `search_knowledge` / `find_knowledge_sources` / `create_knowledge` / `revise_knowledge` / `archive_knowledge` / `restore_knowledge` | 知识页读、检索、写与归档全链路；`find_knowledge_sources` 对代理身份不注册（见工具面裁剪） |
| `kb changelog` | 有 | `list_changelog` / `get_changelog` / `create_changelog` | MCP 只提供列表/详情/新建；更新与删除仍走 CLI；`get_changelog` 对代理身份不注册（列表已含 300 字摘要，见工具面裁剪）。`create_changelog` 传 `issue_id` 归属本卡后，`complete_task` 无需 skip 即可过门禁（CLI 对应 `kb changelog create --issue <卡 id>`） |
| ~~`kb accounts`~~ | 已移除（53f0fe3c/ee9f1bd8） | — | 命令与账号服务一并下线，MCP 从未提供 |
| `kb dep` | 有 | `list_dependencies` / `add_dependency` / `remove_dependency` | 依赖边读写 |
| `kb status` | 有 | `list_statuses` / `add_status` / `remove_status` | 工作区状态字典 |
| `kb autostart` | 永不提供 | — | 本机开机自启（Windows：HKCU Run + vbs；macOS：LaunchAgent plist；Linux：systemd user unit），远程调用无意义 |
| `kb shortcut` | 永不提供 | — | 本机桌面快捷方式（.lnk），远程调用无意义 |
| `kb workspace-db` | 永不提供 | — | 本机数据库下沉 / 回迁 / 快照：直接操作本机库与工作区目录，MCP 远程语义无意义 |
| `kb ask` | 有 | `ask_decision` | 提问并等待宽限 |
| `kb decisions` | 有 | `list_decisions` | 列待决策 |
| `kb decision` | 有 | `get_decision` / `withdraw_decision` | 决策详情与撤回（show / withdraw 子命令） |
| `kb answer` | 有 | `answer_decision` | 回答或修订决策答案；仅人类身份可用——代理身份下该工具不注册 |
| `kb ask-extend` | 有 | `extend_decision_grace` | 延长宽限窗口；仅人类身份可用——代理身份下该工具不注册 |
| `kb stop-check` | 有 | `stop_check` | 协作式停止检查 |

## 22. 专家团 teams —— 已下线（f339eb31）

`/api/teams*` 端点、`services/teamOrchestration.ts` 编排与 `team_update` WS 事件已移除（404 / 不再广播）。`teams` / `team_members` 表与迁移保留作历史数据。

## 23. 专家包导入 —— 已下线（f339eb31）

`POST /api/expert-packages/import` 与 `services/expertPackage.ts` 已移除（404）；WorkBuddy 包格式兼容细节随实现删除。

## 24. 智能体人设 personas —— 已下线（f339eb31）

`/api/personas*`、`/api/cli-capabilities`、`services/personaDraft.ts` / `personaInjection.ts` 与 `PATCH /api/sessions/:id` 的 persona 注入四字段已移除（404）。`personas` 表与迁移保留作历史数据；任务卡智能创建（`DraftRunner` / `POST /api/issues/draft`）不受影响，仍在线。

## 25. chat 私聊域图片附件（78654cab）

`POST /api/chat/sessions/:id/messages` body 在 `workspace_id` / `content`（≤8 000 字符）/ `model` 之外接受 `attachment_ids?: string[]`（≤5，本工作区 staged 附件且 MIME 为 `image/png|jpeg|webp`，否则 400；未知 id 404、过期 410、已绑定 409）。消息 content 中的 markdown 图片 tag（`![名称](download_url)`）保持文字/图片顺序并按既有 markdown 渲染；服务端把附件按 `session_attachment.position` 绑定到会话（staged→attached，暂存清理不再回收），并把 `{path, mimeType}` 传给适配器 `runTurn({ attachments })` 投递图片字节；适配器不支持图片输入时按其既有断言报错，错误照常落库。chatRoutes.ts / chatRunner.ts。

## 26. 今日目标（daily goals，bf48da5a）

主存储为本机 SQLite `%APPDATA%\AgentBoard\agentboard.db` 的 `daily_goal_store` 单行表（id=1，payload 为 DailyGoalStore 原样 JSON，updated_at 为服务端毫秒时间戳）。数据只在本机。localStorage（key `agentboard.home.dailyGoals.v1`）降级为缓存/迁移来源，服务端 SQLite 是权威。

- `GET /api/daily-goals` → 200 `{ "store": DailyGoalStore | null, "updatedAt": number | null }`；表中无记录时 `store=null, updatedAt=null`。
- `PUT /api/daily-goals` body `{ "store": DailyGoalStore }` → 200 `{ "store": DailyGoalStore, "updatedAt": number }`；单行 upsert，事务内写入，updatedAt 取服务端 `Date.now()`。

`DailyGoalStore = { version: 1, nextOrder: integer >= 1, entries: DailyGoalEntry[] }`

`DailyGoalEntry = { id: non-empty string, text: string（≤2000 字符）, createdDate: YYYY-MM-DD, createdOrder: finite number, done: boolean, doneDate: YYYY-MM-DD | null }`

校验：非法结构、version 非 1、日期格式错、未知字段（store 与 entry 两层都严格）、entries 超 2000、text 超 2000 一律 400 `VALIDATION_ERROR`。请求体不是合法 JSON 时由全局错误处理返回 400 `INVALID_JSON`。

请求体上限：`/api/daily-goals` 在 `apps/server/src/index.ts` 单独挂载 `express.json({ limit: '16mb' })`，覆盖 2000 条最坏载荷（约 12.3MB）；其余端点仍由全局 `express.json()` 限制为 100kb，超过 16mb 才返回 413。真实入口边界用例见 `apps/server/test/dailyGoals.test.ts`。
