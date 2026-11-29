---
id: c7b93496-c1fb-4329-bbe3-1a5b79b1c24e
slug: task-fetch-convergence
title: "任务取数收敛：agent 默认不再拉整区全量"
revision: 6
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: board
category: design
landed: partial
sources:
  - source_id: "file:packages/cli/src/commands/listTasks.ts"
    source_type: file
    locator: packages/cli/src/commands/listTasks.ts
    captured_at: 1795530960444
    content_hash: bbedb4ee430895478459033ba60434858f25ebc962b7b52a90098a0cad8f375b
  - source_id: "file:packages/cli/src/commands/next.ts"
    source_type: file
    locator: packages/cli/src/commands/next.ts
    captured_at: 1795530960444
    content_hash: 24484b247fd1f93f105edb6999fc6573fe07050b32ee87544e2337f9067c9228
  - source_id: "file:apps/mcp/src/tools/tasks.ts"
    source_type: file
    locator: apps/mcp/src/tools/tasks.ts
    captured_at: 1795530960444
    content_hash: 8c55c1c3859a8fb0700c3e45416b97a90e190952e60106e93d5531fda97d6a1c
  - source_id: "file:apps/server/src/api/routes/issueRoutes.ts"
    source_type: file
    locator: apps/server/src/api/routes/issueRoutes.ts
    captured_at: 1795530960444
    content_hash: a088c709400e8419cf9f0f05efb2789560d151c3e7f172c3fadb7d925dacfc47
evidence:
  - source_id: "file:packages/cli/src/commands/listTasks.ts"
    locator: "packages/cli/src/commands/listTasks.ts:285-393"
  - source_id: "file:packages/cli/src/commands/listTasks.ts"
    locator: "packages/cli/src/commands/listTasks.ts:137-178"
  - source_id: "file:apps/mcp/src/tools/tasks.ts"
    locator: "apps/mcp/src/tools/tasks.ts:223-262"
  - source_id: "file:apps/server/src/api/routes/issueRoutes.ts"
    locator: "apps/server/src/api/routes/issueRoutes.ts:141-160"
  - source_id: "file:apps/server/src/api/routes/issueRoutes.ts"
    locator: "apps/server/src/api/routes/issueRoutes.ts:374-390"
  - source_id: "file:packages/cli/src/commands/next.ts"
    locator: "packages/cli/src/commands/next.ts:48-60"
content_hash: ffbe119c23796bd6f734d003ac5d3e9c2825fc7a3f963ff53e784df79f01b7cf
expires_at: null
created_at: 1795531083354
updated_at: 1795573114099
created_by: kb-cli
updated_by: kb-cli
change_note: ""
---

# 任务取数收敛：agent 默认不再拉整区全量

- status: proposed
- date: 2026-11-24
- card: 0973c3b0-2d51-4b57-9dee-c633575dae7d（父卡）｜子卡 520c5ac9 / 9990c1e1 / 7f06a288 / 4e33a9ba / b8630a2c / fab43112
- supersedes: 无（延续 `agent-token-efficient-workflow` 的「精简默认」路线，不重复其结论）

## 1. 问题与需求

现象：agent 调用看板取任务时习惯「把当前工作区所有任务一次拉出来」，而不是只取未完成。

实测定性（工作区 `e41eb0fb-c367-43cf-a99d-6dc5239a5694`，966 张卡：待规划 3 / 进行中 0 / 待验收 77 / 已关闭 874 / 已废弃 12）：

| 入口 | 向服务端取数 | 交付给 agent |
| --- | --- | --- |
| `kb list-tasks` | 80 行 / 17.1 KB | 12.9 KB |
| `kb list-tasks --status 待规划` | 966 行 / 646 KB | 3 行 / 409 B |
| `kb list-tasks --tree` | 966 行 / 646 KB | 183 KB |
| `kb list-tasks --all-status --full --json` | 966 行 / 950 KB | 2.62 MB |
| `kb next` | 966 行 / 2.36 MB | 3 张卡 |
| `kb stats` | 966 行 / 64.7 KB | 425 B |
| `kb show <父卡>` | 966 行 / 2.36 MB | 1 张卡 |
| MCP `list_tasks` 缺省（每页 50） | 50 行 / 35 KB × 20 页 | 首页 44 已关闭 + 6 待验收，待规划出现在第 16 行 |
| MCP `next_tasks` | 966 行 / 2.36 MB + N 次依赖请求 | 同 `kb next` |

对照：服务端 `GET /api/issues?status=待规划&fields=…` 实测 3 行 / 605 B / 4 ms，比 CLI 现路径小 1068 倍。

根因（七条，均有代码位置）：

1. `packages/cli/src/commands/listTasks.ts:292` 收敛条件为 `allStatus !== true && status === undefined && tree !== true`；给 `--status` 即 `filterQuery` 变空（:348），拉整区再本地 `.filter()`（:352）。服务端 `status=` 能力从未被调用。
2. `--tree` 无条件全量（:138 `readWorkspaceTree` 调 `readWorkspaceIssues` 不传 filterQuery，:168 本地筛）。
3. `--help`（`packages/cli/src/index.ts:187`）与 skill 速查只讲工作区不收敛；收敛提示只写 stderr 且只在真正收敛分支打印。
4. `skills/swing-dev/SKILL.md:76` 明确教 `--all-status --full --json` 找在飞卡，单次 2.62 MB。
5. MCP `list_tasks`（`apps/mcp/src/tools/tasks.ts:223-237`）无 `kinds` / `unclaimed` / `unfinished`，分页走 `ORDER BY i.id ASC`（`apps/server/src/db/repos/issue.ts:394`），首页 0 张待规划。
6. 窄命令取数同样全量：`packages/cli/src/commands/next.ts:51`、`apps/mcp/src/tools/boardViews.ts:50`（无 kinds / 无 fields）、`packages/cli/src/commands/show.ts:80`（父卡子卡统计拉整区）、`packages/cli/src/commands/stats.ts:29`（整区 3 列投影 64.7 KB）。
7. 缺省收敛集合含 `review`，本区 80 行里 77 行是待验收——对「我该干什么」无用，正确入口是 `kb next`；两个命令的分工没有写在任何入口。

需求：

- agent 侧默认取数只覆盖「当前要决策的行」，精确查询的代价必须随命中数下降，而不是随整区规模上升。
- 不改变任何命令的**输出格式**与退出码；改动只发生在取数路径。
- 保留可自证的体量证据，防止后续反弹。

## 2. 方案比较

| 方案 | 做法 | 取舍 | 结论 |
| --- | --- | --- | --- |
| A 只改文档 | 在 skill 里要求「别拉全量」 | 零代码；命令本身仍教全量，agent 照做仍付 646 KB～2.36 MB | 否决（不解决根因） |
| B 服务端过滤 + 窄命令投影 | `--status` 走 `status=`；`next` / `stats` / `show` 加 `kinds` + `fields`；MCP `list_tasks` 补收敛参数 | 改动集中在取数层，输出逐字不变；复用既有 query 参数（`status` / `kinds` / `unclaimed` / `fields`），无新端点、无新依赖、无迁移 | **采用** |
| C 全局改分页排序为 `sort_order,created_at,id` | 让 MCP 首页更「有用」 | 破坏既有契约（`Docs/api.md` 写「分页模式 id 升序」，`apps/server/test/pagination.test.ts` 断言 id 序，web 分页消费方按 id 序去重） | 否决（收益可由 B 的 `kinds` + `unclaimed` 拿到：收敛后首页 50 行内含待规划，实测第 16 行；真正的「找活」入口是 `next_tasks`） |
| D 新增 `children_by_status` 投影替换 `show` 的整区请求 | 服务端少一次整区读 | 需要改 `GET /api/issues/:id` 响应契约与 CLI/MCP/web 三处消费 | 暂缓（B 的 `kinds` + `fields` 已把 2.36 MB 降到 8.2 KB，够用；等有第二个消费方再议） |

开源选型：本改动只调整既有 REST 查询参数的使用方，不引入第三方库、不新增依赖，故不做库对比。

## 3. 接口设计（只新增调用方式，不改契约）

已存在的服务端参数，本轮第一次被 CLI / MCP 使用：

| 参数 | 语义（既有） | 本轮使用方 |
| --- | --- | --- |
| `status=<状态名>` | 该工作区已定义任意状态名；分页与非分页都生效（`apps/server/src/api/routes/issueRoutes.ts:374,390`） | `kb list-tasks --status`（平铺 + 树） |
| `kinds=open,started,review,blocked` | kind 白名单，比对状态字典（`issueRoutes.ts:141-152`） | `kb next`、`kb stats`、`kb show` 父卡、MCP `next_tasks` / `workspace_stats` / `list_tasks` |
| `unclaimed=1` | `claimed_by IS NULL`（`issueRoutes.ts:155-160`） | MCP `list_tasks` 缺省 |
| `fields=<白名单>` | 字段投影，未请求 `description` 时响应不含正文（`issueRoutes.ts:376-381`） | 上述全部 |

CLI 侧口径（新增，写进 `--help`）：

- `kb list-tasks`：缺省 = 当前工作区 · 未完成无主（不变）。
- `kb list-tasks --status X`：服务端过滤 `status=X`，**不叠加** `unclaimed` / `kinds`（显式状态必须给出该状态全貌，含他人占用）。
- `kb list-tasks --tree --status X`：两段式——① `status=X` 取命中行；② 对命中行缺的祖先 id 逐个 `GET /api/issues/:id?workspace_id=` 补链；任一步失败回落一次整区全量（输出与改前逐行一致）。
- `kb list-tasks --all-status` / `--tree` / `--all`：保留全量路径，但 stderr 增一行成本提示（实测行数），提示精确查询的下一步。

MCP 侧（新增可选参数，缺省即收敛）：

- `list_tasks`：新增 `unfinished`（默认 `true`）、`kinds`、`unclaimed`、`all_status`（`true` 恢复旧全量）。缺省请求 = `kinds=open,started,review,blocked&unclaimed=1`。
- `next_tasks` / `workspace_stats`：取数改带 `kinds` + `fields`，返回结构不变。

## 4. 关键流程

平铺 `--status`：
```
kb list-tasks --status 待规划
  → GET /api/issues?workspace=<id>&status=待规划&fields=<LIST_TASK_FIELDS>
  → 3 行 / 605 B → 渲染
  （旧服务端 400/404 → 回落整区 + 本地 .filter()，输出不变）
```

树 `--status` 两段式：
```
① GET /api/issues?workspace=<id>&status=待规划&fields=<LIST_TASK_FIELDS>   → 命中集
② 对命中集缺失的祖先 id → GET /api/issues/<id>?workspace_id=<id>          → 补链
③ 仍缺祖先（脏数据/跨库）→ 整区回落一次，行为同改前
```

stats：
```
GET /api/issues/counts?workspace_ids=<id>                       → 五状态计数 + total（150 B）
GET /api/issues?workspace=<id>&kinds=open,started,review,blocked
    &fields=status,claimed_by,blocked_by_open_count             → unclaimed_open / blocked_open（5.4 KB）
（counts 端点 404 → 回落单次整区 3 列投影，与改前口径一致）
```

## 5. 数据结构

不改任何表、任何响应结构、任何 CLI JSON 字段。改动只影响「发起哪条查询、带哪些 query 参数」。

## 6. 验收与证伪

- 体量：`--status 待规划` 服务端回包 ≤ 2 KB；`kb next` ≤ 60 KB；`kb stats` ≤ 10 KB；`kb show <父卡>` ≤ 12 KB；MCP `list_tasks` 缺省首页含待规划且首屏 ≤ 40 KB。
- 一致性：上述命令的输出在改前改后逐字相同（除 stderr 新增成本提示行）。
- 变异：去掉 C1 的 `status=` 参数 → 对应体量用例必须红。
- 旧服务端兼容：`fields` / `kinds` / `counts` 返回 400/404 时回落一次，输出不变。

## 6.1 kb next 选取口径变更（FETCHC-6，用户 2026-11-24 指定）

kb next / MCP 
ext_tasks 从「待规划 · 无主 · 前置全解除」扩为「**待规划 或 进行中(无主)** · 前置全解除」：

- 进行中且 claimed_by 为空 = worker 掉线遗留卡，skills/swing-dev/SKILL.md:65 已把它定性为可续做卡；此前 
ext 看不到，只能靠 --all-status 全量扫描发现。
- 排序：进行中在前、待规划在后（续做的上下文切换成本低于新开）；组内保持服务端顺序，不 sort。
- 不改 NextItem 结构、不改 --json 信封；摘要行改为给分组计数（续做 x / 新开 y）。
- 服务端 claim 已允许「进行中 + 无人占用」（pps/server/src/services/claim.ts:194），无需改服务端。
- 待验收不纳入（等人验收不是可派活）。


## 6.2 实际接口口径

- 按决策 abe9b253 保留 kb next 原有同标签结果。只排除内置「已关闭」，已废弃及自定义终态仍参与。
- CLI 读取状态字典。只有内置「已关闭」属于 done 时，按其余 kind 读取七字段投影。存在自定义 done、状态字典不可用或筛选参数被拒时回退整区投影。旧服务端拒绝投影参数时回退原请求。
- CLI 待规划列表体量门槛仍待达成。FETCHC-5 待真实数据验收，父卡在子卡关闭并复算后验收。

## 7. 文件所有权（避免同文件双 owner）

- `packages/cli/src/commands/listTasks.ts`：C1（取数）+ C3（导出 `LIST_TASK_FIELDS`、stderr 成本提示）；C4 不碰此文件。
- `apps/mcp/src/**`：仅 C2。
- `packages/cli/src/commands/{stats,show}.ts`：仅 C3。`next.ts` 的请求 URL 一行归 C3，其余（选取口径、摘要文案）归 C6，两卡串行。
- `packages/cli/src/index.ts`、`README.md`、`Docs/api.md`、`skills/**`：仅 C4。
- 新增测试文件：C5。

## 8. 坑与约束

- `--status` 不能叠加 `unclaimed`：否则 `--status 进行中` 恒空（卡都被占着），agent 会误判「没人干活」。
- 树模式过滤必须补祖先，否则层级路径断裂；`readWorkspaceTree` 的 `visibleIds` 依赖完整 `issueById`，补链缺失会静默丢行。
- `show` 父卡三态计数只统计未完成三态，用 `kinds` 过滤不会丢被统计的行；但 `children_total` / `children_closed` 仍以详情投影为准，不得由过滤结果反推。
- `stats` 的已关闭 / 已废弃计数不能由 `kinds=open,…` 集合推出，必须走 counts 端点或保留整区读。
- pnpm 在本机 `--filter … exec` 会触发 `ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY`；直接跑 `packages/cli/node_modules/.bin/vitest run`。
## 6.3 待规划列表紧凑响应

决策 d0cb0dbe rev1 采用可选紧凑响应。非分页 GET /api/issues 同时指定 status、fields、format=compact 时返回 {"fields":[列名],"rows":[[列值]]}。列名顺序沿用字段投影，空列表仍返回字段。普通数组、分页信封与回滚开关维持原行为。CLI 先请求紧凑格式，识别旧服务的数组响应；服务不接受时重试原投影并沿用已有 status 回退。状态过滤、树祖先、字段顺序和 CLI 输出保持。真实待规划数据按未压缩的 HTTP 响应体测量 2000 B 门槛。
