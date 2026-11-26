---
id: 4f230d6f-409e-446e-abd7-dcea84edf5e2
slug: kb-cli-agent-output-protocol
title: "kb CLI agent-v1 文本输出协议"
revision: 3
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: infra
category: design
landed: partial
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
content_hash: 6efc0bda8a4fbe5f9d9ad9c2a51901b73db15cdf6deb37ea98fd3fff2a146ec8
expires_at: null
created_at: 1795620732439
updated_at: 1795654893321
created_by: kb-cli
updated_by: swing-w1
change_note: ""
---

# kb CLI agent-v1 文本输出协议

## 1. 目标与已定决策

目标：减少 agent 消费 kb CLI 输出的 token 数，并让稳定字段保持固定顺序，以提高 prompt cache 命中率。

已定决策：

- 优化 agent 消费内容；默认输出允许 breaking change。
- 使用命令专用 agent 文本协议，不使用紧凑 JSONL 或有状态增量协议。
- 默认输出模式为 `agent-v1`；`--raw-json` 提供完整 JSON 调试出口；旧 `--json` 保留为隐藏兼容别名。
- `KB_OUTPUT=legacy` 恢复旧输出行为。
- 服务端 REST、MCP、Web API 不属于本设计范围。

## 2. 输出模式与上下文

模式按以下优先级解析：

1. `--raw-json` 或隐藏别名 `--json` → `raw-json`。
2. 未请求 JSON 且 `KB_OUTPUT=legacy` → `legacy`。
3. 其他情况 → `agent-v1`。

命令上下文持有 `outputMode`。兼容字段 `json` 仅在 `raw-json` 模式为 `true`，现有命令处理器可继续用它选择 JSON 分支。

## 3. 公共编码器

`packages/cli/src/agentOutput.ts` 提供：

- `escapeAgentField`：空值编码为 `-`；字段内反斜杠、竖线、TAB、CR、LF 分别转义。
- `formatAgentRecord` / `writeAgentRecord`：按 ` | ` 分隔固定字段并以 LF 结束。
- `formatAgentList` / `writeAgentList`：输出 `<KIND> <count>`、记录行与可选 `NEXT <offset>`。
- `formatAgentBlock` / `writeAgentBlock`：输出 `<SECTION> <unicode_chars>`，长度按 Unicode code point 计数，正文后追加 LF。
- `formatAgentError`：将错误编码为单行 `ERROR <code> <message>`；TAB、CR、LF 转义，空消息编码为 `-`。

协议文本使用 UTF-8 与 LF，不加入 ANSI 颜色或对齐填充。列表和记录字段顺序由各命令族定义。

## 4. JSON 与错误出口

`raw-json` 通过 `writeRawJson` 输出单个完整 JSON 文档，保留两空格缩进及末尾 LF；列表保持 `{ items, next_offset }`，单对象保持对象直出。错误以 JSON error envelope 输出到 stdout。

`agent-v1` 错误输出到 stderr，格式为 `ERROR <code> <message>`；错误退出码沿用既有 0/1/2/3/4 口径。`legacy` 保持原文本错误和原命令输出。

进度、警告和 metrics 继续使用 stderr。stdout 仅承载命令结果。

## 5. 命令迁移边界

本阶段实现输出模式解析、公共编码器、JSON 写入出口与统一错误格式。命令族逐步改用公共编码器；迁移期间未改造的处理器继续使用兼容 JSON 分支或既有文本输出。任务、依赖、知识页、变更日志、决策、账号、grep、自启与工作区数据库等命令由后续迁移任务分别完成，并为每类输出维护 golden tests。

命令族迁移不得改变数据查询、排序、筛选、分页、退出码或业务写入语义。回滚时设置 `KB_OUTPUT=legacy`；`--raw-json` 始终提供 JSON 诊断出口。
