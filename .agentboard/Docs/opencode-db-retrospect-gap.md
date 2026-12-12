---
id: d21f32f8-4a11-4130-a3e5-653b70916d77
slug: opencode-db-retrospect-gap
title: "复盘数据缺口三线调研：opencode.db 收缩与遗留表迁移、kb CLI 选项矩阵、dsh-plugins DSH_HOME 事故"
revision: 2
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
content_hash: f042dfa609565a91541434d4997bd5c58c226364382b4886c9a3b301d672743a
expires_at: null
created_at: 1796696096604
updated_at: 1796698361789
created_by: swing-d-review
updated_by: swing-d-review
change_note: ""
---

# 复盘数据缺口三线调研（opencode.db / kb CLI / dsh-plugins 一致性）

来源卡 5dec806b（2026-12-07 复盘发现），本页为只读调研后的技术结论。12-08 第二轮修订：补 DSH_HOME=undefined 事故溯源（第 1–4 轮交叉取证）。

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
- `create-issue`：`--title-stdin`、`-d/--description-stdin/--file`、`--parent`、`--labels`、`--priority`；`dep add/del` 用完整 UUID 建/删依赖边；`list-tasks` 支持 `--all-status --raw-json`。
- `knowledge`：`create`（`--category` design|solved|pinned|open + `--domain` 必填 + `--landed`）、`revise`（CAS：`--expected-revision`）、`show`、`list`（`--scope` 必填）。
- `changelog`：`create --workspace <id|名> --type 新增|修复|调整 --stdin`。
- 已知坑：`kb.cmd` shim 会把参数里的 `|` 当管道拆参（假错 `'D:\Program' is not recognized`、exit 255 碎片执行）；中文标题经 PowerShell 管道传 `--title-stdin` 报 U+FFFD，须 bash `cat |` 或 python subprocess `input=utf-8` 直传；MCP `ask_decision` 假成功不落库禁用；决策只能挂待规划/无主卡。

## 3. dsh-plugins DSH_HOME="undefined" 事故与数据一致性

- 事实：`D:\WorkSpaces\dsh-plugins\undefined\` 目录被创建（created 12-07 18:10:22），root `index.json`（1,985,106 B）lastWrite 12-08 08:01:51，`undefined\personas\index.json` lastWrite 12-08 09:34:27，另有 market-cache。
- 机理：字面目录名 `"undefined"` = 某处把未定义变量 `String(undefined)` 拼进了 DSH_HOME 相关路径，产物被当成 DSH 家目录使用（index.json/personas 缓存均为该插件链路的真实产物）。
- 溯源（12-08 四轮交叉取证，全部只读）：计划任务、Run 注册表键、shell:startup 自启文件夹、存活 node 进程 cmdline、PowerShell History、`.dsh` 全部配置/插件清单——均无 DSH_HOME=undefined 的持久来源；`.dsh` 中 DSH_HOME 仅出现在文档描述文本。
- 时间窗交叉：08:01:51 根层写入时 `.dsh\sessions` 无任何目录活动 → 根层写入者不在任何 DSH 会话内；09:31-09:34 存在 DSH 会话（session-50912ebb，工作区 --D-WorkSpaces-三亚学院-）且同窗有 dsh-personas 正常编辑（src\client.js 09:32:15、test\client.test.mjs 09:32:35、lib\client.js 09:32:47）→ 嵌套层写入者高度可能是 dsh-personas 测试/客户端代码路径在 DSH 插件宿主 env 下运行时产生。
- 结论：**字面 "undefined" 只存在于某个进程的内存 env**（test\personas.test.mjs 式的实验赋值，或某脚本内 `env.DSH_HOME = undefined` 被 String() 化），非持久配置、非计划任务、非自启项。根治在代码层：dsh-personas 等 DSH_HOME 消费方需在入口断言 `DSH_HOME` 已定义（`if (!process.env.DSH_HOME) throw` 或给默认回退 `~/.dsh`），防御该类字面拼接；目录本身可整删（内容为缓存产物）。
- 验证方法：删除 `undefined\` 后观察是否再生；若再生，用 Process Monitor（Path 过滤 `undefined`）抓写入者 PID 与 cmdline，一次定位。

## 4. 复盘数据缺口清单（合并三线）

- opencode.db 复盘脚本若读 message/part 旧表则数据缺失 → 改读 session_message/session_part（12-07 起活跃）。
- kb CLI 决策与跨工作区操作的选项矩阵已补齐（见第 2 节），复盘流程可直接引用。
- dsh-plugins 一致性根因在 DSH_HOME 消费方缺入口校验，非存储层损坏；修复归属 dsh-personas 插件维护方，本卡只沉淀结论不改代码。
