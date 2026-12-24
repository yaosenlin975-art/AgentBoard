# CLI 与安装行为

来源标记含义见 `../SKILL.md` 第 0 节。历史命令帮助与隔离安装记录来自 `codex-cli 0.177.4` `[实测:CLI]`；2026-12-20 本机当前二进制为 `C:\Program Files\WindowsApps\OpenAI.Codex_26.1212.2500.0_x64__2p2nqsd0c76g0\app\resources\codex.exe`，`codex --version` = `0.178.0-alpha.5`，只读核对未执行插件安装 `[实测:LIVE]`。

## 1. 命令全集

`codex plugin` 子命令只有四个：`add`、`list`、`marketplace`、`remove` `[实测:CLI]`。

### `codex plugin marketplace`

| 命令 | 说明 |
|---|---|
| `add <SOURCE>` | SOURCE 可以是本地路径、`owner/repo`、`owner/repo@ref`、HTTPS Git URL、SSH Git URL |
| `add --ref <REF>` | Git 源要固定的 ref |
| `add --sparse <PATH>` | 稀疏检出路径，**可重复**；仅对 Git 源有效 |
| `add --json` | 输出 JSON |
| `list [--json]` | 列出 Codex 正在考虑的 marketplace 及其 root，含本地默认 marketplace 与已配置快照 |
| `upgrade [MARKETPLACE_NAME]` | 刷新已配置的 Git marketplace 快照；省略名字则升级全部 Git marketplace |
| `remove <MARKETPLACE_NAME>` | 按名字移除已配置的 marketplace 源 |

### `codex plugin`

| 命令 | 说明 |
|---|---|
| `add <PLUGIN[@MARKETPLACE]>` | 安装；也可用 `-m/--marketplace <MARKETPLACE>` |
| `add --json` | 输出安装结果 JSON |
| `list [--available] [--json] [-m <MARKETPLACE>]` | 列出插件；`--available` 在 JSON 里带上未安装的 marketplace 插件 |
| `remove <PLUGIN[@MARKETPLACE]>` | 卸载并删除本地缓存；`--json` |

所有 `codex plugin*` 子命令都接受全局 `--enable <FEATURE>` / `--disable <FEATURE>`（可重复）`[实测:CLI]`。

`codex plugin list --available --json` 的 `available[]` 条目带 `installed` / `enabled` / `version` `[实测:LAB]`。

`codex.exe` 字符串表里出现 `pluginId marketplaceName version installedPath authPolicy installed source marketplaceSource installPolicy remote id path git url ref sha git-subdir npm package registry sourceType available` `[实测:BIN]`；据此推断安装/列表结果里还有 `pluginId`、`installedPath`、`authPolicy`、`marketplaceSource`、`installPolicy` 等字段 `[推断]`。

## 2. 功能开关

`codex features list` 实跑 `[实测:CLI]`：

| feature | 状态 | 默认 |
|---|---|---|
| `plugins` | stable | true |
| `remote_plugin` | stable | true |
| `plugin_sharing` | stable | true |
| `hooks` | stable | true |
| `apps` | stable | true |
| `artifact` | under development | false |
| `enable_mcp_apps` | under development | false |

hooks 的关闭方式：`[features] hooks = false`；`codex_hooks` 是已弃用别名 `[文档:DOC-HOOKS]`。

`codex features enable <FEATURE>` / `codex features disable <FEATURE>` 直接写 `config.toml` 的 `[features]` 段：`codex features enable enable_mcp_apps` 写入 `enable_mcp_apps = true`，随后 `codex features list` 该行变为 `true` `[实测:SKLAB]`。未知名报错 `Error: Unknown feature flag: <名>`，exit 1；`codex features list --enable <未知名>` 同样报错 `[实测:SKLAB]`。

## 3. 安装行为（隔离 `CODEX_HOME` 实测）

`[实测:LAB]`：

- 整包复制到 `<CODEX_HOME>/plugins/cache/<marketplace>/<name>/<version>/`。
- 不重命名、不压缩、无校验；安装后 `plugin.json` 字节数与源一致。
- 自动往 `config.toml` 追加 `[plugins."<name>@<mk>"]` + `enabled = true`。

本机真实缓存布局 `[实测:CACHE]`：

```
C:\Users\31633\.codex\plugins\cache\
├── openai-bundled\
│   ├── browser\26.1209.41427
│   ├── chrome\26.1209.41427
│   ├── chrome\latest
│   ├── codex-app-tools\26.1209.41427
│   ├── computer-use\26.1209.41427
│   ├── unified-computer-use\26.1209.41427
│   └── visualize\1.0.132
└── openai-primary-runtime\
    ├── documents\26.1210.11222
    ├── pdf\26.1210.11222
    ├── presentations\26.1210.11222
    ├── spreadsheets\26.1210.11222
    └── template-creator\26.1210.11222
```

官方文档说本地插件的 `$VERSION` 是 `local`，路径为 `~/.codex/plugins/cache/$MARKETPLACE_NAME/$PLUGIN_NAME/$VERSION/`，并从该缓存路径加载而不是直接从 marketplace entry 加载 `[文档:DOC-BUILD]`。本机 bundled/runtime 用的是真实版本号，另有 `chrome/latest`。隔离 lab 里本地 marketplace 安装落在**清单 `version`**（实测 `probe-b` 0.2.0 → `…\plugins\cache\probe-mp\probe-b\0.2.0`），不是 `local` `[实测:SKLAB]`。

### 3.1 marketplace 注册与缓存快照 `[实测:SKLAB]`

- `codex plugin marketplace add <本地路径>` 只注册源目录，不拷贝文件：输出 `Installed marketplace root: <源目录>`；`codex plugin marketplace list --json` 的 `root` 是源目录；`codex plugin list --json` 的 `marketplaceSource.source` 是源目录，`source.path` 是源目录里的插件目录。
- `codex plugin add` 复制整包到 `$CODEX_HOME/plugins/cache/<marketplace>/<name>/<version>/`，并追加 `[plugins."<name>@<mk>"] enabled = true`。
- 缓存是快照：改源目录后缓存内容不变，`codex plugin list` 不刷新。
- 对已安装插件重跑 `codex plugin add <id>` 会重新同步（exit 0，打印 `Added plugin …` 与 `Installed plugin root: …`）。
- `codex plugin remove <id>` 删除缓存目录；`[hooks.state.<key>]` 的信任记录保留。

### 3.2 `CODEX_HOME` 落在系统临时目录时的告警 `[实测:SKLAB]`

每条 codex 命令都打：

```
WARNING: proceeding, even though we could not create PATH aliases: Cannot create Codex helper binaries because CODEX_HOME resolves to "<路径>" under the system temporary directory "<TEMP>". Set CODEX_HOME to an existing writable directory outside the system temporary directory.
```

功能不受影响，命令照常执行。

## 4. config.toml 里的插件配置

本机 11 条 `[plugins."<name>@<mk>"]`，每条**只有 `enabled`** `[实测:CFG]`：

```toml
[plugins."codex-app-tools@openai-bundled"]
enabled = true
```

`[marketplaces.*]` 层 `[实测:CFG]`：

```toml
[marketplaces.openai-bundled]
source_type = "local"
source = '\\?\C:\Users\31633\.codex\.tmp\bundled-marketplaces\openai-bundled'
```

`source_type` 只有 `git` 与 `local` `[实测:LAB]`。

项目级开关：repo marketplace 里的插件用项目 `.codex/config.toml` 的 `[plugins."my-plugin@local-repo"] enabled = true|false` 控制 `[文档:DOC-BUILD]`。Codex 只在受信任项目里加载项目 `.codex/config.toml` `[文档:DOC-BUILD]`。

二进制 `PluginConfig` 结构另含 `remote_plugin_id`、`release_id`、`auto_provision`、`mcp_servers`、`apps`、`ema_auth`、`enabled_tools`、`disabled_tools`；本机 config.toml 未出现，官方文档未覆盖 `[实测:LAB]`；`codex.exe` 字符串表含 `remote_plugin_id`、`auto_provision`、`ema_auth` `[实测:BIN]`，语义 `[未验证]`。

## 5. plugin.lock.json

- 是可选的供应链锁定文件；**Codex 运行时不读它** `[实测:LAB]`。
- `codex.exe` 0.177.4 字符串表中没有 `plugin.lock.json` `[实测:BIN]`。
- 本机 120 个 curated 插件里 3 个带 `plugin.lock.json` `[实测:CUR]`。
- 桌面端是否读取 `[未验证]`。

## 6. `~/.codex/.tmp/plugins` 不是 marketplace

- 是 `https://github.com/openai/plugins.git` 的 shallow clone，`plugins.sha` = `82fd64bc…` `[实测:LAB]`。
- 由 `codex.plugins.startup_sync` 维护（git → GitHub HTTP → export archive 三级回退）`[实测:LAB]`。
- 根下 `.agents/plugins/marketplace.json` 的 `name` 是 `openai-curated`，`plugins` 有 120 条，`source.source` 全是 `local` `[实测:CUR]`。
- 它**不是已配置的 marketplace**；`codex plugin marketplace list` 里的本地 marketplace 是 `openai-bundled` 与 `openai-primary-runtime` `[实测:CFG]`。

## 7. 其他宿主入口

- Codex CLI 里输入 `/plugins` 打开插件浏览器，按 marketplace 分组，可安装/卸载、按空格启用或停用 `[文档:DOC-PLG]`。
- IDE 扩展不支持插件 `[文档:DOC-PLG]`。
- 管理员可在系统 `config.toml` 或云管配置里定义 local / Git marketplace，用同一 catalog 格式 `[文档:DOC-BUILD]`。
- 工作区管理员可通过 `requirements.toml` 的 `features.plugin_sharing = false` 关闭工作区插件发布 `[文档:DOC-BUILD]`。

## 8. 代理导致的安装挂起 `[未验证]`

开着系统代理（WinINET `ProxyEnable=1` / `ProxyServer=127.0.0.1:<port>`）时，`codex plugin add` / `codex plugin marketplace add` 可能卡在网络请求上不返回。隔离 lab 里没能复现：本地源 `marketplace add` / `plugin add` 不走网络、1 秒内返回；同一代理下 `codex exec` 能连到 `chatgpt.com` 并拿到 401，没有挂起。规避配方：

```powershell
$env:NO_PROXY = '*'
$env:HTTP_PROXY = ''
$env:HTTPS_PROXY = ''
$env:ALL_PROXY = ''
codex plugin marketplace add <本地路径>
```
