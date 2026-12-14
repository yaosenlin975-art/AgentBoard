# agentboard-lease-keeper（Codex 插件）

会话期间用 `kb heartbeat --all --watch` 给本机持有的看板占用续租；会话结束时写停止文件，watcher 优雅退出并释放**它自己成功续租过**的占用。逻辑全部复用 AgentBoard 的 `kb` CLI，本插件只有 `scripts/lease-keeper.mjs` 一个薄脚本。

## 前置条件

- `kb` 在 `PATH` 上（或用 `KB_CLI` 环境变量指向可执行文件），且**包含 `kb heartbeat` 子命令**（即本仓库 `packages/cli` 的本次改动已构建/安装）。
- `KB_AGENT` 与 `kb claim` 时一致（保活按身份过滤本地 `.agentboard/claims` 记录）。
- 旧版 `kb`（无 `heartbeat` 子命令）下保活会立刻失败退出，**不影响会话**；占用由服务端「租约到期 + 15 分钟宽限期」周期扫描兜底。

## 文件

| 路径 | 作用 |
| --- | --- |
| `.codex-plugin/plugin.json` | 插件清单（`skills` + 默认发现 `hooks/hooks.json`） |
| `hooks/hooks.json` | `SessionStart`/`SubagentStart` → `start`；`SubagentStop`/`Stop`/`SessionEnd` → `stop`（SessionEnd timeout ≤3 秒） |
| `scripts/lease-keeper.mjs` | 拉起 / 停止 `kb heartbeat --watch`（detached + 停止文件） |
| `skills/agentboard-lease-keeper/SKILL.md` | 占用/租约口径与常用命令 |

## 注册（**本仓库不代劳**，由后续代理统一执行）

```powershell
codex plugin marketplace add D:\WorkSpaces\任务看板\codex-plugins
codex plugin add agentboard-lease-keeper@agentboard-local
```

安装后插件 hook 默认**不受信任**、不会执行：需在 `Settings > Hooks`（或 CLI `/hooks`）审阅并信任 `agentboard-lease-keeper@agentboard-local:hooks/hooks.json` 的 `session_start` / `subagent_start` / `subagent_stop` / `stop` / `session_end` 五条；信任记录落在 `$CODEX_HOME/config.toml` 的 `[hooks.state.*]`。

## 行为与风险

- `start` 在会话 `cwd` 拉起 watcher；同一 `session_id`（子代理另带 `agent_id`）重复触发不会重复拉起（状态文件记 pid）。
- `SubagentStop` 只停本子代理的 watcher（`session_id` 是父会话 id，状态文件用 `session_id_agent_id` 区分）。
- `SessionEnd` hook 超时上限 3 秒；`stop` 先同步写停止文件，watcher 随后在 1 秒内自行退出，hook 超时不影响释放。
- `stop` 只写停止文件，不 kill 进程；watcher 在 1 秒内检测到并按「退出释放」收尾。
- 保活失败、kb 不可用、看板服务不可达都只写 stderr，不阻断会话。
