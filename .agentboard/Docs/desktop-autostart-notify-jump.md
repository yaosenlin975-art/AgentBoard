---
id: 54c78741-1559-4bad-be50-d50f77182ff8
slug: desktop-autostart-notify-jump
title: "桌面端开机自启（安装页勾选）与待验收通知点击跳转设计"
revision: 2
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: ui
category: design
landed: proposed
sources:
  - source_id: "file:desktop/src-tauri/src/autostart.rs"
    source_type: file
    locator: desktop/src-tauri/src/autostart.rs
    captured_at: 1795703686489
    content_hash: 75ac7b43634a332d568c87350181f8c30f3438078db1c4e4ad4792eaed5475c9
  - source_id: "file:desktop/src-tauri/src/main.rs"
    source_type: file
    locator: desktop/src-tauri/src/main.rs
    captured_at: 1795703686489
    content_hash: e8d0132204f150a1638c7cbcc953f58f2ffd1a862e3a66d56c6d9e6051c41458
  - source_id: "file:apps/web/src/components/settings/autostart.ts"
    source_type: file
    locator: apps/web/src/components/settings/autostart.ts
    captured_at: 1795703686489
    content_hash: bb499c84f649baef7c63a802574de0ec1b65cf435ed5a9b48a4058455d2e6c38
  - source_id: "file:apps/web/src/components/settings/AutostartSection.tsx"
    source_type: file
    locator: apps/web/src/components/settings/AutostartSection.tsx
    captured_at: 1795703686489
    content_hash: 4f8b3f89967fdab09e53becc834ea744f359cd2a38d92914631a19bdf3217183
  - source_id: "file:desktop/src-tauri/windows/installer-hooks.nsh"
    source_type: file
    locator: desktop/src-tauri/windows/installer-hooks.nsh
    captured_at: 1795703686489
    content_hash: a07ccbc86abbf429b4cebd41152bdf95c4b6c8bd68efd8101fd30606786660e7
  - source_id: "file:desktop/src-tauri/tauri.conf.json"
    source_type: file
    locator: desktop/src-tauri/tauri.conf.json
    captured_at: 1795703686489
    content_hash: 802a216e3e85fb7912c9e2ac912de19c0ea3563220742461867e30a3c55c2f9e
  - source_id: "file:packages/cli/src/commands/autostart.ts"
    source_type: file
    locator: packages/cli/src/commands/autostart.ts
    captured_at: 1795703686489
    content_hash: c9c0094de693c3d4814090127aecfbb122d828ff53d62fceebd3241f93ebb576
  - source_id: "url:tauri-notification-platform"
    source_type: url
    locator: "https://v2.tauri.app/plugin/notification/"
    captured_at: 1795703686489
    content_hash: e27feaca625345e5d820b3a194a30dbcdfbb3f078285f4a936c1f6cee6e1523a
    snapshot: "Windows: a click is only reported while the toast is on screen, not once it moved to the Action Center."
evidence:
  - source_id: "file:desktop/src-tauri/src/autostart.rs"
    locator: "desktop/src-tauri/src/autostart.rs:305-320"
  - source_id: "file:desktop/src-tauri/src/autostart.rs"
    locator: "desktop/src-tauri/src/autostart.rs:283-302"
  - source_id: "file:desktop/src-tauri/src/autostart.rs"
    locator: "desktop/src-tauri/src/autostart.rs:210-249"
  - source_id: "file:desktop/src-tauri/src/main.rs"
    locator: "desktop/src-tauri/src/main.rs:390-419"
  - source_id: "file:desktop/src-tauri/src/main.rs"
    locator: "desktop/src-tauri/src/main.rs:452-461"
  - source_id: "file:desktop/src-tauri/src/main.rs"
    locator: "desktop/src-tauri/src/main.rs:88-89"
  - source_id: "file:apps/web/src/components/settings/AutostartSection.tsx"
    locator: "apps/web/src/components/settings/AutostartSection.tsx:60-72"
  - source_id: "file:desktop/src-tauri/windows/installer-hooks.nsh"
    locator: "desktop/src-tauri/windows/installer-hooks.nsh:1-102"
  - source_id: "file:desktop/src-tauri/tauri.conf.json"
    locator: "desktop/src-tauri/tauri.conf.json:10-33"
  - source_id: "file:packages/cli/src/commands/autostart.ts"
    locator: "packages/cli/src/commands/autostart.ts:34-37"
  - source_id: "url:tauri-notification-platform"
    locator: "https://v2.tauri.app/plugin/notification/"
    snapshot: "Windows 平台限制：toast 离开屏幕后点击不再上报（Bug3 已知边界依据）。"
content_hash: 30f9bd9a4a053fc2312478d1c7b926f7271bef5a4c2ba96b3aba8478d8eb50a1
expires_at: null
created_at: 1795703745398
updated_at: 1795703802065
created_by: kb-cli
updated_by: kb-cli
change_note: ""
---

# 桌面端开机自启（安装页勾选）与待验收通知点击跳转

## 意图与为何现在做

现网安装后桌面端不自启，设置页开关显示「已启用」但实际启动项是 CLI 的 vbs，用户拨开关无反应；「卡进入待验收」系统通知点击后无任何动作。三处都是用户可见缺陷，需在 NSIS 携带 CLI 主线（NSIS-CLI-1..4）收口后一并修复。

## 目标

- G1 安装页新增「开机自启」勾选框，默认勾选；勾选则安装时写入指向桌面端 exe 的自启项，卸载时删除。
- G2 设置页「开机自启」开关只反映桌面端是否为自启目标；owner=cli 时开关显示关闭且可点，点击即接管并启用桌面自启。
- G3 「卡进入待验收」通知点击后唤醒主窗口并打开对应卡（完整跳转链）。

## 非目标

- 不改 CLI `kb autostart install` 的命令语义与它写入的 vbs 入口（保持「谁显式调用谁写」）。
- 不改服务端/MCP/数据库/依赖/版本号。
- 不改便携包行为。

## 反目标

- 不在系统里制造两个自启启动项：桌面与 CLI 继续共用同一 Run 值名 `AgentBoard`，同一时刻只有一个 owner。
- 不让安装器在卸载后遗留指向已删除 exe 的死启动项。

## 约束与既有系统事实

- Windows 自启入口：`HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 值名 `AgentBoard`（`autostart.rs` WIN_RUN_KEY/WIN_VALUE_NAME）。桌面写入格式 `"<exe>" --autostart`；CLI 写入 `wscript.exe "<repo>\scripts\agentboard.vbs" autostart`。
- owner 判定：值含 `agentboard.vbs` → cli；含 `--autostart` 且 exe 名匹配 → desktop；否则 other（`classify_windows_value`）。
- `--autostart` 启动参数已被壳解析：驻留托盘不显示窗口（`main.rs` apply_boot / state.autostart）。
- Bug1 事实：`read_windows` 里 `status.enabled = owner=="desktop" || owner=="cli"`，UI `enabled=status.enabled` 驱动开关，`toggle()` 在 owner==cli 时直接 return，导致「开关亮但点不动、实际是 CLI」。
- Bug2 事实：生成的 `installer.nsi` 全文无 Run 键写入；`tauri.conf.json` 的 bundle.windows 只有 installMode=both + installerHooks。
- Bug3 事实：`send_desktop_notification(..., None)` 对「卡进入待验收」不传 target；`on_action` 取不到 `DECISION_TARGET_EXTRA` 直接 return；Web 侧仅监听 `agentboard:open-decision`，无 issue 跳转事件。
- NSIS 模板 hook 注入点：`NSIS_HOOK_PREINSTALL`(677) / `NSIS_HOOK_POSTINSTALL`(3395) / `NSIS_HOOK_PREUNINSTALL`(3440) / `NSIS_HOOK_POSTUNINSTALL`(6181)；`installer-hooks.nsh` 在 line 32 被 include，早于所有页面宏声明；nsDialogs 可用（模板重装页已用 `${NSD_CreateRadioButton}`）。
- MultiUser：`MULTIUSER_EXECUTIONLEVEL Highest`、`installMode=both`，SHCTX 在安装/卸载上下文解析为 HKCU（当前用户）或 HKLM（所有用户，提权）。
- tauri-plugin-notification Windows 平台限制（官方文档）：点击仅在 toast 仍在屏幕时上报，移入操作中心后不再上报 `tap`。

## 方案与取舍

### 方案 X（选定）：安装页自定义 nsDialogs 页 + 复用 owner 契约 + 通知带 IssueTarget

- G1：在 `installer-hooks.nsh` 定义 `NSIS_HOOK` 之外的自定义页宏，通过 `MUI_PAGE_CUSTOMFUNCTION` 机制在目录页后插入「开机自启选项」nsDialogs 复选框页（默认勾选）。POSTINSTALL 依勾选写 Run 值：当前用户模式写 HKCU；所有用户模式写 HKLM Run（提权有权限），值指向 `$INSTDIR\agentboard-desktop.exe --autostart`。PREUNINSTALL（非 /UPDATE）删除对应 Run 值；升级（/UPDATE）保留。
  - 取舍：不改 Tauri 模板、不引入外部插件，与 CLI-2 PATH 钩子同文件同模式，风险集中在 nsDialogs 页顺序。
- G2：`read_windows` 的 `enabled` 语义改为「owner==desktop 才为 true」；`AutostartSection` 的 `toggle()` 去掉 `owner==='cli'` 禁用，owner=cli 时开关显示 OFF，点击走 `apply(true, true)` 触发接管确认（复用 `AUTOSTART_TAKEOVER_CONFIRM`）。owner=other 仍保持不可改（不覆盖他人启动项）。
  - 取舍：owner=cli 时 `enabled` 不再等于「有 AgentBoard 自启」，与旧契约文案不同；需在 `autostart.rs` 单测与 `autostart.ts` 文案同步。
- G3：新增 `IssueTarget { workspace_id, issue_id }` 与 extra key `agentboardIssueTarget`；「卡进入待验收」通知改为携带第一条 review 的 target（多条时打开第一条，其余仍在窗口看板列可见）；`on_action` 增加对 IssueTarget 的分支，唤醒主窗口后 dispatch `agentboard:open-issue` 事件；Web 侧新增 `open-issue` 监听：切到 board 视图、设当前 workspace、滚动/高亮定位 issue。
  - 取舍：a 方案（打开具体卡）改动最大，跨 Rust + Web + 单测；受 tauri-plugin-notification Windows「toast 离开屏幕后点击不上报」限制，点击跳转只在 toast 仍显示时有效，移入操作中心后点击不触发——此为上游限制，记录为已知边界，不自行换插件。

### 方案 Y（否）：安装即静默自启、不加勾选框
少一个页面，但用户无法当场拒绝，且与「尊重用户选择」相悖。

### 方案 Z（否）：让 CLI `kb autostart install` 检测到桌面端时改写为桌面 exe
彻底统一入口，但改 CLI 命令语义，违反 NSIS-CLI 主线「不改 CLI 命令语义」约束，成本与回归面更大。

## 接口与数据结构

- Run 值（桌面写入）：`"<$INSTDIR>\agentboard-desktop.exe" --autostart`（REG_SZ）。
- 自启注册位置随安装模式：CurrentUser→HKCU Run；AllUsers→HKLM Run。owner 判定需扩展识别 HKLM（当前只读 HKCU）——G1/G2 需让 `read_windows` 与安装器写入的 hive 一致，否则桌面装在 AllUsers 时设置页读不到自己写的项。
- `AutoStartStatus`：`enabled` 新语义 = owner=="desktop"。
- 通知 extra：`agentboardDecisionTarget`（保留）+ 新增 `agentboardIssueTarget`。
- Web 事件：新增 CustomEvent `agentboard:open-issue`，detail = `{workspace_id, issue_id}`；pending 变量 `__AGENTBOARD_PENDING_ISSUE__`。

## 关键流程

1. 安装：Welcome→License→(重装页)→Directory→**AutostartOptIn(新)**→StartMenu→InstFiles→Finish。POSTINSTALL 读勾选变量写 Run 值 + 现有 PATH 钩子。
2. 设置页开启（owner=cli）：点开关→confirm 接管→`autostart_set(enabled:true, takeOver:true)`→写桌面 Run 值→回读 owner=desktop、enabled=true、开关 ON。
3. 通知点击：轮询发现新 review→发通知带 IssueTarget(首条)→用户点 toast→on_action 取 IssueTarget→wake_main_window→dispatch open-issue→Web 切看板定位该卡。

## 验收方式

- 静默安装 `/S /CurrentUser /D=<临时>`：HKCU Run 出现指向临时 exe 的 `--autostart`；`/S /AllUsers` 需提权，验证写 HKLM（若测试环境无法提权则记未验证）。
- 卸载 `/S`：对应 Run 值被删除；`/UPDATE` 保留。
- 设置页：owner=cli 时开关显示 OFF 且可点，接管后 owner=desktop 且 enabled=true；owner=other 不可改。
- `autostart.rs` 单测：新 `enabled` 语义、HKLM 识别；`autostart.ts`/`AutostartSection` 测试更新。
- 通知：新增 Rust 单测（IssueTarget 序列化、decision_target_for_action 分支）；Web `open-issue` 事件处理测试（仿 decisionNotify.test.tsx）。
- 真实点击跳转受 Windows toast 存活期限制，记为手动验收项，标注上游限制。

## 风险与回滚

- 风险1：nsDialogs 自定义页插入顺序与 MUI_PAGE 宏交互可能编译失败或页序错乱。缓解：先 makensis 编译探针，失败回退为「安装即默认自启（不加页）」并回报。
- 风险2：AllUsers 写 HKLM 需提权，普通安装可能 access denied。缓解：EnableMode 类似 auto-launch 的 Dynamic 回退 HKCU；实测记录。
- 风险3：read_windows 只读 HKCU，桌面装在 AllUsers 时设置页看不到自己写的 HKLM 项 → G2 必须同时读 HKLM，否则 owner 误判为 none。
- 风险4：tauri-plugin-notification 上游限制导致「操作中心点击不跳转」，非本设计可解，验收区分 toast 内点击（应生效）与操作中心点击（不保证）。
- 回滚：G1 钩子页与 Run 写入集中在 installer-hooks.nsh，可整体撤；G2/G3 为独立代码提交，逐卡 revert。

## 排期与文件所有权（RULE-2）

- 依赖 NSIS-CLI-4（3596f989）关闭后启动：本功能改 `installer-hooks.nsh`、`tauri.conf.json`，与在飞 CLI-4 撞文件，须 blocks。
- 拆卡草案：
  - AUTO-1：G2 设置页开关语义 + autostart.rs enabled/HKLM（Rust+Web，owner=桌面壳会话）
  - AUTO-2：G1 安装页勾选框 + Run 写/删 + SHCTX hive（installer-hooks.nsh，owner=同会话，blocks 于 CLI-4）
  - AUTO-3：G3 通知 IssueTarget 跳转链（Rust+Web，独立文件，可与 AUTO-1/2 并行）
  - AUTO-4：重新打包 + 真实安装/卸载自启验收 + 文档收口 + 设计页 landed

## 留给实现者的决定

- 多条 review 时打开第一条 vs 跳到看板待验收列（本设计取第一条，可调整）。
- nsDialogs 页文案与图标位置。
- HKLM 回退策略的具体判定顺序。
