---
id: b069cd40-3e07-4f5c-99e3-daf1b774f383
slug: master-panel-claimed-task-widget
title: "AgentBoard 置顶任务浮窗"
revision: 13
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
content_hash: 9481c8853653d6123bed8750c06aafa1b15dec7ec1c2c239c1d0da4e7ab0290c
expires_at: null
created_at: 1795784976776
updated_at: 1796175779893
created_by: codex-ded23b28
updated_by: kb-cli
change_note: ""
---

﻿META scope=workspace rev=12 landed=partial category=design domain=ui
title: 任务浮窗圆环交互（master-panel-claimed-task-widget）

## 交互
- 浮窗收起态以 28 个逻辑像素的圆环出现（`TASK_WIDGET_RING_SIZE`，原生窗口即 28×28，非缩放）。带缺口的外环每 1.6 秒匀速旋转一周，环宽 3px（内径 22px），中央数字固定。鼠标移入展开，离开 1.5 秒收起，重入取消倒计时。系统减少动态效果时暂停旋转并即时切换形态。
- 展开态固定宽 400、高度按内容自适应、上限 700，超出滚动；宽高均不可手动调整。
- 保留任务分组、原卡跳转、圆环键盘激活和窗口位置记忆。先扩大实际窗口再播放展开动画，收起动画完成后缩小实际窗口。
- 收起态窗口透明无边框：`.task-widget-frame` 背景 transparent、无边框、无阴影，Tauri 窗口 `.shadow(false)`（保留系统阴影会露出外层圆角矩形）。
- 主窗显示时隐藏浮窗，主窗最小化或关闭到托盘时显示；圆环与展开态均 `skip_taskbar`，不进 Windows 任务栏。
- 已验证：隔离 WebView2 探针（.logs/task-widget-ring-28/ring-28-probe.ps1）28×28 圆环、展开 400×700 滚动、任务栏无浮窗、关闭到托盘联动、reduced-motion；截图 ring-28.png。
- 未验证：安装版部署、真实登录自启。
