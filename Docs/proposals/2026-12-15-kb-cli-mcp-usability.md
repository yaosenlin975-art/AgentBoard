# kb CLI / MCP 对 agent 的易用性优化提案（P1–P8）

- 性质：提案 + 「我们侧可做」部分已落地；CLI/MCP **本体源码未改动**（按卡面约束，官方项作为规格提交）。
- 观察窗：2026-12-09 21:08:21.973 至 2026-12-14 21:00:00.000 +08:00（右开）。
- 证据来源：11 个高摩擦会话深读；`kb-friction-raw.json` / `kb-friction-dedup.json`（5721 条去重命中）/ `friction-texts.json`（1608 条原文）/ `metrics.json`，均在 `C:/Users/31633/.dsh/tmp/agentboard-usability-20261215-*`。
- 量化口径：输出体积用 JSONL 行字节作代理指标；**token 原值未量化**（取证环无 tokenizer，不做估算）；重试以同 callId/同 payload 重复计数；「假成功」指外层 `isError:false` 但正文或落库缺失。

## 汇总量（基线）

- 11 个高摩擦会话：tool/call 832 行、tool/result 776 行，结果输出合计 2 873 718 字节（2.87 MB）。
- 单条 >4 KB 的大结果 276 行、1 809 436 字节（**63%**），主要来自 `get_task` / `get_task_comments` / `list_tasks` 返回完整 description 与评论全文。
- `get_task` 重复调用 24/444；MCP `unknown tool` 3 次；workspace 绑定类摩擦 316 次去重命中；decisions 组 106 错误。

## 分列总览

| 项 | 内容 | 我们侧（文档/包装层） | 官方侧（需排期实现） |
| --- | --- | --- | --- |
| P1 | MCP 读取工具内容裁剪 | 已约定「盘点只取 snippet，深读才全文」 | `get_task_comments` / `list_tasks` 加 `content_max_chars` / `snippet_only` |
| P2 | 写工具 workspace 绑定 | 已约定「单区启动绑定、跨区显式传」 | MCP 启动参数 `default_workspace_id`；`WORKSPACE_REQUIRED` 拆两种错误码 |
| P3 | `kb.cmd` 拆参 | **已落地** `scripts/kb-agent.ps1` | `.cmd` 分发方式改造（可信转发或直接发 node/exe shim） |
| P4 | 中文 UTF-8 通道 | **已落地** 可复制片段（见下） | CLI 加 `--encoding utf-8`，或 Windows 下 stdin 默认 UTF-8 |
| P5 | `unknown tool` 提示 | 已约定「先列工具面再重试」 | 错误返回最接近的 3 个工具名 + 旧 alias 迁移提示 |
| P6 | `get_task` 瘦身与去重 | 已约定盘点/收尾两级取数规范 | （无强制项，取决于 P1） |
| P7 | 跨区决策查询 | 已写明现状绕法 | `kb decisions --all`、`kb show --workspace` |
| P8 | 输出字节可观测 | `metrics.json` 代理口径 | CLI `--stats`（stderr 字节/行数/耗时）；MCP 响应 meta `output_bytes` |

## 官方侧规格（可直接当需求读）

### P1 · 读取工具内容裁剪
- 现状：`get_task` 有 `description_max_chars`（默认 12000），`get_task_comments` / `list_tasks` 无任何裁剪；评论单条 5–8 KB。
- 需求：`get_task_comments` 加 `content_max_chars`（与 `get_task_comment` 对齐）与 `snippet_only`；`list_tasks` 加 `snippet_only`。缺省行为不变（向后兼容）。
- 验收：同一盘点任务读取输出字节 ≤ 现状 30%；`content_max_chars=500` 返回截断正文且无错误；`content_offset_chars` 分页可取回全文。

### P2 · `default_workspace_id` 启动绑定
- 现状：每个带 `workspace_id` 的工具调用都要显式传 36 位 UUID，传错即 `WORKSPACE_REQUIRED` 或绑错区。
- 需求：MCP server 启动参数（env 或 arg）接受 `default_workspace_id`；工具 schema 标注「缺省用启动绑定，显式传可覆盖」；`WORKSPACE_REQUIRED` 拆为「未绑定」与「绑定与参数冲突」两个错误码。保留写操作必须「显式传或启动绑定二选一」的硬校验，不做隐式推断。
- 验收：单区会话连续 20 次读/写调用 0 次 workspace 参数错误；跨区显式传仍生效。

### P5 · `unknown tool` 返回候选名
- 现状：`Error: unknown tool "mcp__agentboard__list_tasks"`，无候选、无 alias 迁移提示，只能整轮重试。
- 需求：未知工具名返回最接近的 3 个现有工具名 + 1.0.0 移除旧 alias 的提示。
- 验收：故意拼错返回含候选名的错误；同会话不再出现同名连续 2 次调用。

### P7 · 跨区决策查询
- 现状：跨区只能逐工作区 `kb decisions --issue <id>` 循环；`kb show` / `decision` 不接受 `--workspace`。
- 需求：`kb decisions --all`（全工作区 open/grace 汇总，分页、只读）；`kb show --workspace <id>`。
- 验收：`kb decisions --all` 一次调用返回全工作区清单；`kb show --workspace` 返回决策详情。

### P8 · 输出字节可观测
- 需求：CLI 加 `--stats`，把输出字节数/行数/耗时写 stderr；MCP 响应 meta 加 `output_bytes`。
- 验收：`kb list-tasks --stats` 的 stderr 出现字节数；MCP meta 含 `output_bytes`。

### P3 官方侧 · `.cmd` 分发方式
- 现状：`kb.cmd` 是 `node index.js %*`，经 cmd 一次解析后 `|`、`&`、`;` 与含空格路径被拆散，表现为 `'D:\Program' is not recognized`、exit 255，或外层 exit 0 但落库为空的假成功。
- 需求：改为可信转发（直接发 node shim / exe，或用 `powershell -File` 包装），不再让参数过一次 cmd 解析。
- 验收：`kb ask --option 'A|后果'` 经 `kb.cmd` 一次成功，exit 0 且选项完整落库。

### P4 官方侧 · UTF-8 stdin
- 现状：PowerShell 管道传中文标题报编码损坏 U+FFFD；`--title-stdin` / `--file` 双通道都要绕 PowerShell。
- 需求：`--encoding utf-8` 显式声明，或 Windows 下 stdin 默认按 UTF-8 解释。

## 我们侧已落地

### P3 · `scripts/kb-agent.ps1`
直接把参数数组交给 `runtime\node.exe cli\index.js`，不经过 cmd；输出/输入编码固定 UTF-8；安装目录可用 `AGENTBOARD_HOME` 覆盖。

```powershell
. .\scripts\kb-agent.ps1 list-tasks --status 待规划 --full
.\scripts\kb-agent.ps1 comment <issue-id> 'A|B 与 C;D 与 D:\Program Files 原样落库'
```

实测（2026-12-15，本卡自检）：
- `kb-agent.ps1 list-tasks --status 待规划` → exit 0，中文状态参数生效。
- `kb-agent.ps1 comment <id> '包装自检：中文完整 A|B 与 C;D 与 D:\Program Files 空格路径原样落库'` → exit 0，回读评论 57 字符**完全一致**（`|`、`;`、空格路径均未拆散）。

### P4 · 中文建卡片段
```powershell
# 描述走文件，避免管道编码：文件必须存为 UTF-8（无 BOM）
$desc = Join-Path $env:TEMP 'issue-desc.md'
Set-Content -LiteralPath $desc -Value $text -Encoding utf8NoBOM
.\scripts\kb-agent.ps1 create-issue --workspace <workspace-id> '中文标题' --file $desc
```
实测：`afa3bddc` 即由该通道创建，中文标题与多段中文描述回读无误。

### P1 / P2 / P5 / P6 / P7 / P8 · 我们侧调用约定
- 盘点：`list_tasks` 取状态行即可；需要正文才 `get_task`，并传 `description_max_chars=1500`；评论先 `get_task_comments`(limit) 再 `get_task_comment`(窗口)，不要整段拉全量。
- 收尾：必须完整 `get_task` 一次，避免漏读。
- 绑定：单区会话启动即绑定该工作区，跨区才显式传 `workspace_id`；不传错就别重试，先 `list-spaces --current` 核对。
- 未知工具名：先列工具面再重试，禁止同名二次盲调。
- 跨区决策：现状绕法是逐工作区 `kb decisions --issue <id>` / `--issue` 循环，知道贵就一次批量取完，不要每轮重查。

## 落地判定

以 11 会话摩擦基线为对照，同类摩擦计数下降 ≥50% 算落地：读取输出 2.87 MB → ≤1.4 MB；>4 KB 大结果占比 63% → ≤31%；`get_task` 重复 24/444 → ≤12/444；`unknown tool` 3 次 → ≤1 次。

## 未验证

- P1/P2/P5/P7/P8 的官方侧改动全部未实现，只给出规格与验收，无任何代码或端点证据。
- 「下降 ≥50%」的判定未实测，需要同一套会话日志采集口径在新版本上重跑一遍（本轮只建了口径，没有第二次观察窗）。
- `kb-agent.ps1` 只在 Windows PowerShell 5.1（`powershell -NoProfile -File`）下跑过上面两条命令；本机没有 `pwsh`，未在 PowerShell 7、cmd 嵌套、Git Bash、CI 无交互环境复验。
