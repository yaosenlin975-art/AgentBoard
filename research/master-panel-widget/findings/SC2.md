# SC2 广度扫描：桌面浮窗/菜单栏任务组件候选 + 开机自启机制事实

扫描时间：2026-11-26。工具：websearch ×6 + webfetch ×4。仅陈述事实，不做评分/排序/推荐。

## A. 桌面浮窗/菜单栏任务组件候选

| 名称 | 出自哪个产品 | 一句话事实描述 | 来源 URL | 是否交叉验证 |
|---|---|---|---|---|
| Gitify | gitify-app/gitify（Electron，MIT） | menubar/tray 下拉面板形态：图标常驻菜单栏/系统托盘，点击展开下拉窗口列出 GitHub/GitLab/Gitea/Bitbucket 通知（PR、issue、mention），点击条目跳转浏览器对应页面；官方称 real-time 刷新（轮询 API），支持 macOS/Windows/Linux，仓库 topic 含 electron-menubar | https://gitify.io/ ; https://github.com/gitify-app/gitify | 是（官网 + GitHub README 一致） |
| Omnara | omnara-ai/omnara（开源 agent 控制平台） | 桌面 menu-bar app 形态：监控 Claude Code/Cursor/Copilot 等编码 agent 的会话与待审批事项，可从手机/网页远程回复；README 自述 "available as a desktop menu-bar app"，主体是云端/自托管平台 + 移动端，菜单栏客户端是入口之一 | https://www.omnara.com/ ; https://github.com/omnara-ai/omnara | 部分（官网 + GitHub 镜像 README 提到 menu-bar app，未抓到客户端界面细节/刷新机制） |
| Conductor | Melty Labs 的 Mac 应用（conductor.build） | macOS 桌面应用形态：并行运行多个编码 agent（Claude Code/Codex/Cursor/OpenCode），每个 agent 独立 git worktree，主界面是 workspace 卡片列表展示进行中任务，可看 diff、开 PR；Pro 版有云端 workspace | https://www.conductor.build/ ; https://www.appmorphy.com/blog/best-tools-run-multiple-ai-coding-agents | 部分（第三方描述一致，未读官方文档核实窗口形态细节） |
| Vibe Kanban | BloopAI/vibe-kanban（开源，已宣布 sunset 转社区维护） | 本地 web server + 浏览器 UI 为主（`npx vibe-kanban`），kanban 看板展示多 agent 任务与执行计划，可选桌面 wrapper；agent 以 headless 运行、在其自绘 chat 视图展示，非 always-on-top 小窗 | https://github.com/BloopAI/vibe-kanban ; https://www.vibekanban.com/ ; https://runpane.com/compare/vibe-kanban | 是（GitHub + 官网 + 第三方对比一致；注意项目已 sunset） |
| TopShelf | apoiolabs TopShelf（macOS 商业菜单栏工具） | macOS 菜单栏宿主 + 「mini app」浮窗形态：内置 To-Do mini app，从菜单栏唤出后窗口 always-on-top 悬浮在其他 app（含全屏 app）之上，展示待办条目，可任意缩放尺寸 | https://topshelf.apoiolabs.com/use-cases/to-do-list-mini-app-floating-on-top/ ; https://alcovetasks.com/guides/best-menu-bar-to-do-apps-mac | 部分（厂商页 + 第三方榜单页描述一致，未独立验证运行时行为） |
| Rainmeter | Rainmeter（Windows 开源桌面 widget 引擎，GPL） | Windows 桌面 widget 形态：skin 直接钉在桌面上，位置层级可配（Normal 置底/Topmost 置顶，Rainmeter.ini 或右键 Skin Settings 设置），skin 按 UpdateDivider 周期刷新，可点击 skin 执行命令/打开 URL；本身是引擎，任务展示需自写 skin 或用 WebParser/插件取数 | https://forum.rainmeter.net/viewtopic.php?t=34291 ; https://forum.rainmeter.net/viewtopic.php?t=7643 | 部分（官方论坛多帖一致，未抓主文档页） |

补充事实（非候选）：Claude Squad（smtg-ai/claude-squad，Go+tmux）是终端 TUI 而非桌面窗口，侧栏列出各 agent session 状态（running/waiting/done），对「展示进行中任务列表」的信息设计有参考价值，但窗口形态不匹配浮窗方向。来源：https://github.com/smtg-ai/claude-squad

## B. 开机自启机制事实（附录）

### B1. tauri-plugin-autostart

- 官方文档：https://v2.tauri.app/plugin/autostart/ ；Rust API：https://docs.rs/tauri-plugin-autostart/ 。支持 windows/linux/macos，不支持 android/ios。JS 侧 `enable()/disable()/isEnabled()`；Rust 侧经 `ManagerExt::autolaunch`。需在 capabilities 授予 `autostart:allow-enable/disable/is-enabled` 权限，默认全禁。
- 底层依赖 `auto-launch` crate 0.6（docs.rs 依赖列表可见），插件 `Builder` 提供 `.arg()/.args()` 配置启动参数、`.app_name()` 设置注册名、macOS 上 `MacosLauncher` 枚举选注册策略。`build()` 时解析当前可执行文件路径（Linux 上解析 AppImage 路径）。
- 实际注册位置（auto-launch 0.6 README，https://docs.rs/crate/auto-launch/latest ）：
  - Windows：写 `HKLM|HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\Run`；同时读 `HKCU\...\Explorer\StartupApproved\Run` 感知任务管理器里的禁用状态，`is_enabled` 能识别「用户在系统设置里关掉了自启」。Enable 模式 `WindowsEnableMode`：`Dynamic`（默认，先试系统级 HKLM，access denied 回退 HKCU）/ `CurrentUser` / `System`。
  - macOS：三种——LaunchAgent plist 写 `~/Library/LaunchAgents/`（默认）/ AppleScript 添加 login item / SMAppService API（macOS 13+）。AppleScript 模式下 args 只有 `--hidden`/`--minimized` 有效；SMAppService 模式注册的是「当前运行的 app」，app_path 可为空。
  - Linux：XDG autostart `~/.config/autostart/*.desktop`（默认）或 systemd user service。
- 已知历史问题：plugins-workspace issue #24 报告 Windows 上「第一个 arg 被忽略」，维护者建议直接用底层 auto-launch（https://github.com/tauri-apps/plugins-workspace/issues/24 ）。插件自身默认不自动 enable，由应用代码/设置开关决定何时调 `enable()`。

### B2. NSIS 写 Run 键与卸载注意

- 常见做法：安装 Section 里 `WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "AppName" "$INSTDIR\app.exe"`；Run/RunOnce 键语义与 HKCU（当前用户）/HKLM（所有用户，需管理员）的区别见 Microsoft 官方文档 https://learn.microsoft.com/en-us/windows/win32/setupapi/run-and-runonce-registry-keys （Run 每次登录执行，RunOnce 执行一次后清除）。
- 卸载注意：NSIS 官方文档要求卸载 Section 用 `DeleteRegValue`/`DeleteRegKey` 清理安装时写的键（https://nsis.sourceforge.io/Docs/Chapter4.html ，Uninstall Section 示例即 `DeleteRegKey HKLM SOFTWARE\myApp`）；卸载信息本身写在 `...\CurrentVersion\Uninstall\<Product>`，卸载时整键删除（https://nsis.sourceforge.io/Add_uninstall_information_to_Add/Remove_Programs ）。遗留风险：若只删安装目录不删 Run 值，登录后会弹「找不到文件」错误——StackOverflow 实例讨论 https://stackoverflow.com/questions/76690481/writing-registry-writeregstr-in-nsis-and-removing-them-in-uninstaller 。
- 另一路线（不写注册表）：往 `$SMSTARTUP` 快捷方式目录放 .lnk，NSIS 论坛帖 https://nsis-dev.github.io/NSIS-Forums/html/t-143474.html 。
- 事实备注：HKCU/HKLM Run 键同为用户态启动项，也是 MITRE ATT&CK T1547.001 列出的持久化位置（https://attack.mitre.org/techniques/T1547/001/ ），部分杀软/Windows「启动 App」管理页会展示并允许用户禁用这些条目。

### B3. 主流托盘/浮窗类应用的自启默认与开关位置

- Twinkle Tray（Electron 托盘应用）：设置里有「Launch at startup」开关（非默认开启，用户手动启用）；有 issue 报告启用后托盘点击响应变慢（约 2.4s），说明其自启实现与托盘初始化存在交互。来源：https://github.com/xanderfrangos/twinkle-tray/issues/1129
- Chatbox（Electron AI 客户端，托盘常驻）：官方 changelog 明确「launch at startup」是设置项，且特意改为「不在应用启动时自动申请」，即默认不自启、开关在设置内。来源：https://chatboxai.app/en/help-center/changelog
- ClickUp 桌面端（Electron，任务管理）：帮助/博客列出「Launch at startup」为早期三个关键设置之一，开关在桌面端 Settings 内，默认状态该页未明说。来源：https://clickup.com/blog/how-to-use-clickup-desktop-app/
- LocalCan（托盘类）：changelog 记录「Launch at Startup moved from the tray menu to Settings」，即同类应用存在把自启开关放托盘菜单还是设置页的形态差异。来源：https://www.localcan.com/changelog

## 缺口（未查到/未验证）

1. Gitify 是否默认开启「open at login」及其开关具体位置：官网/GitHub README 均未写明，未抓到其 Settings 文档页。
2. Omnara 桌面 menu-bar app 的窗口形态细节（下拉还是独立小窗、刷新频率）：仅有 README 一句话自述。
3. Conductor 是否有独立 always-on-top 浮窗/HUD 模式：未读官方文档，仅确认主界面为 workspace 列表。
4. Tauri 官方是否有 menubar 插件级方案（类似 Electron 的 Menubar 库）：检索只命中第三方 `tauri-plugin-multiline-menubar`（GitHub），未深入验证其维护状态。
5. NSIS 之外 Tauri Windows 打包默认用 NSIS 还是 MSI 对自启注册的影响：未查 Tauri bundle 文档对应小节。
