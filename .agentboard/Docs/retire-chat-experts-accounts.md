---
id: c9eec547-af32-4001-90ad-74c002f663ee
slug: retire-chat-experts-accounts
title: "看板聊天、专家组与账号管理下线边界"
revision: 1
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: board
category: design
landed: proposed
sources:
  - source_id: "file:apps/web/src/App.tsx"
    source_type: file
    locator: apps/web/src/App.tsx
    captured_at: 1795832865299
    content_hash: 6890f2506e32b4cecd2769fb4e2cbeba0b347bce0cd9f3be89f06c3b60f798fc
  - source_id: "file:apps/server/src/api/routes.ts"
    source_type: file
    locator: apps/server/src/api/routes.ts
    captured_at: 1795832865299
    content_hash: 7da40d04c010222cb61ad2eea1bfba5d5bdb7d119c41fcacf0d0cedf87ddac95
  - source_id: "file:apps/server/src/index.ts"
    source_type: file
    locator: apps/server/src/index.ts
    captured_at: 1795832865299
    content_hash: d06a301311a188b46483f773c787eb72dd5666f9f8644630f5040a0cd1bf962a
  - source_id: "file:packages/cli/src/index.ts"
    source_type: file
    locator: packages/cli/src/index.ts
    captured_at: 1795832865299
    content_hash: 5b4905212305cdb3d2e128cefb5d90f7a9b966e4a70f5f0b1972b354f0015653
evidence:
  - source_id: "file:apps/web/src/App.tsx"
    locator: apps/web/src/App.tsx
  - source_id: "file:apps/server/src/api/routes.ts"
    locator: apps/server/src/api/routes.ts
  - source_id: "file:apps/server/src/index.ts"
    locator: apps/server/src/index.ts
  - source_id: "file:packages/cli/src/index.ts"
    locator: packages/cli/src/index.ts
content_hash: 69dd75fc78a4068282af983aed128099dd5bbb1369fd8d323f48f2fe8255414a
expires_at: null
created_at: 1795832866226
updated_at: 1795832866226
created_by: codex-ses_ded23b28
updated_by: codex-ses_ded23b28
change_note: ""
---

## 功能边界

从看板删除聊天、专家组、账号管理及任务执行派发。看板任务评论继续保存并显示，移除由站内会话触发的评论唤醒。保留外部代理的任务状态、认领、待决策、通知和任务草稿生成。

## 接口和执行

移除只服务于上述功能的 UI、导航和引导章节，以及专属 REST 路由、WebSocket 投递、恢复和定时操作。移除账号查询、切换、签到、账号额度及 kb accounts。附件限额继续由附件服务处理。智能建卡和外部代理所需的适配器、工作区操作及任务接口继续运行。

## 数据

保留旧数据、凭据文件和仍服务于旧库兼容的结构。升级时不清理用户数据，不启动已下线功能的后台操作。

## 验收

检查实际界面、下线路由和命令，运行保留能力的回归验证，并确认旧结构可打开。验证在隔离构建和数据下执行。
