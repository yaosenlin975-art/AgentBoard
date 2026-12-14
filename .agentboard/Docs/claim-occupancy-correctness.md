---
id: a79c83de-fa98-4389-8b68-6b8f1f8f89e9
slug: claim-occupancy-correctness
title: "占用状态正确性设计"
revision: 2
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: board
category: design
landed: landed
sources:
  - source_id: "file:codex-plugin-dev-skill"
    source_type: file
    locator: "D:\\WorkSpaces\\Codex\\.agents\\skills\\codex-plugin-dev\\SKILL.md"
    captured_at: 1797158658333
    content_hash: fdbd8f10783fca5c815c26c2fa8d0b2f9d1b71a41b37bc91f96a54eec023b02c
  - source_id: "file:board-claim-service"
    source_type: file
    locator: "D:\\WorkSpaces\\任务看板\\apps\\server\\src\\services\\claim.ts"
    captured_at: 1797158658333
    content_hash: fc990113b150e40e63b2858aec704baf9943445e3f3d69903e36457b8184b8cf
  - source_id: "file:board-release-running"
    source_type: file
    locator: "D:\\WorkSpaces\\任务看板\\apps\\server\\src\\services\\releaseRunning.ts"
    captured_at: 1797158658333
    content_hash: 2fdeffc12040535158e918dafaf91ab35116890389df733e061cf91aa39b7808
  - source_id: "file:board-server-index"
    source_type: file
    locator: "D:\\WorkSpaces\\任务看板\\apps\\server\\src\\index.ts"
    captured_at: 1797158658333
    content_hash: 291652341736fb08347f1f7500d92ee29531fc430492dd1fbe402257eb80814e
  - source_id: "file:board-mcp-heartbeats"
    source_type: file
    locator: "D:\\WorkSpaces\\任务看板\\apps\\mcp\\src\\claimHeartbeats.ts"
    captured_at: 1797158658333
    content_hash: a251a20a6e3cd7bb9f8c460c58dd018ea723da9248f200ab8587d68cd323047a
  - source_id: "file:board-db-resolver"
    source_type: file
    locator: "D:\\WorkSpaces\\任务看板\\apps\\server\\src\\db\\resolver.ts"
    captured_at: 1797158658333
    content_hash: c0a20e7637a8de8eda49e85b37c516913486f1fb57da247e302a4846d63f69f3
evidence:
  - source_id: "file:codex-plugin-dev-skill"
    locator: "D:\\WorkSpaces\\Codex\\.agents\\skills\\codex-plugin-dev\\SKILL.md:1-344"
  - source_id: "file:board-claim-service"
    locator: "D:\\WorkSpaces\\任务看板\\apps\\server\\src\\services\\claim.ts:197-205"
  - source_id: "file:board-claim-service"
    locator: "D:\\WorkSpaces\\任务看板\\apps\\server\\src\\services\\claim.ts:243-258"
  - source_id: "file:board-claim-service"
    locator: "D:\\WorkSpaces\\任务看板\\apps\\server\\src\\services\\claim.ts:267-299"
  - source_id: "file:board-release-running"
    locator: "D:\\WorkSpaces\\任务看板\\apps\\server\\src\\services\\releaseRunning.ts:103-185"
  - source_id: "file:board-server-index"
    locator: "D:\\WorkSpaces\\任务看板\\apps\\server\\src\\index.ts:289-290"
  - source_id: "file:board-server-index"
    locator: "D:\\WorkSpaces\\任务看板\\apps\\server\\src\\index.ts:382-392"
  - source_id: "file:board-mcp-heartbeats"
    locator: "D:\\WorkSpaces\\任务看板\\apps\\mcp\\src\\claimHeartbeats.ts:8-18"
  - source_id: "file:board-db-resolver"
    locator: "D:\\WorkSpaces\\任务看板\\apps\\server\\src\\db\\resolver.ts:642-655"
content_hash: 15fafc6c1de768e49910c0efae8e7d4f1038bf12277d1d41d8e60b97557a8a04
expires_at: null
created_at: 1797158658357
updated_at: 1797233357178
created_by: kb-cli
updated_by: swing-w1
change_note: ""
---

# 占用状态正确性：租约周期清扫、宽限期、心跳补齐与 Codex 插件

## 问题

占用状态与「现在有没有人在做」不一致，两个方向都会错：

- 死掉的 agent 占用不释放：`sweepExpiredLeases` 只在服务启动跑一次且只扫中心库（`apps/server/src/index.ts:289`）；已下沉的 10 个工作区库永不清扫；`orphanCleanup` 只处理「无主 + 30 分钟未更新」，对「有主但已死」无效且默认未启用。
- 活着的 agent 被判死：`kb` CLI 不发心跳，`kb work` 命中 resumed 不续租，15 分钟租约必然过期；过期后他人 `claim` 可直接接管（`apps/server/src/services/claim.ts:197-205`）。
- `session_id` 恒为 NULL，无 pid、无 agent 注册表，「死了」没有正面证据，只能用「长时间没动静」代理。

## 判定口径

- 自动释放对所有带租约的占用生效。
- 租约过期后进入宽限期（建议一个租约周期，15 分钟），期间任何心跳、`kb` 命令、评论都续上；宽限满仍无动静才释放回「待规划」。
- hook 用于精确释放与事件续租，不作为唯一信号：`codex.exe` 被杀或崩溃时任何 hook 都不触发，`SessionEnd` 只在正常关闭、归档删除、30 分钟无连接客户端时跑且对子代理不跑；子代理异常终止时 `SubagentStop` 是否触发未验证。

## 复用内核

- 释放走 `releaseRunning`（`apps/server/src/services/releaseRunning.ts:103-185`）：退回「待规划」、`claim_fence+1`、system 评论、保留 `issue_git_baseline`、跳过 `grace`/`open` 决策卡、`dry_run` 零写入。
- 清扫遍历 = 中心库 + `createWorkspaceDbRouting(...).listWorkspaceDbs()`（`apps/server/src/db/resolver.ts:642-655`）；后者只返回已下沉库，不含中心库，无现成合并函数。
- ticker 骨架复用 `startOrphanCleanup`（`apps/server/src/services/orphanCleanup.ts:14-30`）：启动扫一轮、`setInterval`、`unref`、返回 stop、单区失败只记日志。
- 心跳复用 `heartbeatClaim`（`apps/server/src/services/claim.ts:243-258`）与 `POST /api/issues/:id/heartbeat`。

## 约束与坑

- `claim_lease_until IS NULL` 的存量占用既不可抢占也不在清扫范围，一律保守跳过。
- fence 校验必须在事务内、任何写 UPDATE 之前；批量退回必须 bump fence，否则旧代次的 `done`/`release` 仍会生效。
- MCP 心跳一次失败即永久停止续租（`apps/mcp/src/claimHeartbeats.ts:14`），不带 fence，进程退出不释放；`close_task`、`update_task`、`add_task_comment` 等工具不停心跳。
- 心跳路由的 `stop_requested` 读中心库，租约写工作区库，跨库口径不一致。
- 迁移顺序：`migrateClaimLease` 必须在 `migrateIssueStatusModel` 之后；重建 `issue` 表的迁移会带走触发器与后加列。
- 服务端单例锁覆盖 `openDb` 到 `sweepExpiredLeases`，新增启动期写库步骤必须落在锁内。
- 门禁：MCP 工具数变化要同步 `apps/mcp/test/toolSurfaceSize.test.ts` 与 `check-agent-context` 预算；新增 `kb` 命令要同步 `Docs/api.md` 第 21 节；新增 `Docs/**/*.md` 要登记 `Docs/INDEX.md`；提交带卡号。

## Codex 插件

- 落点 `D:\WorkSpaces\任务看板`，做成薄壳：注册现有 AgentBoard MCP server 加 `SubagentStart`、`SubagentStop`、`Stop`、`SessionEnd` hooks；只有需要新工具（`heartbeat`、`release-running`）才扩 `apps/mcp`。
- 参照技能 `D:\WorkSpaces\Codex\.agents\skills\codex-plugin-dev\`（SKILL.md 加 8 个 references）：清单与 marketplace、六种能力载体、CLI 与安装、hook 信任门、MCP Apps 面板、桌面端 CDP 注入。
- 插件 hook 需过信任门，未信任一律跳过，信号缺失时退回租约。
- 仓库无 `.agents/plugins/` 或 `.codex-plugin/` 先例，git 层无忽略冲突；随包分发需显式接入 `scripts/package-portable.mjs` 与 `scripts/portable/verify-rules.mjs`。

## 验收

- 测试库造三种占用（活着的 MCP agent、死了的 CLI agent、宽限期内有活动的），跑 ticker，断言续上、释放且 fence 自增、宽限期内被救回。
- 现有 `claim`、`claimLease`、`releaseRunning`、`orphanCleanup` 测试全绿。
- 真实服务上用一张测试卡走完整流程：claim 到杀进程到等过期加宽限，看板显示「待规划」并有 system 评论。

## 未决

- 宽限期长度是否可配。
- 释放前是否需要额外通知。
- MCP 退出释放是否纳入本次范围。

## 落地实况（2026-12-14）

- 判定实现：**不新增 `claim_grace_until` 列**；宽限 = 租约到期 + 固定 15 分钟（`LEASE_EXPIRY_GRACE_MS`），落在 `releaseRunning` 的 `lease-expired` 模式。只动「有主且带租约」的占用，回待规划、`claim_fence+1`、system 评论、保留 `issue_git_baseline`、跳过 grace/open 决策卡；`claim_lease_until IS NULL` 的存量占用保守跳过。
- 周期扫描：`startLeaseExpirySweep` 在 listen 时启动（启动即扫一轮 + 每 60 秒），遍历中心库 + `listWorkspaceDbs()`，单库失败只记日志。
- 心跳补齐：`kb heartbeat`（单次 / `--all` / `--watch` / `--stop-file` / 退出按 fence 只释放本进程续租过的占用）；任意带卡 id 的 kb 命令经 preAction 顺带续租（含短 id 前缀，失败静默）；`kb ask` 轮询期顺带续租；MCP 心跳重试退避带 fence、进程退出释放自己占用（强杀由服务端清扫兜底）。
- Codex 插件：`codex-plugins/plugins/agentboard-lease-keeper`，hooks 覆盖 `SessionStart` / `SubagentStart` / `SubagentStop` / `Stop` / `SessionEnd`；子代理 hook 的 `session_id` 是父会话 id，状态文件键附 `agent_id` 防止误停父 watcher；`SessionEnd` timeout 3 秒。插件只薄壳拉起/停止 `kb heartbeat`。hook 信任门未做真机安装验证（需用户审批），服务端周期扫描是兜底信号。
- 部署与真实服务：server / cli / mcp 以 esbuild 单文件覆盖安装目录并重启；启动日志实测跨库清扫（History 2 个、dsh-plugins 9 个陈旧占用退回待规划）；安装版 `kb heartbeat --help` 可触达。
- 测试：server 占用 9 套件 87/87、CLI heartbeat 13/13、MCP 全量 18 套件 160/160；真实服务三态 E2E 结果见任务卡 a8b25fae 评论。
- 未决收口：宽限期长度不配置（固定 15 分钟）；释放前通知仅 system 评论；MCP 退出释放纳入本次。
