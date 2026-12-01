---
id: b069cd40-3e07-4f5c-99e3-daf1b774f383
slug: master-panel-claimed-task-widget
title: "AgentBoard 置顶任务浮窗"
revision: 9
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: ui
category: design
landed: proposed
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
content_hash: ac4f8b6fd8521b3d40156d6b2313cb7cf01f4bc74693375e6b25181c464b894d
expires_at: null
created_at: 1795784976776
updated_at: 1796086267408
created_by: codex-ded23b28
updated_by: codex-tasks-ses_ddd46a824ffeFRFyOPT1SryiN5
change_note: ""
---

# AgentBoard 置顶任务浮窗

## Web 浮窗实现

- `/task-widget` 由独立路由渲染，不挂载主应用导航。WebView 的 html、body 与 root 填满视口；页面背景透明。
- 工作区列表驱动并发查询。每个工作区复用 `listIssues(workspaceId)`、`statusesKey(workspaceId)` 和现有 `useWsEvents`；展示状态字典中 `kind=started` 且 `claimed_by` 非空的任务，并按工作区分组。
- 任务点击向原生端发送 `open_widget_issue({ workspaceId, issueId })`。紧凑/展开切换保存 `agentboard.task-widget.mode`，并发送 `set_widget_compact({ compact })`。
- 主题继续使用 `agentboard.theme`。`storage` 事件使同 origin 的 WebView 同步亮色、暗色和系统偏好。
- 展开态填充可见窗口；标题栏保持固定，任务列表使用弹性高度和 `overflow:auto`。紧凑态显示同批任务计数，支持键盘激活，焦点轮廓置于状态条内部。
- 原生窗口创建时按保存状态注入 `window.__AB_TASK_WIDGET_COMPACT__`；Web 端优先采用该原生模式值、缺失时回退 localStorage，紧凑态根元素铺满窗口边界。

## Windows 原生窗口契约

- 独立 `/task-widget` WebviewWindow，置顶、透明、无装饰并可拖动缩放；关闭时隐藏。
- 托盘控制浮窗显隐。保存可见性、展开/紧凑模式和窗口几何到应用配置目录；恢复时按当前 DPI 缩放并将位置限制在可用显示器内。
- `--autostart` 启动时主窗口隐藏。仅上次浮窗可见时恢复浮窗与模式；没有历史状态时保持隐藏。
- `open_widget_issue` 复用主窗口唤醒和 issue target 投递链，按 workspace 与 issue 定位原卡。`set_widget_compact` 调整原生窗口尺寸。

## 范围

- 当前只实现桌面任务浮窗；跨工作区总控首页延期。
- 任务来源仍为工作区和 issue 查询；筛选口径由 `WorkspaceStatus.kind` 与 `claimed_by` 决定。
- Web 视图与主题同步、Windows 原生窗口、托盘、状态恢复与原卡跳转均已接线落地：隔离探针实测置顶、屏内/DPI 落点、紧凑缩放、拖动、托盘显隐、`--autostart` 主窗隐藏与状态恢复、workspace_id/issue_id 跳转均通过。真实 Windows 用户登录自启场景未实机验收，保留为人工复验项。

## 自适应圆环浮窗（拟议）

### 目标与交互

- Windows 主窗显示时隐藏任务浮窗。主窗最小化、关闭到托盘或以 `--autostart` 隐藏启动时，浮窗自动显示。移除浮窗的独立托盘开关，忽略旧版可见性偏好。浮窗使用 Tauri `skip_taskbar(true)`，圆环态与展开态均从 Windows 任务栏隐藏。浮窗自动显示时不抢焦点。点击任务跳转主窗后隐藏浮窗。
- 浮窗初次出现为圆环，直径 56 个逻辑像素，中央数字显示任务列表对应的进行中任务数并保持静止。带缺口的外环持续匀速旋转，系统开启减少动态效果时外环保持静止。鼠标进入圆环展开，离开展开窗口 1.5 秒后收起。倒计时结束前重新进入则取消。保留圆环的键盘激活，列表有键盘焦点时保持可操作。
- 展开态移除窗口顶栏及缩小按钮，保留任务分组与原卡跳转。复用现有拖动能力，在圆环上拖动时保持可定位。记忆位置，以当前显示器工作区限制落点。
- 展开宽度固定为 400 个逻辑像素。以此宽度测量排版后的内容高度，高度取实际内容、700 和当前显示器可用高度中的最小值。长标题换行、任务增删和工作区分组变化时重算。超出限高时滚动任务列表。两个形态均禁用用户手动调整尺寸。

### 实现与验证

- React 管理悬停、离开计时、内容测量与视觉过渡，遵循系统减少动态效果设置。先扩展原生窗口再播放展开动画，收起动画完成后实际缩小原生窗口，避免圆环周围保留展开态的命中区。
- Tauri 管理窗口实际大小、位置和有效可见性。以窗口显示状态和最小化状态判断主窗可见性。沿用 `/task-widget`、现有任务查询与 Tauri IPC，使用已有 Windows 配置及测试框架。
- 依序拆分桌面原生窗口和 Web 浮窗交互两张实现卡。原生验证用 `cargo test --manifest-path desktop/src-tauri/Cargo.toml`，Web 验证用 `corepack pnpm --filter @agentboard/web exec vitest run src/test/taskWidget.test.tsx`。在隔离 Windows WebView2 上核对显隐、键鼠操作、任务栏缺席、外环旋转与数字静止、减少动态效果、圆环计数、真实窗口边界、长列表滚动和任务跳转。


