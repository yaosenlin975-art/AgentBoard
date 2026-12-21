---
name: using-agentboard
description: AgentBoard 看板技能族入口：技能路由、工作区边界、无卡不动手、kb CLI 高频命令与收尾提交。触发词：AgentBoard、任务看板、看板、领卡、建卡、拆卡、依赖、kb 命令、kb CLI、工作区绑定、待决策、需求访谈。不适用：纯咨询、只读调研、单条命令查询；执行已派卡用 executing-task。
---

# Using AgentBoard

AgentBoard 用 `kb` 管理「工作空间」下的任务。本文件是技能族唯一权威入口；流程技能只写各自流程，冲突时以本文件为准。

## 权威来源

按顺序取第一个可读路径：

1. `AGENTBOARD_SKILL_ROOT` 指向的技能根或 SKILL 全路径；
2. 当前工作区下的 `skills/using-agentboard/SKILL.md`；
3. 旧环境 `D:\WorkSpaces\任务看板\skills\using-agentboard\SKILL.md`。

`AGENTBOARD_SKILL_ROOT` 指向目录时，解释为 `<根>/using-agentboard/SKILL.md`。全部不可读即停手，报告「权威文档缺失」；不得凭记忆写看板。

## 会话内复用

- 同一会话同一工作区只加载本技能一次；后续请求直接复用本页、工作区 `AGENTS.md` 快速路径与已读 `references/`。
- 工作区变化、会话上下文丢失或权威规则变更时，才重新加载本技能。
- 已知 `kb` 命令直接执行；不得为每次取数、claim、comment 或收尾重复调用 skill。

## 动作路由

| 目标 | 技能 |
| --- | --- |
| 开工前需求访谈、理解闸门（先复述目标 / 范围 / 验收，再逐问挖清，输出对齐清单后停手等放行） | `grill` |
| 需求澄清、设计批准 | `brainstorming` |
| 把已批准设计拆成卡 | `writing-task` |
| 执行指定卡、主会话在当前工作区开工或续做 | `executing-task` |
| 交接、暂停、换人 | `handoff` |
| 批量清理待规划卡 | `swing-dev` |
| 需要落待决策、宽限停手（可选通道；也可直接在对话里问或用宿主内置提问） | `ask-user` |
| 知识页运营 | `kb-curator` |
| 命令、绑定、故障排查 | 本技能 |

只查高频命令看下文；完整命令与退出码读 `references/commands.md`。工作区与 Git 细则读 `references/workspace-and-git.md`。知识页、变更日志与设计落库读 `references/knowledge-and-changelog.md`。服务、CLI、平台故障读 `references/troubleshooting.md`。

## 硬门禁

1. **先绑定工作区并设置身份**：技能启动先跑 `kb list-spaces --current`。歧义、无匹配或 cwd 不属于任何已登记工作区时停手，不猜。绑定结果至少含 id、name、path。开工前设置唯一 `KB_AGENT`（如 `codex-<会话 id 前 8 位>`）；同机并行 agent 不得同名，缺省 `kb-cli` 是公共身份。
2. **默认只写当前工作区**：`kb list-tasks` 缺省按 cwd 解析；`--all` 只做跨区只读盘点。任何跨区写入先说明影响面并取得用户当轮授权。
3. **无卡不动手（RULE-1）**：任何实现性修改先建卡并 `kb claim`；已有同内容卡就复用。运行时语义变更的卡必须先写「调用点 / 断言 / 探针」扫描清单。提交必须带本卡 UUID。
4. **派工前查占用（RULE-2）**：`kb show <完整 UUID>` 核对 `status`、`claimed_by`、决策锁；同一文件同时只允许一个 owner。他人占用不抢、不释放。
5. **卡是事实源**：开工、受阻、阶段完成、收尾前重拉 `kb show`；不把领取时快照当最新内容。
6. **接线必须有证据（RULE-3）**：新增 REST 路由、WS 事件、ticker、CLI 命令或 DB 迁移，必须证明真实 app 可触达，或把接线交给有 `blocks` 边的另一张卡。
7. **先设计后实现**：新功能或实质改变接口/数据/验收，先经 `brainstorming` 获批准，再 `writing-task`。

## 绑定与越界

- cwd 落在已登记工作区根之下时，取最长前缀命中的根；命中多个不同根或不属于任何工作区时停手。
- junction / 软链接先解析实体路径，再比较；Windows 路径不区分大小写并去尾分隔符。
- 写前自问：属于哪个工作区、是否当前工作区、跨区是否获当轮授权。三问答不全即停手。
- 要改其他卡或工作流归属的文件，先在相关卡留：`改动声明：<文件> ｜ <YYYY-MM-DD HH:mm 本地> ｜ <意图>`。
- 引用其他工作区原文时写全「工作区 id + 相对路径 + 文件名」。

## 高频命令

```powershell
kb list-spaces --current
kb list-tasks [--workspace <id|名>] [--status <状态>]   # 缺省=当前工作区·未完成·无主
kb next [--workspace <id|名>] [--limit N]              # 找可领卡入口
kb work <issue-id> [--no-knowledge] [--request-id <uuid>] # 热路径：一次取齐卡面/依赖/知识/评论/fence
kb stats [--workspace <id|名>]
kb show <issue-id> [--since <updated_ms>] [--comment <评论id> [--offset <n>]] [--mark-read] [--comments <n|all>]
kb claim <issue-id> [--no-knowledge] [--request-id <uuid>]
kb comment <issue-id> <text>          # 多行用 --stdin
kb dep ls <issue-id>
kb dep add <issue-id> <blocker-id>
kb dep rm <issue-id> <blocker-id>
kb release <issue-id>
kb done <issue-id> --fence <n> --notes-stdin --scope <path>
kb finish <issue-id> --fence <n> --notes-stdin --title '<标题>' --type 新增|修复|调整 --scope <path>
kb fail <issue-id> --fence <n> --reason '<原因>' [--to <状态>]
kb close <issue-id>
kb reopen <issue-id> [--to <状态>]
kb changelog list|create
kb knowledge list|show|search|create|revise|import|link
kb ask <issue-id> --question '<一句话>' --option '<标签|后果>' --option '<标签|后果>'
kb decisions [--state open|grace|answered] [--issue <id>] [--stale]
kb stop-check <issue-id>
```

CLI 默认输出 agent-v1 文本，按头部、记录字段和长度块读取，不把默认输出当 JSON 解析。精确机器读数或排障时才加全局选项 `--raw-json`；设置 `KB_OUTPUT=legacy` 可回到旧文本输出，`--raw-json` 优先。列表给 8 位 id，可直接用于取卡命令；写卡面、依赖边和提交信息一律用 `kb show` 或 `kb work` 输出的完整 36 位 UUID。`kb --allow-cross-workspace` 仅当轮授权后使用。`kb fail --to <状态>` 用于需要人介入的卡，不回待规划、避免被 `next` 再次捞出。退出码 5 表示 done 已生效但自动提交未完成。格式细节见 `references/commands.md`。

取数口径：`kb list-tasks` 缺省只取「未完成 · 无主」；`--status` 走服务端过滤该状态全貌（含他人占用），不叠加无主筛选；找可领卡用 `kb next`，不用 `list-tasks`。`--all-status`（全量，整区全状态）是逃生口，只在确需整盘时用，单次体量约 2.6 MB（本区 966 卡实测）。

## 帮助调用门禁

- 先读 `references/commands.md` 和本页「高频命令」；已知命令直接执行。
- 仅在参考没有该命令或选项、语义不明确、CLI 返回用法错误时，执行一次 `kb <cmd> --help`。
- 同一会话复用已读 help；同一命令不重复查询。CLI 报错时先按 stderr 修正，再决定是否查 help。
- 需要完整选项或排查帮助漂移时才主动查 help；不得把 help 当作每次执行的前置校验。

## 任务流转

- 状态：待规划 → 进行中 → 待验收 → 已关闭；另有已废弃和自定义状态。
- `claim` 成功即 `进行中` 并写入 fence；`done` 到 `待验收`，`fail` 回 `待规划`，两者释放占用。
- `accept` 只写验收记录，不改状态；`close` 只接受待验收且所有后代已关闭。
- 批量转状态（一次会话把多张卡转「待验收」等）不是状态机白名单路径：转出的每张卡若同时有用户可见改动，必须按「执行与收尾」逐卡写变更日志；纯批量盘点转状态（如验收通过汇总）至少每工作区补 1 条汇总日志（type=调整，正文列卡数与窗口），或逐卡传显式 `--no-changelog` 留痕。`accept` 批量写验收记录本身不产生变更日志，验收人负责检查对应改动卡是否已有日志。
- blocker 只有到「待验收 / 已关闭」才算解除。被依赖挡住时换卡或等前置，不删边绕过。
- 遇到 409 先读 stderr：已被占用、状态不可领取、依赖未解除、决策锁不是同一件事。

## 知识卡聊天交付

- 创建成功后用 `kb knowledge show <page-id>` 核对标题、范围、slug 与 revision，再确认对应 Markdown 文件已存在且 ID 和 revision 一致。
- 工作区卡位于 `<workspace>/.agentboard/Docs/<slug>.md`，公共卡位于 AgentBoard 的 `<configDir>/Docs/<slug>.md`。在当前聊天逐张发送 `[知识卡：标题](<实体文件绝对路径>)`，按宿主的本地文件链接格式填写路径。
- 链接目标用 file URL：`file:///D:/…`（盘符后正斜杠；中文路径可原样或 percent-encode）。禁止裸 Windows 反斜杠绝对路径当 Markdown href——反斜杠被 Markdown/URL 解析吞掉，宿主报「加载文件失败 Location not found」。

## 执行与收尾

1. `kb next` 选卡 → `kb work <id>` 取齐卡面、依赖、知识、评论和 fence；工作目录切到工作区 path。
2. 关键节点用 `kb comment` 汇报；卡有更新时用 `kb show <id> --since <updated_ms>`，评论续读用 `kb show <id> --comment <评论id> --offset <n>`。
3. 收尾前确认知识页决策和变更日志出口，再按实际修改逐条传 `--scope`，并带 `--fence`。
5. 有用户可见变更优先：
   `Get-Content -Raw notes.md | kb done <id> --close-record --changelog-title '<标题>' --type 新增|修复|调整 --notes-stdin --scope <path>`
6. 无用户可见变更：加 `--no-changelog`。无法完成：`kb fail`。需要用户拍板：`ask-user`。
7. 批量收尾（一次跑多张卡的 done / accept / 状态流转）：收尾前按工作区核对 `kb changelog list`——有用户可见改动的卡逐卡写归属日志（`--issue <卡id>`），纯看板操作的卡用 `--no-changelog` 留痕；都不适用时至少补 1 条汇总日志。零日志的批量收尾视为未按流程收尾（实例：2026-12-05 知间 126 张批量转待验收零 changelog，卡 0e299b0a）。

完整提交原因码、路径规则和状态回读见 `references/workspace-and-git.md`；知识页、证据、设计页回改见 `references/knowledge-and-changelog.md`。

## 开工前必读（项目上下文）

1. 当前工作区知识：`kb knowledge list --scope workspace --workspace <id>`。
2. 公共知识：`kb knowledge list --scope common`。
3. `knowledge list` 的 --scope 可省略（缺省 workspace 按 cwd 解析当前工作区）；`knowledge show/resolve` 支持省略 --scope 自动 resolve，show 兼容 slug 与 ≥8 位 id 前缀。
4. `kb list-tasks --limit <n>`（1–500）本地截断输出，降低只读盘点成本；不支持与 --tree 组合。
5. 最近变更：`kb changelog list`。
`category=open` 或 `landed=proposed|partial` 的页不得当作已实现事实。

## 停止条件

- 工作区未绑定、跨区未授权、卡归属不一致。
- 权威技能文档缺失。
- 他人占用、未解除 blocker、open decision 阻止 claim。
- 需要用户决定产品/数据/接口取舍。
- 收尾回报缺工作区、改动清单、跨区声明、验证结果。

遇到停止条件只报实际状态；不自行改边、不强释放、不伪造验证。

## 平台与优先级

- PowerShell 含 `" & | \` 的参数用单引号，长文走 `--stdin` / `--notes-stdin`；先设 `$OutputEncoding = New-Object System.Text.UTF8Encoding($false)`。
- PowerShell 管道给 kb 传 UTF-8 中文仍可能被服务端判「编码损坏 U+FFFD」（实测 7 连败）；可靠做法是 python subprocess `input=title.encode('utf-8')` 直传 stdin，或 bash `cat | node index.js`。
- 仓库文本一律 UTF-8 无 BOM；写入后跑 `node scripts/check-bom.mjs`。
- 用户当轮明确指令 > 技能条款 > 默认行为。偏离技能须在回报里写明。
