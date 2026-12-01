---
id: 3ee6961b-5d99-47b8-8189-075947adca4d
slug: kb-cli-agent-usability-fixes
title: "kb CLI 与技能族 agent 可用性修复"
revision: 9
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: board
category: design
landed: landed
sources:
  - source_id: "file:packages/cli/src/index.ts"
    source_type: file
    locator: packages/cli/src/index.ts
    captured_at: 1795697216508
    content_hash: 5b4905212305cdb3d2e128cefb5d90f7a9b966e4a70f5f0b1972b354f0015653
  - source_id: "file:packages/cli/src/commands/work.ts"
    source_type: file
    locator: packages/cli/src/commands/work.ts
    captured_at: 1795697216508
    content_hash: 46ba5ee4249b30d28b9189a75b931291659980cb62b85f67687009a3505f263b
  - source_id: "file:packages/cli/src/commands/show.ts"
    source_type: file
    locator: packages/cli/src/commands/show.ts
    captured_at: 1795697216508
    content_hash: c87629901a9bd91135237e72367264b2b520dccbe45ed9e847832d2fd975ef61
  - source_id: "file:packages/cli/src/commands/done.ts"
    source_type: file
    locator: packages/cli/src/commands/done.ts
    captured_at: 1795697216508
    content_hash: 6d3e52488add15d762fa6cd674f5af1b7a974ac5632cf243fd20e523654359d1
  - source_id: "file:packages/cli/src/claimStore.ts"
    source_type: file
    locator: packages/cli/src/claimStore.ts
    captured_at: 1795697216508
    content_hash: a036b48c519306b8c92cf78eea42b1039e4b9ee2675fa8ad186c53000152d854
  - source_id: "file:apps/server/src/services/claim.ts"
    source_type: file
    locator: apps/server/src/services/claim.ts
    captured_at: 1795697216508
    content_hash: dd086db12ce0a62c891acbac6f7356e2bfcff8471c196e6d50adf3c408a9a760
  - source_id: "file:apps/server/src/services/gitBaseline.ts"
    source_type: file
    locator: apps/server/src/services/gitBaseline.ts
    captured_at: 1795697216508
    content_hash: b87bfe251c248546326bb289d012fc16796d72b06b2dd7dc0d3c471d5cfa355c
  - source_id: "file:apps/server/src/api/schemas.ts"
    source_type: file
    locator: apps/server/src/api/schemas.ts
    captured_at: 1795697216508
    content_hash: b8848a6765e16a26bea4e5dde5cb5988f6071bf9f110ae87d11cc3dd8c5fe90c
  - source_id: "file:skills/writing-task/SKILL.md"
    source_type: file
    locator: skills/writing-task/SKILL.md
    captured_at: 1795697216508
    content_hash: 93aec8ba9f5cc3e9c5b68db460ae7b9534dc3034735744ee4838bcf9a1f54cb4
  - source_id: "file:skills/swing-dev/SKILL.md"
    source_type: file
    locator: skills/swing-dev/SKILL.md
    captured_at: 1795697216508
    content_hash: e508a2ab892e97bcedd55a4dad0be1b85253ad714ad2ba35b82617b099effa93
  - source_id: "file:skills/handoff/SKILL.md"
    source_type: file
    locator: skills/handoff/SKILL.md
    captured_at: 1795697216508
    content_hash: 63ca0526040d3f2ccf01461a9ae6cb84ae3ccbcf0e88915055522dfa85dacdc0
  - source_id: "file:scripts/check-agent-context.mjs"
    source_type: file
    locator: scripts/check-agent-context.mjs
    captured_at: 1795697216508
    content_hash: add9377a2bbd9b40afd6c20f96dbc44fb214a7110837626e5820bd9b72254b09
  - source_id: "agent:kbfix-review-2026-11-26"
    source_type: agent
    locator: kb-cli
    captured_at: 1795697647722
    content_hash: d36aac2105196a3c4401f38e5e32e0f5686ff81a9d937404833e59de83cbfbfa
    snapshot: "2026-11-26 评审实测与修复派工：P0x7、P1x8 的证据见本页第 1 节；修复按第 6 节拆为九张子卡，父卡 1043ac20-077f-4438-a523-4f7238bf7d81。"
evidence:
  - source_id: "file:packages/cli/src/index.ts"
    locator: "packages/cli/src/index.ts:144"
  - source_id: "file:packages/cli/src/index.ts"
    locator: "packages/cli/src/index.ts:219"
  - source_id: "file:packages/cli/src/index.ts"
    locator: "packages/cli/src/index.ts:230-237"
  - source_id: "file:packages/cli/src/index.ts"
    locator: "packages/cli/src/index.ts:451-452"
  - source_id: "file:packages/cli/src/index.ts"
    locator: "packages/cli/src/index.ts:632"
  - source_id: "file:packages/cli/src/commands/work.ts"
    locator: "packages/cli/src/commands/work.ts:65"
  - source_id: "file:packages/cli/src/commands/show.ts"
    locator: "packages/cli/src/commands/show.ts:141"
  - source_id: "file:packages/cli/src/commands/show.ts"
    locator: "packages/cli/src/commands/show.ts:157"
  - source_id: "file:packages/cli/src/commands/done.ts"
    locator: "packages/cli/src/commands/done.ts:20"
  - source_id: "file:packages/cli/src/commands/done.ts"
    locator: "packages/cli/src/commands/done.ts:303-310"
  - source_id: "file:packages/cli/src/commands/done.ts"
    locator: "packages/cli/src/commands/done.ts:399-401"
  - source_id: "file:packages/cli/src/claimStore.ts"
    locator: "packages/cli/src/claimStore.ts:18"
  - source_id: "file:apps/server/src/services/claim.ts"
    locator: "apps/server/src/services/claim.ts:23"
  - source_id: "file:apps/server/src/services/claim.ts"
    locator: "apps/server/src/services/claim.ts:66"
  - source_id: "file:apps/server/src/services/claim.ts"
    locator: "apps/server/src/services/claim.ts:401-411"
  - source_id: "file:apps/server/src/services/gitBaseline.ts"
    locator: "apps/server/src/services/gitBaseline.ts:387"
  - source_id: "file:apps/server/src/services/gitBaseline.ts"
    locator: "apps/server/src/services/gitBaseline.ts:442-449"
  - source_id: "file:apps/server/src/api/schemas.ts"
    locator: "apps/server/src/api/schemas.ts:209-226"
  - source_id: "file:skills/writing-task/SKILL.md"
    locator: "skills/writing-task/SKILL.md:45"
  - source_id: "file:skills/swing-dev/SKILL.md"
    locator: "skills/swing-dev/SKILL.md:58"
  - source_id: "file:skills/swing-dev/SKILL.md"
    locator: "skills/swing-dev/SKILL.md:71"
  - source_id: "file:skills/swing-dev/SKILL.md"
    locator: "skills/swing-dev/SKILL.md:95"
  - source_id: "file:skills/swing-dev/SKILL.md"
    locator: "skills/swing-dev/SKILL.md:114"
  - source_id: "file:skills/handoff/SKILL.md"
    locator: "skills/handoff/SKILL.md:53"
  - source_id: "file:skills/handoff/SKILL.md"
    locator: "skills/handoff/SKILL.md:81"
  - source_id: "file:scripts/check-agent-context.mjs"
    locator: "scripts/check-agent-context.mjs:81-85"
  - source_id: "agent:kbfix-review-2026-11-26"
    locator: "issue:1043ac20-077f-4438-a523-4f7238bf7d81"
    snapshot: "2026-11-26 评审实测与修复派工：P0x7、P1x8 的证据见本页第 1 节；修复按第 6 节拆为九张子卡，父卡 1043ac20-077f-4438-a523-4f7238bf7d81。"
content_hash: 5aaf0501e5679e8e95e744555ba09fbe0943101c07e199bb1a6698c18d700835
expires_at: null
created_at: 1795697235913
updated_at: 1796083585391
created_by: kb-cli
updated_by: codex-tasks-ses_ddd46a824ffeFRFyOPT1SryiN5
change_note: ""
---

# kb CLI 与技能族 agent 可用性修复

- status: landed
- date: 2026-11-26
- 依据：2026-11-26 评审实测（工作区 e41eb0fb-c367-43cf-a99d-6dc5239a5694，HEAD 6a07ce0，kb 0.1.0）；token 数按 o200k_base 估算
- 延续：[[agent-token-efficient-workflow]]（landed）与 [[task-fetch-convergence]]（partial）；不改 agent-v1 语法，只补缺口
- 开源选型：只改既有命令与既有 REST 参数的使用方式，不引入第三方库、不加依赖，故不做库对比

## 1. 问题

| 级别 | 现象 | 证据 |
| --- | --- | --- |
| P0 | 身份与 fence 软：`KB_AGENT` 缺省 `kb-cli`，所有 agent 同名；fence 文件按进程 cwd 落盘，换目录即丢，服务端缺席放行 | `packages/cli/src/index.ts:144`、`packages/cli/src/claimStore.ts:18`、`apps/server/src/services/claim.ts:23`；80 个 claim 文件（`blank-agent`、测试端口 18984）已被提交进 git |
| P0 | `kb work` 是空壳：agent-v1 只回 4 个字段；`kb claim` 丢弃知识提示；技能流程不用它，热路径 claim→show→dep ls 共 6 次往返 | `packages/cli/src/commands/work.ts:65`、`packages/cli/src/commands/claim.ts:48` |
| P0 | 评论预览 500 码位截断后，续读提示给的是裸 REST，CLI 无对应命令；全文只能 `--comments all`（4769 token） | `packages/cli/src/commands/show.ts:141`；服务端单条端点已存在 `apps/server/src/api/routes/issueRoutes.ts:572` |
| P0 | 引用断裂：两份技能指向不存在的「开工前必读（项目上下文）」；swing-dev 三处指向不存在的「worker 完成后的滚动续派」；`SUBAGENT-STOP`、`CLOSE-RECORD` 无定义 | `skills/writing-task/SKILL.md:45`、`skills/handoff/SKILL.md:53`、`skills/swing-dev/SKILL.md:58,71,95,101,114`；实际标题是 `skills/executing-task/references/parallel-dispatch.md:16` |
| P0 | help 漂移：`stats` 称五行+生成时间（实际一行无时间）；`next` 称含前置/后继/同标签（实际 5 列）；`done` 称未声明 scope 只提交快照（实际按 ZERO_HIT 全不提交并退出 1）；`dep` 报错无 `ERROR <code>` 前缀 | `packages/cli/src/index.ts:219,230-237,451-452`、`packages/cli/src/commands/dep.ts:75,152,214` |
| P0 | `done` 退出码 1 二义（参数错误与「done 已生效但没提交」同码）；`--close-record` 先写日志，done 被拒不回滚；claim 前脏文件被强制提交但回执不可见 | `packages/cli/src/commands/done.ts:20,303-310,399-401`、`apps/server/src/services/gitBaseline.ts:387,442-449` |
| P0 | `kb next` 表头 `NEXT n` 与分页游标 `NEXT n` 同名，且没有 `--offset` 消费游标 | `packages/cli/src/commands/next.ts:100`、`packages/cli/src/agentOutput.ts:31` |
| P1 | swing-dev 12 处强制 `--raw-json`；无增量读；列表全量 UUID（`next` 250→143、`list-tasks` 1926→1415 token）；changelog 缺省 50 条且无日期；时间是 epoch 毫秒 | `skills/swing-dev/SKILL.md`、`packages/cli/src/commands/{next,listTasks,changelog,show}.ts` |
| P1 | 规则只在散文：`fail` 只回待规划（被 `next` 再次捞出）、`update --status` 绕过 claim/done 门禁、跨区写无拦截、占用中的卡任何人可改描述 | `apps/server/src/services/claim.ts:66,401-411`、`apps/server/src/api/schemas.ts:209-226` |
| P1 | `create-issue` 无 `--description-stdin`；`knowledge create` 的 `captured_at`/`content_hash` 全靠手填；CLI help、技能、README 带内部变更码 | `packages/cli/src/index.ts:632`、`packages/cli/src/commands/knowledge.ts:204-208` |

评审体量：`show` 单卡 644–2398 token、`next` 250、`list-tasks` 1926、`changelog list` 3315、`kb --help` 1756；技能族合计 33,274；`Docs/api.md` 61,775。

## 2. 决策

| 做 | 不做（理由） |
| --- | --- |
| `kb work` 做实为热路径唯一入口，`kb claim` 回知识提示与 fence | MCP alias 删除（卡 f78d7465-2644-41f0-b13a-8f729fca3035 锁定 ≥1.0.0） |
| fence 文件落工作区根、`--fence` 显式传参、唯一 `KB_AGENT` | 结构化文件 ownership（`--files`，需单独设计） |
| `kb show --comment/--since`、可读时间 | `--comments new`（`--mark-read` 已覆盖未读标记） |
| `kb next` 改 `READY`+`--offset`+`BLOCKED` 段；列表 8 位 id；changelog 缺省 10 条带日期 | 服务端 fence 硬校验（丢失本地文件的占用者将无法收尾，只能人工强制释放） |
| 退出码 5、close-record 回滚、`COMMIT_NOTE`、`fail --to` | `nextCandidates` 按 kind 取卡（共享逻辑，牵动 MCP） |
| 跨工作区写闸门、占用中卡内容守卫 | 单工作区回退（读命令便利；写命令由闸门覆盖） |
| `create-issue --description-stdin`、`knowledge create` 自动 hash/时间 | 前缀解析端点（实测前缀仅比完整 UUID 慢约 90 ms） |
| help 漂移修正、`dep` 错误前缀、CLI help/技能/README 去变更码、预算门禁加章节引用检查 | `Docs/api.md` 既有标题里的变更码锚点（卡与知识页在引用） |

## 3. 接口设计

### 3.1 `kb work` 与 `kb claim`

`kb work <id> [--no-knowledge] [--knowledge-query <q>] [--comments <n|all>] [--request-id <uuid>]`

- 未占用 → claim；已被本 `KB_AGENT` 占用且状态为进行中 → 不重复 claim，直接出包（`resumed=1`）；被他人占用 → 409，退出 2（不变）。
- agent-v1 输出（字段顺序固定，段标题后跟码点数）：

```text
OK work id=<完整UUID> | resumed=<0|1>
TITLE <标题>
META priority=<低|中|高> | labels=<a,b|-> | parent=<完整UUID|-> | due=<日期 时间|->
DESC <码点数>
<描述窗口，上限 12000 码点>
DESC_NEXT <offset>            仅窗口截断时出现
STATE status=<状态> | owner=<agent|-> | fence=<n|-> | workspace=<工作区id> | path=<工作区路径> | comments=<总数> | updated_at=<YYYY-MM-DD HH:mm> | updated_ms=<epoch ms>
DEPS blockers=<8位id:状态 空格分隔|-> | blocked=<同上|->
KNOWLEDGE <n>                 仅 n>0
<完整页id> [workspace|common] v<rev> <标题>
COMMENTS <shown>/<total>      仅 total>0
COMMENT <id> <author> <ts> new=false
<正文预览，窗口 500 码点>
NEXT <续读命令>               仅当有隐藏评论或截断预览
```

- `--raw-json`：`{ issue, fence, blockers, blocked, comments }`（原字段不变，新增 `fence`、`comments`）。
- `kb claim` agent-v1 在原记录行追加 `fence=<n>`、`workspace=<id>`、`path=<路径>`，并追加 `KNOWLEDGE` 段（只出页 id 与标题，不出 snippet）与 `NEXT kb work <完整UUID>`。
- `KB_AGENT` 未设置时，`claim`/`work` 在 stderr 各出一行警告。

### 3.2 fence 持久化

- 路径 `<工作区根>/.agentboard/claims/<issueId>.json`；工作区根取 `GET /api/workspaces` 中 `issue.workspace_id` 的 `path`，解析失败回落进程 cwd（同旧行为）。
- 文件内 `agent_id` ≠ 当前 `KB_AGENT` → 视为无记录。
- `kb done|finish|fail|release` 新增 `--fence <n>`，显式值优先于本地文件。
- `.gitignore` 增 `.agentboard/claims/`；已跟踪的 claim 文件 `git rm --cached`；服务端快照模板同步加 `claims/`。

### 3.3 `kb show`

- `--comment <comment-id> [--offset <n>] [--max-chars <n>]`：单条评论续读，走既有 `GET /api/issues/:id/comments/:commentId`；输出 `COMMENT <id> <author> <ts>`、`CONTENT <码点数>` 块，截断时 `NEXT_OFFSET <n>`；与多 id 同用为参数错误（退出 1）。
- 评论预览的截断提示改为 `kb show <完整UUID> --comment <id> --offset 500`。
- `--since <epoch-ms>`：`issue.updated_at <= since` 时只输出 `UNCHANGED <完整UUID> updated_at=<YYYY-MM-DD HH:mm> updated_ms=<epoch ms>`，不取评论，退出 0。
- `STATE` 行的 `updated_at` 改 `YYYY-MM-DD HH:mm`（本地时区），并追加 `updated_ms=<epoch ms>`。

### 3.4 `kb next` / `list-tasks` / `stats` / `changelog list`

- `kb next [--offset <n>] [--limit <n>]` agent-v1：头部 `READY <shown>`；行 `<8位id> | <标题> | <状态> | <优先级> | <父卡8位id|-> | <labels|->`；还有更多时 `NEXT <next_offset>`；存在前置未解除的无主候选时追加 `BLOCKED <n>` 段，行 `<8位id> | <标题> | <状态> | <前置 "8位id:状态" 空格分隔>`。legacy 文本不变。
- `kb list-tasks` agent-v1 行 id 改 8 位前缀；`--raw-json` 仍完整。
- `kb stats` agent-v1 行追加 `at=YYYY-MM-DD HH:mm`。
- `kb changelog list` 缺省 `--limit 10`；agent-v1 行 `<8位id> | <类型> | <YYYY-MM-DD HH:mm> | <issue 8位id|-> | <标题>`。
- 8 位 id 可直接用于所有按 id 取卡的命令；写卡面、依赖边、提交信息仍用 `kb show`/`kb work` 输出的完整 UUID。

### 3.5 `kb done` / `finish` / `fail`

- 退出码 5：done 已生效（待验收）但自动提交未完成（NO_BASELINE / COMMIT_FAILED / ZERO_HIT / NO_SCOPE / PARALLEL_UNDECLARED）；`--close` 遇此跳过 close，同为 5。
- `git_commit.note` 非空时回执输出 `COMMIT_NOTE`（agent-v1 为长度块），强制提交清单在其中可见；记录行追加 `pending=<n>`。
- `--close-record`：日志已建而 done 被服务端明确拒绝（收到 4xx）→ 自动删除该日志（CAS revision 取创建返回值）并回显「已回滚」；无响应类失败不删，回显「日志保留，确认卡状态后处理」。
- `kb fail <id> --reason <text> [--to <状态>]`：目标状态须在本工作区状态字典且 kind ∈ {open, blocked}，否则 400 并列出可用状态；释放占用；reason 落评论。
- 强制提交（claim 前已脏且在声明范围内）默认行为不变，靠 `COMMIT_NOTE` 可见。
- `kb update --status` 放行不变，stderr 提示一行：直接改状态不经 claim/done 门禁（不提交、不写变更日志、不校验 fence 与设计页）。

### 3.6 写闸门

- 跨工作区：CLI 对 `/api/issues*` 的非 GET 请求带 `X-AgentBoard-CWD-Workspace: <cwd 所在工作区 id>`（cwd 不属于任何工作区或 `/api/workspaces` 取不到则不带）；服务端对 `/api/issues/:id*` 的非 GET 请求比较卡所属工作区，不同且未带 `X-AgentBoard-Allow-Cross-Workspace: 1` → 409 `CROSS_WORKSPACE_WRITE`（CLI 退出 2）。全局选项 `--allow-cross-workspace` 置该头，只在当轮有用户授权时使用。显式带 workspace 参数的命令（create-issue、knowledge、changelog、status）不在闸门内。
- 占用中卡内容：`PATCH /api/issues/:id` 新增可选 `agent_id`；卡被占用且 `agent_id` 存在、≠ `user`、≠ `claimed_by`、patch 含内容字段（title / description / priority / labels / sort_order / parent_issue_id / due_date / due_time）→ 409 `NOT_TASK_OWNER`。状态字段仍按原规则拒绝；web 端不带 `agent_id`，不受影响。

### 3.7 建卡与知识页

- `kb create-issue … [--description-stdin]`：与 `-d` 二选一；UTF-8、剥 BOM、CRLF→LF；空描述校验不变。
- `kb knowledge create`：`source_type=file` 的来源缺 `captured_at` → 取当前时间；缺 `content_hash` 且 `locator` 指向 cwd 下存在的文件 → 自动算 sha256；显式给出的值不覆盖；`--hash-from-file` 保留。

### 3.8 help 与错误

- 全局 OpenCode 规则、`using-agentboard` 入口与 `references/commands.md` 统一为参考优先；help 仅在缺项、语义不明或用法错误时查询，同一会话复用已读结果。
- `stats`/`next`/`done` 的 help 与实际输出对齐；`EXIT_CODE_HELP` 增 5。
- `kb dep` 的 agent-v1 错误统一 `ERROR <code> <message>`，退出码 3/4 不变。
- CLI help/description、技能、README 去掉内部变更码（OPT-xx、CLI-xx、BORROW-x、ARCH-xx、SK-05、GIT-ON-DONE 等）。
- `scripts/check-agent-context.mjs` 新增「章节引用可解析」：``<技能> 的「<标题>」`` 与 ``<技能> 的 `<CODE>` `` 必须能在目标技能的 .md 里找到对应标题或字面量。

### 3.9 技能族

- `using-agentboard`：新增「开工前必读（项目上下文）」节（工作区知识、公共知识、最近变更日志，及 `category=open`、`landed=proposed|partial` 不得当作已实现事实的判据）；绑定步骤要求唯一 `KB_AGENT`；热路径改 `kb work`；补 `--since`、`--comment`、`--fence`、`--to`、`--allow-cross-workspace`、退出码 5。
- `references/commands.md` 增加高频命令签名；help 改为按需兜底，禁止预先或重复查询。
- `writing-task`、`handoff`、`swing-dev`、`executing-task`：修悬空引用；swing-dev 的 `--raw-json` 改 agent-v1 文本读法。
- `executing-task`：执行候选仅限待规划与进行中；进行中允许本会话占用续做或无主复核后领取；待验收与已关闭卡不执行 accept、close、reopen；done 后只回读状态确认收尾。

## 4. 关键流程

```text
kb work <id>
  → 解析卡（前缀或完整 id）
  → claimed_by == KB_AGENT 且 进行中 ？ 是：resumed=1，fence 取本地文件
                                      否：POST /claim → fence
  → GET /dependencies
  → 输出工作包（1 次命令代替 claim + show + dep ls + knowledge）

kb done（退出码）
  → 待验收 且 commit ∈ {committed, nothing, unavailable, skipped} → 0
  → 待验收 且 commit=not-committed（阻断类原因）→ 5（回执带 COMMIT_NOTE 与补救命令）
  → done 未生效 → 1/2（不变）

跨工作区写
  → CLI 带 X-AgentBoard-CWD-Workspace
  → 服务端中间件（/api/issues/:id* 非 GET）比较卡所属工作区
  → 不同且无放行头 → 409，零写入
```

## 5. 数据结构

无表结构变更、无迁移。REST 只做增量：`POST /issues/:id/fail` 增 `to_status`；`PATCH /issues/:id` 增 `agent_id`；请求头 `X-AgentBoard-CWD-Workspace`、`X-AgentBoard-Allow-Cross-Workspace`。

## 6. 文件所有权与拆卡

| 卡 | 独占文件 |
| --- | --- |
| CLI-1 work/claim/fence | `commands/{work,claim}.ts`、`claimStore.ts`、`render.ts`、`index.ts`（work/claim 段）、`packages/cli/test/claimFence.test.ts` |
| CLI-2 show | `commands/show.ts`、`index.ts`（show 段） |
| CLI-3 next/list/stats/changelog | `commands/{next,listTasks,stats,changelog}.ts`、`agentOutput.ts`、`index.ts`（对应段） |
| CLI-4 done/finish/fail | `commands/{done,fail,finish,release}.ts`、`index.ts`（对应段） |
| CLI-5 闸门与易用性 | `api.ts`、`io.ts`、`issueRef.ts`、`commands/{createIssue,dep,lifecycle}.ts`、`index.ts`（其余段与 help） |
| CLI-6 收口 | `commands/knowledge.ts`、`Docs/api.md`、`skills/using-agentboard/references/*.md`、`README.md` |
| SERVER-1 | `apps/server/src/api/schemas.ts`、`services/claim.ts`、`api/routes/issueRoutes.ts`（fail/PATCH 段）及其测试 |
| SERVER-2 | `api/routes.ts` 或 `issueRoutes.ts`（闸门中间件）、`services/workspaceSnapshot.ts` 及其测试 |
| SKILLS | `skills/**/*.md`（`using-agentboard/references/*` 除外）、`scripts/check-agent-context.mjs` |

`packages/cli/src/index.ts` 是注册中枢，CLI-1 至 CLI-5 串行（`blocks` 边），同一个执行会话按序领取。

## 7. 验收与证伪

- 体量：`kb list-tasks` 输出 ≤ 2700 字符（改前 3339）；`kb changelog list` ≤ 1500 字符（改前 5366）；`kb next` 行 id 为 8 位。复算：`(kb list-tasks \| Out-String).Length`。
- 一致性：`--raw-json` 形状除新增字段外不变；legacy 输出不变。
- 变异：去掉退出码 5 分支、去掉跨区中间件、去掉占用内容守卫，各自用例必须红。
- 真实触达：CLI 新选项用构建后的 `node packages/cli/dist/index.js` 对隔离 app（`createApp` + 独立端口 + 独立 APPDATA）跑通；服务端新行为用真实 app 断言状态码与零写入。
- 回归：`packages/cli` 与 `apps/server` 全量 vitest 通过；`node scripts/check-agent-context.mjs` 与 `node scripts/check-bom.mjs` 通过。

## 8. 待用户确认（跨工作区文件，不擅改）

`C:\Users\31633\.codex\AGENTS.md` 三处与仓库现状矛盾：

1. 设计落库命令缺 `--domain`，而服务端必填（`apps/server/src/db/repos/knowledge.ts:37`）。
2. 交接页 slug 写 `handoff-<issue-uuid>`，而 `skills/handoff/SKILL.md:81` 明确不使用该命名。
3. 禁止 `Docs/` 物理设计文件，而 `.agentboard/Docs/` 现存 3 份未跟踪设计稿。


## 9. 落地状态与出入点（2026-11-28，KB-FIX 线收口）

10 张子卡全部实施并关闭（CLI-1~6、SRV-1~2、SKILLS、TEST-1；提交 99d4f26 / 5daebde / 4990c6e / d1ea09c / 71c00e4 / a51f24a / f8d4a6e / 43addc4 / 4b8ca79 / 34643c7）。与设计页的出入点：

- **CLI-3 体量基线未达**：设计页 §3.4 以 list-tasks ≤2700 字符为验收基线（改前 3339/26 行）。实测 4401 字符，因无主卡在实施期间由 26 张增至 45 张（数据增长），行格式压缩本身达标（行内 0 个完整 UUID、8 位 id 生效）；本卡边界不允许进一步裁剪字段。
- **Docs/api.md 既有变更码锚保留**：ARCH-04 / GIT-OBSERVABLE / SK-05 等历史标题锚点按父卡范围约定不删，仅本轮新增段落不带内部变更码；README 与 references 的变更码已清零。
- **cliE2E 旧断言最小放宽**（TEST-1）：卡面约束「其余断言不动」与「定向全绿」冲突——claim/done 用例断言的是 legacy 文本（「领取成功」「状态: 进行中」），CLI-1 后 agent-v1 为默认口径。编排拍板：断言改 agent-v1 字段（`OK claim` / `status=进行中` / `status=待验收` / `owner=-`），不用 KB_OUTPUT=legacy 固化旧文本。
- **服务端生效待重启**：SRV-1/SRV-2 与 CLI-5 闸门对运行中的 8787 实例需重启才生效（约束不重启，验收一律 createApp 真实 app + 隔离端口）。
- **README 不逐条列 `--fence`**：首小时高频表定位；完整选项仅在需要时按需查 help。
- **§8 待用户确认项未动**：全局 `C:\Users\31633\.codex\AGENTS.md` 三处矛盾、MCP alias 删除等「不做」清单维持原状。

## 多卡开工与提交候选

- 会话绑定工作区一次。用 `kb next` 选卡，`kb work` 只读一次任务详情。工作包复用领取返回的工作区路径来写 fence 并渲染输出。
- 普通 `kb show` 返回卡面。需要增量时传 `--since <updated_ms>`，游标由调用方保存。
- `kb finish --preview --scope <path>` 读取当前工作树和任务提交基线，调用服务端自动提交共用的路径筛选。正式收尾生成看板快照后重新筛选。预览不流转任务、不写变更日志、不修改 Git 索引。
