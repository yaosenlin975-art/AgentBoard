---
id: fcf82408-bd8b-4aa7-8b2a-6a3ed6e8283a
slug: orphan-running-task-cleanup
title: "无主进行中任务定时退回"
revision: 2
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: board
category: design
landed: landed
sources:
  - source_id: lease
    source_type: file
    locator: apps/server/src/services/claim.ts
    captured_at: 1795869870321
    content_hash: 9e994bff878e597f593df3831ff9ff34455797985e1a92e5cf77d84cd53bb1a6
  - source_id: release
    source_type: file
    locator: apps/server/src/services/releaseRunning.ts
    captured_at: 1795869870322
    content_hash: b52535425731f4cfccf42d30779903377acecd6de05c6df6b5d96c31410f7561
  - source_id: routing
    source_type: file
    locator: apps/server/src/api/routes/workspaceRoutes.ts
    captured_at: 1795869870322
    content_hash: 31993e750532829a4e67f2543b94d06a54f518f56ca9fd0353bb33c84c2de700
  - source_id: runtime
    source_type: file
    locator: apps/server/src/index.ts
    captured_at: 1795869870322
    content_hash: f452cf9c8aadfcdb8ae5344df1000f962be74e58f3951e991899b8738f9ae8df
  - source_id: config
    source_type: file
    locator: apps/server/src/config.ts
    captured_at: 1795869870322
    content_hash: afdfa55c737f78009952f0e3e98c4ee27492de8a91cbc141746851050bea4144
evidence:
  - source_id: lease
    locator: "apps/server/src/services/claim.ts:46-78"
  - source_id: lease
    locator: "apps/server/src/services/claim.ts:260-299"
  - source_id: release
    locator: "apps/server/src/services/releaseRunning.ts:99-167"
  - source_id: routing
    locator: "apps/server/src/api/routes/workspaceRoutes.ts:250-262"
  - source_id: runtime
    locator: "apps/server/src/index.ts:360-404"
  - source_id: config
    locator: "apps/server/src/config.ts:156"
content_hash: 01cac706aeb2b16c05ed9fe8c47b049d3f51dbca01dde99db23fa306ad85327f
expires_at: null
created_at: 1795869870328
updated_at: 1795935221037
created_by: claude-82c71d9e
updated_by: hungerg-ddd46a82
change_note: ""
---

## 目标与边界

自动把长期无主的「进行中」任务退回「待规划」，保留用户内容、历史评论和依赖。用户已确认保留 30 分钟续做窗口。保留手动批量退回、启动清租、决策宽限和重新领取的现有语义。不删除任务，不改 REST/CLI/Web 接口或数据库结构。

## 调度与配置

- 复用现有服务端 `setInterval` 模式与进程生命周期。候选 node-cron 4.6.0（ISC、Node ≥20）、Croner 11.0.1（MIT、Node ≥18）均支持周期调度，未集成验证；不引入依赖。不使用操作系统或外部计划任务。
- 在服务端现有 `config.json` 增加 `orphanCleanupWorkspaceIds: string[]` 工作区 UUID 白名单，默认 `[]`。有效列表非空且服务监听就绪后启动，先扫一轮，再每 5 分钟扫描；配置变更重启生效。清空列表并重启停用。未登记 ID 跳过并记录诊断；配置无效时不启动清扫。首轮启用仅允许明确配置的工作区，不在开发验收中写生产配置。

## 数据与关键流程

- 按白名单逐区走既有写入守卫和工作区数据库路由。迁移中、锁定或不可访问的区跳过并记录；其他可写区继续。不得回退写入错误的数据文件。
- 每轮以同一 `now` 计算截止时间。在同一 SQLite `IMMEDIATE` 事务中筛选并退回：`status='进行中' AND claimed_by IS NULL AND updated_at <= now - 30分钟`，且无 `grace` 或 `open` 决策。`updated_at` 是保守的静默判断，解除租约、状态或任务更新后重计。仍有占用者的任务即使租约已到期也不纳入，此功能不扩大现有租约清理。
- 复用手动退回的状态更新、旧代次失效与基线清理逻辑；自动筛选不走宽于本规则的 `expired` 模式。成功写回 `待规划` 并清理残余执行上下文、递增 `claim_fence`、移除旧基线、写入注明「定时清理」的 system 评论。提交后使用现有 `issue.changed` 通知看板。并发领取、更新、创建在途决策与清理按事务结果串行；再次扫描不重复写入。退回后原代次不能继续收尾，任务仍可重新领取。

## 验收依据

- 定向服务测试：29:59.999 仍可续做、30:00.000 纳入；活动/已过期但仍有主、grace/open、非进行中、名单外和写冻结区零变更；已重新领取的任务不被旧筛选退回。
- 事务断言：任务和依赖保留，退回、系统评论和旧 fence 失效同时生效；下一轮不重复。手动退回和启动清租的既有定向用例保持通过。
- 调度与真实接线：通过可控计时验证 5 分钟节拍及停用，启动隔离服务，以 HTTP/WS 观察名单内任务退回和通知，验证中心库、已本地化工作区、默认停用及隔离边界。使用 `node node_modules/vitest/vitest.mjs run` 在 `apps/server` 下执行相关测试；构建与 BOM 检查按项目命令执行。
