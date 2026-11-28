# 工作区与 Git 收尾

## 工作区绑定

- 主路径 `kb list-spaces --current`；需要结构化字段时加 `--raw-json`，响应为 `{items,next_offset}`，单条命中。
- 兜底 `kb list-spaces`，把每个 path 与 cwd 解成实体路径后比较：统一分隔符、去尾分隔符、Windows 大小写不敏感。
- cwd 在某个根之下时取最长前缀；同时命中多个不同根或不属于任何工作区即停手。
- 跨区任何写入都要先说明目标工作区、路径与数据影响，并取得当轮授权。

## 占用与依赖

- claim 是排他事务；409 不重试同一卡。
- `release` 只释放自己的占用；强制释放只按用户当轮明确授权执行。
- blocker 到「待验收 / 已关闭」即解除。不得用 `dep rm` 解锁被阻塞卡。
- 被占用卡不能新增 blocker，先结束或释放占用。

## done 时的提交范围

- `kb done --scope <path>` 只提交声明的业务路径和 `.agentboard` 快照；逐条重复传 `--scope`。
- `--board-only` 只提交看板快照；`--all` 才纳入全部 dirty 文件。
- 运行中的 `.agentboard/agentboard.db`、WAL/SHM、附件本体、会话正文不进 Git；大库只同步文本快照，不用 LFS。
- 合并后本地库存在即以本地库为准；只有本地库缺失才校验并导入快照。
- 不得手动 `git commit` 兜底；提交信息必须带本卡 UUID。

## done 返回

- 状态必须回读为 `待验收`，占用为空。
- `git_commit.status=not-committed` 且原因在 `NO_BASELINE / COMMIT_FAILED / ZERO_HIT / NO_SCOPE / PARALLEL_UNDECLARED` 时，done 已生效但 CLI 退出 5；按 stderr 补救，不重跑 done。`done --close` 遇此跳过 close，同样退出 5。
- agent-v1 回执行带 `pending=<n|->`（卡外脏文件计数）；`git_commit.note` 非空时输出 `COMMIT_NOTE <码点数>` 长度块——claim 前已脏文件被强制提交的清单因此可见。
- `--fence <n>` 可显式传 fence（done / finish / fail / release），优先于本地 claim 文件；`--ids-file` 批量路径不接受该选项。
- `--close-record` 的 changelog 已创建而 done 请求被 4xx 拒绝时自动删除该日志（stderr「close-record 已回滚」）；done 无响应或 5xx 时日志保留并给手工删除命令。
- `unavailable` 只警告，退出 0。
- `--scope` 零命中通常表示路径没改或参数被拆；按评论中给出的补救命令核对。

## 跨工作区与占用文件

- 非 GET 的 `/api/issues*` 请求自动带 `X-AgentBoard-CWD-Workspace` 头；卡属于别的工作区且未带 `--allow-cross-workspace` 时服务端 409 `CROSS_WORKSPACE_WRITE`、零写入。跨区写只在用户当轮授权后加全局 `--allow-cross-workspace`。
- claim fence 文件落 `<工作区根>/.agentboard/claims/<issueId>.json`，被根 `.gitignore` 忽略、不进 git；读取时校验文件内 `agent_id` 与当前 `KB_AGENT` 一致。

## 变更日志门禁

以下任一放行：

- 先 `kb changelog create --issue <本卡 UUID>`，再 done；
- `kb done --close-record --changelog-title ... --type ...`；
- 确认无用户可见变更，传 `--no-changelog`。

缺省时服务端返回 400 `CHANGELOG_ACK_REQUIRED`，done 不执行。

## 设计与 Git

设计页首次落库发生在拆卡前，必须立即提交 `.agentboard/Docs/<slug>.md` 和项目设计稿；提交信息带 page id。`.index.json` 是可重建索引，不提交。
