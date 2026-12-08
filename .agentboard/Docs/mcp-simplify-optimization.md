---
id: ff0c782c-903a-498d-aec3-a890b0b32dab
slug: mcp-simplify-optimization
title: "MCP 简化优化：包内收敛 + schema 瘦身 + 前缀解析服务端化"
revision: 3
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: board
category: design
landed: landed
sources:
  - source_id: s1
    source_type: file
    locator: apps/mcp/src/tools/idRef.ts
    captured_at: 1796305801047
    content_hash: a4453fe072e932c473d2457ee825a44b4c93df9800a2627534143c85499eb624
  - source_id: s2
    source_type: file
    locator: apps/mcp/src/tools/tasks.ts
    captured_at: 1796305801047
    content_hash: c0af0f11cd1cccf46961a79e445645213b42776c765f28743e6ee3b1af132876
  - source_id: s3
    source_type: file
    locator: apps/server/src/api/knowledgeRoutes.ts
    captured_at: 1796305801047
    content_hash: b35fdadc61769eaa813257e8ca9d3c7cb73b06fdb9bd13040e051a615ebbd07c
  - source_id: s4
    source_type: file
    locator: apps/server/src/db/repos/issue.ts
    captured_at: 1796305801047
    content_hash: fc23403f66bfd60f4d204cb8b0ff7b5a1d01f4e3e9e2ca60cbe9b80dfe30d243
evidence:
  - source_id: s1
    locator: "apps/mcp/src/tools/idRef.ts:1-76"
  - source_id: s2
    locator: "apps/mcp/src/tools/tasks.ts:236-245"
  - source_id: s3
    locator: "apps/server/src/api/knowledgeRoutes.ts:388-397"
  - source_id: s4
    locator: "apps/server/src/db/repos/issue.ts:332-378"
content_hash: 1d10b3a4d704d73e23077dd12cdc8836dcad59dff6f2e25f09ff5d943ff9366a
expires_at: null
created_at: 1796305801053
updated_at: 1796308975280
created_by: lead-mcp-simplify
updated_by: mcp-dev-00000000
change_note: ""
---

# MCP 简化优化：包内收敛 + schema 瘦身 + 前缀解析服务端化

- status: landed
- date: 2026-12-03
- card: f69bb7ca-1702-4c69-a64b-22469315ce76（父卡）｜子卡 5513eb21（A）/ 4a06bfa4（B）/ 5e76d020（C）
- supersedes: 无（延续 `task-fetch-convergence` 的「精简默认」路线；CLI 侧先例见 `kb-cli-agent-usability-fixes`）
- 用户授权：m00001 请求对 apps/mcp 做与 KB CLI 同性质的简化优化；范围选项 C（A 包内收敛 + B schema/描述瘦身 + C 前缀解析服务端化）已选定。

## 1. 问题与需求

### 1.1 工具面体量（B 的动机）

实测基线（进程内探针，PassThrough + StdioServerTransport，initialize + tools/list）：

| 指标 | 值 |
| --- | --- |
| 工具数 | 46 |
| 描述总字符 | 4,138（7%） |
| inputSchema 总字符 | 49,616（85%） |
| tools/list 线上总字符 | 58,104 |

复算：`node apps/mcp/scripts/zz-size-probe.mjs`（临时探针，收尾删除；正式复算用 `pnpm --filter @agentboard/mcp list-tools --json` 后按同口径求和）。

schema 大户（字符）：revise_knowledge 3,538 / create_knowledge 3,401 / ask_decision 2,463 / complete_task 2,374 / read_knowledge 2,062 / update_task 1,928。

根因：zod `.describe()` 长文案 + JSON Schema 展开（enum、format、pattern、default、min/max 全量序列化）。每个会话启动都付这 ~58k 字符（约 15–18k tokens）。

### 1.2 包内重复（A 的动机）

- `apps/mcp/src/tools/tasks.ts:236` register 局部包装（写工具 onResult=compactMutationReceipt(boundedMutationData(data))）与 `:659` registerTaskMutation 完全重复。
- `apps/mcp/src/tools/changelog.ts:41-56` 手写 server.registerTool 包装，未用 `register.ts` 的 registerBoardTool（CR2-8 收敛漏网）。
- 样板三行组合 `resolveWorkspaceId(config,workspace_id,'task') + resolveTaskId(api,workspaceId,task_id) + requireAgentId(config)` 在 tasks.ts 重复 14 组；dependencies.ts 3 工具同模式。
- `apps/mcp/src/tools/knowledge.ts` history 三段体积拟合（:299-323）对真实服务端是死路径：`apps/server/src/api/knowledgeRoutes.ts:388-394` GET /pages/:id/revisions 恒返回 `{items:[],next_offset:null}`（§8 #5 放弃单页历史）。测试 mock 覆盖它，删除=契约变更，本轮保留+注释标注。

### 1.3 前缀解析整区扫描（C 的动机）

- `apps/mcp/src/tools/idRef.ts` resolveIdByRef：非 hex 或 ≥36 透传；否则 listAll() 整区翻页 → lowercase startsWith 过滤。
- `apps/mcp/src/tools/taskRef.ts` listAllIssueIds：GET /issues?workspace&fields=id,title,status,workspace_id&limit=100&offset 逐页直到 next_offset=null。本工作区 1,171 卡 = 12 次请求、~800 KB 传输，只为解析一个 8 位前缀。
- `apps/mcp/src/tools/decisionRef.ts` listAllDecisionIds：GET /decisions?workspace_id&limit 打满翻倍重试（MAX_SCAN=1000）。
- changelog_id 直接透传无前缀支持（`changelog.ts:89` describe 'Change-log entry UUID from list_changelog.'）。
- knowledge page_id 明说「an 8+ char unique prefix is not accepted here — pass the full id」（`knowledge.ts:21`），但服务端已有 `/knowledge/resolve` 四态端点（`knowledgeRoutes.ts:397`）未被 MCP 使用。
- CLI 同样客户端整区扫描（`packages/cli/src/issueRef.ts:51-55` 并发逐工作区 GET /api/issues?workspace&fields，无分页）。本轮只改 MCP，CLI 不动；端点设计兼容 CLI 未来接入。

需求：

- 工具面 schema 显著瘦身，不改变任何工具的参数语义、校验规则、错误码与错误文案契约。
- 包内注册/解析样板收敛为公共实现，行为逐字不变。
- 前缀解析从「客户端整区扫描」改为「服务端一次查询」，错误码/文案/候选清单格式不变。
- 不新增依赖、不改数据库 schema、不改既有 REST 响应结构（只新增查询参数/端点）。

## 2. 方案比较

| 方案 | 做法 | 取舍 | 结论 |
| --- | --- | --- | --- |
| A 只做包内收敛 | 合并 register 包装、抽样板三行组合、changelog 并入 registerBoardTool | 零行为变化、零契约风险；工具面 token 不动 | 采用（子卡 1） |
| B schema/描述瘦身 | 压缩 .describe() 文案、去冗余 JSON Schema 展开 | 每会话省 ~4–5k tokens；需逐工具核对语义不变 | 采用（子卡 2） |
| C 前缀解析服务端化 | 服务端新增前缀查询能力，MCP 改调 | 跨 apps/server；12 次请求→1 次；需契约评审 | 采用（子卡 3） |
| D 删 knowledge history 参数 | 去掉死路径 include_history 等 4 参数 | 公开契约变更，测试 mock 覆盖 | 否决（本轮保留+注释；删除需用户单独确认） |
| E 全局改 zod→手写 JSON Schema | 绕过 zod 展开 | 失去运行时校验单一事实源，双份维护 | 否决 |

开源选型：不引入第三方库、不新增依赖，故不做库对比。

## 3. 接口设计

### 3.1 A：包内收敛（零契约变化）

- `register.ts` registerBoardTool 增加可选 `mutation?: boolean`（或独立 registerMutationTool）：写工具统一 onResult=compactMutationReceipt(boundedMutationData(data))。tasks.ts register/registerTaskMutation 合并为一个入口；changelog.ts 手写包装改用 registerBoardTool。
- 新增 `tools/context.ts`（或并入现有 helpers）：`resolveTaskContext(config, api, workspace_id, task_id)` 返回 {workspaceId, taskId, agentId}，替换 14 组三行样板。dependencies.ts 同模式复用。
- knowledge.ts history 死路径加注释标注（指向 knowledgeRoutes.ts:388 恒空事实），不删参数。

### 3.2 B：schema 瘦身（语义不变）

原则：`.describe()` 只留执行必需信息（做什么、约束、单位、默认值）；删原因/出处/历史/自我辩护/否定性声明（遵循全局「规范文本输出纪律」）。JSON Schema 展开层面：

- enum 值已在 describe 中列出的，不重复展开（zod enum 本身保留校验）。
- format/pattern 等校验元数据保留（运行时校验依赖），但 describe 不再复述正则。
- default 值保留（客户端可见），describe 中的「(default X)」与 schema default 二选一，优先 schema default。
- 共享字段（workspace_id/request_id/fence/task_id/pageFields）已在 schemaText.ts 集中，逐条压缩文案。

目标：SCHEMA_TOTAL 从 49,616 降到 ≤35,000 字符（-30%）；DESC_TOTAL 从 4,138 降到 ≤3,000。具体逐工具清单在子卡 2 卡面列出。

不可破契约（测试锁定）：
- `clientCompatibility.test.ts:213` content[0].text==='get_task succeeded.'
- SAFE_MESSAGES 脱敏（错误文案不含 raw server text）
- `contractParity.test.ts:65-157` 前缀六用例文案（ambiguous/too short/TASK_NOT_FOUND/deadbeef/非 hex 透传）
- `cliMcpParity.test.ts` Docs/api.md §21 对照表与 CLI 命令集合一致

### 3.3 C：前缀解析服务端化

**新增服务端查询参数（不改既有响应结构）：**

| 端点 | 新增参数 | 语义 | 落点 |
| --- | --- | --- | --- |
| GET /api/issues | `id_prefix=<hex>` | lower(id) LIKE prefix%，与既有 workspace/status/kinds/unclaimed/fields 叠加；返回投影行（复用 fields） | `apps/server/src/db/repos/issue.ts` appendIssueListFilters 加 id_prefix 分支；`issueRoutes.ts:375` 解析参数 |
| GET /api/decisions | `id_prefix=<hex>` | 同上，与 workspace_id/state/issue_id 叠加 | `apps/server/src/db/repos/decision.ts` listDecisions filter 加 id_prefix；`decisionRoutes.ts:378` 解析 |
| GET /api/workspaces/:ws/changelog | `id_prefix=<hex>` | 同上，workspace 内 | `apps/server/src/db/repos/workspaceChangeLog.ts` buildFilter 加 id_prefix；`changelogRoutes.ts:64` 解析 |
| GET /api/knowledge/resolve | 已存在 | 四态（resolved/ambiguous/not_found/deleted/invalid），MCP 改调它 | `knowledgeRoutes.ts:397` 不改；MCP knowledge.ts pageIdField 改走 resolve |

**MCP 侧改动：**

- `idRef.ts` resolveIdByRef：listAll 回调改为「带 id_prefix 的单次查询」（limit 足够覆盖候选，如 100）；骨架判定（isShortIdRef/assertPrefixLength）、错误码、错误文案、候选清单格式（前 10 个 + and M more）逐字保留。
- `taskRef.ts` listAllIssueIds → 改为 GET /issues?workspace&id_prefix&fields=id,title,status,workspace_id&limit=100（一次）。
- `decisionRef.ts` listAllDecisionIds → GET /decisions?workspace_id&id_prefix&limit=100（一次；未绑定工作区仍透传，P4-C7 不变）。
- `changelog.ts` get_changelog：changelog_id 短前缀时先 GET /workspaces/:ws/changelog?id_prefix 解析，再 GET /:id。
- `knowledge.ts` read_knowledge/create/revise/archive/restore：page_id 短前缀时先 GET /knowledge/resolve?ref&scope 解析（四态映射到既有错误码）。

**旧服务端兼容：** id_prefix 参数被拒（400）或端点不存在（404）时，回落一次既有整区扫描路径（输出不变）。与 task-fetch-convergence 的回落策略一致。

**错误码映射：** 服务端前缀歧义若复用 KNOWLEDGE_REF_AMBIGUOUS 码，MCP apiClient.ts SAFE_MESSAGES 需补映射（当前不在表内→落 UPSTREAM_ERROR）。issues/decisions/changelog 前缀歧义由 MCP 客户端判定（服务端只返回候选行），不新增服务端错误码。

## 4. 关键流程

前缀解析（改后）：
```
MCP get_task(task_id='5f1b2c34')
  → isShortIdRef → assertPrefixLength(≥8)
  → GET /api/issues?workspace=<ws>&id_prefix=5f1b2c34&fields=id,title,status,workspace_id&limit=100
  → 1 行 → 取 id → GET /api/issues/<full-id>（详情窗口）
  （旧服务端 400/404 → 回落逐页扫描，输出不变）
```

knowledge 前缀（改后）：
```
MCP read_knowledge(page_id='20dc5cd1', scope='workspace')
  → GET /api/knowledge/resolve?ref=20dc5cd1&scope=workspace&workspace_id=<ws>
  → resolved → 取 id → GET /api/knowledge/pages/<full-id>
  → ambiguous → INVALID_ARGUMENT + candidates（文案同 contractParity）
```

## 5. 数据结构

不改任何表、任何既有响应结构。新增 query 参数 id_prefix（可选，缺省不影响既有行为）。knowledge/resolve 已存在，不改。

## 6. 验收与证伪

- A：apps/mcp 全量测试绿（vitest run）；register 包装合并后 46 工具注册数不变；样板三行组合 grep 计数从 14 降到 ≤2（公共入口 + 特殊分支）。
- B：SCHEMA_TOTAL ≤35,000、DESC_TOTAL ≤3,000（复算：list-tools --json 求和）；46 工具参数名/类型/必填/默认值/校验规则逐一不变（对照改前 schema diff，只允许 describe 文案与冗余展开变化）；clientCompatibility/contractParity/cliMcpParity 测试绿。
- C：前缀解析请求数从 12（1,171 卡工作区）降到 1（复算：mock fetch 计数或真实服务端日志）；contractParity 六用例文案逐字不变；旧服务端回落路径测试绿；新增服务端 id_prefix 参数测试（唯一/歧义/零命中/<8 位拒绝）。
- 变异：去掉 id_prefix 参数 → 对应请求数用例必须红；去掉 register 合并 → 注册数/行为用例必须红。
- 接线（RULE-3）：新增 id_prefix 参数必须证明真实 app 可触达（起 createApp 断言 GET /api/issues?id_prefix=… 返回过滤行，非 404/400）。

## 7. 文件所有权

- 子卡 1（A）：apps/mcp/src/tools/{register,tasks,changelog,dependencies,knowledge}.ts + 新增 context.ts；不碰 apps/server。
- 子卡 2（B）：apps/mcp/src/tools/*.ts 的 describe 文案 + schemaText.ts；不碰 apps/server；与子卡 1 串行（同文件）。
- 子卡 3（C）：apps/server/src/db/repos/{issue,decision,workspaceChangeLog}.ts + apps/server/src/api/{routes/issueRoutes,decisionRoutes,changelogRoutes}.ts + apps/mcp/src/tools/{idRef,taskRef,decisionRef,changelog,knowledge}.ts + apiClient.ts SAFE_MESSAGES；与子卡 1/2 串行（同文件）。
- Docs/api.md §21 对照表：子卡 3 同步（若新增 CLI 命令则 cliMcpParity 要求；本轮不新增 CLI 命令，只新增 query 参数，对照表不变）。
- 在飞卡冲突检查：aad27b22（server-home-data，首页验收）触及 apps/server 但范围是首页路由/计数，不碰 issueRoutes 前缀参数/decisionRoutes/changelogRoutes；a56e082f（webdev-diff-redact）纯前端；9ae978b8（desktop-capture）桌面端。无同文件 owner 冲突。

## 8. 坑与约束

- pwsh 沙箱 spawn+管道 EPERM：vitest forks/threads 跑不了；进程内探针（PassThrough+StdioServerTransport）可行。teammate 跑测试用 `packages/cli/node_modules/.bin/vitest run` 直调或进程内模式。
- pnpm 在本机 `--filter … exec` 触发 ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY；直接跑 node_modules/.bin/vitest。
- knowledge history 参数是死路径但有测试 mock 覆盖，删除=契约变更，本轮不动。
- 前缀解析错误文案是 contractParity 测试锁定的契约，服务端化后必须逐字保留。
- SAFE_MESSAGES 脱敏是契约：新增服务端错误码必须补映射，否则落 UPSTREAM_ERROR 文案。
- 临时文件收尾删除：apps/mcp/scripts/zz-size-probe.mjs、.tmp/b10-restore.txt。

## 9. 落地结果（2026-12-03）

- 三子卡 commit：A `1f988d4`、B `bc03369`、C `d2a6f47`；父卡 f69bb7ca 收口。
- 工具面终值：DESC 2,837、SCHEMA 34,662、WIRE 41,849；均低于 3,000 / 35,000 目标。
- 前缀解析请求数：12 → 1（mock fetch 计数；唯一前缀单次 id_prefix 查询 + 详情请求，旧服务端 400/404 回落整区扫描）。
- 已验证：apps/mcp vitest 15 files/137 tests 全绿；apps/mcp 与 apps/server tsconfig.build.json --noEmit exit 0；服务端 id_prefix 2 tests 绿；check-bom OK。
- 契约保持：46 工具注册数不变；contractParity 六用例文案逐字不变；schema diff 仅 describe/冗余展开差异；knowledge 四态与候选清单格式不变（safeDetails 已放行 KNOWLEDGE_REF_AMBIGUOUS details.candidates）。
- 已知缺口：Docs/api.md 的 id_prefix 参数说明与 knowledge 四态专项测试已在父卡收口补齐；服务端全量 vitest 的既有环境失败与本轮无关。

