---
id: 86447c78-c796-49a0-8f4d-0e316d14e826
slug: web-browser-layout-assertions
title: "前端真实浏览器布局断言"
revision: 1
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: ui
category: solved
landed: landed
sources:
  - source_id: "file:apps/web/scripts/check-daily-goal-density.mjs"
    source_type: file
    locator: apps/web/scripts/check-daily-goal-density.mjs
    captured_at: 1797759707123
    content_hash: d8b8324f68ff527459dfb1a7992110ebb4006d81b1bc6109ac445d951a7fc7ae
  - source_id: "file:apps/web/src/components/dailyGoal/useDailyGoals.ts"
    source_type: file
    locator: apps/web/src/components/dailyGoal/useDailyGoals.ts
    captured_at: 1797759707124
    content_hash: 2038fc49f428ff034b461bef04acc672cfd4cf9532836c1008afb43556eefc8d
evidence:
  - source_id: "file:apps/web/scripts/check-daily-goal-density.mjs"
    locator: "apps/web/scripts/check-daily-goal-density.mjs:1-37"
  - source_id: "file:apps/web/scripts/check-daily-goal-density.mjs"
    locator: "apps/web/scripts/check-daily-goal-density.mjs:266-300"
  - source_id: "file:apps/web/scripts/check-daily-goal-density.mjs"
    locator: "apps/web/scripts/check-daily-goal-density.mjs:356-411"
  - source_id: "file:apps/web/src/components/dailyGoal/useDailyGoals.ts"
    locator: "apps/web/src/components/dailyGoal/useDailyGoals.ts:175-200"
content_hash: b609056770f8a9134be792614e9b34bd0b0bcc930e68b2e0b45d00d848246ddc
expires_at: null
created_at: 1797759707130
updated_at: 1797759707130
created_by: general-da0e2f06
updated_by: general-da0e2f06
change_note: ""
---

# 前端真实浏览器布局断言

## 适用

jsdom 单测不加载 CSS（web 的 `vitest.config.ts` 设 `css: false`），量不出行高、间距和控件尺寸。需要像素级断言时，在真实浏览器内核里走真实路由去量。

## 入口

`node apps/web/scripts/check-daily-goal-density.mjs [--browser <Chromium 可执行文件>] [--out <取证目录>]`

脚本自起隔离 dev server 与 headless Chromium，经 CDP 量首页 `/`、浮窗 `/task-widget`、回看页 `/daily-goal/calendar`。退出码 0 全部通过，1 断言失败或环境起不来，2 找不到内核。自带 150 秒看门狗。`--out` 另写读数 JSON 与并排截图。

## 必须隔离后端

`useDailyGoals` 在真实应用里挂载后会 GET `/api/daily-goals`。GET 成功、服务端空库、本地有数据这三个条件同时成立时会 PUT 迁移。带注入数据的自动化浏览器一旦连到真实服务，要么被真实数据覆盖，要么把测试数据写进真实库。

做法分两步。dev server 的 `/api` 代理指向无人监听的端口（环境变量 `AGENTBOARD_WEB_API_TARGET`），GET 失败后同步静默中止，数据只来自注入的 localStorage。启动后先断言 `/api/daily-goals` 经代理拿不到 2xx，拿得到就中止。

## 首页路由需要工作区接口

`HomeView` 在 `/api/workspaces` 失败时整块报错，目标区跟着不渲染。用 CDP 的 `Fetch` 域只把 `*/api/workspaces*` 拦截成空数组，其余接口保持失败。

## 三个时序坑

- `Page.navigate` 返回时新文档可能还没提交。旧文档同样满足 `readyState` 与元素存在判断，接着操作会打在旧页面上。先等顶层 `Page.frameNavigated`。
- 浮窗面板与外框有 180ms 过渡。量取与截图前等面板 `opacity` 等于 `"1"`，否则读到半透明中间帧。
- 全新 profile 默认停在看板视图，要真实点击侧栏「首页」。首次进入的新手引导遮住页面，点「跳过」。

## 驱动

Node 22 及以上的原生 `WebSocket` 直讲 CDP，零新依赖。内核依次找 `%LOCALAPPDATA%/ms-playwright/chromium-*/chrome-win64/chrome.exe`、Edge、Chrome。仓库的 `tests/e2e` 只跑 Electron，且刻意不装 Playwright 内核。

## 运行入口

本机裸 `pnpm exec` 与 `pnpm run` 会触发依赖校验并试图重装 `node_modules`。直接 `node <入口文件>`，或像根 `package.json` 的脚本那样加 `--config.verify-deps-before-run=false`。

## 断言要反向验证

新断言写完后，临时拿掉被守护的那行代码再跑一次，断言必须失败。否则无法区分「通过」与「恒真」。
