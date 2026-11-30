---
id: d4242f7b-8f42-4c31-8beb-173f3dcc05a5
slug: windows-toast-isolated-acceptance
title: "Windows Toast 点击隔离验收"
revision: 3
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: ui
category: solved
landed: landed
sources:
  - source_id: "file:desktop/src-tauri/src/main.rs"
    source_type: file
    locator: desktop/src-tauri/src/main.rs
    captured_at: 1796037695014
    content_hash: 4e749d11229132b5c46c20a4eb0333cfbdadbe9079caf80c1d73dacbb42fe956
  - source_id: "file:desktop/src-tauri/tauri.conf.json"
    source_type: file
    locator: desktop/src-tauri/tauri.conf.json
    captured_at: 1796037695016
    content_hash: ca500e4e37a690772a5cebaa6c4895cdc3bb2c55bd68658a5a19ae4f0e526297
  - source_id: "agent:windows-toast-probe-20261130"
    source_type: agent
    locator: "HungerG Windows Toast isolated acceptance"
    captured_at: 1796034396552
    content_hash: 36577d6ee38d6abc159326c58f96d8c3bd0d1000459b66e5bdc37d760eacb31a
    snapshot: "使用已注册 AUMID 的隔离测试壳、Toast 标题模板匹配与 CDP 状态断言；不写注册表、不改正式数据库。"
evidence:
  - source_id: "file:desktop/src-tauri/src/main.rs"
    locator: "desktop/src-tauri/src/main.rs:620-708"
  - source_id: "file:desktop/src-tauri/tauri.conf.json"
    locator: "desktop/src-tauri/tauri.conf.json:3-6"
  - source_id: "agent:windows-toast-probe-20261130"
    locator: "issue:cf9bb3c4-bd8c-47a1-82b3-d9d31ad2eb5d"
  - source_id: "agent:windows-toast-probe-20261130"
    locator: "agent:.logs/decision-toast-probe-20261130/acceptance-result.json"
    snapshot: "两条 grace 通知的点击前截图、窗口恢复记录与 CDP 工作区/视图/范围/决策聚焦断言。"
content_hash: d93b3cdb9e2a1e86c38d12889b60c6d76fae0ce23fea95cd1d22f0d1606ed42f
expires_at: null
created_at: 1796037695024
updated_at: 1796037983652
created_by: hungerg-ses_ddd46a824ffeFRFyOPT1SryiN5
updated_by: hungerg-ses_ddd46a824ffeFRFyOPT1SryiN5
change_note: ""
---

# Windows Toast 点击隔离验收

## 隔离构建

- 同 Tauri `identifier` 的第二个实例会命中单例互斥体并唤醒正式进程。验收壳使用与正式实例不同的 `identifier`，不停止正式实例。
- 未注册的 AppUserModelID 可能只把 Toast 送进通知中心，不显示可点击横幅。测试壳使用本机已注册且横幅可见的 AUMID；不写注册表、不创建持久快捷方式。
- `tauri-plugin-notification 2.8.0` 只在可执行文件不位于 `target/debug` 或 `target/release` 时设置 Windows `app_id`。构建后把 exe 与 `apps`、`runtime`、`cli`、`package.json` 复制到普通临时目录再运行。
- 隔离 `APPDATA`、`AGENTBOARD_DB`、`AGENTBOARD_PORT`、`WEBVIEW2_USER_DATA_FOLDER` 与 CDP 端口。正式数据库和正式实例保持不变。

## 触发与点击

- 通知轮询每 30 秒一轮；首次成功轮询只建立去重基线。服务健康后等待至少 35 秒再创建 grace 决策。
- 用 `--autostart` 隐藏主窗口，触发第一条通知；点击后将窗口最小化，再触发第二条。
- Windows 11 当前环境的 Toast 内容不暴露给 UI Automation。用真实决策 Toast 的标题区制作模板，在主屏右下角 1000×300 区域做 OpenCV 模板匹配；阈值 0.85，避免把其他应用的流式输出或「待验收」通知误判为待决策横幅。保存点击前 PNG，再用鼠标事件点击正文区域。
- 只验收仍显示在屏幕上的横幅。Toast 移入操作中心后，现有插件不上报 `tap`。

## 结果断言

- 点击后原壳窗口恢复可见。
- CDP 读取 `agentboard.selected-workspace` 与 `agentboard.nav`，确认切到目标工作区的 `decisions` 视图。
- 目标 `[data-testid="decision-item-<id>"]` 存在、`data-selected=true`、`data-expanded=true`，且问题文本匹配。
- `agentboard.decisions.scope` 分别验证 `all` 与 `workspace` 在点击后保持不变。
