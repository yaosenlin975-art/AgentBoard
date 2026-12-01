工作区 e41eb0fb-c367-43cf-a99d-6dc5239a5694（D:\WorkSpaces\任务看板）｜参考项目 D:\WorkSpaces\refs\multica、D:\WorkSpaces\refs\paseo

- 类型：只读调研，产出可移植功能与设计清单；未改任何代码，未写 `D:\WorkSpaces\refs` 下文件。
- 证据口径：全部结论来自本次实读的文件与行号；未读到的实现细节标注为「未验证」。
- 排除项：`Docs/参考代码索引.md` 已覆盖的「看板四列拖拽」「卡片信息展示」「聊天流式渲染（claude-code-webui useStreamParser）」「折叠块渲染」「抽屉双视图」「CLI spawn/流式解析」「SQLite 原子 claim」「multica 评论唤醒与合并（含 agent_ready.go / X-Agent-ID）」不再重复；本报告只补新条目。multica `server/internal/service/agent_ready.go` 与索引同文件，本报告不以其为主条目。

## multica

定位：Go server（`server/`）+ TS 前端（`apps/`、`packages/`），主题 "Agents that show up on the board"；支持多 agent CLI、Squads、Skills、runtime daemon、Autopilots、Chat、Execution log、Usage analytics、Review gates、Inbox、VCS、Channels。许可证：Apache-2.0 加 Part I 附加条款（Index Labs HK Limited），`server/ee` 与 `packages/ee` 为商业许可。

### 失败原因分类学（27 类 Reason + 分类器）
- 来源：`server/pkg/taskfailure/failure.go:50`（type Reason）、`:57`（agentErrorPrefix="agent_error."）、`:59`（const 块）、`:307`（allReasons）、`:361`（IsAgentError）、`:374`（AllReasons）；`classify.go:124`（Classify）、`:159`（classifyAgentErrorText）、`:436`（ProviderUnconfigured）、`:732`（NormalizeDaemonReason）
- 契合点：本工作区 `server/` 为 Go，agent 失败目前主要落状态与日志，缺统一 reason 词表；「待验收 / 进行中」流转与重试策略需要可判定的失败类别（配额、限流、未配置、上下文溢出）。
- 移植成本：中（词表 + 正则分类器一个包；需按本工作区 daemon 错误文本校准 witnesses）
- 建议：移植（先落 Reason 词表与 Classify，再按本工作区错误文本扩 witnesses）

### 上下文耗尽是终局，不自动重试
- 来源：`server/pkg/taskfailure/context_exhausted.go:44`（TerminalReasonPromptTooLong）、`:95`（ContextExhaustedCompletion）
- 契合点：本工作区已有 chat-retry 设计（`Docs/specs/2026-11-05-chat-retry1/spec.md`），需区分可重试与终局，否则提示词过长会被反复重试。
- 移植成本：低（重试判定处加终局 reason 短路）
- 建议：借鉴

### 不可恢复历史检测
- 来源：`server/pkg/taskfailure/resume.go:38`（UnresumableHistory）、`:60`（invalidHistoryRe）、`:81`（AuthMethodUnresolved）；`trae_stream.go:10`（IsTraePromptStreamDisconnect）
- 契合点：本工作区有会话复用/续做（`Docs/evidence/draft-session-reuse-2026-11-04.md`）；resume 前应先判历史是否有效、鉴权是否未决。
- 移植成本：低
- 建议：借鉴（并入 resume 前置校验）

### 密钥密封：AES-256-GCM + KMS 包装数据密钥
- 来源：`docs/agent-secret-encryption.md:19-27`（sealed 格式 `0x01 | key id(4B BE) | nonce(12) | ciphertext | tag(16)`，AAD 绑定 format version + key id + column name + workspace id）、`:29-50`（共享 `data_encryption_key` 表、`kms:GenerateDataKeyWithoutPlaintext` AES_256、行不可 UPDATE/DELETE/TRUNCATE、插入前先解密验证）；实现位于 `server/internal/datakey`、`server/internal/secretrekey`
- 契合点：本工作区已有账号/凭据加密与配额（`Docs/designs/accounts/`、`Docs/evidence/checkin-provider-contracts-2026-11-01.md`）；sealed 格式、AAD 绑定与列不可变约束可直接对照。
- 移植成本：高（需 KMS 或等价密钥托管；本地单用户可降级为本地主密钥）
- 建议：借鉴（先抄 sealed 格式、AAD 绑定与列不可变约束；KMS 视部署形态再定）

### 状态生命周期四分类 + effective status
- 来源：`docs/issue-status-lifecycle-rollout.md:5-10`（契约表：unstarted=backlog/todo，started=in_progress/in_review/blocked，done=done，closed=cancelled）、`:12-13`（Done 不是 Closed 的中间步；状态标签不赋予行为）、`:17-21`（自定义状态归档冲突 409 `code: issue_status_in_use` + `issue_count`）、`:34-41`（Effective/SQL `issue_effective_status`）、`:43-49`（迁移入口 `cd server && go run ./cmd/migrate up`）、`:73-80`（NOT VALID CHECK 避免 ACCESS EXCLUSIVE 全表扫描）
- 契合点：本工作区已有 待规划→进行中→待验收→已关闭 与 `Docs/decisions/2026-11-03-status-model.md`；multica 的「自定义状态映射四分类」契约与归档冲突码可对齐。
- 移植成本：中（本工作区状态已固定，主要是 effective 列语义与冲突码；迁移手法可直接抄）
- 建议：借鉴（若引入自定义状态标签则必须做；当前四状态固定可只抄冲突码与 NOT VALID 迁移手法）

### 调度器：JobSpec、catch-up、重试退避、租约
- 来源：`server/internal/scheduler/spec.go:25`（CatchUpMode）、`:33`/`:38`（CatchUpLatestOnly / CatchUpEveryPlan）、`:102`（JobSpec）、`:119`（CatchUpWindow）、`:150`（MaxAttempts）、`:154`（RetryBackoff）、`:239`（retryDelay）；`manager.go:67`（Register）、`:95`（Run）、`:194`（plansForTick）、`:319`（runClaimed）、`:435`（runHeartbeats）
- 契合点：本工作区 `server/internal/scheduler/` 已有 ticker；若引入定时唤醒/自动巡检，需要 plan 语义而非裸 sleep。
- 移植成本：高（整套 plan/lease/claim 语义与测试）
- 建议：借鉴（只取 CatchUpLatestOnly、过期计划跳过、租约心跳三部分）

### Autopilot cron：时区校验与过期计划
- 来源：`server/internal/scheduler/jobs_autopilot.go:31`（DefaultAutopilotScheduleTimezone="UTC"）、`:38`（maxAutopilotScheduleLateness=5min）、`:44`（AutopilotScheduleDispatcher）、`:125`（autopilotTriggerConfig）、`:315`（isAutopilotSchedulePlanStale）、`:422`（advancedNextRun）
- 契合点：本工作区当前无 cron；若做定时任务需要时区与「过期计划是否补跑」判定。
- 移植成本：中
- 建议：放弃（无 cron 需求；swing-dev 已覆盖机动巡检，见「不移植/放弃清单」）

### 维护作业 processor 契约
- 来源：`docs/maintenance-jobs.md:229-237`（注册 `maintenance.Processor` 带 type + version；preflight + 一个有界 Step；返回 versioned checkpoint/progress/result JSON + completion flag；只用提供的主库事务；未知 type/version 与畸形 state 失败关闭；非任意 SQL 执行端点）；`:75`（dry-run 后 apply，canary exit 2）
- 契合点：本工作区 `server/` 有迁移与批处理（`Docs/designs/infra/`）；引入维护作业需要同类契约与 dry-run 门槛。
- 移植成本：中
- 建议：借鉴

### Inbox 分组与静音默认值
- 来源：`server/internal/inbox/registry.go:16-25`（GroupAssignments/GroupStatusChanges/GroupComments/GroupMentions/GroupReactions/GroupUpdates/GroupAgentActivity/GroupNewIssues）、`:27-35`（typeGroups 映射）、`:33`（注释：mentioned 故意与 comments 分开，静音评论量不能静音点名）、`:126`（SquadHandoff）、`:143`（MutedSquadHandoff）、`:160`（Muted）
- 契合点：本工作区有「待验收 / 决策」通知（`Docs/prototypes/decisions-redesign-2026-11-06/`、`Docs/designs/knowledge/`）；事件分组与静音默认值是通知体验的基础。
- 移植成本：中（需先有 inbox 事件表）
- 建议：移植（先抄分组枚举与「点名不与评论同组」规则）

### Inbox 分层投递与 bystander
- 来源：`server/internal/inbox/tier.go:13`（type Delivery）、`:29`（OthersIssuesPref）、`:36`（bystanderReasons）、`:67`（type IssueOwner）、`:75`（IsSomeoneElses）、`:81`（LoadIssueOwner）；`deliver.go:16`（Publisher）、`:43`（Deliver）、`:69`（Deferred）、`:79`（Flush）
- 契合点：本工作区一任务一占用者（RULE-2）；「别人任务的动静是否推送给我」需要 bystander 判定，避免无关推送。
- 移植成本：中
- 建议：借鉴

### Inbox 自动归档
- 来源：`server/internal/inbox/auto_archive.go:22`（const）、`:34`（autoArchiveOnByDefault）、`:51`（autoArchiveEventDetails）、`:62`（buildAutoArchivePayload）、`:78`（AutoArchivesOn）、`:90`（ArchiveActorIssueInbox）
- 契合点：本工作区有已关闭卡与日志归档；通知自动归档可减噪。
- 移植成本：低
- 建议：移植（若建 inbox 则顺带做）

### Daemon 环境注册与日志读取脱敏
- 来源：`CLI_AND_DAEMON.md:329-344`（Detected 环境：macOS/Linux TCP 监听进程、连续两次扫描约 30s；Declared：`.multica/environments.toml`，daemon 监督、TTL、每环境 10 个端口 `MULTICA_PORT..+9`，`/bin/sh -c` 从 `.multica` 目录执行，不传 `MULTICA_*` 凭据，日志在 `<workspaces root>/.environments/v1/`）；`:367-371`（View logs 读最后 500 行、每请求上限 256 KiB、约 5s 增量跟随；服务端对上传日志尾与崩溃摘录做 secret redaction，日志读记录 10 分钟后可删）
- 契合点：本工作区 desktop/ 有 tray 与多工作区（`Docs/evidence/workbuddy-tray-exit-and-switch-demo-2026-11-03.md`）；日志读取上限与脱敏对 kb 日志页有直接价值。
- 移植成本：中（环境注册与 DSH 工作区模型不符；日志读取与脱敏可单独取）
- 建议：借鉴（只取日志读取上限 + secret redaction；环境注册不做）

### Git bundle 签名校验
- 来源：`server/internal/gitca/gitca.go:24`（MaxBundleSize=256<<10）、`:30`（Load）、`:70`（trustedBy）、`:133`（parseCertificates）、`:154`（fingerprint）
- 契合点：本工作区用 git 快照 `*.jsonl`；若未来引入 git bundle 传输需校验可信证书与指纹。
- 移植成本：中
- 建议：借鉴（仅在引入 bundle 传输时做；当前快照机制不依赖）

### VCS webhook 镜像与 CI 状态镜像
- 来源：`server/internal/handler/vcs_webhook.go:94`（HandleVCSWebhook）、`:193`（gitLabSystemHookRepoAllowed）、`:244`（mirrorVCSPullRequest）、`:353`（mirrorVCSCIStatus）；`vcs.go:48`（`/api/webhooks/vcs/`）、`:83`/`:91`（seal/open VCS secret）
- 契合点：本工作区无 VCS 集成；卡面与 PR/CI 状态脱节。
- 移植成本：高（需接 GitHub/GitLab webhook + 密钥密封 + 仓库白名单）
- 建议：放弃（见「不移植/放弃清单」）

### metrics-only 分析事件
- 来源：`server/internal/analytics/events.go:7`（const）、`:34`（EventSchemaVersion=2）、`:54`（metricsOnlyEvents）、`:88`（IsMetricsOnly）；`posthog.go`、`client.go`
- 契合点：本工作区有 `.logs/` 与 `Docs/CHANGELOG.md`；把遥测与行为事件分离可避免污染本地日志。
- 移植成本：低
- 建议：放弃（无遥测需求，引入即过度设计）

## paseo

定位：TS monorepo，"One interface for Claude Code, Codex, Copilot, OpenCode, Pi, Antigravity, Muse Code agents"；daemon 管理 agent，平行 agent 各自 worktree，agent 可互相通信；桌面/移动/web/CLI。许可证：自有许可证（Copyright 2025-present Mohamed Boudra），除第三方组件外 Apache-2.0。注意文档分两处：`docs/`（设计与架构）与仓库根 `public-docs/`（产品文档，含 `.zh-CN.md` 双份）。

### 客户端能力协商 CLIENT_CAPS + COMPAT 移除日期
- 来源：`packages/protocol/src/client-capabilities.ts:1`（CLIENT_CAPS）、`:2-68`（terminalChunkedReplay、binaryChunkingV1、helloRejection、ownedSubscriptions、explicitEventSubscriptions、allProviders、selectiveAgentTimeline、reasoningMergeEnum、customModeIcons、terminalReflowableSnapshot、providerSubagents、projectedSubagentTimeline、projectUpdates、compactProviderSnapshots、timelineReplacementInvalidation、timelineRewindOperations、timelineNotifications、pluginTimelineItems、timelineProviderSwitches、workspaceSetupObservation、pluginBinaryPayloads、workspaceSetupBlocked、backgroundAgents、browserHost、agentActiveTurnBehaviors）、`:71`（ClientCapability）；COMPAT 注释如 `:5`（ownedSubscriptions，v0.8.0，移除日 2027-03-09）、`:42`（timelineRewindOperations，v0.18.0，移除日 2027-05-25）；`docs/protocol-compatibility.md:9`（协议契约恒兼容）、`:34`（特性契约逐特性门控一次）、`:46`（客户端能力归属）
- 契合点：本工作区 apps/web、desktop、mobile、cli、MCP 多端共用协议；旧端兼容与「能力缺失时降级而非报错」需要显式能力表。
- 移植成本：低（一张能力表 + 握手字段 + 带移除日期的 COMPAT 注释）
- 建议：移植

### 语义权限 + additive grant
- 来源：`docs/permissions.md:3`（daemon 用语义权限授权 principal；RPC 名与协议命名空间不是权威）、`:14`（principal 与 credential 分离）、`:20-30`（daemon.read/daemon.manage/tunnel.manage/access.manage/workspace.read/workspace.write/workspace.manage/automation.manage/hub.execute）、`:38-40`（角色不持久化，权限只加不拒绝）、`:47-51`（type Grant）、`:53`（委派只能收窄不能放宽）
- 契合点：本工作区有工作区级占用与 kb 写权限（AGENTS.md RULE-2）；「RPC 名即权限」是越权隐患，语义权限可收敛。
- 移植成本：中（需先定义 principal 与 resource kind）
- 建议：借鉴（先落 principal/credential 分离与 additive 规则，不建完整 RBAC）

### 披露保持与跟随锚点（disclosure hold）
- 来源：`docs/agent-stream-disclosure.md:9-18`（`useDisclosureHold()` + `DisclosureRow` + `holdRow(rowId, apply, triggerEdge)`，`packages/app/src/agent-stream/disclosure.tsx`）、`:27-40`（hold 期间 detach bottom anchor，结束按 isAtEnd 重贴，hold 中 scroll 不重贴）、`:42-53`（展开态存 per-agent store，首帧由 layout effect 决定形状）、`:55-61`（web 策略 `strategy-web.tsx`，pin reading anchor，浏览器 scrollTop clamp 需补偿）、`:63-72`（native `strategy-native.tsx` 用正序 LegendList 替代 inverted FlatList；旧实现 applied commit 在长回合达 3.5s JS）
- 契合点：索引已覆盖「聊天流式渲染」，但「流式中用户上滚查看历史不被强行拉回底部」是新增交互设计，直接决定长回复可用性。
- 移植成本：低（一个 hold 状态 + 锚点重贴逻辑，不动流式管线）
- 建议：移植（仅交互层）

### 时间线：append-only 序列 + epoch + 分页补齐
- 来源：`docs/timeline-sync.md:29`（Owned history）、`:84`（Gap recovery is paged but complete）、`:142`（Durable item anchors）、`:228`（Rewind retires rows）；`docs/architecture.md:399-405`（AgentManager 为状态权威、序列 append-only、默认页 200、时间戳为 daemon 所有、客户端不得凭本地时钟猜测）
- 契合点：本工作区 server 事件流需幂等与断线补齐；日志/时间线已有（`Docs/prototypes/timeline-items` 是 paseo 插件示例，勿与本工作区实现混淆）。
- 移植成本：中（序列 + 分页协议）
- 建议：借鉴（取序列去重与分页补齐，不引入完整 epoch）

### Worktree 隔离与并行 agent
- 来源：`packages/server/src/server/worktree-core.ts:71`（createWorktreeCore）、`:338`（resolveWorktreeRepoRoot）；`worktree-session.ts:136`（assertSafeGitRef）、`:260`（handleCreatePaseoWorktreeRequest）、`:345`（createPaseoWorktreeWorkflow）；`packages/server/src/server/agent/tools/paseo-tools.ts:226`（`isolation: z.enum(["local", "worktree"])`）
- 契合点：本工作区一卡一 agent 并行（`Docs/verification/` 有并行验证证据）；同仓多卡并行会互相覆盖。
- 移植成本：高（worktree 生命周期、分支命名、归档与快照策略）
- 建议：借鉴（先只对「同仓多卡并行」开 worktree，且需 git 快照策略配套）

### 编排技能（/paseo-handoff、/paseo-committee、/paseo-advisor）
- 来源：`public-docs/skills.md:13-18`（技能表：`/paseo` 管理 agent/workspace/schedule/heartbeat，`/paseo-handoff` 交接任务与上下文，`/paseo-committee` 两个独立分析，`/paseo-advisor` 第二意见）；`packages/server/src/server/orchestration-skills/index.ts:13-26`（OrchestrationSkills 接口）、`:28-45`（createOrchestrationSkills：getStatus/reconcile/uninstall/saveSelection/importLegacySelectionIfUnset/autoUpdate）
- 契合点：本工作区已有 `skills/` 8 个技能与 teammate 体系；把「交接 / 二审 / 顾问」做成与现有技能同源的可复用技能。
- 移植成本：低（技能是 markdown + 选择存储）
- 建议：移植（先做 handoff 与 committee 两个）

### 插件双运行时与通知限流
- 来源：`docs/plugins.md:3-5`（双运行时：`index.server.ts` 子进程 + `index.client.tsx` 每客户端）、`:24-43`（目录源与 `pluginsEnabled` 热切换）、`:245-268`（client/server/shared 贡献边界）、`:274-307`（SDK import 边界表与编译期强制）、`:563-581`（notifications.send 限流）；`packages/server/src/server/plugins/notifications.ts:8-17`（标题 ≤160、正文 ≤500、key ≤128、open id ≤256、open ≤1024B、data ≤1024B；去重窗口 60s；每插件去重键上限 512；令牌桶 burst 10、refill 1/6s）
- 契合点：本工作区已有 `packages/plugin-sdk`；通知限流常量可直接抄。
- 移植成本：中（双运行时需进程隔离；限流部分低）
- 建议：借鉴（先抄通知限流常量与去重窗口；双运行时暂缓）

### 计划任务 cron + heartbeat
- 来源：`public-docs/schedules.md:11-20`（schedule 每次新建 agent；heartbeat 复用同一 agent 继续对话；CLI 预设 `5m`/`1h` 编译为 cron）；`packages/server/src/server/schedule/cron.ts:82`（validateScheduleCadence）、`:94`（computeNextRunAt）、`:104`（limit=366*24*60）、`:15-27`（startOfNextMinute）；`schedule/service.ts:288`（ScheduleService）、`:1168`（buildScheduleAgentConfig）；`packages/protocol/src/schedule/cadence.ts`、`cron-expression.ts`、`types.ts`
- 契合点：本工作区有定时任务能力与 swing-dev 机动巡检；heartbeat 式「唤醒已有 agent 继续」与会话续做契合。
- 移植成本：中
- 建议：借鉴（heartbeat 优先；cron 视需求）

### Provider 插件契约与 usage sources
- 来源：`docs/plugins.md:583-699`（provider 注册契约：command/status/installation/getCatalogCacheKey/launchWrap）、`:706-710`（usage sources）；`plugins/` 下 10 个 `*-usage-source`（claude/codex/copilot/cursor/kimi/minimax/grok/zai/opencode-go/openrouter-host）；`docs/providers.md:337`（Usage sources）
- 契合点：本工作区已有 4 家 CLI agent 适配层与账号/配额面板（`Docs/research/accounts/`）；usage 采集插件化与配额面板契合。
- 移植成本：中
- 建议：借鉴（usage 采集可插件化；provider 安装/状态契约先不做）

### 插件目录 / managed source 与 preview/apply
- 来源：`docs/plugins.md:48-69`（目录布局 + `paseo-plugin.json` 的 `requirements.paseo`）、`:95-139`（builtinPlugins 注册）、`:141-165`（plugin-overview 协议）、`:182-207`（ManagedPluginSources 获取与 preview/apply）、`:209-243`（build argv 准备步骤）
- 契合点：本工作区有 `packages/plugin-sdk` 与 `unslop/` 等本地包；插件来源管理可复用。
- 移植成本：高
- 建议：放弃（当前插件面小，目录源管理是过度设计）

### Relay 端到端加密与噪声
- 来源：`docs/relay-endpoint-security.md:7`（两种模式）、`:18`（noise mapping）、`:54`（negotiation and admission）、`:68`（enforcement flag）、`:78`（known limitation）
- 契合点：本工作区为本地单用户 + 可选云；relay 面向多租户远程接入。
- 移植成本：高
- 建议：放弃（无 relay 部署）

### 语音本地优先
- 来源：`public-docs/voice.md:11-15`（local-first，可全离线；voice reasoning 复用本机已装 provider）；`packages/expo-two-way-audio/`（`AudioEngine.kt` 24108B、`AudioEngine.swift` 17680B、README 2983B）
- 契合点：本工作区已有 `Docs/designs/ui/2026-11-03-local-voice-input.md` 与 `Docs/research/ui/2026-11-03-local-asr.md`；本地优先原则一致。
- 移植成本：中（移动端原生模块）
- 建议：借鉴（本地 ASR 已有设计；双向语音暂缓）

### 浏览器自动化与移动端跨端
- 来源：`public-docs/browser.md:11-13`（agent 驱动真实浏览器标签页，打开 dev server、读页面、点击、填表、截图）；`packages/app`（Expo iOS/Android/web）
- 契合点：本工作区 desktop/mobile 已有壳；浏览器自动化需 CDP 与权限边界。
- 移植成本：高
- 建议：放弃（超出当前范围，且与「通用软件工程」边界内的浏览器验证不同）

## UI 设计借鉴

只梳理 UI/交互设计维度；功能面条目见前两章，不重复。来源路径均相对各参考项目根（multica = `D:\WorkSpaces\refs\multica`，paseo = `D:\WorkSpaces\refs\paseo`）。

### 看板列虚拟滚动阈值与 seed 兜底（multica）
- 来源：`packages/views/issues/components/board-column.tsx:48-80`（列宽 280、种子 10 张、估算卡高 110、`BOARD_VIRTUALIZE_THRESHOLD = 30`、`EMPTY_VIRTUOSO_COMPONENTS = {}`）、`:404-458`（`initialItemCount`、`defaultItemHeight`、`increaseViewportBy`、ref 未落定时 seed 兜底）
- 契合点：`apps/web` 四列看板任务量上升后必然遇到滚动性能；阈值 + 种子数是本工作区可直接抄的参数化策略。
- 移植成本：中（需引入虚拟列表依赖与滚动恢复）
- 建议：借鉴（先抄阈值/种子参数与「小列不虚拟化」，依赖选型另议）

### 插入位置不做预测 + 拖拽/沉降状态机（multica）
- 来源：`packages/views/issues/components/board-column.tsx:43-46`（注释：服务端 ORDER BY 用 PostgreSQL `en_US.utf8`，JavaScript 无法忠实复现，显示不准确的指示不如不显示）、`use-drag-settle.ts:35-121`（拖拽中与沉降期间冻结本地列镜像，`settleVersion` 触发一次重同步，等值守卫阻断冷载更新环）
- 契合点：本工作区看板拖拽已有实现（`Docs/参考代码索引.md` §①）；缺的是「服务端排序为准 + 拖拽期间本地镜像冻结」的确定性。
- 移植成本：中
- 建议：借鉴（取状态机与等值守卫；不引入服务端排序依赖）

### 截断才提示的 tooltip（multica）
- 来源：`packages/ui/components/common/truncated-tooltip.tsx:16-33`（只在实际裁剪轴上判截断）、`:76-120`（hover 前不挂载 tooltip）、`:145-171`（截断时才成为 tab stop）
- 契合点：`apps/web` 卡片标题/标识符/账号名大量 `line-clamp`；现在 hover 提示无差别弹出。
- 移植成本：低
- 建议：移植

### 列表列折叠保持滚动位置（multica）
- 来源：`packages/views/layout/list-column.tsx:20-27`（折叠时列仍挂载，保留列表滚动位置）、`:28-118`（`inert` + `w-0` + `overflow-hidden`，peek 时只有内层 motion 浮起）
- 契合点：本工作区看板/详情是列表+详情两栏；窄屏折叠侧栏若卸载会丢滚动与筛选状态。
- 移植成本：低
- 建议：移植

### 提交按钮三态与 disabled 理由（multica）
- 来源：`packages/ui/components/common/submit-button.tsx:70`（`mode = running ? "stop" : loading || busy ? "loading" : "send"`）、`:82`（`aria-disabled` 仍保留可点以显示理由）、`:86-88`（`focusableWhenDisabled` / `aria-busy`）、`:109-113`（busy 也转圈而非只变灰）、`:128`（tooltip 优先级 stop > 理由 > 常规）
- 契合点：本工作区任务/评论提交按钮需要区分「发送中 / 上传中 / 可停止」与「为什么不能发」。
- 移植成本：低
- 建议：移植

### 设置页快捷键录制与冲突检测（multica）
- 来源：`packages/views/settings/components/keyboard-shortcuts-tab.tsx:47-53`（`CaptureError` 五类：conflict/reserved/send/unsafe/unrecognized）、`:90-157`（`capture`/`commit` 流程）、`:239-253`（固定快捷键区）、`:286-433`（`ShortcutRow`：录音按钮 `aria-pressed`、错误 `role="alert"`）
- 契合点：本工作区 `kb`/swing-dev 有快捷键面（`Docs/designs/ui/`），但无录制式自定义。
- 移植成本：中（需快捷键表 + 冲突索引 + 保留键判定）
- 建议：借鉴（先抄冲突分类与「保留键不可改」规则）

### 主题预览自绘应用窗口（multica）
- 来源：`packages/views/settings/components/theme-swatch.tsx:47-62`（10 种 swatch token）、`:65-121`（oklch 基准 + `var()` 递归解析 + `WeakMap` 缓存）、`:145-185`（SVG `viewBox="0 0 160 100"` 画 sidebar + page + brand 按钮）；`packages/views/settings/components/appearance-tab.tsx:44-90`（字体/字号/内容宽度/主题包导入导出的完整外观面）
- 契合点：本工作区有深色模式与 `Docs/designs/ui/` 设计页；主题选择器若无预览，用户只能盲选。
- 移植成本：低
- 建议：借鉴（先做静态 SVG 预览，不做主题包 ZIP 导入导出）

### Inbox 空态四态与内联撤销（multica）
- 来源：`packages/views/inbox/components/inbox-empty-state.tsx:39-48`（四态：选择提示 / Snoozed / Archived / 过滤空 / Inbox Zero）、`:90-123`（按 `entry.kind` 分派撤销，失败保留可重试）、`:229-293`（Inbox Zero 的图形 + 撤销 + snoozed 摘要）；`inbox-undo-toast.ts:5-48`（10s 内联撤销 + `Z` 键）；`inbox-list.tsx:25-47`（行高估算 58 与「Tab 只到已挂载行」的已知取舍说明）
- 契合点：本工作区有通知/待办面与 `swing-dev` 机动巡检；「批量操作后 10 秒内可撤销」是低成本高感知的交互。
- 移植成本：中（需 pending 单例 + 撤销分派 + toast）
- 建议：移植

### 能力横幅：只读原因的文案表（multica）
- 来源：`packages/ui/components/common/capability-banner.tsx:4-16`（resource 与 reason 枚举）、`:34-63`（`role="status"` + 虚线边框 + 锁图标）、`:65-93`（`getCopy` 文案表：guest 只读、最后一个 owner 不可降级、私有资源仅 owner 与管理员）
- 契合点：本工作区一卡一占用者、他人不可改；现在缺「为什么不能改」的可读解释。
- 移植成本：低
- 建议：移植

### 分段式 section 错误边界（multica）
- 来源：`packages/ui/components/common/error-boundary.tsx:28-35`（注释：包住时间线、评论列表、侧栏面板等单节，避免单节渲染崩溃整页白屏；整页用路由级错误 UI）、`:36-79`（`resetKeys` 自动 reset）、`:81-101`（`DefaultFallback` `role="alert"` + Try again）
- 契合点：本工作区看板/详情/日志多面板；单面板异常不应整页崩。
- 移植成本：低
- 建议：移植

### 外观令牌一次写入全部主题（paseo）
- 来源：`packages/app/src/appearance/apply.ts:15-33`（`AppearanceInput` + 派生字号 ramp 注释）、`:34-53`（`scaleFontSize` 按 UI base 比例缩放 sm→2xl）、`:64-110`（`themeKeys = [activeTheme, ...其余]` 逐主题 `UnistylesRuntime.updateTheme` 写 fontFamily/fontSize/lineHeight/contentMaxWidth/`colors.syntax`）
- 契合点：本工作区多主题若逐主题手写 CSS 变量易漏；一次写入 + 幂等注释（`code` 绝对设为 `codeSize`）可直接借。
- 移植成本：低
- 建议：移植

### 主题瓦片 16:9 自绘预览（paseo）
- 来源：`packages/app/src/appearance/theme-picker.tsx:20-24`（system/auto 置首，注释「System leads the grid because it is the default.」）、`:26-31`（`PREVIEW_ASPECT_RATIO = 16/9`，「每个主题用自己的 token 画小预览，选瓦片即整应用主题」）、`:214-293`（tile/preview/previewLine/systemDarkHalf 样式）
- 契合点：与 multica 的主题预览同源思路；本工作区设置面板可二选一。
- 移植成本：低
- 建议：移植（与 multica 版合并为同一组件）

### 密度按指针/触摸分档（paseo）
- 来源：`packages/app/src/styles/density.ts:11-18`（只有 opt-in 表面用触摸尺寸，plain token 始终 pointer 尺寸）、`:22-34`（`rowHeight` touch 44 / pointer 36、`tightRowHeight` 44/28、`iconButton` 工具条高度、`blockGap` xs/md）、`:36-59`（`resolveDensity` / `densityIconProps`）
- 契合点：本工作区 desktop 与 mobile 共用设计 token；「触摸目标 vs 指针紧凑」是跨端一致性的关键参数。
- 移植成本：低
- 建议：借鉴（先抄 touch/pointer 两档与 `bySizing` 写法）

### 无文字加载态与骨架脉冲（paseo）
- 来源：`packages/app/src/components/ui/loading-state.tsx:11-14`（注释：只有一个居中 spinner、无可见文字，切换 cache/host/fill 等待时位置不移动）、`:15-32`（`accessibilityLabel` 仅屏幕阅读器可读）；`packages/app/src/components/ui/skeleton.tsx:4-34`（`Animated.loop` 1s 0.4↔0.8 透明度脉冲，`useNativeDriver`）
- 契合点：本工作区任务启动/日志加载/账号同步多处等待态；统一「无文字 spinner + 骨架」可减少布局抖动。
- 移植成本：低
- 建议：移植

### 状态徽章四变体（paseo）
- 来源：`packages/app/src/components/ui/status-badge.tsx:5`（`success | warning | error | muted`）、`:15-42`（`label` + 可选 `leading` + `sm|xs`）、`:44-86`（pill 圆角 + 边框 + `status*Tint` 背景 + `status*` 文字色）
- 契合点：本工作区卡片状态/验收状态/配额状态需要统一徽章语义，而不是散用色块。
- 移植成本：低
- 建议：移植

### 侧栏空态是「体」不是「屏」（paseo）
- 来源：`packages/app/src/components/sidebar/empty-states.tsx:31-38`（注释：列表模式的空态渲染在列表自己的滚动区、在它已拥有的 section header 之下；替换列表而非替换其 body 会连 header 一起消失——这正是「过滤掉最后一行把正在过滤的菜单关掉」的原因）、`:39-68`（`SidebarFilterEmptyState` 一键清空全部过滤）、`:70-107`（项目空态给 Add project / Import session）
- 契合点：本工作区侧栏筛选/搜索已有；空态接管整页是常见回归源。
- 移植成本：低
- 建议：移植

### 紧凑头 islands 无背景与标题骨架（paseo）
- 来源：`packages/app/src/components/headers/compact-header.tsx:43-50`（注释：导航钮与操作各自成岛，标题左对齐居中，header 与岛都不画背景，流式内容与浮层内容下观感一致）、`:51-101`（`paddingTop = insets.top + (usesTitlebarHeight ? 0 : HEADER_TOP_PADDING_MOBILE)`）、`:103-126`（`loading` 时标题换骨架条）
- 契合点：本工作区 mobile 壳与 desktop 标题栏需要同一套「岛」模型；标题骨架避免加载时跳字。
- 移植成本：低
- 建议：借鉴（移动端优先）

### 同步 loader 点阵（paseo）
- 来源：`packages/app/src/components/synced-loader/state.ts:1-2`（`SYNCED_LOADER_DURATION_MS = 950`、6 点）、`:4-11`（6 帧透明度矩阵）、`:16-31`（`getSyncedLoaderStep` / `getSyncedLoaderDotOpacity`）
- 契合点：本工作区有同步/索引/快照类等待；点阵比单 spinner 更「有进度感」，且可纯 CSS/RN 实现。
- 移植成本：低
- 建议：移植

## 不移植/放弃清单

| 条目 | 来源 | 理由 |
| --- | --- | --- |
| Autopilot cron（multica） | `jobs_autopilot.go:31/38/44` | 本工作区无 cron 需求；swing-dev 已覆盖机动巡检，引入调度 plan 语义是过度设计 |
| VCS webhook / CI 状态镜像（multica） | `vcs_webhook.go:94/244/353` | 本工作区无 VCS 集成；需 webhook + 密钥密封 + 仓库白名单，收益不覆盖成本 |
| metrics-only 分析事件（multica） | `analytics/events.go:54/88` | 无遥测；引入即增加事件面与隐私面 |
| Git bundle 签名校验（multica） | `gitca.go:24/70/133` | 仅在引入 bundle 传输时需要；当前 `*.jsonl` 快照不依赖 |
| 插件目录 / managed source（paseo） | `docs/plugins.md:48-69/182-207` | 插件面小；目录源注册与 preview/apply 是平台级投入 |
| Relay 端到端加密与噪声（paseo） | `docs/relay-endpoint-security.md` | 无 relay 部署形态 |
| 浏览器自动化（paseo） | `public-docs/browser.md:11-13` | 需 CDP 与权限边界，超出当前范围 |
| 移动端跨端（paseo） | `packages/app`（Expo） | 本工作区移动端为壳；重写为 Expo 不现实 |
| 双向语音（paseo） | `packages/expo-two-way-audio/` | 本地 ASR 已有设计；双向语音需原生音频引擎，暂缓 |
| multica daemon 环境注册（multica） | `CLI_AND_DAEMON.md:329-344` | 与 DSH 工作区模型不符；只取其日志读取与脱敏部分 |
| multica 设置页 20+ 频道/插件/席位 tab（放弃） | `packages/views/settings/components/`（channels-tab、plugins-tab、members-tab、seat-invite-purchase、voice-input-tab 等） | 本工作区无多 IM 频道与席位计费模型；整套平台面板是过度设计 |
| multica 主题包 ZIP 导入导出与本地字体发现（放弃） | `appearance-tab.tsx:44-90`（`exportTheme`/`themeFromFiles`/`writeZip`/`useLocalCjkFonts`） | 当前主题面小；ZIP 打包与字体发现是平台级投入 |
| paseo 桌面端自定义标题栏捕获/拖拽（放弃） | `packages/desktop/capture-harness/`（titlebar-drag.js、run.sh、editor-targets） | 本工作区 desktop 已有壳；重做标题栏与编辑器目标探测 ROI 低 |
| paseo 移动端长按拖拽排序全套（放弃） | `packages/app/src/components/sidebar/use-long-press-drag-interaction.ts`、`components/drag-reorder/` | 移动端为壳；需先有可排序的移动端列表 |
| paseo 分段控件段下 tooltip（放弃） | `packages/app/src/components/ui/segmented-control.tsx:16-38` | 与「截断才提示」规则冲突：段标签短，tooltip 属噪音 |

## 结论

按优先级排序的 top 建议：

1. 移植 multica 失败原因分类学（`server/pkg/taskfailure`）：本工作区 `server/` 同为 Go，词表 + Classify 可直接落，且是重试/终局判定的公共底座。
2. 移植 paseo 客户端能力协商（`packages/protocol/src/client-capabilities.ts`）：多端协议兼容的成本最低、收益最直接，且带 COMPAT 移除日期的注释规范可一并抄。
3. 移植 paseo 披露保持（`docs/agent-stream-disclosure.md`）：只动交互层，解决长回复被流式输出反复拉回底部的问题。
4. 移植 multica 截断才提示的 tooltip（`packages/ui/components/common/truncated-tooltip.tsx:76-120`）：纯交互层、无后端依赖，是 UI 条目里成本最低、覆盖最广的一条。
5. 移植 multica inbox 分组与静音默认值（`server/internal/inbox/registry.go`）：先抄分组枚举与「点名不与评论同组」规则。
6. 移植 paseo 外观令牌一次写入全部主题（`packages/app/src/appearance/apply.ts:64-110`）与主题瓦片预览（`theme-picker.tsx:26-31`）：多主题一致性的底座，抄完可直接支撑设置面板。
7. 移植 multica Inbox 空态四态与内联撤销（`packages/views/inbox/components/inbox-empty-state.tsx:39-48`、`inbox-undo-toast.ts:5-48`）：批量操作可撤销的感知收益高。
8. 移植 multica 能力横幅与 section 错误边界（`packages/ui/components/common/capability-banner.tsx:65-93`、`error-boundary.tsx:28-35`）：前者解释「为什么不能改」，后者防单面板崩溃整页白屏。
9. 借鉴 paseo 编排技能（`public-docs/skills.md:13-18`）：与本工作区 `skills/` 同源，先做 handoff 与 committee。
10. 借鉴 multica 密钥密封格式与 AAD 绑定（`docs/agent-secret-encryption.md:19-50`）、paseo 时间线序列与分页补齐（`docs/timeline-sync.md:29/84/142`）、multica 维护作业 processor 契约（`docs/maintenance-jobs.md:229-237`）：均为后续卡片的底座，先定契约再实施。

未验证与待确认项：

- 本任务为只读调研，未运行任何构建、测试或 lint；无验证命令可附。
- 未做逐项许可证审计，只报类型：multica = Apache-2.0 加 Part I 附加条款（`server/ee`、`packages/ee` 商业许可）；paseo = 自有许可证（Copyright 2025-present Mohamed Boudra），除第三方组件外 Apache-2.0。
- multica 部分文件只读函数签名与常量，未读完整实现（如 `failure.go` 的 witnesses 全文、`classify.go` 各 provider 分支），分类器行为细节待实施时确认。
- paseo `public-docs/` 与 `docs/` 双份文档，行号以本次读取为准；`.zh-CN.md` 未读。
- 本工作区 `server/` 的失败处理、重试与 resume 代码位置未逐行核对；报告只给契合点与建议，实施前需再定位直接调用方。
- paseo `docs/orchestration.md` 与 `docs/orchestration-workflows.md` 在 `docs/` 下未找到（可能在 `public-docs/` 或已更名），编排流程细节未验证。
- UI 条目均未在真实浏览器或设备上验证：只读组件源码与样式常量，未跑两项目构建、未做视觉走查；主题令牌的实际观感（尤其 oklch 取值与深色档）待实施时确认。
- multica UI 侧未读 `packages/views/issues/components/board-view.tsx`、`packages/views/inbox/components/inbox-bar.tsx`、`packages/views/settings/components/settings-layout.tsx`、`apps/web/components/i18n/locale-bundle.tsx` 与 9 个语言包，多语言与整体设置布局未覆盖。
- paseo UI 侧未读 `components/composer/`、`components/chat-rail/`、`components/tool-calls/`、`components/drag-reorder/` 与 `components/sidebar/sidebar-projection.ts` 实现，只列目录；侧栏分组投影与拖拽排序的细节待确认。
- 两项目的桌面端实现（multica `apps/desktop` 与 paseo `packages/desktop`）只列文件，未读源码；desktop 契合点为推断，非实测。
