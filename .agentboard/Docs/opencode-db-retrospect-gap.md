---
id: d21f32f8-4a11-4130-a3e5-653b70916d77
slug: opencode-db-retrospect-gap
title: "复盘数据缺口三线调研：opencode.db 收缩与遗留表迁移、kb CLI 选项矩阵、dsh-plugins DSH_HOME 事故"
revision: 1
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: infra
category: solved
landed: null
sources:
  - source_id: "file:probe_out.json"
    source_type: file
    locator: "D:/WorkSpaces/REA/.tmp-research/probe_out.json"
    captured_at: 1796695509754
    content_hash: 65464524714890b7875f0b217b33a42de5d661876a922a0fafddc7792509a4f9
  - source_id: "file:workbuddy.js"
    source_type: file
    locator: "D:/WorkSpaces/dsh-plugins/dsh-personas/src/host/workbuddy.js"
    captured_at: 1796695509754
    content_hash: ac6072ad448e262a5ec0560963bad13121079c9cce5541bf0787be1029c2fdd7
  - source_id: "file:knowledge.ts"
    source_type: file
    locator: "D:/WorkSpaces/任务看板/packages/cli/src/commands/knowledge.ts"
    captured_at: 1796695509754
    content_hash: 13cb5944560b85a48bfc908ace2802f1fdfc3fc21399c8d3d4ea8915c4c1b97f
  - source_id: "agent:swing-d-review"
    source_type: agent
    locator: swing-d-review
    captured_at: 1796695509754
    content_hash: aca71d50a281a7fbd0d9826a72e9d0bd5b0691c07011172a4869964a94494252
    snapshot: "只读调研 opencode.db（PRAGMA/count 级）、kb CLI --help 实测、dsh-plugins 垃圾文件定位与 asar 字节扫描。"
  - source_id: "issue:5dec806b-e96c-4732-8102-4dcedd84242f"
    source_type: agent
    locator: swing-d-review
    captured_at: 1796695509754
    content_hash: 7cd55cf34ac1a63ba299ddb3363a9f806105967524caa03a4f88a78fcd119992
    snapshot: "卡面 2026-12-07 复盘发现四节：opencode.db 遗留表、kb CLI 矩阵、dsh-plugins 一致性、复盘方法。"
evidence:
  - source_id: "file:probe_out.json"
    locator: "D:/WorkSpaces/REA/.tmp-research/probe_out.json:1-40"
  - source_id: "file:probe_out.json"
    locator: "D:/WorkSpaces/REA/.tmp-research/probe_out.json:pragma"
  - source_id: "file:probe_out.json"
    locator: "D:/WorkSpaces/REA/.tmp-research/probe_out.json:legacy_ids_in_session_message"
  - source_id: "file:workbuddy.js"
    locator: "D:/WorkSpaces/dsh-plugins/dsh-personas/src/host/workbuddy.js:31-35"
  - source_id: "file:knowledge.ts"
    locator: "D:/WorkSpaces/任务看板/packages/cli/src/commands/knowledge.ts:297-320"
  - source_id: "issue:5dec806b-e96c-4732-8102-4dcedd84242f"
    locator: "issue:5dec806b-e96c-4732-8102-4dcedd84242f"
  - source_id: "agent:swing-d-review"
    locator: "cmd:python .tmp-research/_scan_asar.py（app.asar 209MB 字节扫描，resolveDshHome/nonEmpty 命中均为守卫式）"
content_hash: 9b796ad30891feeb47aac14199526ef24a2e1aeb092b280d1ef0ffdab9685ff0
expires_at: null
created_at: 1796696096604
updated_at: 1796696096604
created_by: swing-d-review
updated_by: swing-d-review
change_note: ""
---

# 复盘数据缺口三线调研（opencode.db / kb CLI / dsh-plugins 一致性）

来源卡 5dec806b（2026-12-07 复盘发现），本页为只读调研后的技术结论。

## 1. opencode.db：遗留表 → session_message/session_part 迁移评估

- 库文件 `C:\Users\31633\.local\share\opencode\opencode.db`，52,065,431,552 B；journal_mode=wal，page_size=4096，page_count=12,711,287，freelist_count=12,584,282 → **空闲页 51,545,219,072 B（99.05%）**，活数据 ≈520 MB。
- 52GB 不是数据大，是删数据留下的空闲页；auto_vacuum=0（sqlite 3.40.1）下 OS 无法回收。收缩路径只有两条：① 停写窗口内 `VACUUM`（需临时空间 ≈ 活数据大小）；② `VACUUM INTO` 出新库再原子替换。dbstat 虚表不可用（`no such table: dbstat`），页级画像只能靠 pragma。
- 遗留表 `message`(2951 行/payload 153MB)、`part`(12801/30MB)：12-07 窗口 0 行，time_created 上限 1792569327033。活跃表 `session_message`(30758/61MB)、`session_part`(43308/139MB)，PK=(message_id, ordinal)，session_part 起点 1795530776231（≈2026-11-22 起）。payload 为 JSON（type/tool/state）。
- 交叉验证：session_message 内 legacy_id 与 message 表 id 重叠 2890/2951（98%）→ 遗留内容已被新表覆盖，确认无消费方后可归档 DROP（省 183MB）。
- 结论：任何按旧表写的复盘/统计脚本已查不到近期数据，须改读 session_message/session_part。其他表：kv 147 行 46MB、session_search_* 为 FTS5 影子表族、event/blob/blob_v2/session_share/permission/job/machine/workspace 等 13 张表 0 行。

## 2. kb CLI 选项矩阵（12-07 实测）

- `show`：`--mark-read`、`--comments <n|all>`（缺省 5、未读优先）、`--description-max-chars`（缺省 12000 上限 40000）、`--description-offset`；多 id 为摘要视图；不支持 `--workspace`。
- `claim/work/start`：`--request-id` 幂等、`--no-knowledge`、`--knowledge-query`、`--allow-cross-workspace`；start 返回紧凑工作包（fence/DEPS/KNOWLEDGE）。
- `release`：单卡或 `--ids-file` 批量、`--dry-run`、`--fence`；`comment`：`--stdin`、`--image` ≤5 张、`--request-id`，作者记 `agent:<KB_AGENT>`。
- `create-issue`：`--title-stdin`、`-d/--description-stdin/--file` 互斥、`--allow-empty`、`--status <待规划|待验收>`、`-p/-l/--parent/--due/--workspace`、`--request-id`。
- `done`：`--notes`、`--scope`、`--close`（待验收+关闭一步）、`--close-record --changelog-title --type 新增|修复|调整 --knowledge-page <id>`、`--design-not-advanced`；`update` 走 `--expected_updated_at` CAS。
- `decisions --issue <id>` 是跨工作区取决策详情的唯一路径（`decision <id> --workspace` 不支持）；`decisions --all` 不存在，需逐工作区循环；`stats` 一次返回五状态计数；`grep` 本地检索不读 .gitignore。
- 坑：kb 错误走 stderr，PowerShell `2>&1` 合流产生 RemoteException 噪音（不影响内容）。

## 3. dsh-plugins 垃圾文件与数据一致性

- 实况：根 `undefined/` 为目录（内含 `personas/index.json` 1,985,106B、12-08 08:01 仍在被写 + market-cache/ 结构与正常数据目录一致）；`dsh-personas/undefined/` 同构（12-06）；根 `makeNode` 0B 文件。
- 根因链（部分确认）：`dsh-personas/src/host/workbuddy.js:31-35` 的 `dshHome(env)`：`env.DSH_HOME !== undefined && env.DSH_HOME !== '' ? override : join(homedir(), '.dsh')` —— 守卫了 undefined/空串，但若 DSH_HOME 被赋成字符串 `"undefined"`，`join("undefined", "personas")` 变相对路径落到进程 cwd。真库 `C:\Users\31633\.dsh\personas\index.json`（12-08 09:31）与坏目录并行写入 → 正常/异常进程并存，异常进程 cwd=dsh-plugins。
- harness 侧已排除：app.asar（209MB）字节扫描确认核心读取点 `resolveDshHome → resolveRoot(configured, env, DSH_HOME_ENV, defaultDshHome)` 与 `nonEmpty(process.env.DSH_HOME) ?? join(homedir(),'.dsh')` 均为守卫式，bundle 内无字符串化赋值路径；dsh-harnessmm python runner 用 tempfile 临时 home；Node spawn env 值为 undefined 时该键被静默丢弃，不会产生字符串 `"undefined"`。
- **真凶未定论**：需按「写入时刻正在运行且 cwd=dsh-plugins 的进程」锁定，怀疑某个 CLI 包装器把未定义的 `${DSH_HOME}` shell 插值成字面 `"undefined"`。
- `makeNode` 名字本身不是垃圾代码：`dsh-session-tree/src/dom.js:91` 的正常函数；根目录 0B 文件是 shell 重定向事故残留。
- 卡面 12-07 记载的 changelog 重复（fc514ac2/580b4d3c 同文、同 commit 38b36c7c）与旧卡 91e73f56→8ccfc59e 替代，本次在当前 changelog 列表首页未复现，口径以卡面记载为准。

## 4. 方法坑

- context-insights jsonl 的 `tools[]` 是清单不是调用计数，不可用于统计调用次数。
- `ELECTRON_RUN_AS_NODE=1` 下 `fs.readFileSync` 直读 asar 报 ENOENT（asar 协议限制）；用 Python 字节扫描 asar 文件体可行。
- opencode.db 这类大库画像用 `PRAGMA`（page_count/freelist_count/journal_mode）+ 定点 count，不要全表扫描。
