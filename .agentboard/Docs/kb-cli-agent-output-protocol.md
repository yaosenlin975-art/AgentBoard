---
id: 4f230d6f-409e-446e-abd7-dcea84edf5e2
slug: kb-cli-agent-output-protocol
title: "kb CLI agent-v1 文本输出协议"
revision: 8
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: infra
category: design
landed: landed
sources:
  - source_id: "file:packages/cli/src/index.ts"
    source_type: file
    locator: packages/cli/src/index.ts
    captured_at: 1795620707374
    content_hash: d0151d48803c1f9b64e4f6aa5c5ace77b8770504ecccea6428304a0621c0acf4
  - source_id: "file:packages/cli/src/json.ts"
    source_type: file
    locator: packages/cli/src/json.ts
    captured_at: 1795620707374
    content_hash: 465a675a652c102fdcab904c66b142092af372b5110e1fa9dede137a1d19c4a9
  - source_id: "file:packages/cli/src/render.ts"
    source_type: file
    locator: packages/cli/src/render.ts
    captured_at: 1795620707374
    content_hash: e190372bfdde6d7de327f833e355bb43efc9ba50c3e3d3e5edd86e1d57a1f23e
  - source_id: "file:packages/cli/src/commands/listTasks.ts"
    source_type: file
    locator: packages/cli/src/commands/listTasks.ts
    captured_at: 1795620707374
    content_hash: 687f646282fb58d019bd1f6a677e0c21604a6d82e07c587873a4ee46e444d077
  - source_id: "file:packages/cli/src/commands/next.ts"
    source_type: file
    locator: packages/cli/src/commands/next.ts
    captured_at: 1795620707374
    content_hash: d7e7f585e49b3e5e47babfb2a4e239c425d91ac189efff21db6630282961483f
  - source_id: "file:packages/cli/src/commands/show.ts"
    source_type: file
    locator: packages/cli/src/commands/show.ts
    captured_at: 1795620707374
    content_hash: 13b147982627b3e8d8059fc0762b4b8d4b410a72b9fe7bad2c8dc8ec9ac06a40
  - source_id: "file:skills/swing-dev/SKILL.md"
    source_type: file
    locator: skills/swing-dev/SKILL.md
    captured_at: 1795620707374
    content_hash: ddfa052957c7924b1fe69f3d5c3583a684927abe8b99c3495b48611b64b534cb
  - source_id: "agent:kb-cli-output-measure-2026-11-25"
    source_type: agent
    locator: kb-cli-output-measure-2026-11-25
    captured_at: 1795620707374
    content_hash: 9626e9f2532b5186cf9b9bc0a68ae9308adb9bedb938eb56a47c0691e4662ad2
    snapshot: "2026-11-25 kb CLI output bytes: list-tasks json=22537, text=3812; next json=3165, text=1113; stats json=293, text=425; show json=7016, text=5056; knowledge list json=7320, text=532; knowledge show json=14756; changelog list limit1 json=1957, text=176. Candidate agent-v1 samples: list-tasks tsv~3180; next text~236; knowledge list text~277; changelog list text~77; show text~4406."
evidence:
  - source_id: "file:packages/cli/src/index.ts"
    locator: "packages/cli/src/index.ts:167-169"
  - source_id: "file:packages/cli/src/json.ts"
    locator: "packages/cli/src/json.ts:21-28"
  - source_id: "file:packages/cli/src/render.ts"
    locator: "packages/cli/src/render.ts:60-125"
  - source_id: "file:packages/cli/src/commands/listTasks.ts"
    locator: "packages/cli/src/commands/listTasks.ts:301-310"
  - source_id: "file:packages/cli/src/commands/next.ts"
    locator: "packages/cli/src/commands/next.ts:32-95"
  - source_id: "file:packages/cli/src/commands/show.ts"
    locator: "packages/cli/src/commands/show.ts:126-156"
  - source_id: "file:skills/swing-dev/SKILL.md"
    locator: "skills/swing-dev/SKILL.md:41-109"
  - source_id: "agent:kb-cli-output-measure-2026-11-25"
    locator: "cmd:KB_METRICS=1 node packages/cli/dist/index.js <read-only commands>"
content_hash: 1303b28af1073c3fe46ae4bccb58790c0385adee4a3f994733d24cf7c30e41b7
expires_at: null
created_at: 1795620732439
updated_at: 1795669532099
created_by: kb-cli
updated_by: swing-w1
change_note: ""
---

# kb CLI agent-v1 文本输出协议

## 1. 目标与决策

减少 agent 消费 kb CLI 输出的字节数，并让可缓存字段保持固定顺序。

- 默认输出为 `agent-v1`，允许默认文本格式 breaking change。
- 使用命令专用文本协议；不使用紧凑 JSONL 或有状态增量协议。
- `--raw-json` 输出完整 JSON；隐藏兼容别名 `--json` 与 `--raw-json` 输出逐字节一致。
- `KB_OUTPUT=legacy` 恢复旧文本输出。
- 服务端 REST、MCP、Web API 不属于 CLI 文本协议。

## 2. 输出模式

优先级：

1. `--raw-json` 或 `--json` → `raw-json`。
2. 未请求 JSON 且 `KB_OUTPUT=legacy` → `legacy`。
3. 其他情况 → `agent-v1`。

命令上下文携带 `outputMode`；兼容字段 `json` 仅在 raw-json 模式为 true。

## 3. 编码器与错误

`packages/cli/src/agentOutput.ts` 提供：

- `escapeAgentField`：空值编码为 `-`；反斜杠、竖线、TAB、CR、LF 转义。
- `formatAgentRecord` / `writeAgentRecord`：字段以 ` | ` 分隔，行尾为 LF。
- `formatAgentList` / `writeAgentList`：首行为 `<KIND> <count>`，随后为记录行；有下一页时追加 `NEXT <offset>`。
- `formatAgentBlock` / `writeAgentBlock`：首行为 `<SECTION> <unicode_chars>`，随后原样输出正文和 LF；长度按 Unicode code point 计数。
- `formatAgentError`：输出单行 `ERROR <code> <message>`；TAB、CR、LF 转义，空消息为 `-`。

agent-v1 使用 UTF-8 与 LF，不含 ANSI 颜色或对齐填充。JSON 使用两空格缩进和末尾 LF；列表为 `{ items, next_offset }`，单对象直出。agent-v1 错误写入 stderr，raw-json 错误 envelope 写入 stdout；0/1/2/3/4 退出码语义保持。进度、警告和 metrics 写入 stderr。

## 4. 命令输出合同

- `list-spaces` → `SPACES`；`status ls` → `STATUSES`；`list-tasks` → `TASKS`；`next` → `NEXT`。
- `stats` → 单行 `STATS workspace=...` 和五状态、无主、被阻塞、总数；默认不输出 `generated_at`。
- `show` → 固定 `ISSUE`、`TITLE`、`META`、`DESC`、`STATE` 前缀；`STATE` 承载可变的 status、owner、comment_count、updated_at。评论以 `COMMENT <id> <author> <ts> new=<bool> <unicode_chars>` 表示，正文紧随其后。附件追加 `ATTACHMENT` 记录，保留评论 id、文件名、MIME、字节数、URL 和未验证交付状态。
- `dep ls` → `BLOCKERS` / `BLOCKER` 与 `BLOCKED` 记录。
- knowledge list/show/resolve → `PAGES` / `PAGE`、`TITLE`、`SLUG`、`META`、`LINK`、`BODY`、`SOURCES`、`EVIDENCE`；resolve 回执保留 scope 与 link。
- changelog list/show → `LOGS` / `LOG`、`TITLE`、`META`、`BODY`。
- decisions list → `DECISIONS`；accounts list → `ACCOUNTS`；grep → `MATCHES` 摘要及 path/line/column 命中行。
- 成功写操作输出 `OK` 或命令专用单行回执；workspace database、自启、快捷方式分别使用 `DB`、`AUTOSTART`、`SHORTCUT`。
- 其余跨命令 golden 由 `packages/cli/test/agentOutputContract.test.ts` 与命令定向测试固定，覆盖 `SPACES/STATUSES/TASKS/NEXT/STATS/ISSUE/BLOCKERS/PAGES/LOGS/DECISIONS/ACCOUNTS/MATCHES/OK/ERROR`。

show 的 ISSUE/TITLE/META/DESC 前缀不受 status、owner、comment_count、updated_at 变化影响；变化写入 STATE 行。

## 5. 兼容与运行时指标

- `--raw-json` 是完整数据出口；旧 `--json` 隐藏别名逐字节兼容。
- `KB_OUTPUT=legacy` 恢复旧文本与旧文本错误。
- `KB_METRICS=1` 在 stderr 追加 `[kb] cmd=<cmd> out=<bytes>B lines=<count>`；stdout 不变。
- skills 文档中 JSON 解析示例必须显式使用 `--raw-json`。

## 6. 验收结果

`node scripts/verify-agent-output.mjs` 使用构建后的 CLI 和本机确定性 HTTP fixture，复算 agent-v1 / raw-json 字节数及比例，检查 raw-json 与 `--json` 字节一致性（stats 比较时归一化动态 `generated_at`）、legacy 回滚、错误退出码、stats 时间字段和 skills 示例。实测：

| 命令 | agent-v1 | raw-json | 比例 | 门槛 |
| --- | ---: | ---: | ---: | ---: |
| list-tasks --all-status | 1,226 B | 14,701 B | 8.3% | ≤30% |
| next --limit 4 | 226 B | 1,615 B | 14.0% | ≤20% |
| knowledge list | 512 B | 10,107 B | 5.1% | ≤20% |
| changelog list --limit 1 | 54 B | 651 B | 8.3% | ≤20% |
| show --comments all | 611 B | 1,528 B | 40.0% | ≤75% |

- CLI 全套测试：45 个文件、634 项通过。
- CLI build：通过。
- 本卡全部修改的 TypeScript/JavaScript 文件 ESLint：通过。
- BOM 扫描：1,455 个已跟踪文本文件，新增 BOM 0；本卡新文件另做无 BOM 检查。
- `skills_default_json_parse_examples=0`；发现的 2 个 JSON 解析示例均显式使用 `--raw-json`。
- 体量读数来自固定本地 fixture；真实工作区数据分布未测量。
- 全仓 lint 发现 12 条未纳入 baseline 的违规，位于本卡文件之外的 apps/mcp、apps/server、apps/web、packages/shared；本卡修改文件单独 ESLint 通过。
- Docs refs / taxonomy 检查报告仓库现有悬空引用及知识页索引错误；本卡以外的知识页与文档不在本卡范围。
