---
id: b069cd40-3e07-4f5c-99e3-daf1b774f383
slug: master-panel-claimed-task-widget
title: "AgentBoard 置顶任务浮窗"
revision: 10
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: ui
category: design
landed: partial
sources:
  - source_id: "file:apps/web/src/main.tsx"
    source_type: file
    locator: apps/web/src/main.tsx
    captured_at: 1795854217401
    content_hash: 4a529e7d0720e6f16fc3d5f9a3ed76ed334034d464d52abfe8280e50929eaccf
  - source_id: "file:apps/web/src/components/taskWidget/TaskWidgetWindow.tsx"
    source_type: file
    locator: apps/web/src/components/taskWidget/TaskWidgetWindow.tsx
    captured_at: 1795854217401
    content_hash: 166b20e7d3c57b3a10fa8d21b996f262d9fb68023bd1ec114ed6aa735b66ff18
  - source_id: "file:apps/web/src/theme.ts"
    source_type: file
    locator: apps/web/src/theme.ts
    captured_at: 1795854217401
    content_hash: c20c92191460a29c96d362e806f2d0f71ad84d022d9f1086a6a0d9de6a553bbb
  - source_id: "file:apps/web/src/api/endpoints.ts"
    source_type: file
    locator: apps/web/src/api/endpoints.ts
    captured_at: 1795854217401
    content_hash: a8fcab09611f23b1d3d5456a4d58a210ecee88979c66d9722b888700098667f8
  - source_id: "file:apps/web/src/api/useWsEvents.ts"
    source_type: file
    locator: apps/web/src/api/useWsEvents.ts
    captured_at: 1795854217401
    content_hash: 67b7ba9409d17ec0a9867d080512816d6085370fcd259e3511856d38ce4e3f4b
  - source_id: "file:apps/web/src/lib/workspaceStatuses.ts"
    source_type: file
    locator: apps/web/src/lib/workspaceStatuses.ts
    captured_at: 1795854217401
    content_hash: 5968676fbdd586a9c6335b67ca099816cb9faf14a9fe95868d97e86eb818fc52
  - source_id: "file:apps/web/src/test/taskWidget.test.tsx"
    source_type: file
    locator: apps/web/src/test/taskWidget.test.tsx
    captured_at: 1795854217401
    content_hash: b25c03d3fa362dcd0a96db5b6c8337905031ae41387eba43e79135ffbc5564d9
  - source_id: "file:desktop/src-tauri/src/main.rs"
    source_type: file
    locator: desktop/src-tauri/src/main.rs
    captured_at: 1795854217401
    content_hash: 03090783d569ffe321dae07f13bd2215bdffb86228c288a5e4188c5a74e6af54
evidence:
  - source_id: "file:apps/web/src/components/taskWidget/TaskWidgetWindow.tsx"
    locator: "apps/web/src/components/taskWidget/TaskWidgetWindow.tsx:37-70"
  - source_id: "file:apps/web/src/components/taskWidget/TaskWidgetWindow.tsx"
    locator: "apps/web/src/components/taskWidget/TaskWidgetWindow.tsx:78-90"
  - source_id: "file:apps/web/src/components/taskWidget/TaskWidgetWindow.tsx"
    locator: "apps/web/src/components/taskWidget/TaskWidgetWindow.tsx:102-178"
  - source_id: "file:apps/web/src/main.tsx"
    locator: "apps/web/src/main.tsx:32-61"
  - source_id: "file:apps/web/src/theme.ts"
    locator: "apps/web/src/theme.ts:52-79"
  - source_id: "file:apps/web/src/api/endpoints.ts"
    locator: "apps/web/src/api/endpoints.ts:33"
  - source_id: "file:apps/web/src/api/useWsEvents.ts"
    locator: "apps/web/src/api/useWsEvents.ts:8-14"
  - source_id: "file:apps/web/src/lib/workspaceStatuses.ts"
    locator: "apps/web/src/lib/workspaceStatuses.ts:21-28"
  - source_id: "file:apps/web/src/test/taskWidget.test.tsx"
    locator: apps/web/src/test/taskWidget.test.tsx
  - source_id: "file:desktop/src-tauri/src/main.rs"
    locator: "desktop/src-tauri/src/main.rs:1349"
content_hash: f40b9799bf27e0f73100edf6d98fc2f26ef7dcd5edf89f75f2bdc1a3b19e3be4
expires_at: null
created_at: 1795784976776
updated_at: 1796087783599
created_by: codex-ded23b28
updated_by: codex-tasks-ses_ddd46a824ffeFRFyOPT1SryiN5
change_note: ""
---

# AgentBoard 置顶任务浮窗

## Web 浮窗

- `/task-widget` 独立渲染，HTML、body 与根元素铺满透明视口。主题复用 `agentboard.theme` 和跨 WebView 同步。
- 任务查询复用 `listIssues(workspaceId)`、工作区状态字典和 `useWsEvents`，按工作区分组显示 `kind=started` 且已领取的任务。圆环中央使用相同计数。
- 浮窗以 56 个逻辑像素的圆环出现。带缺口的外环每 1.6 秒匀速旋转一周，中央数字固定。鼠标移入展开，离开 1.5 秒收起，重入取消倒计时。系统减少动态效果时暂停旋转并即时切换形态。
- 圆环支持键盘展开，列表持有键盘焦点时保持展开，Esc 收起。展开态保留任务分组和列表。可拖动展开列表的工作区名称或空状态文字来重新定位浮窗。
- 内容按 400 个逻辑像素宽度排版，由 `ResizeObserver` 测量。展开高度随内容变化，最高 700 个逻辑像素，并受显示器工作区限制。超出可用高度时滚动列表。CSS 过渡外框，收起动画结束后调用尺寸 IPC 缩小原生窗口。

## Windows 原生窗口

- 浮窗置顶、透明、无装饰、禁止手动调尺寸。两种状态均从 Windows 任务栏隐藏。持久化位置与显示器，恢复时按当前 DPI 和工作区限制几何尺寸与落点。
- 主窗显示时隐藏浮窗。主窗最小化、关闭到托盘或以 `--autostart` 隐藏启动时自动显示浮窗。主窗恢复时同步隐藏浮窗并重置圆环。托盘保留主窗和服务操作。
- `set_widget_compact({ compact, height })` 允许浮窗请求自身尺寸，原生端限制尺寸和位置。`open_widget_issue({ workspaceId, issueId })` 复用主窗唤醒和任务目标投递。

## 范围

- 支持 Windows 桌面浮窗。跨工作区总控首页延期。真实 Windows 登录自启保留为验收项。
