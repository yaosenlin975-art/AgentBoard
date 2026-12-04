---
id: 86cc936d-ef13-4c66-81f7-48530d34e2ba
slug: smart-create-panel-redesign
title: "智能创建重设计（方案 B：独立面板）"
revision: 2
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: ui
category: design
landed: landed
sources:
  - source_id: "file:apps/web/src/components/topbar/NewIssueDialog.tsx"
    source_type: file
    locator: apps/web/src/components/topbar/NewIssueDialog.tsx
    captured_at: 1796341881095
    content_hash: 4e683a3d00a7fd3cfcacce153af3dc376727c6a4cac4b58086f87695ed262155
  - source_id: "file:apps/web/src/lib/smartDraft.ts"
    source_type: file
    locator: apps/web/src/lib/smartDraft.ts
    captured_at: 1796341881097
    content_hash: e5bf45bf845345b3fc1c477aa7e1f10895e071f5d2036cf599cdfefc6f19b422
  - source_id: "file:apps/web/src/lib/draftCards.tsx"
    source_type: file
    locator: apps/web/src/lib/draftCards.tsx
    captured_at: 1796341881097
    content_hash: 1a30cc2b4f9300aaa79499f2da4f2b2308f28c7ca68a8e90eefd702555b56075
  - source_id: "file:Docs/api.md"
    source_type: file
    locator: Docs/api.md
    captured_at: 1796341881098
    content_hash: cb0ffc90ecc7fcdefa33bc0ed31f15c022cf05bf22aeb68e5d89ba170c760a1c
  - source_id: "agent:lead"
    source_type: agent
    locator: lead
    captured_at: 1764849000000
    content_hash: 6c2ced82d4e24837aa407934f8363f0a89e85c5e31c27a57368a50e1fa1887e0
    snapshot: "用户拍板：采纳方案 B，默认只创建草稿，派发为显式二次确认。"
evidence:
  - source_id: "file:apps/web/src/components/topbar/NewIssueDialog.tsx"
    locator: "apps/web/src/components/topbar/NewIssueDialog.tsx:63-128"
  - source_id: "file:apps/web/src/lib/smartDraft.ts"
    locator: "apps/web/src/lib/smartDraft.ts:106-217"
  - source_id: "file:apps/web/src/lib/draftCards.tsx"
    locator: "apps/web/src/lib/draftCards.tsx:44-193"
  - source_id: "file:Docs/api.md"
    locator: "Docs/api.md:494-495"
  - source_id: "agent:lead"
    locator: "issue:73319181"
content_hash: 3ad7ee2b52cbea8773fbb2909c07afd0e92823edebbfb1a2f4d2ecb3a2d57349
expires_at: null
created_at: 1796341881184
updated_at: 1796344889979
created_by: webdev-board-tree
updated_by: webdev-board-tree
change_note: ""
---

# 智能创建重设计（2026-12-04）

## 意图

旧 agent 框架删除后，新建任务弹窗内的「智能创建」入口与执行链路已失去承接。把创建过程接到已落地的 P0 执行域，并解决入口隐蔽、手动/智能状态混排、生成结果不可复用等问题。

## 目标

- 用户从命令面板直达独立「智能创建」面板。
- 流程为：描述需求与选择适配器 → 生成可编辑草稿卡 → 确认落库。
- 默认只创建草稿；派发给 agent 执行为显式二次确认，不改变既有默认语义。
- 复用已有草稿链路与 P0 派发接口，不新增服务端接口。

## 非目标 / 反目标

- 不恢复旧 chat、persona、team 或 agent 框架。
- 不实现图片像素识别；图片仍以说明文字参与草稿。
- 不改服务端契约，不做对话式多轮创建（另立卡评估）。
- 本轮不改 `NewIssueDialog.tsx` 的智能创建 tab；独立面板与命令入口先落地，旧入口的移除另立卡评估。

## 既有系统事实

- `apps/web/src/lib/smartDraft.ts`：`requestDraft()` 调 `POST /api/issues/draft`（不落库），兼容 `cards[]` 与旧单卡响应；`composeRequirementWithImages()` 把图片整理为说明文本；`mapDraftError()` 已有中文错误映射。
- `apps/web/src/lib/draftCards.tsx`：`useDraftCards()` 与 `DraftCardsEditor()` 已统一「cards[] → 可编辑卡 → 逐张取消/创建 → invalidate」；本轮新增 `onIssuesCreated` 回调用途区分。
- `apps/web/src/components/shell/CommandPalette.tsx`：cmdk 命令面板已挂载，可新增命令项。
- `Docs/api.md`：`POST /api/issues/:id/dispatch` 与 `GET /api/issues/:id/runs` 已存在，可承接创建后派发与运行态入口。
- 测试基线：`src/test/smartCreate.test.tsx` + `src/test/draftCards.test.tsx` 共 12 例通过。

## 方案

采用方案 B：独立智能创建面板。

### 模块边界

- 新增 `apps/web/src/components/topbar/SmartCreatePanel.tsx`：独立 UI 与三步流程状态。
- `apps/web/src/lib/smartCreateEvents.ts`：跨组件打开面板的事件常量与 `openSmartCreate()`。
- `apps/web/src/App.tsx`：挂载面板并处理打开事件。
- `CommandPalette.tsx`：新增「智能创建」命令（`palette-item-smart-create`），打开面板。
- `apps/web/src/api/endpoints.ts`：新增 `dispatchIssue()` 封装 `POST /api/issues/:id/dispatch`。
- `draftCards.tsx`：不改公共契约，新增可选 `onIssuesCreated` 回调供独立面板汇总创建结果。
- `NewIssueDialog.tsx`：本轮不改，保留旧入口，避免扩大写范围。

### 关键流程

1. 输入：需求文本、执行适配器、优先级、可选图片说明。
2. 生成：调用 `requestDraft()`；生成中可取消，显示进度/耗时；错误用中文提示并保留原文。
3. 审阅：`DraftCardsEditor` 展示草稿卡，可编辑标题/正文、跳过、逐张创建。
4. 落库：先创建任务；默认只创建并展示结果。
5. 派发：用户显式选择「创建并派发」时，`window.confirm` 二次确认后调用 `POST /api/issues/:id/dispatch`，结果区提供 run 状态入口。

### API

- 不新增服务端接口。
- `POST /api/issues/draft`：生成草稿。
- `POST /api/issues`：落库。
- `POST /api/issues/:id/dispatch`：显式派发。
- `GET /api/issues/:id/runs`：运行态入口。

## 验收

- 现有 12 例基线保持绿。
- 新增单测覆盖：事件打开面板、生成成功进入草稿审阅、默认只创建、派发二次确认、失败态保留输入。
- 反向验证：把派发二次确认改为自动派发时，相关测试失败。
- 真实浏览器：走通「描述 → 生成 → 编辑 → 仅创建」与「描述 → 生成 → 创建并派发」两条路径。
- `tsc --noEmit`、定向 eslint、`pnpm build` 本卡文件零新增违规。

## 落地结果

- 实现文件：`apps/web/src/components/topbar/SmartCreatePanel.tsx`、`apps/web/src/lib/smartCreateEvents.ts`、`apps/web/src/App.tsx`、`apps/web/src/api/endpoints.ts`、`apps/web/src/lib/draftCards.tsx`、`apps/web/src/components/shell/CommandPalette.tsx` 及对应测试。
- 验证结果：定向 vitest 4 文件 / 20 例通过；反向测试 RED→GREEN；`tsc --noEmit`、定向 eslint、`pnpm --filter @agentboard/web build` 均退出码 0。
- 浏览器实机：默认流程 `issuePosts=2, dispatchPosts=0, confirmCalls=0`；派发流程 `issuePosts=2, dispatchPosts=2, confirmCalls=1`，确认文案与派发通知均与方案一致。控制台只有 Vite HMR WebSocket 警告。

## 风险与回滚

- 风险：派发按钮可能改变默认创建语义。缓解：默认只创建，派发需二次确认。
- 风险：图片仍非像素识别。缓解：界面明确写「图片转文字说明」。
- 风险：旧智能创建 tab 仍保留，入口短期内不统一。缓解：新面板由命令面板直达，旧入口移除另立卡。
- 回滚：保留 NewIssueDialog 手动创建路径；新面板与命令入口可独立回退。

