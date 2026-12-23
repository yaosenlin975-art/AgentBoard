# 未验证项

来源标记含义见 `../SKILL.md` 第 0 节。下列各项**不得当结论使用**；要用先自己验一遍。

| # | 未验证项 | 现有线索 | 验证方法 |
|---|---|---|---|
| 1 | 可移植 Agent Plugins 格式（根 `plugin.json` + `extensions.com.openai` + 根 `mcp.json`）能否在本机 Codex 0.177.4 安装运行 | 官方文档主推 `[文档:DOC-BUILD]`；本机 132 个插件全是兼容布局 `[实测:CUR/BUN/PRT]` | 隔离 `CODEX_HOME` 里造一个根 `plugin.json` 包，走 `marketplace add` + `plugin add` |
| 2 | marketplace entry 的 `source.source` 取值是 `url` 还是 `git` | 文档写 `url` / `git-subdir` `[文档:DOC-BUILD]`；任务记录写 `local`/`git`/`npm` `[实测:LAB]`；二进制字符串表含 `git url git-subdir npm` `[实测:BIN]` | 造一个 git 源 marketplace entry，`marketplace add` + `plugin list --available` |
| 3 | `plugins.<plugin>.mcp_servers.*` 的 key 是否带 `@marketplace` | 官方示例用 `plugins."my-plugin".mcp_servers.docs` `[文档:DOC-BUILD]`；本机 `[plugins."<name>@<mk>"]` 都带 `[实测:CFG]` | 装一个带 MCP 的插件，写两种 key 看哪种生效 |
| 4 | 插件根 `hooks.json`（非 `hooks/hooks.json`）是否被默认发现 | 文档只说默认发现 `hooks/hooks.json` `[文档:DOC-HOOKS]`；`figma` 把 `hooks.json` 放根且清单无 `hooks` 字段 `[实测:CUR]` | 隔离环境造根 `hooks.json`，`hooks/list` 看是否出现 |
| 5 | 内联 hooks 的信任 key `<source>` 段长什么样 | 实测 key 来自文件路径 `labplug@labmp:hooks/hooks.json:session_start:0:0` `[实测:LAB]` | 装一个内联 hooks 的插件，`hooks/list` 读 `key` |
| 6 | `$CODEX_HOME/.hook-trust/<64hex>` 文件名的推导规则 | 文件内容是当前第二段指纹，由 Codex 在首次 `trusted` 时自动写 `[实测:TIE]`；对 key、sourcePath、插件根、文件字节做 sha256 都不匹配 `[实测:SKLAB]`；两段 hash 都变时文件名不变；同一 key 在不同 `CODEX_HOME`、不同插件安装绝对路径下文件名不同；文件必须 UTF-8 无 BOM，带 BOM 读成不匹配 `[实测:TIE]` | 换不同 pluginId / 路径多做几组，归纳输入 |
| 7 | `clear` / `compact` / `fork` / subagent start 是否触发 SessionStart | `codex exec`（`startup`）与 `codex exec resume`（`resume`）已实测；app-server `thread/start` 不触发 `[实测:SKLAB]` | 隔离环境跑 `codex exec resume` 以外的入口，hook 落盘读 `source` |
| 8 | MCP Apps 面板在桌面端是否实际渲染 | `enable_mcp_apps` 默认 false；渲染层读 `ui.resourceUri` / `openai/outputTemplate` 并期望 `ui/initialize` 握手 `[实测:HOST]`；app-server 侧资源与 `_meta` 都能取到 `[实测:SKLAB]` | 桌面端开 `enable_mcp_apps` 装面板插件，看面板是否出现 |
| 9 | `_meta.ui.csp` 的 `connectDomains` / `resourceDomains` 为空数组时，面板内联脚本与外链资源是否被放行 | 面板样例用空数组 `[实测:SKLAB]`；渲染层有 CSP 配置项 `[实测:HOST]` | 面板里放外链脚本与 `fetch`，看是否被拦 |
| 10 | 面板内 `tools/call` 是否受 `.mcp.json` 的 `approval_mode` 约束 | 面板走 `tools/call` 调工具 `[实测:SKLAB]`；`.mcp.json` 支持 `tools.<name>.approval_mode` `[实测:LAB]` | 面板调一个 `approval_mode: "prompt"` 的工具，看是否弹审批 |
| 11 | `text/html+skybridge` 与 `text/x-dil;profile=mcp-app` 的用途 | 渲染层接受的 mimeType 列表含这两个 `[实测:HOST]` | 造对应资源看渲染层行为 |
| 12 | 系统代理导致 `codex plugin add` / `marketplace add` 挂起 | 隔离 lab 里本地源不走网络、`codex exec` 在同一代理下能连 `chatgpt.com` 拿 401，没复现挂起 | 挂代理后 `marketplace add` 一个 Git 源，观察是否卡住 |
| 13 | `bundledContentVariant` 的作用 | 只在 `openai-bundled/visualize` 出现，值 `"live-disabled"` `[实测:BUN]`；`codex.exe` 字符串表无该字符串 `[实测:BIN]` | 对比带/不带该字段的安装行为 |
| 14 | `CODEX_ELECTRON_USER_DATA_PATH` 对 ProcessSingleton 锁键的影响 | app.asar 里出现 8 次（`early-bootstrap-719` 读取）`[实测:LAB]` | 设该变量起第二个实例，看是否与主实例撞锁 |
| 15 | `plugin.lock.json` 是否被桌面端读取 | CLI 运行时不读 `[实测:LAB]`；`codex.exe` 字符串表无该字符串 `[实测:BIN]` | 桌面端安装带 lock 的插件，改 lock 看行为 |
| 16 | 保留 marketplace 名在桌面端是否同样拒绝 | CLI 报 `marketplace ? is reserved and cannot be added from this source` `[实测:LAB]` | 桌面端 Plugins Directory 里尝试添加同名 marketplace |
| 17 | `PluginConfig` 里本机未出现的字段语义：`remote_plugin_id`、`release_id`、`auto_provision`、`mcp_servers`、`apps`、`ema_auth`、`enabled_tools`、`disabled_tools` | 本机 config.toml 只有 `enabled` `[实测:CFG]`；官方文档未覆盖；字符串表含 `remote_plugin_id`、`auto_provision`、`ema_auth` `[实测:BIN]` | 查 `openai/codex` 源码里的 `PluginConfig` |
| 18 | 公开提交字段（`review`、`publication`、`id`、`onboardingSkill`、`brandColorDark`、`composerIconDark`）在本机的行为 | 仅文档 `[文档:DOC-SUB]`；本机 132 个插件都没出现 `[实测:CUR/BUN/PRT]` | 造带这些字段的包，看本地校验是否接受 |
| 19 | 插件概述文档提到的 "Browser extensions" 部件对应什么清单字段 | `[文档:DOC-PLG]`；本机清单无对应字段 `[实测:CUR]` | 查 `openai/plugins` 仓库里的浏览器扩展插件样本 |
| 20 | 插件 hook 在 Codex Cloud / 云编排 Work 里的可用性 | 文档说插件 hook 在云编排 Work 不支持 `[文档:DOC-PLG]` | 无本地验证手段 |
| 21 | `~/.codex/.tmp/plugins` 的 `startup_sync` 三级回退在断网下的实际表现 | 任务记录 `[实测:LAB]` | 断网启动 Codex 看日志 |

## 当前环境只读核对（2026-12-20）

- 当前二进制为 `C:\Program Files\WindowsApps\OpenAI.Codex_26.1212.2500.0_x64__2p2nqsd0c76g0\app\resources\codex.exe`，`codex --version` = `0.178.0-alpha.5` `[实测:LIVE]`。
- 真实 `codex plugin list --json` 仅列出 11 个官方插件；`codex-personas`、`codex-command-clear`、`codex-env-board`、`codex-rea-inject` 与 `agentboard-lease-keeper` 均未列出。该命令未安装、未改真实 `config.toml` `[实测:LIVE]`。
- `D:\WorkSpaces\任务看板\codex-plugins\plugins\agentboard-lease-keeper` 源目录存在，但真实注册与 hook 信任均未验证；不要把源文件或历史测试写成已上线。
- AgentBoard `GET http://127.0.0.1:8787/api/version` 返回 server `0.1.0`，未提供 `leaseExpirySweep` ticker 状态；服务可达不等于 ticker 已部署 `[实测:AB-LIVE]`。
- 面板、插件 hook、role/工具 allow-list/技能可见性在当前桌面版本的真实行为仍需独立验收；隔离 `app-server` 协议结果不得代替桌面 UI 结果。
