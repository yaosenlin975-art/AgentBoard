---
id: 868fac25-28f3-40a8-a9ed-3ea094355214
slug: multica-porting-blueprint
title: "multica 移植蓝图：执行域重建+触发交互+ACP"
revision: 4
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: chat
category: design
landed: partial
sources:
  - source_id: "file:refs-multica"
    source_type: file
    locator: "D:/WorkSpaces/refs/multica"
    captured_at: 1796179937973
    content_hash: 83c91d92d69415a217a878f7ee7ba31042a424a8bb9fb0e5dfe465dccb0c4548
  - source_id: "file:agentboard"
    source_type: file
    locator: "D:/WorkSpaces/任务看板"
    captured_at: 1796179937973
    content_hash: 54fa0a5c7891695ac2d2b997dc9c394ff87ab4b4f741e84a3092ef603a950e4c
evidence:
  - source_id: "file:refs-multica"
    locator: "server/internal/handler/daemon.go:3813-3830"
  - source_id: "file:refs-multica"
    locator: "packages/core/issues/run-steering.ts:36-118"
  - source_id: "file:agentboard"
    locator: "apps/server/src/api/routes.ts:355"
  - source_id: "file:agentboard"
    locator: "apps/server/src/db/schema.ts:98-109"
content_hash: 86edff254f059e05ee70ac27bcc15f7b91f4355076aa3ea075f0a8bd0b250f91
expires_at: null
created_at: 1796179937979
updated_at: 1796222988766
created_by: opencode-ses_dcb6a
updated_by: kb-cli
change_note: ""
---

# multica 移植蓝图（2026-12-02）

调研基线：multica HEAD `1d46981`（2026-12-01，D:\WorkSpaces\refs\multica）；AgentBoard HEAD `9d98387`。全部坐标实读核验；未核项标注「未验证」。本页取代旧报告 Docs/research/refs-portability.md / ours-vs-refs.md 中「D 类共同前提缺失」的结论——用户已决定重建执行域（见下）。

## 一、两个必须先说的事实

### 1. multica 有完整会话复用（用户此前判断有误）
同 issue 同 agent 默认续接上一会话，不是每次全新上下文：
- 派发时取最近 (agent,issue) 会话：server/internal/handler/daemon.go:3813-3830 → `GetLastTaskSession(AgentID, IssueID)`（server/pkg/db/queries/agent.sql:1175），要求 RuntimeID 一致，连同 PriorWorkDir 一起复用。
- 入队默认 forceFreshSession=false（service/task.go:1236/:1310、comment.go:2680、issue.go:984）；fresh 仅手动 --fresh rerun、瞬态失败自动重试、渠道 /new。
- 毒化防护：resumeUnsafeFailureReason（service/task.go:5922）列 iteration_limit/context_overflow/codex_resume_oversized 等终局错误不复用；retired_session_id 永久退役取消且零输出的会话（MUL-8188）。
- 续接失败降级：workdir/session store 不可达 → 丢指针并告知 agent 上下文已断（daemon.go:7287）；resume 被拒且零工具输出 → 清 session 重跑一次（daemon.go:9799 shouldRetryWithFreshSession）。
- ACP 侧：session/resume 或 session/load（opencode_acp.go:529-548，load 会回放全部历史为 session/update）；isACPResumeRejected 宽词表判定拒绝（acp_session.go）。
- 另有 warm pool（pkg/agent/warm_pool.go:55）按 (provider,sessionID) 保暖进程跨轮免 spawn。
AgentBoard 旧实现只有一条 `reuse_session==='last'` SQL（git show b372899^:apps/server/src/services/sessionManager.ts:649-657），无毒化/降级/退役。重建时应抄 multica 这套，而不是恢复旧版。

### 2. AgentBoard 的聊天/派发域是 4 天前主动下线的，本次是方向反转
2026-11-28 提交链 78d0fb1→33d1f4d→b372899 删除 chat 视图 16 组件、sessionRoutes(527行)/sessionManager(1339行)/dispatch/persona/team/expertPackage；父卡明确「按确认范围删除…包括任务派发与评论唤醒」，知识页 c9eec547（slug retire-chat-experts-accounts）记录边界。DB 表全部保留（schema.ts:98-109 session/message + sessionTurn/sessionEvent/approvalRule 等迁移仍注册）。旧代码可 `git show b372899^:<path>` 恢复参考。重建方案必须显式声明推翻该次瘦身决定，并更新该知识页边界。

## 二、架构对照：差在哪一层

| 层 | multica | AgentBoard 现状 | 差距 |
|---|---|---|---|
| 执行器 | server 建 run→daemon claim→pkg/agent 适配→回写；单表 agent_task_queue 全生命周期 | 唯一生产 runTurn 是 SMART-CREATE 草稿一次性调用（issueRoutes.ts:178）；外部 agent 经 kb CLI 自驱 | **核心缺口**：无常驻轮次执行器 |
| 协议 | 三族并存：stream-json(Claude/Cursor)、手写 Go ACP JSON-RPC(Hermes/Kimi/Grok/OpenCode≥1.15)、Codex app-server | packages/adapters 四家 CLI 子进程+UnifiedEvent，已有 adapterSessionId resume | 契约可保留，缺 ACP 通道与常驻进程管理 |
| 会话 | session_id 早钉（首条 system 消息即 PinTaskSession）+毒化/退役/降级 | 表在、逻辑删 | 重建逻辑，表可复用 |
| 触发 | 评论 @mention 路由 5 source + preview + steer + coalesce | 评论纯记录（woke 恒 false） | 全新建 |
| 前端状态 | TanStack Query staleTime∞ + WS patch 缓存，不轮询 | react-query 5.90 已在但无 WS→cache patch 体系 | 补 realtime 层 |
| UI 分层 | ui(无业务原语)/views(业务页面)/core(数据层) 三包，web/desktop 薄壳共享 | apps/web 单包 components/* | 可选演进，非必须 |

关键判断：**不需要照搬 multica 的 server/daemon 分离**。multica 分 daemon 是因为 SaaS 多机执行；AgentBoard 单机本地，执行器直接放 apps/server 进程内即可（旧 sessionManager 就是这个形态）。要抄的是它的**语义**（run 状态机、会话复用规则、触发路由、steer 回执），不是部署拓扑。

## 三、移植清单（按依赖排序）

### P0 执行域重建（其余一切的前提）
1. **run 状态机 + 常驻执行器**：queued→dispatched→running→completed|failed|cancelled（+waiting_local_directory 可省，单机无此态）。参考 migrations/001_init.up.sql:127 agent_task_queue、055 租约/attempt/max_attempts 默认 2/failure_reason/last_heartbeat_at。并发三级可简化为全局+per-agent 两级（multica 默认 20/6）。落点：复活 sessionManager 骨架 + 新 taskQueue 服务。
2. **会话复用四件套**：GetLastTaskSession 等价查询（每会话取最新终态行再过滤）+ 毒化 reason 表 + resume 拒绝降级重跑 + retired 标记。packages/shared SessionErrorCode 已有 QUOTA_EXCEEDED/RATE_LIMITED/AUTH_FAILED/CONTEXT_OVERFLOW 词表（types.ts:225）、messageSignals.ts:35 classifySessionError 已在——扩词表即可，不用重写分类器。
3. **失败分类与重试白名单**：只重试瞬态（进程崩溃/网络/provider_network），auth/quota/配置/context_overflow 终局。参考 service/task.go:6048 MaybeRetryFailedTask。现有 classifySessionError 已把前四类判 retryable=false，方向一致。
4. **事件流持久化 + WS 推送**：task_message(task_id,seq,type,tool,input,output) 等价表已有（message + sessionEvent 迁移）；批量 flush 150ms、幂等 seq 去重、mid-run usage snapshot。WS 事件名对齐 task:queued/running/message/completed/failed/cancelled。

### P1 触发与交互（用户点名要的「评论区交流」「聊天触发动作」）
5. **评论触发路由**：@agent/@squad 显式 mention 优先，隐式回落 assignee/thread-parent/conversation；/note 不触发；同 agent 去重；等待 run 合并后续评论（coalesce）。参考 handler/comment.go:2738 computeCommentAgentTriggers + util/mention.go:50。AgentBoard 旧版是「占用者唤醒」（claimed_by+session_id），比 multica 粗糙，建议直接上 mention 路由。
6. **发送前 trigger preview + chips**：POST preview 返回每个收件人将发生什么；前端 chip 显示动作菜单（steer/after_run/restart/start/skip），blocked 目标显名警告。参考 comment-trigger-chips.tsx:33-44、use-comment-trigger-preview.ts:12（debounce 300ms）、core/issues/run-steering.ts:36-118（RecipientAction 模型可直接翻译成 TS 共用类型）。
7. **steer（运行中追加输入）**【已落地，卡 77a8bc15】：`run_supplement` 表(pending/delivering/delivered/failed + failure_reason/attempt_count/delivered_at) + `agent_run.supplement_capability` 能力列（steer/after_run）+ 注入 + WS `supplement.changed` + 回执 SteerBadge 挂评论。注入能力由 `TurnHandle.supplement?`（adapters 可选成员）声明；未实现 supplement 的适配器降级 after_run（回执 pending，下一轮 run start 时并入 prompt 并置 delivered）。run 终态时 delivering 回执落 failed(turn_ended)。注入为 fire-and-forget（httpMutation 要求同步返回）。参考 task_supplement.go:317、migrations/538。
8. **chat 私聊域**：per-user×per-agent 会话、⌘J 浮窗+整页、停止未产出退回输入框、quick_actions pills。旧 ChatPanel/Composer/MessageList 可作起点但按 multica 交互重做：live 行与落库行共享 key `task:<taskId>` 防重挂（chat-message-list.tsx:156-174）、闭合 fence 才升级富块（streaming-fence.ts:6-25）、live-end latch 跟随状态机（transcript-follow.ts:1-30）。

### P2 执行可视化（multica UI 最值得抄的部分）
9. **transcript 步骤折叠**：tool_use+tool_result 按 call ID 配对成一行（build-steps.ts:1-60），连续同工具≥3 折叠（shell 永不折叠），durationMs 双时间戳才计。75 调用 150 行→75 行。
10. **内联 run 卡 + 执行日志侧栏**：评论 header 压缩 live run（inline-comment-run.tsx:63-80）、侧栏 LIST_ROWS=3 活跃永不截断、全史只在 Runs dialog 打开时加载、历史折叠 run 不拉 transcript。thinking 预览先 redactSecrets 再截断。
11. **diff 高亮整块再拆行**（diff-highlight.ts:1-9，lowlight 与评论区同一引擎）；密钥脱敏 redact.ts。
12. **agent presence 两维**：availability（runtime 健康 3 色点）与 workload（working/queued/idle chip）分开；行级 hover 卡 OPEN_DELAY_MS=900 防路过误触。

### P3 前端基建（随 P1/P2 顺带落地，不单独立项）
13. **WS→query cache patch 体系**：集中 use-realtime-sync + 各域 ws-updaters + revision 防乱序 + 批量 flush；staleTime∞ 不轮询。消息合并 mergeTaskMessagesBySeq/unionTaskMessagesBySeq（core/chat/queries.ts:331/:373）防 WS 与 backfill 竞态丢帧。
14. **拖拽沉降冻结**：use-drag-settle.ts:36-50 拖拽期间冻结本地列镜像防 WS 打翻乐观移动（现有 dnd.ts commitDrop 回滚已在，补冻结层）。
15. **虚拟化 + 首帧种子**：react-virtuoso + VIRTUOSO_SEED_COUNT=30 真实行切片防白闪（virtuoso-seed.tsx:14）。旧核对判 C（无性能证据），重建后长 transcript/长时间线使其变为必需。
16. **命令面板 cmdk + Linear 风格快捷键表**（Mod+K/C/Mod+J/G 序列）+ 可撤销 toast（10s 窗口）。对应旧 B37。
17. **设计 token 收敛**：角色命名字号阶梯（micro11…display36 绑 line-height，--font-scale 只缩字号）、oklch + WCAG AA 钉死 muted-foreground、动效 token。tokens.css:97-131/:163-242 可整段借鉴进现有 Tailwind 4 @theme。

### 明确不移植
- server/daemon 分离、runtime 心跳/重连宽限、cloud runtime、channels（Slack/飞书等）、VCS GitHub App、Yjs 协同编辑、i18n 9 语言、mobile、autopilots cron/webhook（swing-dev 已覆盖巡检）、inbox 全套（先做通知徽标即可）、squads 完整协议（先单人 agent，leader 委派后置）、skills 市场/URL 导入（本地 skillsSync 已在）、密钥 KMS（DPAPI 已更贴合单机）、analytics 计费。
- 许可证注意：Apache-2.0 + Part I 附加条款（托管/嵌入商用需授权、品牌署名），server/ee 与 packages/ee 商业许可。**抄语义与交互模式安全；整段复制代码需遵守 NOTICE 署名，ee 目录不碰**。

## 四、ACP 引入方式（用户点名）
multica 的 ACP 客户端是 Go 手写 JSON-RPC（hermes.go:1315 request、:697 initialize、:736 session/resume、:917 session/prompt），非 npm SDK。我们是 TS：直接用官方 `@agentclientprotocol/sdk`（Zed 维护，MIT，未验证版本兼容细节，实施前核）。落点 packages/adapters 新增 acp backend：initialize→session/new|load→session/prompt→session/update 流映射到现有 UnifiedEvent（text/thinking/tool/ask/end 一一对应）；ask 事件对接现有 TurnHandle.answer。opencode≥1.15 原生 ACP，可作首个试点替换现有 opencode 子进程适配；codebuddy/dsh 无 ACP 则保留 stream-json 通道。**契约 AgentAdapter 不动，ACP 只是第五种实现**。

## 五、建议实施顺序（每阶段独立可验收）
1. 阶段一：P0 执行域（run 表+执行器+会话复用+事件流 WS）——验收：站内派一张卡给 opencode，跑完回写评论，二次派发续接同一 adapter session。
2. 阶段二：P1 触发（mention 路由+preview chips+steer）——验收：评论 @agent 触发 run，运行中追评 steer 进当前轮，chip 预告与实际一致。
3. 阶段三：P2 可视化（transcript 折叠+内联 run 卡+侧栏）+P3 基建随附。
4. 阶段四：chat 私聊浮窗 + ACP 试点。
每阶段建父卡拆子卡；阶段一开工前先修订知识页 c9eec547 下线边界（记录方向反转）。

## 六、验证缺口
- @agentclientprotocol/sdk 版本/许可/opencode ACP 兼容性：未验证，实施前核。
- multica 行号基于 HEAD 1d46981，上游更新会漂移。
- 旧 sessionManager 恢复可行性未实测（git show 可读，编译依赖未核）。
- 未跑任何构建/测试；本页全部结论来自源码阅读。

---

## 附录（2026-12-02 增补）：任务分配全链与 Rust 评估

### A. 分配机制三层（源码坐标基于 multica HEAD 1d46981）

**1. 判定层——单一谓词 WillEnqueueRun**（server/internal/service/issue_trigger.go:115-246）：preview 与写路径共用（MUL-3375 修四入口漂移）。source=assign(create/换 assignee)|status(backlog→active)。拒绝顺序：open blockers→triage→assign+backlog(Deferred)→canAccess(先于 readiness 防探测)→archived→无 runtime→自环(status)/自认领(assign)→hasPendingRun(Coalesced,fail-closed)。squad 解析 leader 同检但不做 pair-scoped 自认领抑制。offline 仍入队（等机器回来），仅 BLOCKED 拒且留系统评论解释（MUL-6164）。

**2. 路由层——评论触发 computeCommentAgentTriggers**（server/internal/handler/comment.go:2738-2852）：/note→nil；显式 @agent/@squad 赢过 @all（MUL-5411）；member @人/@all 无 agent→nil；agent 作者只走 squad leader 回路；member 回复 agent 评论→父作者；回复 member 根→根首个显式 mention 定 owner，否则 ListConversationRootOwners 查参与 agents（conversation_continuation）；纯人对人回复不启动 assignee；顶层→assignee fallback。**@mention 无 status 门控——done/cancelled 也可触发**。每路 canInvokeAgent+thread 级 hasPending。

**3. 队列层——唯一索引+claim SQL**：pending 唯一索引现为 **thread 级** (issue_id,agent_id,COALESCE(comment_thread_id,零UUID)) WHERE queued/dispatched（server/migrations/452_agent_task_pending_thread_unique.up.sql:2-5）——同 issue 同 agent 不同线程可各有 pending run。ClaimAgentTask（server/pkg/db/queries/agent.sql:877-942）：FOR UPDATE SKIP LOCKED；runtime online+新鲜+rebind fence；NOT EXISTS 同 (issue,agent) 活跃（chat 按 session、doc 按 doc、quick-create 按四 FK 全 NULL）——**不同 agent 并行同 issue，同 agent 同 issue 串行**；ORDER BY priority DESC,created_at ASC。三级并发：daemon 20/agent 6/runtime cap 行锁。

**合并防丢**（comment.go:2182-2293）：maxAttempts=4；不变量「success-shaped 结果必须有 COMPLETED 写背书」：(a)同 head QUEUED→MergeCommentIntoPendingTask 原子重归因（agent.sql:1902，trigger/originator/accountable/MCP overlay 全套移到新评论的人，MUL-4302）；(b)AlreadyPending→completion reconcile 按时间戳覆盖；(c)worker reply/lost race→registerPlannedCommentForActiveTask 登记 planned input；(d)fresh enqueue 撞索引再循环；不收敛→Blocked+InternalError 绝不假 deferred。

**上下文经济**：issue_snapshot v1 只比 title+description SHA-256（handler/issue_snapshot.go:33；status 剔除因 agent 自翻状态误报，实测 unchanged 17→4）；prompt 三态渲染（daemon/execenv/issue_state_instructions.go:45）：cold 无条件读/resumed+known+unchanged 免读/resumed+changed 列字段名+读。decode ok=false 必须映射「未比较」绝非「未变化」。coalesced 评论逐条带 thread id 嵌入 prompt（MUL-4195）；多线程各自回复（MUL-4348）；reply --parent 每轮重发+taskCoversReplyParent 白名单守卫（防 resumed 漂移 GH#6264）。

**preview 端点**：POST /api/issues/preview-trigger（router.go:2376，支持 is_create+批量）与 POST /api/issues/{id}/comments/trigger-preview（:2386，sanitizeNullBytes 同入口 GH#5388）。前端 packages/views/issues/hooks/use-issue-trigger-preview.ts:54 故意不被 WS task 事件失效（advisory，写路径权威重判）。

### B. issue 详情绘制

TimelineItem 判别联合 run|comment|resolved-bar|activity-group（packages/views/issues/components/issue-detail.tsx:519-523）→flattenGroups(:530) 投影成 Virtuoso 扁平行。活动块折叠 LAST_ACTIVITY_BLOCK_VISIBLE_LIMIT=8；TIMELINE_OVERSCAN 800px；深链 LANDING_OVERSCAN_STEPS=[0,200,400]+CHROME_HOLD 500ms 防跳动。runs 穿插排序 comment-runs.ts:242 orderTimelineWithRuns（已发布 reply 的 run 让位给 reply 行；整秒平局按 slot 行 created_at,id 破）+:302 orderThreadWithRuns（working run 插在 anchor 输入后+同输入更早 run 后+enqueue 前发生的行后）。resolved 折叠只留 resolution reply+仍工作的 run。

### C. Rust 后端评估结论：不换

- 前后端已分离：apps/web(vite SPA)↔apps/server(express REST+WS 127.0.0.1:8787)；桌面壳 desktop/src-tauri 已是 Rust（spawn node server）。
- 规模：apps/server/src 25,513 行 TS + packages/{adapters,shared,cli}/src 12,978 行 + apps/mcp/src 2,501 行。kb CLI 是外部 agent 唯一工作面（Node 生态）；换 Rust 则四包重写或跨语言 IPC。
- 瓶颈在 CLI 子进程与 LLM 网络，不在 server 语言；better-sqlite3 同步驱动单机足够。sherpa-onnx-node 语音无成熟 Rust 等价绑定（未核）。
- multica 用 Go 单二进制+daemon 同语言复用 pkg/agent；我们单机形态执行器放 server 进程内即可，不需要为语言统一而换语言。
- 若未来要多机 daemon 分发，再评估把执行器单独抽进程（语言仍可 TS）；Rust 收益（内存/单二进制分发）对本地单人工具不构成决策因素。

