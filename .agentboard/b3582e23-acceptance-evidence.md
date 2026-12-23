# b3582e23 跨端集成验收证据（2026-12-23）

卡：完成共享面板真实桌面验收与文档同步（b3582e23-f0af-4921-b08e-897335d2f557）

## 真实浏览器（Chromium via IAB，隔离 dev server 127.0.0.1:5174）

- 首页 1440x900 与浮窗 400x700，同一夹具 0/12/30 条目标，真实 getBoundingClientRect + 计算样式。
- 证据：`b3582e23-home-measure.json`、`b3582e23-widget-400x700-measure.json`、`b3582e23-widget-400x700-0entries.json`；截图 `b3582e23-home-1440x900-12entries.png`、`b3582e23-home-1440x900-30entries.png`、`b3582e23-widget-400x700-30entries.png`、`b3582e23-widget-settings-popover.png`。
- 关键数字：首页 12 条面板高 490px、行高 26px、行距 6px、握柄/专注触区 18px、条目字号 12px；30 条面板高 1066px 由 main 滚动区承担；浮窗 12 条内容高 517px、30 条 1066px 由内容区滚动（首屏 17/30 行，末行可达）；0 条空态「今天还没有目标」+ 添加栏；设置弹层两宿主均在视口内。

## 真实桌面（Windows Tauri 隔离 APPDATA，端口 8791 自拉 workspace server + 新鲜 web dist）

- 命令：`APPDATA=/tmp/b3582e23-appdata desktop/src-tauri/target/debug/agentboard-desktop.exe --probe-daily-goal-calendar-ms 25000 --probe-out .agentboard/b3582e23-desktop-calendar-probe.json`
- 证据：`b3582e23-desktop-calendar-probe.json` 四场景（hidden / minimized / page_not_ready / repeated）全 passed=true：唤醒并聚焦、URL 落 `/daily-goal/calendar`、未提交输入 `draft-1` 保留、pending 保留并在就绪后消费、重复事件幂等。
- 命令/权限/能力可达：探针 page_not_ready 场景 invoke_ok=true（命令经 ACL 放行）；`allow-open-widget-daily-goal-calendar` 已在 permissions/task-widget.toml 与 capabilities/task-widget.json（卡 13db3a90 提交 a2e0142d）。
- 探针时序教训：主窗从本地启动页导航到服务地址前不能跑场景，延迟需覆盖导航（25000ms 通过；9000/10000ms 两跑失败留档）。

## 回归（真实浏览器）

- CRUD：新增 12→13、勾选落库（server store done=true）、删除 13→12；活动番茄行从列表排除（12→11）；专注启动切 pill 模式、倒计时 23:02 运行；Esc 收起；外壳收起（task-widget-collapse）切胶囊；胶囊展开回面板；浮窗全程仅一份 today-goal-panel、无 idle 下拉条。
- 飞行层（focus-fly）真实浏览器经合成事件难以稳定触发，改由 pomodoroUi.test.tsx in/out 层断言覆盖。

## 复算（卡面命令口径）

- `vitest run todayGoalPanel/taskWidget/pomodoroUi/sharedDailyGoalPanel.integration`：4 文件 131/131 通过（12:23）。
- `tsc --noEmit`（apps/web）：0 错误。
- `vite build`（apps/web）：成功。
- `node scripts/run-lint.mjs`（等价 pnpm lint）：exit 1，仅 2 处 no-unused-vars 均在 d6b1c0e7 产物（TodayGoalPanel.tsx remainingMs、todayGoalPanel.test.tsx seedPomodoro），前置卡遗留、本卡未引入；review-guards OK。
- `git diff --check`：通过。
- `cargo test --manifest-path desktop/src-tauri/Cargo.toml`：134 passed / 0 failed。

## 文档

- `Docs/design-daily-goal.md` 追加 §19（共享面板统一、紧凑密度、实测数字、IPC 日历入口、集成测试），未改 §18 既有口径。
- `Docs/design-pomodoro.md`（未跟踪脏文件）按卡面要求不纳入本卡，过时说明在验收报告记录，待用户授权另卡同步。

## 基线问题（区分卡内新增与基线）

- lint 2 处违规：前置卡 d6b1c0e7 遗留，非本卡引入。
- 根 `pnpm run build` prebuild check-bom 对 Docs/proposals/2026-12-15-kb-cli-mcp-usability.md（UTF-8 BOM）失败：既有基线，本卡用 tsc + vite build 单独复算（见上）。
