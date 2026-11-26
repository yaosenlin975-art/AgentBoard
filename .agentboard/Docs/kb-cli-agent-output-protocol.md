---
id: 4f230d6f-409e-446e-abd7-dcea84edf5e2
slug: kb-cli-agent-output-protocol
title: "kb CLI agent-v1 文本输出协议"
revision: 2
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: infra
category: design
landed: proposed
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
content_hash: 146cdb385501dbc613aa96fc143f896d2821543d68ef8b0ad816ecbf5cd310ff
expires_at: null
created_at: 1795620732439
updated_at: 1795620809333
created_by: kb-cli
updated_by: kb-cli
change_note: ""
---

# kb CLI agent-v1 文本输出协议

## 1. 意图与已定决策

目标：降低 agent 读取 kb CLI 输出时的 token 成本，并稳定未变化内容的前缀，以提高 LLM provider 的 prompt cache 命中率。

用户已定：

- 只优化 agent 消费内容，不优化人读终端体验。
- 允许直接 breaking change 默认输出，不要求兼容现有 `--json` 契约。
- CLI 默认输出可以是非 JSON。
- 除 agent 外没有其它 CLI 消费方。
- 采用“命令专用 agent 文本协议”，不采用紧凑 JSONL 或快照+增量。

成功标准：常用列表命令输出显著缩小；`show` 的稳定任务内容位于易变运行状态之前；skills 不再依赖默认 JSON；退出码与错误语义不变。

## 2. 现状与约束

- CLI 当前默认输出为人读文本，`--json` 输出 2 空格缩进完整对象。
- `list-tasks`、`next`、`knowledge list`、`changelog list` 的 JSON 含大量重复字段、`null`、时间戳和嵌套元数据。
- `show --json` 默认返回完整描述和全部评论；文本模式反而已有描述窗口与评论预览。
- FETCHC 已优化服务端取数，但 CLI 把紧凑响应展开为完整对象，stdout 体积没有同步下降。
- `next` 的候选已保证前置全部解除，但仍返回完整 blocker 对象、后继和同标签列表。
- skills 多处依赖 `--json` 与具体字段，cutover 必须同批迁移。
- 服务端 REST、MCP、Web API 不在本设计范围内；本设计只改 CLI stdout 契约、skills 与测试。

## 3. 方案比较

| 方案 | 收益 | 代价 | 结论 |
|---|---|---|---|
| 紧凑 JSONL | 比 pretty JSON 小，保留机器解析 | 重复键名仍耗 token，前缀稳定性弱于纯文本 | 否决 |
| 命令专用 agent 文本协议 | token 最少，稳定字段可固定在前，列表可只给决策字段 | 每类命令需定义格式与 golden test；skills 需迁移 | 采用 |
| 稳定快照 + 增量 | 理论缓存命中最高 | 有状态、漏读风险高、需要额外同步协议 | 否决 |

当前数据样张：`list-tasks` 22.5 KB → 约 3.2 KB，`next` 3.1 KB → 约 0.24 KB，`knowledge list` 7.3 KB → 约 0.28 KB，`changelog list` 1.9 KB → 约 0.08 KB，`show` 7.0 KB → 约 4.4 KB。

## 4. 默认输出契约

协议名：`agent-v1`。

全局规则：

- UTF-8、LF、无 ANSI 颜色、无表格对齐空格、无 pretty JSON。
- 列表首行 `<KIND> <count>`；有分页时尾行 `NEXT <offset>`，无分页不输出。
- 单列行使用 ` | ` 分隔；字段顺序固定，空值写 `-`。
- 字段内 `\`、`|`、TAB、CR、LF 分别转义为 `\\`、`\|`、`\t`、`\r`、`\n`。
- ID 默认输出完整 UUID，避免前缀歧义与二次解析。
- 稳定内容在前；status、owner、comment_count、updated_at、generated_at 等易变字段只在尾部或默认省略。
- 多行正文使用长度前缀块：`<SECTION> <unicode_chars>`，随后恰好输出该长度的 Unicode 字符，再换行；agent 无需解析也能读。
- stderr 单行错误格式：`ERROR <code> <message>`；details 默认省略。退出码保持现有 0/1/2/3/4 口径。
- 新增全局 `--raw-json`，输出当前完整 JSON，仅用于调试、迁移和故障取证；skills 默认不使用。原 `--json` 从帮助移除，cutover 后可保留为隐藏 alias 一个版本或直接删除。

## 5. 命令格式

### 5.1 工作区与状态

```text
SPACES 15
<workspace_id> | <name> | <path>
```

```text
STATUSES 5
<name> | <kind> | <sort_order>
```

### 5.2 `list-tasks`

```text
TASKS 23
<id> | <title> | <priority> | <labels_csv> | <parent_id_or_-> | <status> | <owner_or_-> | <comment_count>
```

- 省略 workspace_id、sort_order、session_id、due_date/due_time、decision 明细、blocked 计数、created_at/updated_at、children 计数、description_omitted。
- 保留当前排序与筛选语义，不因输出协议改选取口径。
- `--tree` 增加 `depth` 与 `context` 尾字段；`--full` 仅恢复详情字段，不恢复 pretty JSON。

### 5.3 `next`

```text
NEXT 2
<id> | <title> | <priority> | <parent_id_or_-> | <status>
```

- 省略 blockers/blocks/siblings_by_label；候选语义已保证前置解除。
- 需要依赖细节时运行 `kb dep ls <id>`，需要同标签关联时使用 `next --details` 作为可选逃生口。
- 保留进行中优先、待规划其次与现有 limit。

### 5.4 `stats`

```text
STATS workspace=<id> 待规划=<n> 进行中=<n> 待验收=<n> 已关闭=<n> 已废弃=<n> 无主=<n> 被阻塞=<n> 总数=<n>
```

- 默认省略 generated_at 与复算命令，避免每次调用破坏前缀；需要证据时使用 `--raw-json`。

### 5.5 `show`

```text
ISSUE <full_id>
TITLE <escaped_title>
META priority=<value> labels=<csv> parent=<id_or_-> due=<value_or_-> sort=<n>
DESC <unicode_chars>
<raw description>
STATE status=<value> owner=<value_or_-> comments=<n> updated_at=<ms>
COMMENT <full_id> <author> <ts_ms> <unicode_chars>
<raw comment preview>
```

- 默认描述窗口与评论预览沿用现有文本模式口径；`--comments all`、`--description-max-chars`、`--description-offset` 保持有效。
- 决策锁、grace、子卡进度放在 STATE 之后，属于易变尾部。
- 多 id 保持摘要块，不输出完整对象。

### 5.6 依赖

```text
BLOCKERS <open_count>/<total_count>
<id> | <status> | <resolved> | <title>
BLOCKED <open_count>/<total_count>
<id> | <status> | <resolved> | <title>
```

- 默认只列未解除边；已解除边只给计数。`--all` 恢复全部边。
- 写依赖只回执：`OK dep-add issue=<id> blocker=<id> type=<relation>`。

### 5.7 知识页

```text
PAGES 3
<id> | <slug> | <title> | <revision> | <landed>
```

- 省略 scope/workspace_id、创建/更新者、时间戳、category/domain、link/link_info；这些按需 `show --raw-json`。
- `knowledge show` 输出 PAGE、TITLE、SLUG、META、BODY 长度块、SOURCES/EVIDENCE 紧凑行；`--history` 尾追加 REV 行。

### 5.8 变更日志

```text
LOGS 1
<id> | <change_type> | <issue_id_or_-> | <title>
```

- 列表省略 body_md、workspace/origin 重复字段、时间戳、revision、legacy_source_key。
- `changelog show` 才输出 BODY 长度块。

### 5.9 决策、账号、grep 与写操作

- `decisions`：`DECISIONS <n>`，行 `id | state | issue_id | remaining_s | question`；`decision show` 稳定问题/选项在前，状态/期限尾部。
- `accounts list`：`ACCOUNTS <n>`，稳定供应商与账号标识在前，授权/额度/错误状态尾部。
- `grep`：`MATCHES <n> truncated=<bool> skipped=<n>`，行 `path:line:column:text`；耗时和内部扫描统计默认省略。
- 所有写操作只回执：`OK <action> id=<id>`，按命令追加 status、owner、commit、changelog_id、decision_id；不重复输出完整 issue/page/log 对象。

## 6. 缓存稳定性设计

- 任务/知识页的不可变内容先输出，运行状态、评论数、更新时间后输出。
- 默认不输出 generated_at、waiting_seconds、remaining_seconds 等每次调用都变化的字段；需要时通过详情命令或 `--raw-json` 获取。
- 不在 JSON/文本中插入进度、警告或成本提示到 stdout；它们继续走 stderr。
- 保持当前确定性排序，不引入随机 ID、哈希目录或时间-dependent ordering。
- 对同一对象连续调用，若只有 status/owner/comments/updated_at 变化，最长公共前缀必须覆盖 TITLE、META、DESC。
- 列表成员变化仍会使首个变化行之后失效；本设计不引入有状态增量协议。

## 7. 迁移与回滚

- 同批修改 CLI 默认渲染、`--raw-json`、skills、golden tests 与 Docs/api.md。
- skills 中 `kb ... --json | node -pe ...` 改为 agent-v1 文本或 `--raw-json` 仅在排障示例出现。
- 回滚开关：环境变量 `KB_OUTPUT=legacy` 恢复旧默认文本/JSON；`--raw-json` 始终可用。上线观察一个版本后可删除 legacy。
- 服务端无数据迁移，回滚不需要回滚数据库。

## 8. 验收

- 体量：`list-tasks` 默认输出较当前基线缩小 ≥70%；`next`、`knowledge list`、`changelog list` 缩小 ≥80%；`show` 缩小 ≥25%。
- 缓存：变异 status/owner/comment_count/updated_at，断言 TITLE/META/DESC 前缀不变；`stats` 默认不含 generated_at。
- 正确性：每类命令至少一组 golden test；转义、空列表、分页、多 id、错误退出码覆盖。
- 兼容逃生：`--raw-json` 与旧 `--json` 输出逐字节一致。
- skills：`using-agentboard`、`executing-task`、`swing-dev`、`writing-task` 不再把默认输出当 JSON 解析。
- 构建：CLI 全套测试、CLI build、BOM、lint、相关 skills 静态检查通过。

## 9. 风险与留给实现者的决定

- 文本协议解析错误：用固定头部、完整 UUID、转义规则和 golden test 控制。
- 描述/评论含分隔符或多行文本：用长度前缀块，禁止 guessed delimiter。
- `next` 省略关联信息可能增加少量后续查询：以 `dep ls` 和 `--details` 逃生，默认收益优先。
- 实现者需决定 `--details` 是全局还是命令级；推荐命令级，避免扩大全局协议。
- 实现者需决定 legacy 开关保留周期；推荐一个发布周期。

