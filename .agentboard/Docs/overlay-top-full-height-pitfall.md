---
id: 27d5dfd3-2fbd-421a-a00c-cab096e8cfe4
slug: overlay-top-full-height-pitfall
title: "top-full 锚定浮窗的高度必须计入真实顶部偏移（全屏被状态栏遮挡）"
revision: 1
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: ui
category: solved
landed: null
sources:
  - source_id: s1
    source_type: file
    locator: apps/web/src/components/overlay/WorkspaceSidebarOverlay.tsx
    captured_at: 1797059826378
    content_hash: 7b3ed0c9ec78739957e42b320c7f8ee9783aabfe6a17385db17fbe2d51390086
evidence:
  - source_id: s1
    locator: "apps/web/src/components/overlay/WorkspaceSidebarOverlay.tsx:38-52"
  - source_id: s1
    locator: apps/web/src/lib/drawerAnchor.ts
content_hash: 3890d981849714be50510a8776cfcfdc4d39d07b045371a1a92bbf93ad026181
expires_at: null
created_at: 1797059843901
updated_at: 1797059843901
created_by: agentboard-mcp
updated_by: agentboard-mcp
change_note: ""
---

## 适用症状
`absolute top-full` 锚定的浮窗/抽屉（如工作区抽屉 WorkspaceSidebarOverlay）在桌面全屏时尾部被 window/OS 状态栏（任务栏）遮挡，浏览器或最大化却正常。

## 根因
`top-full` 把浮窗顶边锚在定位祖先（侧栏品牌位 `ab-sidebar-head relative`，SideBar.tsx:193）正下方，真实顶边 = 自绘标题栏 WindowTitleBar 32px（WindowTitleBar.tsx:41，**仅桌面 Tauri 渲染**）+ 品牌位高度(~75px) + mt-1 ≈ 111px，并非视口顶。若 max-height 写成 `calc(100dvh - 5rem)`（只减 80px），等于假设浮窗从视口顶 80px 处开始，未计真实顶部偏移 → 桌面底边 = 111 + (100dvh-80) = 100dvh+31px 溢出视口，尾部被屏幕底部状态栏遮挡。浏览器无标题栏（顶边~75px）勉强不溢出，故仅桌面全屏复现。

## 修复范式（d8dd63f [0c0ef052]）
1. 纯函数 `workspaceDrawerMaxHeight(drawerTop, viewportHeight) = max(MIN, vh - drawerTop - BOTTOM_MARGIN)`（drawerAnchor.ts），底部留状态栏安全边距（48px）。
2. 组件 `useLayoutEffect` 实测 `panel.offsetParent.getBoundingClientRect().bottom`（定位祖先底边，稳定不受进场动画 transform 影响）+ TOP_GAP 得真实顶边，动态算 maxHeight 内联样式，移除静态 max-h class；`resize` 重算。沿用 RightPanel/DrawerPanel 既有 offsetParent 实测范式。

## 通用教训
锚定浮窗的可用高度 = 视口高 - **实测顶边** - 底部安全边距，不能用「视口高 - 固定常量」假设浮窗从视口顶开始。桌面自绘标题栏高度只存在于 Tauri，固定常量无法同时覆盖桌面/浏览器，必须实测。jsdom 不做布局（offsetParent 为 null、rect 全 0），组件测试需 mock offsetParent.getBoundingClientRect + 触发 resize。

## 验证
workspaceDrawerHeight.test.tsx 5 例（纯函数属性 + 组件内联 maxHeight）；临时移除内联 maxHeight 复现红（expected '' to be '741px'）、恢复绿；tsc 干净，drawerAnchor/SideBar/sidebarCollapse 域内 44/44 绿。真机全屏验收待 web 重新构建部署（安装目录旧 dist）。