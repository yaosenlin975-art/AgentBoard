---
id: b069cd40-3e07-4f5c-99e3-daf1b774f383
slug: master-panel-claimed-task-widget
title: "AgentBoard 置顶任务浮窗"
revision: 5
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
    captured_at: 1795790566823
    content_hash: 4a529e7d0720e6f16fc3d5f9a3ed76ed334034d464d52abfe8280e50929eaccf
  - source_id: "file:apps/web/src/components/taskWidget/TaskWidgetWindow.tsx"
    source_type: file
    locator: apps/web/src/components/taskWidget/TaskWidgetWindow.tsx
    captured_at: 1795790566823
    content_hash: 5b582f78221d5e50cb8b8a732c3e637e72ff0d45b58d24dff2fc3064c4441588
  - source_id: "file:apps/web/src/theme.ts"
    source_type: file
    locator: apps/web/src/theme.ts
    captured_at: 1795790566823
    content_hash: c20c92191460a29c96d362e806f2d0f71ad84d022d9f1086a6a0d9de6a553bbb
  - source_id: "file:apps/web/src/api/endpoints.ts"
    source_type: file
    locator: apps/web/src/api/endpoints.ts
    captured_at: 1795790566823
    content_hash: a8fcab09611f23b1d3d5456a4d58a210ecee88979c66d9722b888700098667f8
  - source_id: "file:apps/web/src/api/useWsEvents.ts"
    source_type: file
    locator: apps/web/src/api/useWsEvents.ts
    captured_at: 1795790566823
    content_hash: 67b7ba9409d17ec0a9867d080512816d6085370fcd259e3511856d38ce4e3f4b
  - source_id: "file:apps/web/src/lib/workspaceStatuses.ts"
    source_type: file
    locator: apps/web/src/lib/workspaceStatuses.ts
    captured_at: 1795790566823
    content_hash: 5968676fbdd586a9c6335b67ca099816cb9faf14a9fe95868d97e86eb818fc52
  - source_id: "file:apps/web/src/test/taskWidget.test.tsx"
    source_type: file
    locator: apps/web/src/test/taskWidget.test.tsx
    captured_at: 1795790566823
    content_hash: 70474808533e4540c9bff5a953367adb4e51b08d50e2c9569fd34bc0327745e0
  - source_id: "file:desktop/src-tauri/src/main.rs"
    source_type: file
    locator: desktop/src-tauri/src/main.rs
    captured_at: 1795790566823
    content_hash: 9c59b6d89e9d0228104cdab325ca17fda67734ae1b9f6de3da756ab1f403639d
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
content_hash: e71bf19fba7509410091b4466b5021ed3b70916114ca66b66af1f94f6b129496
expires_at: null
created_at: 1795784976776
updated_at: 1795790567172
created_by: codex-ded23b28
updated_by: codex-widget-v3
change_note: ""
---

# AgentBoard 置顶任务浮窗

## Web 浮窗实现

- `/task-widget` 由独立路由渲染，不挂载主应用导航。WebView 的 html、body 与 root 填满视口；页面背景透明。
- 工作区列表驱动并发查询。每个工作区复用 `listIssues(workspaceId)`、`statusesKey(workspaceId)` 和现有 `useWsEvents`；展示状态字典中 `kind=started` 且 `claimed_by` 非空的任务，并按工作区分组。
- 任务点击向原生端发送 `open_widget_issue({ workspaceId, issueId })`。紧凑/展开切换保存 `agentboard.task-widget.mode`，并发送 `set_widget_compact({ compact })`。
- 主题继续使用 `agentboard.theme`。`storage` 事件使同 origin 的 WebView 同步亮色、暗色和系统偏好。
- 展开态填充可见窗口；标题栏保持固定，任务列表使用弹性高度和 `overflow:auto`。紧凑态显示同批任务计数，支持键盘激活，焦点轮廓置于状态条内部。

## Windows 原生窗口契约

- 独立 `/task-widget` WebviewWindow，置顶、透明、无装饰并可拖动缩放；关闭时隐藏。
- 托盘控制浮窗显隐。保存可见性、展开/紧凑模式和窗口几何到应用配置目录；恢复时按当前 DPI 缩放并将位置限制在可用显示器内。
- `--autostart` 启动时主窗口隐藏。仅上次浮窗可见时恢复浮窗与模式；没有历史状态时保持隐藏。
- `open_widget_issue` 复用主窗口唤醒和 issue target 投递链，按 workspace 与 issue 定位原卡。`set_widget_compact` 调整原生窗口尺寸。

## 范围

- 当前只实现桌面任务浮窗；跨工作区总控首页延期。
- 任务来源仍为工作区和 issue 查询；筛选口径由 `WorkspaceStatus.kind` 与 `claimed_by` 决定。
- Web 视图与主题同步已落地；Windows 原生窗口、托盘、状态恢复和跳转由关联子卡继续接线。
