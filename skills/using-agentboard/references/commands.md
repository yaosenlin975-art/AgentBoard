# kb 命令参考

本文件是 kb 命令的首选口径。先查本文件；仅在命令或选项缺失、语义不明确、CLI 返回用法错误时，执行一次 `kb <cmd> --help`。同一会话复用已读 help；不得预先或重复查询已知命令。

Windows 下 `kb.cmd` 是 `node index.js %*`：路径含空格会被拆词（报 `'D:\Program' is not recognized`），argv 里的 `|` `;` `&` 也会被 cmd 拆散（可能 exit 255，或外层 exit 0 但落库为空）。本仓库提供 `scripts/kb-agent.ps1`：参数数组直交 node，中文与 `|` `;` 及空格路径原样转发，安装目录可用 `AGENTBOARD_HOME` 覆盖。用法 `powershell -NoProfile -Command "& .\scripts\kb-agent.ps1 <kb 子命令> <参数...>"`。正文/评论走 stdin 通道（`--title-stdin` / `--description-stdin` / `comment --stdin`，管道前先设 `$OutputEncoding`，片段见 `Docs/proposals/2026-12-15-kb-cli-mcp-usability.md` 的 P4）。只有 node 可用时退路是 `node "<安装目录>\cli\index.js" <cmd>`（路径加引号）。

## 参数与退出码

- 全局选项：`--server <url>`、`--raw-json`、`--allow-cross-workspace`（仅当轮授权跨区写后使用）；可放子命令前或后。
- 默认输出为 agent-v1 文本；`--raw-json` 输出完整 JSON，`KB_OUTPUT=legacy` 恢复旧文本，`--raw-json` 优先于该环境变量。列表给 8 位 id，写卡面、依赖边与提交信息一律用 `kb show` / `kb work` 输出的完整 36 位 UUID。
- 标准 agent-v1 记录与列表行以 ` | ` 分隔字段；字段内 `\`、`|`、TAB、CR、LF 分别写作 `\\`、`\|`、`\t`、`\r`、`\n`，空值写作 `-`。汇总行与长度块标题按各命令定义的字段顺序输出。
- 列表头为 `<KIND> <count>`，后接记录行与可选 `NEXT <offset>`。长度块为 `<SECTION> <Unicode code point 数>`、换行、原文内容、换行；长度不含最后的分隔换行。
- 默认错误写 stderr：`ERROR <code> <message>`（agent-v1；该前缀即统一机器可匹配标记，协议固定）；`KB_OUTPUT=legacy` 模式错误行统一 `KBERR: <message>`，用法错误同样带 `KBERR: ` 前缀；`--raw-json` 模式 JSON error envelope 走 stdout、stderr 保持空（机器计数用 JSON 的 error.code）。退出码不变。
- 0 成功；1 参数/用法、404、400、服务不可达；2 冲突（占用、状态、依赖、CAS、幂等、知识文件冲突、前缀多命中）；3 `kb dep` 与待决策族参数错误（agent-v1 下 `ERROR DEP_INVALID`）；4 `dep rm` 边不存在（`ERROR DEP_EDGE_NOT_FOUND`）；5 `kb done` / `kb finish` 已生效（状态→待验收）但自动提交未完成（`NO_BASELINE` / `COMMIT_FAILED` / `ZERO_HIT` / `NO_SCOPE` / `PARALLEL_UNDECLARED`），补救命令见回执 stderr。
- `KB_METRICS=1` 在 stderr 追加 `[kb] cmd=<命令> out=<UTF-8 字节>B lines=<行数>`。
- 占用身份取 `KB_AGENT` 环境变量；未设置时以公共身份 `kb-cli` 记占用与评论，claim/work 会在 stderr 警告一次。

## 高频命令签名

以下签名可直接复制。替换尖括号占位符；方括号表示可选参数。

```powershell
# 绑定工作区与身份
$env:KB_AGENT = '<agent>-<session>'
kb list-spaces --current

# 取卡、开工与读卡
kb next [--workspace <id|名>] [--limit <n>] [--offset <n>]
kb work <id> [--no-knowledge]
kb start <id> [--no-knowledge]   # work 的等价别名
kb doctor [--raw-json]            # 诊断 CLI、服务与 cwd 工作区
kb show <id> [--since <epoch-ms>] [--comments <n|all>]
kb show <id> --comment <comment-id> --offset <n>

# 依赖与评论
kb dep ls <id>
kb dep add <issue-id> <blocker-id>
kb dep rm <issue-id> <blocker-id>
kb comment <id> --stdin

# 建卡与改卡
Get-Content -Raw desc.md | kb create-issue --workspace <id|名> '<title>' --description-stdin [--labels <a,b>] [--parent <id>]
kb create-issue --workspace <id|名> '<title>' --file <desc.md> [--labels <a,b>] [--parent <id>]
Get-Content -Raw title.txt | kb create-issue --workspace <id|名> --title-stdin -d '<description>'
# PowerShell 中文标题：先设 UTF-8 管道编码，否则服务端报「疑似编码损坏」（U+FFFD）
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Get-Content title.txt -Raw -Encoding UTF8 | kb create-issue <id|名> --title-stdin -d '<description>'
Get-Content -Raw desc.md | kb update <id> --description-stdin

# 收尾
Get-Content -Raw notes.md | kb done <id> --close-record --changelog-title '<title>' --type 调整 --notes-stdin --scope <path> --scope <path>
kb done <id> --notes-file <notes.md> --close-record --changelog-title '<title>' --type 调整 --scope <path>
Get-Content -Raw notes.md | kb finish <id> --title '<title>' --type 调整 --notes-stdin --scope <path>
Get-Content -Raw notes.md | kb done <id> --no-changelog --notes-stdin --scope <path>
kb close <id>
kb fail <id> --reason '<reason>' [--to <状态>]
kb release <id>
kb accept <id> --verdict pass --note '<note>'
kb reopen <id> [--to <状态>]

# 知识页
kb knowledge list [--scope workspace --workspace <id>]   # --scope 可省略：缺省 workspace 按 cwd 解析当前工作区
kb knowledge list --scope common
kb knowledge show <page-id> [--scope workspace --workspace <id>]
Get-Content -Raw body.md | kb knowledge create --scope workspace --workspace <id> --title '<title>' --slug <slug> --domain <domain> --stdin --sources-file sources.json --evidence-file evidence.json
Get-Content -Raw body.md | kb knowledge revise <page-id> --expected-revision <n> --stdin

# 变更日志
kb changelog list
Get-Content -Raw body.md | kb changelog create --issue <id> --title '<title>' --type 修复 --stdin

# 待决策
kb decisions --state open --stale
kb ask <id> --question '<question>' --option 'A|<consequence>' --option 'B|<consequence>' --grace 0
kb stop-check <id>
```

## 命令口径

### 同一工作区连续处理任务

会话开始时设置 `KB_AGENT` 并运行一次 `kb list-spaces --current`。每张卡按下列顺序执行。

```powershell
kb next
kb work <候选卡-id>
kb show <完整卡-id> --since <work-输出的-updated_ms>
kb finish <完整卡-id> --preview --scope <本卡文件> --scope <本卡目录>
kb finish <完整卡-id> --title '<变更标题>' --type 修复 --scope <本卡文件> --scope <本卡目录>
```

只有需要刷新卡面时才运行 `show --since`。收到 `UNCHANGED` 时沿用已读工作包。如果 `work` 输出 `NEXT`，按提示续读对应内容。`finish --preview` 显示当前提交候选、待处理文件和原因。正式收尾会生成看板快照并重新计算文件范围。

- 工作区：`kb create-space` / `delete-space` / `workspace-db <enable|status|cleanup|revert|snapshot>` 的参数按需查 help。
- 任务读：`kb next` 找可领卡，输出 READY/NEXT/BLOCKED；`kb list-tasks` 缺省为当前工作区·未完成·无主；`--status` 服务端过滤该状态全貌（`--status 被阻塞` 为派生状态：未完成且有未解除前置，与 `kb stats` 同口径，本地筛）；`--limit <n>`（1–500）本地截断输出（省输出不省流量，不支持 --tree）；`--all-status` 是全量逃生口。`kb stats` 含 `at=`；`kb grep` 退出码为 0 命中 / 1 未命中 / 2 出错。
- 流转：`kb work` 一次取齐卡面、依赖、知识、评论与 fence，`kb start` 是等价别名；`kb doctor` 只读诊断 CLI、服务与 cwd 工作区；`kb done` / `kb finish` 的 `--scope` 逐条传；`kb fail --reason <text> [--to <状态>]` 可把需人介入的卡送去非待规划状态；`kb release` 只释放当前占用者；`kb accept --verdict pass|fail --note <text>` 只写验收记录；`kb close` 要求待验收且后代已关闭；`kb reopen [--to <状态>]` 重开。
- 写通道：`kb create-issue` 的描述用 `--description-stdin` 时与 `-d` 互斥；标题含引号时用 `--title-stdin`。`kb update` 直接改状态不经 claim/done 门禁，stderr 会提示。`kb delete-issue --yes` 才会执行删除。
- 依赖：blocker 到待验收或已关闭才算解除；`kb dep ls` 头行为 `BLOCKERS open=<n> resolved=<m>`。
- 知识页：工作区页用 `--scope workspace --workspace <id>`，公共页用 `--scope common`。create 的 file 来源可省略 `captured_at` / `content_hash`，CLI 自动补当前时刻与按 locator 算的 sha256。完整字段仅在创建报缺项或需要特殊字段时查 `kb knowledge create --help`。
- 决策：`kb decision show|withdraw` / `kb answer` / `kb ask-extend` 的参数按需查 help。
