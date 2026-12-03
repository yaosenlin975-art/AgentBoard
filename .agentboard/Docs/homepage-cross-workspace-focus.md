---
id: 20dc5cd1-5c08-49f8-95f5-4dd520717d24
slug: homepage-cross-workspace-focus
title: "首页：跨工作区总览与当前系统推进"
revision: 4
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: ui
category: design
landed: landed
sources:
  - source_id: "import:d5642639928e"
    source_type: file
    locator: "D:\\WorkSpaces\\任务看板\\Docs\\design-2026-12-03-homepage.md"
    captured_at: 1796259619821
    content_hash: d5642639928e1183cc5ad181e672990b21a40631d3b6419f2de13ed7d5ab8c32
evidence:
  - source_id: "import:d5642639928e"
    locator: "D:\\WorkSpaces\\任务看板\\Docs\\design-2026-12-03-homepage.md"
content_hash: 8ecd3a71cc355b061a3cd6cd73c222612e3121736d589c186558383f27569b16
expires_at: null
created_at: 1796259619821
updated_at: 1796308392363
created_by: kb-cli
updated_by: kb-cli
change_note: ""
---

# 首页：跨工作区总览与当前系统推进 · 设计

- 状态：v3（首页总览、当前系统、待决策与个人重点均已实现）
- 日期：2026-12-03
- 作者：产品经理 许清楚
- 范围：AgentBoard Web 侧边栏新增「首页」入口；新增系统归属与当前系统；个人重点；独立的待决策区域

## 1. 意图与为何现在做

用户同时推进多个工作区，并在单个项目内按「系统」逐个交付。现有入口只有任务看板、待决策、任务树、知识库、日志、教程，没有一个页面回答三个日常问题：

1. 我现在在推哪个系统，它还差什么？
2. 有哪些事只有我能处理（决策、验收）？
3. 其他工作区整体处在什么状态？

首页的定位是**跨工作区的工作台**，不是装饰性仪表盘。首页每一块都要能点进一件能做的事。

## 2. 目标、非目标、反目标

### 目标

- G1 展示全部有权访问、未归档、未删除的工作区，每个工作区一个状态圆环，数量与点开后的任务集合一致。
- G2 每个工作区可手动指定一个「当前推进系统」；首页围绕该系统展示下一步可做的事，直到用户主动切换。
- G3 首页独立展示所有尚未决策的事项（宽限中 + 已锁待答），并能直达原决策。
- G4 个人可跨工作区手动挑选重点任务并排序，独立于任务自身的优先级。
- G5 展示当前工作区的待验收任务，作为人工验收入口。

### 非目标

- 不做趋势图、活动流、任意可配置小组件、工作量加权进度。
- 不把「已关闭」自动等同于「已验证」或「已验收」；不在首版新增独立的验证阶段。
- 不改任务状态机、决策状态机、claim/release/done 生命周期。
- 不新增跨工作区的全局系统概念；系统属于工作区。

### 反目标

- 用占位卡片或假数据填满首页。
- 当前系统全部完成后自动跳到下一个系统（用户明确要求手动切换）。
- 待决策只显示在通知条或 toast 中，首页本体不可见。

## 3. 约束与既有系统事实

| 事实 | 证据 |
| --- | --- |
| 内置状态为 `待规划(open) / 进行中(started) / 待验收(review) / 已关闭(done) / 已废弃(deprecated)`，工作区可加自定义状态 | `apps/server/src/db/migrations/workspaceStatus.ts:27` |
| `GET /api/workspaces` 默认只返回活跃工作区；归档是软删除，物理删除会移除记录 | `Docs/api.md:62-65` |
| `GET /api/issues/counts?workspace_ids=…` 按工作区批量返回 `total` 与各状态数量 | `Docs/api.md:355` |
| 决策状态为 `grace / open / answered / withdrawn`；列表缺省返回 `grace`+`open`；支持 `scope=accessible` 跨工作区查询，列表项含 `workspace_name`、`blocked_downstream_count`、`capabilities.can_answer` | `apps/server/src/db/repos/decision.ts:13,259`、`Docs/api.md:891` |
| 决策只能由人类回答；只读成员可以查看 | `Docs/api.md:909-920` |
| `accept` 只写验收记录，不改状态；`close` 才把待验收转为已关闭 | `Docs/api.md:465-470` |
| 任务有 `priority`、`labels`（多值，≤4 个）、`parent_issue_id`、依赖边；**没有**独立的「系统」或「个人重点」字段 | `Docs/api.md:49,356-371,755-763` |
| 现有 `DecisionNotifier` 顶部条与 toast 在非决策视图可见；「忽略」只影响当前会话 | `apps/web/src/components/decisions/DecisionNotifier.tsx:136-187` |
| 工作区置顶/排序、归档、搜索已存在于工作区列表 | `apps/web/src/components/workspace/WorkspaceList.tsx:83-140` |

## 4. 方案与取舍

### 4.1 「系统」如何表达

| 方案 | 取舍 | 结论 |
| --- | --- | --- |
| A. 复用多值标签（如 `系统/订单`） | 零迁移、可立即用；但标签多值，同一任务可同时属于多个系统，无法保证「每张任务归一个主系统」，也无法承载「当前系统」的稳定性 | 不采用 |
| B. 工作区内新增「系统」实体，任务单选归属 | 新增一张表与一个外键；换来明确的当前系统、单一归属、可重命名且统计口径稳定 | **采用** |
| C. 用父任务表示系统 | 无需迁移；但父子关系已用于任务拆解，与「系统」语义冲突，汇总父卡本身也会被统计 | 不采用 |

用户已选定：每个工作区手动指定一个当前系统，首页围绕它展示，直到主动切换。

### 4.2 首页信息结构

| 区域 | 内容 | 动作 |
| --- | --- | --- |
| 当前推进 | 当前工作区的主攻系统；已关闭/有效任务数；待决策、待验收、进行中、可开工的任务列表；仍被前置依赖挡住的任务标注「阻塞」 | 打开任务；查看系统全部任务；切换当前系统 |
| 待决策 | 所有权可访问活跃工作区中 `grace` + `open` 的决策；显示问题、所属工作区/任务/系统、等待时长、阻塞卡数 | 直达决策详情；有权限者可回答 |
| 我的重点 | 本人从任意工作区挑出的任务，按手动顺序；显示所属工作区、系统、状态 | 加入、移除、排序、直达 |
| 待验收 | 当前工作区的待验收任务 | 直达任务写验收记录 |
| 工作区总览 | 全部活跃工作区；每区一个圆环 + 状态数量；展开显示各系统与「未分系统」 | 点击状态查看任务；进入看板；切换首页当前工作区 |

页面自上而下按「先处理、再推进、再看全局」排列。待决策独立成区，放在当前推进之前或并列，确保切换工作区不影响其可见性。

### 4.3 当前系统规则

- 每个工作区记住一个当前系统；工作区管理权限者可设置、切换、清除；工作区内可见。
- 首次使用无当前系统时显示「选择当前系统」。
- 首页切换当前查看的工作区时，显示该工作区自己的当前系统。
- 当前系统即使全部完成也保留，显示「本系统任务已全部关闭」+「切换系统」入口。
- 切换系统不改变已领取任务归属；已被领走的任务继续由原执行者处理。
- 行动顺序：可处理的阻塞决策 → 待验收 → 进行中 → 可开工。

### 4.4 我的重点规则

- 每个用户独立维护；可跨工作区。
- 标记重点不改变任务的 `priority`。
- 关闭、废弃或失去访问权限后，任务自动退出当前列表。
- 切换当前系统不影响「我的重点」中其他系统的任务。

### 4.5 统计口径

- 独立任务与末级子任务各计一次；汇总父卡不计数，只用于导航。
- 已废弃任务单列数量，排除出圆环与完成率分母。
- 圆环按真实状态分布（含自定义状态），圆心显示「已关闭 / 有效任务数」。
- 系统进度使用同一口径；「未分系统」计入工作区总数。
- 空工作区显示「暂无任务」；只有废弃卡时显示「无有效任务」与废弃数量。

## 5. 数据与接口（供架构师评估）

- 新增 `system` 表：`id, workspace_id, name, sort_order, created_at, updated_at`；`issue` 增加 `system_id NULL`。
- 工作区增加 `current_system_id NULL`。
- 新增个人重点存储：`user_key, issue_id, sort_order`；按用户键隔离，跨工作区。
- 需要的查询：按系统聚合的状态数量；当前系统的任务列表（含阻塞标记）；个人重点列表（联查状态与权限）。
- 复用：`/api/workspaces`、`/api/issues/counts`、`/api/decisions?scope=accessible`、现有任务详情与决策详情跳转。
- 具体 REST 路径、权限角色映射、是否需要迁移脚本由架构师决定。

## 6. 边缘情况

- 工作区被归档或删除：从总览消失；若它是首页当前工作区，回落到第一个活跃工作区。
- 当前系统被删除：`current_system_id` 置空，任务归入「未分系统」，首页提示重新选择。
- 决策在宽限期结束落锁：从 `grace` 变 `open`，仍在列表，等待时长继续累计。
- 决策被回答或撤回：立即退出列表，总数同步。
- 用户关闭通知 toast：首页待决策区不受影响。
- 任务被重新打开（reopen）：回到对应状态并重新计入圆环。
- 无权限工作区：不出现在任何区域；个人重点中失去权限的任务静默退出。
- 待验收但存在未关闭子任务：显示在待验收列表，但标注「子任务未全部关闭」。

## 7. 验收方式

1. **范围**：准备活跃、归档、已删除、空、无权限五类工作区，首页仅展示有权访问的活跃工作区。
2. **计数**：用含父子卡、废弃卡、自定义状态、未分系统卡的样例，核对每个圆环分段与点击后的任务集合一致；工作区总数 = 各系统 + 未分系统之和。
3. **聚焦**：两个工作区各设当前系统，刷新与往返切换后选择保留；当前系统全部完成后显示完成与切换入口，选择不丢失。
4. **决策**：两个工作区各放一条未决决策；切换当前系统后两条均可见；阻塞当前系统的决策排前；回答一条后列表与总数同步。
5. **重点**：从两个工作区加任务、排序、刷新；关闭其中一张后其余顺序保留，该张退出。
6. **试用**：用真实任务试用，目标为打开首页后 30 秒内找到当前系统的一件可处理事项，或确认它在等什么。

## 8. 风险与回滚

- 新增表与外键属于数据库迁移；回滚需保留 `system_id` 与个人重点数据，迁移脚本应可逆。
- 标签到系统的存量迁移不在首版范围；未分系统任务可见、可后续归类。
- 待决策区与现有 `DecisionNotifier` 并存时避免重复计数；以首页区域为常驻入口，通知条保持现状。

## 9. 未决项

- U1 已定：当前系统与系统管理仅 workspace owner 可写，member/viewer 只读（HOME-02）。
- U2 已定：沿用 `X-AgentBoard-Actor` + `resolveActor`，缺省 `user`（HOME-FOCUS）。
- U3 系统是否需要描述、负责人、目标日期。首版建议只做名称与排序。
- U4 「已验证」是否要成为独立阶段。首版不做，待验证依据与记录时点明确后另议。

## 10. 参考

- Plane Modules：项目内按共同目标聚合任务，展示完成数/总数。https://docs.plane.so/core-concepts/modules
- ClickUp 个人重点：手动选取、排序、独立于任务优先级。https://help.clickup.com/hc/en-us/articles/18946599443095-Use-the-Priorities-card-in-My-Tasks
- Asana Portfolio：跨项目状态与任务进度。https://help.asana.com/hc/en-us/articles/22897907224859-Portfolio-views


## 11. 落地状态（HOME-SYS，2026-12-03）

已实现（server + shared）：

- 表：system(id, workspace_id, name, sort_order, is_current?, created_at, updated_at)，唯一索引 ux_system_workspace_name(workspace_id, name)；issue.system_id（可空，ON DELETE SET NULL）；workspace.current_system_id（可空，指向本区系统）。
- 迁移：migrateSystemScope 幂等建表/加列；issueStatusModel 重建 issue 表前先 ensureSystemTable，旧库升级保留任务与既有归属。
- API：GET/POST /api/workspaces/:workspaceId/systems、PATCH/DELETE /api/workspaces/:workspaceId/systems/:systemId、PUT /api/workspaces/:workspaceId/systems/current、GET /api/systems/summary?workspace_ids=a,b（见 Docs/api.md 系统章节）。
- 任务：POST/PATCH /api/issues 接受 system_id（null=未分）；跨区引用返回 409 SYSTEM_WORKSPACE_MISMATCH。
- 计数口径：叶子任务计一次；有子任务的父卡只进汇总不进分段；自定义 done 状态按 kind 计 closed；deprecated 单列且不进有效分母；未分系统独立成桶；工作区 	otal = 各系统 + 未分。
- 下沉/回迁/快照：system 随工作区库下沉与回迁（LocalizeCounts.system）；快照新增 snapshot/systems.jsonl，旧快照缺该文件仍可导入。
- 验证：pps/server/test/systemScope.test.ts（7 用例，真实 createApp HTTP）覆盖上述条目。

## 12. 落地状态（HOME-02 / HOME-FOCUS，2026-12-03）

- Web 首页：`apps/web/src/components/home/HomeView.tsx` 渲染跨区总览；当前系统面板在活跃工作区卡内提供选择/清除/管理，`GET /api/workspaces` 返回 `can_manage`，server 系统写路由仅 owner 可写。
- 待决策：`apps/web/src/components/home/HomeFocusSections.tsx` 复用 `useDecisionLists(null,'all')` 展示 accessible 活跃区 grace+open；按 `issue_system_id === current_system_id` 置顶并标阻塞；首页无回答入口，决策仍走既有人类回答端点。
- 个人重点：`user_focus_issue(user_key, issue_id, sort_order)`；REST 为 GET/POST/DELETE `/api/home/focus`、GET `/api/home/focus/candidates`、PUT `/api/home/focus/order`；按 actor 隔离，关闭/废弃/失权后退出，不改 issue priority。
- 验证：server `test/homeFocus.test.ts` 5 passed；web `homeView + decisionNotify + decisionsPermission + decisionsView` 117 passed；真实 server + Vite + Playwright UI 通过，含 actor:nobody 反向 403。

## 13. 落地验收（aad27b22，2026-12-03）

- 按 §7 六组完成真实隔离实例（server 8899 + Vite 5174 + Playwright）验收：范围/计数/聚焦/决策/重点/30 秒试用全部通过；试用耗时 1.317 秒。截图 sha256 fe925f7220ff94c351b63a95242908a3251a72c16469d4aa371dfc7ba228e56c。
- 实现差异：`GET /api/workspaces` 现按 actor 过滤——缺省 `user` 兼容旧全量行为，非成员 actor 只返回其可访问活跃工作区；分页与 `can_manage` 语义保持不变。
- 回归：`systemScopePermission/workspaceListPerf/pagination/workspaceDbOpsApi/workspaceDbOps` 5 files / 31 tests passed；server tsc、eslint、server build 通过。
- 已记录未修缺陷：HomeFocus UI 收到 `issue.changed` WS 帧但不即时失效/刷新个人重点；API 已正确退出该任务，页面刷新后显示正确。该缺陷已记入卡 aad27b22，由后续卡处理。
