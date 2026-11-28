# kb 命令参考

逐命令的选项清单以 `kb <cmd> --help` 为准（本文件不再重复维护）；这里只留全局口径、退出码与跨命令速查。

## 参数与退出码

- 全局选项：`--server <url>`、`--raw-json`、`--allow-cross-workspace`（仅当轮授权跨区写后使用）；可放子命令前或后。
- 默认输出为 agent-v1 文本；`--raw-json` 输出完整 JSON，`KB_OUTPUT=legacy` 恢复旧文本，`--raw-json` 优先于该环境变量。列表给 8 位 id，写卡面、依赖边与提交信息一律用 `kb show` / `kb work` 输出的完整 36 位 UUID。
- 标准 agent-v1 记录与列表行以 ` | ` 分隔字段；字段内 `\`、`|`、TAB、CR、LF 分别写作 `\\`、`\|`、`\t`、`\r`、`\n`，空值写作 `-`。汇总行与长度块标题按各命令定义的字段顺序输出。
- 列表头为 `<KIND> <count>`，后接记录行与可选 `NEXT <offset>`。长度块为 `<SECTION> <Unicode code point 数>`、换行、原文内容、换行；长度不含最后的分隔换行。
- 默认错误写 stderr：`ERROR <code> <message>`；标准运行期错误在 `--raw-json` 模式输出 JSON error envelope 到 stdout，退出码不变。用法错误仍写 stderr。
- 0 成功；1 参数/用法、404、400、服务不可达；2 冲突（占用、状态、依赖、CAS、幂等、知识文件冲突、前缀多命中）；3 `kb dep` 与待决策族参数错误（agent-v1 下 `ERROR DEP_INVALID`）；4 `dep rm` 边不存在（`ERROR DEP_EDGE_NOT_FOUND`）；5 `kb done` / `kb finish` 已生效（状态→待验收）但自动提交未完成（`NO_BASELINE` / `COMMIT_FAILED` / `ZERO_HIT` / `NO_SCOPE` / `PARALLEL_UNDECLARED`），补救命令见回执 stderr。
- `KB_METRICS=1` 在 stderr 追加 `[kb] cmd=<命令> out=<UTF-8 字节>B lines=<行数>`。
- 占用身份取 `KB_AGENT` 环境变量；未设置时以公共身份 `kb-cli` 记占用与评论，claim/work 会在 stderr 警告一次。

## 跨命令速查

工作区：`kb list-spaces` / `create-space` / `delete-space` / `workspace-db <enable|status|cleanup|revert|snapshot>`。

任务读：`kb next`（找可领卡，READY/NEXT/BLOCKED，`--offset` 续页）；`kb list-tasks`（缺省 = 当前工作区 · 未完成 · 无主；`--status` 服务端过滤该状态全貌；`--all-status` 全量逃生口约 2.6 MB）；`kb show`（`--since <updated_ms>` 增量读、`--comment <评论id> --offset <n>` 续读截断评论）；`kb stats`（含 `at=` 读数时刻）；`kb grep`（本地检索，退出码 0 命中 / 1 未命中 / 2 出错）。

流转：`kb work <id>`（开工热路径：一次取齐卡面/依赖/知识/评论/fence，本 agent 已占用时 `resumed=1`）；`kb claim`（回执含 fence/workspace/path 与 KNOWLEDGE 段）；`kb done` / `kb finish`（收尾，`--scope` 逐条传、`--fence` 可显式、`--close-record` / `--no-changelog` 变更日志门禁）；`kb fail --reason <text> [--to <状态>]`（`--to` 把需人介入的卡送去非待规划状态，避免被 next 再捞出）；`kb release`；`kb accept --verdict pass|fail --note <text>`（只写验收记录不改状态）；`kb close`（待验收 → 已关闭，要求后代已关闭）；`kb reopen [--to <状态>]`。

写通道：`kb create-issue <ws> <标题> --description-stdin`（长描述一次建卡，与 `-d` 互斥；也可 `--title-stdin` 绕引号）；`kb update`（直接改状态不经 claim/done 门禁，stderr 会提示）；`kb move-issue` / `delete-issue --yes`；`kb comment`（多行走 `--stdin`）。

依赖与状态字典：`kb dep ls|add|rm`（`dep ls` 头行 `BLOCKERS open=<n> resolved=<m>`；blocker 到待验收/已关闭才算解除）；`kb status ls|add|rm`。

知识与日志：`kb changelog list|show|create|revise|delete`（list 缺省 10 条、含可读时间）；`kb knowledge list|show|search|resolve|link|create|revise|import|action|rename|find-source|export-legacy`（create 的 file 来源可省略 captured_at/content_hash，CLI 自动补当前时刻与按 locator 算的 sha256；字段与必填项以 `kb knowledge create --help` 为准；工作区页必须 `--scope workspace --workspace <id>`，公共页 `--scope common`）。

决策：`kb ask` / `kb decisions` / `kb decision show|withdraw` / `kb answer` / `kb ask-extend` / `kb stop-check`。
