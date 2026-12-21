# AgentBoard 项目规则（索引）

本文件提供 AgentBoard 最小快速路径与权威文档索引；完整细则仍以列出的技能和 references 为准，冲突时按全局规则、用户当轮指令、本文件、技能文档的顺序处理。

## AgentBoard 快速路径

- 同一会话同一工作区只加载 `using-agentboard` 一次；后续请求直接复用本页与已读 `references/`，不重复调用 skill。
- 首次处理看板先绑定工作区并设置唯一身份：`kb list-spaces --current`，`KB_AGENT=<agent>-<session>`。
- 只读取数：`kb next`、`kb show <id>`、`kb dep ls <id>`、`kb knowledge list`、`kb changelog list`。
- 实现任务：先建卡并 claim；用 `kb work <id>` 取工作包；收尾用 `kb done` / `kb finish`，逐条传 `--scope`。
- 工作区变化、上下文丢失或权威规则变更时才重新加载 `using-agentboard`；完整门禁、失败分支与命令口径见该技能。

## 硬规矩：先建卡再动手（RULE-1）

任何实现性改动（包括口头提出的一两行 UI 修补）必须先在看板建卡并 claim，再改代码；派工前先确认目标卡已存在，同一内容已有卡就认领/追加、不重复新建；提交信息必须带卡号。禁止以「改动很小」豁免。细则见 `skills/using-agentboard/SKILL.md` 的「无卡不动手（RULE-1）」。

## 硬规矩：派工前查占用 / 同文件单 owner（RULE-2）

派工前先 `kb show <全长 UUID>` 核对 `status` 与 `claimed_by`；他人已 claim 的卡不派工、不抢改，只能 `kb comment` 协调，收尾前再复核占用未被覆盖。同一文件/组件同时只允许一个 owner：文件级串行优先于「目标文件集不相交」的估算，与别人在飞的卡撞文件时必须建 `blocks` 边或排队，跨 agent 同样适用。细则见 `skills/using-agentboard/SKILL.md` 的「The Rule」。

## 硬规矩：实现必须有接线（RULE-3）

新增 REST 路由、WS 事件、定时器/ticker、CLI 命令或数据库迁移的卡，收尾前必须证明外部能调到：要么起真实 app（如 `createApp`）断言端点非 404 / 事件真发出 / ticker 真跑，要么在卡面写明「接线由哪张卡负责」并建 `blocks` 边。只写实现不接线、又没交代接手方的，不算完成，不能 `kb done`。细则见 `skills/executing-task/SKILL.md` 的「收尾必须证明外部可触达（RULE-3）」。

## 硬规矩：用法文本只写用法（RULE-4）

CLI `--help` 输出（`.description()` / `.option()` / `.argument()` / `.addHelpText()` 的字符串）与 MCP 对 agent 可见文本（initialize `instructions`、tools/list 的 tool description 与 inputSchema description）只写用法：参数与取值、缺省值、约束与互斥、错误条件、示例。不写：设计/任务/规格编号（`P2-04`、`M10`、`KB-PAGE-2`、`US-7` 等）、变更历史与版本叙述（「已反转」「已移除」「已收敛为」）、实测记录（「实测量级」「实测可直接复制」）、解释为什么的括注（「避免转义」「避免…补救」）。原因与设计取舍写进源码注释、`Docs/` 设计文档或知识页，不进用法输出。改 `packages/cli/src/**` 的 help 字符串或 `apps/mcp/src/**` 的 description / instructions 时逐条自查。

1. `skills/using-agentboard/SKILL.md` —— 看板工作流唯一权威：工作区边界（强制）、kb 命令口径、故障分支、收尾提交。
2. `skills/writing-task/SKILL.md` —— 拆卡 / 建卡流程。
3. `skills/executing-task/SKILL.md` —— 执行指定卡及主会话在当前工作区开工、续做流程。
4. `skills/handoff/SKILL.md` —— 交接流程。
5. `skills/swing-dev/SKILL.md` —— 机动巡检流程。
6. `skills/ask-user/SKILL.md` —— 待决策提问流程（可选通道；宽限 / LOCKED 停止 / 断点续跑）。
7. `skills/brainstorming/SKILL.md` —— 需求澄清 / 方案对比 / 设计批准流程。
8. `skills/kb-curator/SKILL.md` —— 链接摘要 / 征询入库 / 主题页追加与合并（知识库运营）。
9. `skills/grill/SKILL.md` —— 开工前理解闸门：复述目标 / 范围 / 验收，逐问挖清，输出对齐清单后停手等放行。
10. `README.md` —— 运行、端口、默认数据位置、构建与打包。
11. `Docs/api.md` —— HTTP API 与 CLI 契约（含退出码）。

## 对外打包约束

便携包必须携带本文件、`README.md`、`Docs/api.md` 与上述 9 个技能（`using-agentboard` / `writing-task` / `executing-task` / `handoff` / `swing-dev` / `ask-user` / `brainstorming` / `kb-curator` / `grill`），落在包内 `app/rules/`；打包固定入口 `pnpm package:portable`（`scripts/package-portable.mjs`），包内自检 `scripts/portable/verify-rules.mjs` 同样强制要求这 9 个技能齐全。包内 `app/rules-manifest.json` 记录文件清单与 sha256，解压后用 `check-rules.cmd` 自检。

## 桌面端打包版本号

打包桌面端（便携包 / NSIS，入口 `scripts/desktop/build-all.mjs`）前必须修改版本号：在 `desktop/src-tauri/tauri.conf.json` 的 `version` 上追加打包时间戳，格式 `<主.次.修订>+<yyMMddHHmm>`（semver build metadata；纯四段数字如 `0.1.0.2612040929` 非法 semver，Tauri 拒绝解析），例 `0.1.0+2612041118`（2026-12-04 11:18）。同一次打包的 zip 与 NSIS 必须同版本号；产物文件名随版本号变化，打包卡验收评论须记录最终版本号与产物 sha256。

新增或删除技能时，四处同源清单必须同时改：本文件技能索引与本节份数、`scripts/package-portable.mjs` 的 `REQUIRED_SKILLS`、`scripts/portable/verify-rules.mjs` 的同名常量、`scripts/portable/README.txt` 的携带清单与自检输出示例（另见根 `README.md` 打包小节）。

---

## 审查回写规则（RW-1 / RW-2 / RW-3）

以下 3 条来自 2026-12-16 code-review 确认、目前仍未关闭的发现；`scripts/check-review-guards.mjs` 在 `pnpm lint` 中守卫，存量命中记入 `scripts/review-guards-baseline.json` 只警告，基线外新回归 exit 1。

- **RW-1 隐藏测量元素**：不要用「绝对定位 + `width: auto`」量自然宽；要显式 `width: max-content`；因为绝对定位的 shrink-to-fit 会被窄窗口夹到 min-content，量不出自然宽，而 mock `getBoundingClientRect` 的测试抓不到真实布局。本次未关闭发现：`apps/web/src/components/taskWidget/taskWidget.css` 的 `.task-widget-pill-ruler`。
- **RW-2 同一手势全入口共用规则**：不要只给指针入口写长按、让键盘靠合成 click 兜底；要让同一手势在所有入口共用同一套 begin/finish 规则（含键盘 Space/Enter 长按），并对真实布局与键盘路径有断言；因为鼠标 click 与键盘长按语义不同，键盘用户会与首页圆环规则不一致。本次未关闭发现：`apps/web/src/components/taskWidget/TaskWidgetWindow.tsx` 胶囊倒计时按钮的 `onKeyDown` 只处理 Escape。
- **RW-3 跨端指针手势过滤非主键**：不要把所有 `pointerdown` 都当成主键手势；要在指针按下处理里过滤 `event.button`（只接受主键 0）；因为右键/中键可能误触发暂停切换或长按停止。本次未关闭发现：`apps/web/src/components/pomodoro/PomodoroPanel.tsx` 的 `RingButton` `onPointerDown={begin}` 未检查 `event.button`。
