---
name: codex-plugin-dev
description: 开发、调试与排查 Codex 插件——plugin.json 清单与 marketplace.json、skills/MCP/apps/hooks/commands/agents 六种能力载体、MCP Apps 面板、codex plugin CLI 与安装行为、hook 信任门、桌面端 CDP 前端注入。当任务要写或改 Codex 插件清单与 marketplace、注册/安装/卸载插件、插件 hook 不触发、判断插件能否提供 UI 面板或沙箱权限、给桌面端前端做注入时使用。
---

# Codex 插件开发

本技能只写已验证的工程事实。每条结论都带来源标记；标 `[未验证]` 的项不得当结论使用。

## 0. 证据约定

| 标记 | 含义 |
|---|---|
| `[实测:<key>]` | 真机验证过，`<key>` 见来源表 |
| `[文档:<key>]` | 官方文档明文，`<key>` 见来源表 |
| `[推断]` | 由已验证事实推导，未直接验证 |
| `[未验证]` | 无证据 |

| key | 来源 |
|---|---|
| `BIN` | `C:\Program Files\WindowsApps\OpenAI.Codex_26.1209.5187.0_x64__2p2nqsd0c76g0\app\resources\codex.exe`（codex-cli 0.177.4，字符串检索） |
| `CUR` | `C:\Users\31633\.codex\.tmp\plugins\plugins\`（`openai/plugins.git` shallow clone，120 个 curated 插件） |
| `BUN` | `C:\Users\31633\.codex\.tmp\bundled-marketplaces\openai-bundled\plugins\`（7 个） |
| `PRT` | `C:\Users\31633\.cache\codex-runtimes\codex-primary-runtime\plugins\openai-primary-runtime\plugins\`（5 个） |
| `CFG` | `C:\Users\31633\.codex\config.toml` |
| `CACHE` | `C:\Users\31633\.codex\plugins\cache\` |
| `CLI` | `codex plugin … --help`、`codex features list` 实跑输出 |
| `LAB` | 隔离 `CODEX_HOME` 与独立桌面实例的一手实测记录（编写本技能时的任务记录，未在本机重跑） |
| `SKLAB` | 隔离 lab `%TEMP%\codex-skill-lab`：探针 marketplace `probe-mp`（`plugin-a`/`plugin-b`）+ `codex app-server` JSON-RPC + `codex exec`；`CODEX_HOME` 隔离在 lab 内，未用真实凭据 |
| `TIE` | 信任门裁决实测：全新隔离 `CODEX_HOME`，探针插件 `probe-b@probe-mp`，8 格矩阵，每格从干净状态开始；本轮已复核 |
| `HOST` | `C:\Program Files\WindowsApps\OpenAI.Codex_26.1209.5187.0_x64__2p2nqsd0c76g0\app\resources\webview.asar`（桌面端渲染层，字符串检索） |
| `LIVE` | 2026-12-20 本机只读核对：`C:\Program Files\WindowsApps\OpenAI.Codex_26.1212.2500.0_x64__2p2nqsd0c76g0\app\resources\codex.exe`，`codex --version` = `0.178.0-alpha.5`；未安装自制插件，未改真实 `CODEX_HOME` |
| `AB-LIVE` | 2026-12-20 本机只读核对：AgentBoard server `0.1.0` 的运行命令指向安装版 `D:\Program Files\AgentBoard\apps\server\dist\index.js`；该文件导入 `startLeaseExpirySweep` 且安装版含 sweep/release 实现；进程 PID `36208` 正运行。版本接口无 tick 指标；本轮未观察新一轮扫描 |
| `DOC-BUILD` | https://developers.openai.com/codex/plugins/build |
| `DOC-HOOKS` | https://developers.openai.com/codex/hooks |
| `DOC-SUB` | https://developers.openai.com/plugins/deploy/submission |
| `DOC-PLG` | https://developers.openai.com/codex/plugins |

## 1. 先看这五条硬边界

1. **清单里没有权限字段。** `plugin.json` 不存在 `permissions`、`env`、`dependencies`、`sandbox`、`ui`、`panel`、`iframe` `[实测:CUR]`。`interface.capabilities` 是商店展示标签，不是执行沙箱授权；取值不校验，未知值 `BogusCapability` 也能 `plugin add` 成功，并原样出现在 app-server `plugin/installed` 的 `interface.capabilities` 里 `[实测:SKLAB]`；本机 132 个已装插件的取值只有 `Write`/`Interactive`/`Read` `[实测:CUR]`。实际执行受宿主沙箱与审批策略约束 `[文档:DOC-PLG]`。
2. **插件 UI 有两条路，清单都没有字段。** 插件自带面板走 MCP Apps：MCP server 在 `resources/list` 提供 `mimeType: "text/html;profile=mcp-app"` 的 `ui://…` 资源，面板工具的 `_meta` 挂 `ui.resourceUri` 与 `openai/outputTemplate`，桌面端渲染层具备读取这些字段的路径 `[实测:SKLAB]` `[实测:HOST]`；隔离 `app-server` 能读到资源不等于真实桌面端已渲染，桌面端实际渲染、内联脚本 CSP、面板 `tools/call` 审批仍标 `[未验证]`。默认 `enable_mcp_apps=false`，用 `codex features enable enable_mcp_apps` 打开 `[实测:CLI]`。改宿主自带前端才用 CDP 注入（第 7 节）。宿主侧机制另有 visualize 技能的 `visualize{"path":"<abs>"}` 引用标签与 artifact session `[实测:LAB]`。`figma` 插件带 `ui/figma-workbench.html`，清单不引用它，其 README 称 `ui/` 是示例约定目录 `[实测:CUR]`。
3. **`apps` 连接器不含实现。** `"apps": "./.app.json"` 只是指向已注册的远程 ChatGPT 连接器 `[实测:CUR]`。
4. **插件 hook 默认不跑。** 安装或启用插件不会自动信任其 hook，未信任一律跳过 `[实测:LAB]` `[文档:DOC-HOOKS]`。
5. **桌面端前端未开源。** `openai/codex` 仓库（Apache-2.0）只含 CLI `[文档:DOC-PLG]`；改前端只能走 CDP 注入，见第 7 节。当前桌面包为 `26.1212.2500.0`、CLI `0.178.0-alpha.5` `[实测:LIVE]`；旧 `0.177.4` 的隔离实验不得直接当作当前桌面验证。

## 2. 清单与 marketplace

详细字段表、频次与官方差异见 `references/manifest-and-marketplace.md`。要点：

- 清单：`<plugin>/.codex-plugin/plugin.json` `[实测:CUR]`。官方文档现在把根 `plugin.json` + `extensions.com.openai` + 根 `mcp.json` 称为可移植格式，`.codex-plugin/plugin.json` 是兼容回退 `[文档:DOC-BUILD]`；本机 132 个插件全部是兼容布局 `[实测:CUR/BUN/PRT]`。
- marketplace 索引：`<marketplace-root>/.agents/plugins/marketplace.json`；其他可识别路径 `.agents/plugins/api_marketplace.json`、`.claude-plugin/marketplace.json`、`.cursor-plugin/marketplace.json`，都不存在时报 `marketplace root does not contain a supported manifest` `[实测:LAB]` `[实测:BIN]`。
- 命名：`name` 为 kebab-case、≤64 字符，**必须等于 marketplace entry 的 `name`；文件夹名不参与校验** `[实测:SKLAB]`。manifest `probe-a-manifest` + entry `probe-a-entry`（文件夹 `plugin-a`）安装失败，exit 1，报 ``Error: plugin.json name `probe-a-manifest` does not match marketplace plugin name `probe-a-entry` ``；manifest = entry = `probe-b`（文件夹 `plugin-b`）安装成功 `[实测:SKLAB]`。
- 保留 marketplace 名：`openai-bundled`、`openai-bundled-alpha`、`openai-primary-runtime`，报 `marketplace ? is reserved and cannot be added from this source` `[实测:LAB]` `[实测:BIN]`。
- `defaultPrompt` 最多 3 条、单条 ≤128 字符，超出截断 `[实测:LAB]` `[文档:DOC-SUB]`。

## 3. 六种能力载体

细节（`.mcp.json` 字段、`openai.yaml` 字段、commands frontmatter）见 `references/capabilities.md`。

| 载体 | 清单字段 | 落点 | 证据 |
|---|---|---|---|
| skill | `"skills": "./skills/"` | `skills/<name>/SKILL.md`，frontmatter `name` + `description` | `[实测:CUR]` |
| MCP server | `"mcpServers": "./.mcp.json"` | 子进程 stdio | `[实测:CUR]` |
| app 连接器 | `"apps": "./.app.json"` | `{"apps":{"<key>":{"id":"connector_<hex32>"}}}` | `[实测:CUR]` |
| hooks | 清单内联 `hooks` 对象，或 `hooks/hooks.json` | 两种写法都被官方认可，见第 6 节 | `[实测:BUN]` `[文档:DOC-HOOKS]` |
| commands | 无清单字段 | `commands/*.md` | `[实测:CUR]` |
| agents | 无清单字段 | `agents/openai.yaml` 或 `agents/*.md`；per-skill 另有 `skills/<skill>/agents/openai.yaml` | `[实测:CUR]` |

`commands/` 与 `agents/` 是目录约定，清单里没有对应字段 `[实测:CUR]`。120 个 curated 插件里 11 个有 `agents/`、5 个有 `commands/` `[实测:CUR]`。

- MCP server 子进程的环境是白名单：`.mcp.json` 的 `env`（固定值）加 `env_vars`（转发宿主同名变量，宿主没有该变量就不注入）。宿主其它变量不继承，`PATH`、`CODEX_HOME`、`PLUGIN_ROOT` 都不在子进程里，要用就写进 `env_vars` `[实测:SKLAB]`。`cwd` 相对插件根解析，`"."` 落到缓存目录 `[实测:SKLAB]`。
- 面板（UI）由 MCP server 的 MCP Apps 资源提供，清单无字段 `[实测:SKLAB]`；见 `references/capabilities.md` 第 2.1 节。

## 4. 最小骨架与验证序列

完整骨架（含 hooks / MCP / app 变体）见 `references/skeleton.md`。最小三件套：

```
my-marketplace/
├── .agents/plugins/marketplace.json
└── plugins/my-plugin/
    ├── .codex-plugin/plugin.json
    └── skills/hello/SKILL.md
```

`.agents/plugins/marketplace.json`：

```json
{
  "name": "my-marketplace",
  "interface": { "displayName": "My Marketplace" },
  "plugins": [
    {
      "name": "my-plugin",
      "source": { "source": "local", "path": "./plugins/my-plugin" },
      "policy": { "installation": "AVAILABLE", "authentication": "ON_INSTALL" },
      "category": "Productivity"
    }
  ]
}
```

`plugins/my-plugin/.codex-plugin/plugin.json`：

```json
{
  "name": "my-plugin",
  "version": "0.1.0",
  "description": "Minimal Codex plugin with one skill.",
  "author": { "name": "Your Name" },
  "repository": "https://example.com/my-plugin",
  "license": "MIT",
  "keywords": ["demo"],
  "skills": "./skills/",
  "interface": {
    "displayName": "My Plugin",
    "shortDescription": "Minimal plugin",
    "longDescription": "A minimal Codex plugin that ships one skill.",
    "developerName": "Your Name",
    "category": "Productivity",
    "capabilities": ["Read"],
    "defaultPrompt": ["Use My Plugin to say hello."],
    "logo": "./assets/logo.png",
    "composerIcon": "./assets/icon.png"
  }
}
```

`plugins/my-plugin/skills/hello/SKILL.md`：

```markdown
---
name: hello
description: Greet the user. Use when the user asks the plugin to say hello.
---

Greet the user in one sentence.
```

`interface.logo` 与 `interface.composerIcon` 是 Codex 包校验的必填项 `[文档:DOC-SUB]`，骨架里引用了 `./assets/logo.png` 与 `./assets/icon.png`，需在 `plugins/my-plugin/assets/` 下放两张方形图（PNG/JPEG/WebP/SVG，≥48×48，≤5 MiB）`[文档:DOC-SUB]`。

注册到验证的完整序列（先隔离 `CODEX_HOME`，避免污染真实配置 `[实测:LAB]`）：

```powershell
$env:CODEX_HOME = 'D:\tmp\codex-home-plugin-dev'
codex plugin marketplace add D:\path\to\my-marketplace
codex plugin marketplace list --json
codex plugin list --available --json
codex plugin add my-plugin@my-marketplace
codex plugin list --json
Get-Content "$env:CODEX_HOME\config.toml"          # 应出现 [plugins."my-plugin@my-marketplace"] enabled = true
Get-ChildItem "$env:CODEX_HOME\plugins\cache\my-marketplace\my-plugin" -Recurse -Depth 1
codex plugin remove my-plugin@my-marketplace
codex plugin marketplace remove my-marketplace
```

安装后要新开会话或新对话才能用 bundled skills `[文档:DOC-PLG]`。

## 5. CLI 与安装行为

命令全集与安装细节见 `references/cli-and-install.md`。要点：

- `codex plugin marketplace add <本地路径>`、`add owner/repo[@ref]`、`add <HTTPS|SSH Git URL>`、`--ref`、`--sparse <PATH>`（可重复，仅 Git 源）；`list --json`；`upgrade [NAME]`（仅 Git）；`remove <NAME>` `[实测:CLI]`。
- `codex plugin list [--available] [--json] [-m <marketplace>]`；`add <plugin>@<marketplace>` 或 `--marketplace`；`remove <plugin>@<marketplace>` `[实测:CLI]`。
- 安装行为：整包复制到 `<CODEX_HOME>/plugins/cache/<marketplace>/<name>/<version>/`，不重命名、不压缩、无校验；自动往 `config.toml` 追加 `[plugins."<name>@<mk>"]` + `enabled = true` `[实测:LAB]`。本机当前真实环境只读核对显示 11 个官方插件，未发现工作区自制插件或 `agentboard-lease-keeper` `[实测:LIVE]`。
- `marketplace add <本地路径>` 只注册源目录，不拷贝文件：输出 `Installed marketplace root: <源目录>`，`marketplace list --json` 的 `root` 是源目录 `[实测:SKLAB]`。本地源的缓存目录名是清单 `version`（实测 `0.2.0`），不是 `local` `[实测:SKLAB]`。
- 缓存是快照：改源目录后缓存不变，`codex plugin list` 不刷新；对已安装插件重跑 `codex plugin add <id>` 会重新同步（exit 0，打印 `Added plugin …`），`codex plugin remove <id>` 删除缓存目录 `[实测:SKLAB]`。
- `CODEX_HOME` 落在系统临时目录下时，每条 codex 命令都打 `WARNING: proceeding, even though we could not create PATH aliases: …`，功能不受影响 `[实测:SKLAB]`。
- 本机 11 条 `[plugins."<name>@<mk>"]` 只有 `enabled` `[实测:CFG]`。
- `plugin.lock.json` 是可选供应链锁定文件，Codex 运行时不读它 `[实测:LAB]`；`codex.exe` 0.177.4 字符串表中无 `plugin.lock.json` `[实测:BIN]`。
- `~/.codex/.tmp/plugins` 是 `https://github.com/openai/plugins.git` 的 shallow clone（`plugins.sha` = `82fd64bc…`），由 `codex.plugins.startup_sync` 维护，**不是已配置 marketplace** `[实测:LAB]` `[实测:CUR]`。

### 5.1 部署边界（AgentBoard）

- `D:\WorkSpaces\任务看板\codex-plugins\plugins\agentboard-lease-keeper` 的源清单与五类 hook 文件存在；本机真实 `codex plugin list --json`、真实插件缓存与 `config.toml` 均未显示它，注册与 hook 信任状态为 `[未验证]`，不得写成已上线 `[实测:LIVE]`。
- AgentBoard `GET http://127.0.0.1:8787/api/version` 返回 server `0.1.0`；PID `36208` 运行安装版 `apps/server/dist/index.js`，其中导入 `startLeaseExpirySweep`，安装目录含 `leaseExpirySweep.js` 与 15 分钟宽限实现 `[实测:AB-LIVE]`。任务卡已有历史真实三态 E2E 支持周期清扫实际运行；本轮未触发或观察新的 ticker tick，不声称本轮实测扫描。
- AgentBoard 任务卡「占用状态正确性：租约周期清扫加宽限期加心跳补齐加 Codex 插件」已关闭，已有真实三态 E2E 与验收记录；部署准备不得重开、重做或修改其业务代码 `[实测:AB-LIVE]`。
- 更新安装版前必须先给出中断服务、占用续租/释放风险与回滚步骤；未获该方案确认时不重启服务、不执行真实插件安装、不触发真实过期清扫 `[推断]`。

## 6. Hooks 与信任门

配置形状、事件矩阵、stdin/env 字段见 `references/hooks.md`。信任门是插件 hook 最常见的失败点：

**配置形状**（三层：事件 → matcher 组 → handler）`[文档:DOC-HOOKS]`：

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [ { "type": "command", "command": "python3 hooks/session_start.py" } ] }
    ]
  }
}
```

- 默认发现 `hooks/hooks.json`；清单 `hooks` 字段（单路径 / 路径数组 / 内联对象 / 内联对象数组）**替换**默认发现，不叠加 `[文档:DOC-HOOKS]`。两种写法都被官方认可 `[文档:DOC-BUILD]` `[文档:DOC-HOOKS]`。
- 内联 `hooks` 的值本身是 hooks.json 形状的对象（带外层 `hooks` 键）`[实测:BUN]`。
- handler 类型：`command` 与 `mcp_tool` 支持；`prompt`、`agent` 解析后跳过 `[文档:DOC-HOOKS]`。
- 事件全集：`PreModelRequest`、`PostModelRequest`、`PreToolUse`、`PermissionRequest`、`PostToolUse`、`PreCompact`、`PostCompact`、`SessionStart`、`SessionEnd`、`UserPromptSubmit`、`SubagentStart`、`SubagentStop`、`Stop`、`Interrupt` `[实测:LAB]` `[文档:DOC-HOOKS]`。

**信任门机制**（`[实测:LAB]` + 干净状态裁决矩阵 `[实测:TIE]`）：

- 信任记录存在 `$CODEX_HOME/config.toml`：

  ```toml
  [hooks.state."labplug@labmp:hooks/hooks.json:session_start:0:0"]
  trusted_hash = "sha256:5dd0f482…"
  trusted_content_hash = "sha256:7f6fd754…"
  ```

- key 格式 `<source>:<event_snake_case>:<matcherIndex>:<handlerIndex>`。插件的 `<source>` = `<pluginId>:<相对插件根的 hooks 文件路径>`；用户 config 的 `<source>` = config 文件绝对路径 `[实测:LAB]`。
- **不要自己算 hash。** app-server RPC `hooks/list`（`experimentalApi: true`，`params:{"cwds":["C:\\path\\to\\work"]}`）直接返回每个 hook 的 `key` 与 `currentHash`；插件 hook 的 `currentHash` 是复合值 `sha256:<handlerHash>/sha256:<bundleFingerprint>`，用户 config hook 是单个 `sha256:<handlerHash>` `[实测:LAB]` `[实测:SKLAB]`。
- 写入方式一（推荐）：RPC `config/batchWrite`，`reloadUserConfig:true`，`value` 取 `currentHash` 复合串，codex 自己拆成 `trusted_hash`（第一段）与 `trusted_content_hash`（第二段）落盘，随后 `hooks/list` 的 `trustStatus` 为 `trusted` `[实测:TIE]`。**keyPath 只有两种写法可用**：
  - `keyPath: "hooks.state"` + value 为对象 `{"<key>": {"trusted_hash": "<currentHash>"}}`。
  - `keyPath: "hooks.state.\"<key>\".trusted_hash"`（key 段加引号）。
  - **未加引号的点分写法静默失败**：`keyPath: "hooks.state.<key>.trusted_hash"` 会被 key 里的 `.`（如 `hooks.json`）切分，实际写成 `[hooks.state."probe-b@probe-mp:hooks/hooks"."json:session_start:0:0"]`，`hooks/list` 仍是 `untrusted`，而 batchWrite 返回 `status: ok` `[实测:TIE]`。
- 写入方式二：手改 `config.toml`。**Windows 上 key 必须用 TOML 字面量字符串** `[hooks.state.'C:\Users\...\config.toml:session_start:0:0']`；用 `"..."` 会让 `\U` 变成非法 unicode escape → `Invalid configuration; using defaults`，`hooks/list` 返回空数组加 parse error（静默失败）`[实测:LAB]`。值必须带 `sha256:` 前缀，去掉即 `modified` `[实测:TIE]`。手改后**运行中的 app-server 立即生效**，不需要重启进程 `[实测:TIE]`。

- 信任记录有两处 `[实测:TIE]`：
  - `$CODEX_HOME/config.toml` 的 `[hooks.state.<key>]`：`trusted_hash`（必需）与 `trusted_content_hash`（可选覆盖键）。
  - `$CODEX_HOME/.hook-trust/<64hex>`：一行 `sha256:…`，由 Codex 在首次 `trusted` 时自动写入。**不要手工造**：文件名不可推导，文件必须 UTF-8 无 BOM（带 BOM 会被读成不匹配 → `modified`）`[实测:TIE]`。`<64hex>` 文件名的推导 `[未验证]`。

**信任判定模型** `[实测:TIE]`（`H` = 当前第一段，`F` = 当前第二段）：

1. 没有 `trusted_hash` → `untrusted`，不看 `trusted_content_hash`，也不看基线文件。
2. `trusted_hash` ≠ `H`（写成 `F`、写成复合串 `H/F`、去掉 `sha256:` 前缀）→ `modified`。
3. `trusted_hash` == `H`：
   - 有 `trusted_content_hash`：与 `F` 比，相等 → `trusted`，不等 → `modified`（**优先于**基线文件）。
   - 没有 `trusted_content_hash`：读 `.hook-trust/<64hex>`，等于 `F` → `trusted`，不等 → `modified`。
   - 两者都没有 → `trusted`，并自动写入基线（内容 = `F`）；`hooks/list` 单独调用即可触发写入，不需要 `codex exec`。
4. `modified` 不自愈：连续两次 `hooks/list` 仍是 `modified`，基线不被覆盖。

**信任语义实测表** `[实测:TIE]`（每格从干净状态开始）：

| 记录状态 | `trustStatus` | `codex exec` |
|---|---|---|
| 都不写 | `untrusted` | 不跑，无 `hook:` 输出 |
| 仅 `trusted_hash`=`H` | `trusted` | 跑；自动写 `.hook-trust\<64hex>`=`F` |
| 仅 `trusted_hash`=`F` | `modified` | `hook: SessionStart Failed` |
| 仅 `trusted_hash`=复合串 `H/F` | `modified` | Failed |
| 仅 `trusted_hash`=`H` 去掉 `sha256:` 前缀 | `modified` | Failed |
| 仅 `trusted_content_hash`=`F` | `untrusted` | 不跑 |
| 仅 `trusted_content_hash`=`H` | `untrusted` | 不跑 |
| `trusted_hash`=`H` + `trusted_content_hash`=`F` | `trusted` | 跑 |
| `trusted_hash`=`H` + `trusted_content_hash`=旧值 | `modified` | Failed |
| `trusted_hash`=`H` + 基线=`F` | `trusted` | 跑 |
| `trusted_hash`=`H` + 基线=旧值 | `modified` | Failed |
| `trusted_hash`=`H` + 旧基线 + `trusted_content_hash`=`F` | `trusted` | 跑（覆盖键优先） |
| 只有基线文件、无 config 键 | `untrusted` | 不跑 |
| 基线文件名错误（内容陈旧）+ 仅 `trusted_hash`=`H` | `trusted` | 跑（错误文件名被忽略，另写正确文件） |

- `trusted_content_hash` 不是必需键，是「基线已存在且要覆盖」时的覆盖键；干净状态下单键 `trusted_hash` 足够 `[实测:TIE]`。
- 两段语义：第一段 = hook 定义指纹，改 `hooks/hooks.json`（实测改 `statusMessage`）会变，只改脚本文件内容不变；第二段 = hook 内容指纹，改脚本文件会变，改 `hooks.json` 也会变 `[实测:TIE]`。
- key 不含 cwd；`hooks/list` 的 `cwds` 与 `codex exec` 的 cwd 不同仍 `trusted` 且 hook 触发；app-server 与 `codex exec` 读同一份状态（`config.toml` + `.hook-trust`）`[实测:TIE]`。

- `--dangerously-bypass-hook-trust` **在 0.177.4 有效**：无任何信任记录时未信任的插件 hook 也执行；输出两次 `warning: '--dangerously-bypass-hook-trust' is enabled. Enabled hooks may run without review for this invocation.` `[实测:TIE]` `[实测:BIN]` `[文档:DOC-HOOKS]`。未信任且不带该开关时，`untrusted` 不跑且无 `hook:` 输出，`modified` 打印 `hook: SessionStart` 与 `hook: SessionStart Failed`，脚本都不执行 `[实测:TIE]`。
- `bypass_hook_trust = true` 写进 `config.toml` 顶层**无效**，`-c bypass_hook_trust=true` 也无效：两种状态下 hook 都不跑；app-server `config/read` 的有效 `config` 里没有这个键，只出现在 `origins`；`codex.exe` 字符串表里 `bypass_hook_trust` 出现 15 次 `[实测:TIE]`。
- 插件专属信任门文案 `plugin contents changed; hook approval required`；审阅入口 CLI `/hooks`、桌面端 `Settings > Hooks` `[实测:LAB]` `[文档:DOC-HOOKS]`。
- **项目级 `.codex/hooks.json` 由项目信任门管，不是 hook 信任**：`warning: Untrusted project-local configuration is disabled. Run 'codex exec --trust' to allow...`；`--dangerously-bypass-hook-trust` 绕不过，需要 `--trust`，会写 `[projects.'<小写路径>'] trust_level = "trusted"` `[实测:LAB]`。
- hook stdin 公共字段：`session_id`、`turn_id`、`transcript_path`、`cwd`、`hook_event_name`、`model`、`permission_mode`；`Stop` 加 `stop_hook_active`/`last_assistant_message`；`SessionStart` 加 `source`；`UserPromptSubmit` 加 `prompt`；`PreModelRequest`/`PostModelRequest` 加 `kind:"sampling"`/`request_id`/`attempt_number`/`thread_id`，后者另有 `status`/`error`/`token_usage`/`response_id` `[实测:LAB]`。SessionStart 实测字段：`session_id`、`transcript_path`、`cwd`、`hook_event_name`、`model`、`permission_mode`、`source`（`codex exec` 为 `startup`，`codex exec resume` 为 `resume`）`[实测:SKLAB]`。
- hook 子进程环境 = 启动 codex 的进程环境 + codex 注入的 4 个变量 `[实测:SKLAB]`。注入的只有 `PLUGIN_ROOT`、`PLUGIN_DATA`、`CLAUDE_PLUGIN_ROOT`、`CLAUDE_PLUGIN_DATA`：`PLUGIN_ROOT` = `CLAUDE_PLUGIN_ROOT` = `<CODEX_HOME>\plugins\cache\<mk>\<name>\<version>`；`PLUGIN_DATA` = `CLAUDE_PLUGIN_DATA` = `<CODEX_HOME>\plugins\data\<name>-<mk>`，该目录不预建 `[实测:SKLAB]`。`CODEX_PLUGIN_ROOT`、`PLUGIN_ID` 不注入 `[实测:SKLAB]`。
- 其余 `CODEX_*`（`CODEX_VERSION`、`CODEX_CI`、`CODEX_SHELL`、`CODEX_PERMISSION_PROFILE`、`CODEX_APP_RUNTIME_CLI_PATH`、`CODEX_MCP_NODE_PATH`、`CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY`、`CODEX_INTERNAL_ORIGINATOR_OVERRIDE`、`CODEX_SESSION_ID`、`CODEX_THREAD_ID`、`CODEX_TOOL_CALL_ID`）在实测里全部已存在于启动 codex 的父进程环境，属继承值 `[实测:SKLAB]`。**`CODEX_SESSION_ID`/`CODEX_THREAD_ID` 不是当前会话 id**：实测 `CODEX_SESSION_ID=01a26dc0-…`、`CODEX_THREAD_ID=01a26e5b-…`，事件 JSON 的 `session_id=01a26e81-…`；当前会话 id 必须从 stdin JSON 读 `[实测:SKLAB]`。
- 命令 `cwd` = 会话 `cwd`；`hooks/list` 返回的 `command` 已把 `${PLUGIN_ROOT}` 替换成缓存绝对路径；`timeout: 7` 在 `hooks/list` 里是 `timeoutSec: 7` `[实测:SKLAB]`。
- hook 命令的可执行名走继承的 `PATH`：清单写 `node` 解析到 `C:\Program Files\nodejs\node.exe`（`argv[0]` 实测）；`CODEX_MCP_NODE_PATH` 指向的内置 node 不用于 hook 命令 `[实测:SKLAB]`。清单无 `dependencies` 字段，hook 依赖的运行时要在插件文档里写清前置条件。
- SessionStart 触发点：`codex exec`（`source: "startup"`）与 `codex exec resume <id>`（`source: "resume"`）会跑；app-server `thread/start`（ephemeral 与非 ephemeral）不跑 `[实测:SKLAB]`。`clear`/`compact`/`fork`/subagent start `[未验证]`。该结论来自旧版隔离实验，当前 `0.178.0-alpha.5` 的真实桌面触发仍 `[未验证]` `[实测:LIVE]`。

## 7. 桌面端 CDP 前端注入

完整能力清单、CSP、`electronBridge` 键见 `references/desktop-cdp.md`。

**启动命令（三个前提缺一不可）**：

```powershell
Start-Process "$env:LOCALAPPDATA\Microsoft\WindowsApps\chatgpt-desktop.exe" -ArgumentList '--remote-debugging-port=9333'
```

1. **必须非提权 PowerShell**：提权窗口里直接跑 `C:\Program Files\WindowsApps\...\app\ChatGPT.exe`，进程根本没创建（profile 目录都没生成、无 second-instance 日志）`[实测:LAB]`。
2. **必须用执行别名**：`$env:LOCALAPPDATA\Microsoft\WindowsApps\chatgpt-desktop.exe` `[实测:LAB]`。
3. **必须 `Start-Process`**：`&` 会阻塞等待 GUI 进程 `[实测:LAB]`。

机制：MSIX 把 `%APPDATA%` 重定向进 `…\Packages\OpenAI.Codex_2p2nqsd0c76g0\LocalCache\Roaming\Codex\web\chatgpt-desktop\`，叶子名 `chatgpt-desktop` ≠ 主实例的 `Codex` → 独立 ProcessSingleton lockfile → 两实例并存 `[实测:LAB]`。

坑：主实例若带 `--remote-debugging-port` 启动会撞单实例锁直接退出，必须配独立 userData；新 profile 是空的，需要重新登录 `[实测:LAB]`。`CODEX_ELECTRON_USER_DATA_PATH` 在 app.asar 出现 8 次（`early-bootstrap-719` 读取），它对 ProcessSingleton 锁键的实际影响 `[未验证]`。

端点：`/json/version` → `Browser: Chrome/159.0.8154.59`、`Protocol-Version: 1.3`、`V8-Version: 15.9.128.52`；`/json/list` → page target `url="app://-/index.html"` `[实测:LAB]`。

已验证可用的 CDP 方法：`Runtime.enable`、`Page.enable`、`Runtime.evaluate`（写入 + 读回）、`insertAdjacentHTML` 注入 `<style>` 并读回 `getComputedStyle(...).getPropertyValue('--cdp-probe')` = `"1"`、创建 DOM 元素并读 `getBoundingClientRect()`、`Page.addScriptToEvaluateOnNewDocument` + `Page.reload` 后新文档自动注入生效、`Page.captureScreenshot` `[实测:LAB]`。

能力边界：

- `allowDevtools=false`（prod 构建）**只禁用 DevTools 面板 UI，不阻断 CDP 协议** `[实测:LAB]`。
- CSP：`default-src 'none'; script-src 'self' 'sha256-…' 'wasm-unsafe-eval' <https 白名单>; style-src 'self' 'unsafe-inline'; connect-src 'self' blob: https://… wss://*.api.openai.com/ws …`。内联样式放行；CDP `Runtime.evaluate` 不受 CSP 约束 `[实测:LAB]`。
- `contextIsolation` 已开启：页面内 `typeof require` / `process` / `module` 全为 `"undefined"` `[实测:LAB]`。
- `window.codexWindowType` = `"electron"`；`window.electronBridge` 键：`windowType`、`usesStagingWidgetSandbox`、`acknowledgeChunkedMessage`、`preloadStartedAtMs`、`getTileMemoryBudgetCounts`、`sendMessageFromView`、`getPathForFile`、`startFileDrag`、`connectGitWorker`、`initialDisplays`、`initialReducedMotionPreference`、`initialOpaqueWindowSurfaceEnabled`、`sentryInitOptions`、`desktopUserAgent`、`buildFlavor`、`deviceCheckSupported`、`intelMacBuild` `[实测:LAB]`。
- IPC 通道命名 `codex_desktop:*` `[实测:LAB]`。

## 8. 常见失败与排查

| 症状 | 原因 | 修法 |
|---|---|---|
| `plugin.json name … does not match marketplace plugin name …` | 清单 `name` ≠ marketplace entry 的 `name`；文件夹名不参与校验 `[实测:SKLAB]` | 清单 `name` 改成 entry 的 `name` |
| `marketplace ? is reserved and cannot be added from this source` | 用了 `openai-bundled`、`openai-bundled-alpha`、`openai-primary-runtime` `[实测:LAB]` | 换 marketplace 名 |
| `marketplace root does not contain a supported manifest` | 四个索引路径都不存在 `[实测:LAB]` | 建 `<root>/.agents/plugins/marketplace.json` |
| `Invalid configuration; using defaults`，`hooks/list` 返回空数组 | Windows 上 `[hooks.state."C:\…"]` 用了双引号，`\U` 变非法 unicode escape `[实测:LAB]` | 改用 TOML 字面量字符串 `[hooks.state.'C:\…']`，或走 `config/batchWrite` |
| `config/batchWrite` 返回 `status: ok` 但 hook 仍 `untrusted` | keyPath 用了未加引号的点分 `hooks.state.<key>.trusted_hash`，key 里的 `.` 被切分成两段表名 `[实测:TIE]` | 改 `keyPath: "hooks.state"` + 对象值，或 `keyPath: "hooks.state.\"<key>\".trusted_hash"` |
| hook 一直 `modified` | `trusted_hash` 写成第二段／复合串／去掉 `sha256:` 前缀，或 `trusted_content_hash`、基线是旧值 `[实测:TIE]` | 重取 `currentHash`，按判定模型重写；`modified` 不自愈 |
| hook 不触发（原因一） | 未信任：无记录 / 仅 `trusted_content_hash` `[实测:LAB]` | `/hooks` 审阅信任，或 `hooks/list` + `config/batchWrite` |
| hook 不触发（原因二） | bundle 变了：加了无关文件或改了命令，状态变 modified `[实测:LAB]` | 重新取 `currentHash` 并重写信任 |
| hook 不触发（原因三） | 项目级 `.codex/hooks.json` 撞项目信任门，`--dangerously-bypass-hook-trust` 绕不过 `[实测:LAB]` | `codex exec --trust` |
| 提权窗口里启动桌面端没反应 | 直接跑 `ChatGPT.exe` 在提权窗口不创建进程 `[实测:LAB]` | 非提权 PowerShell + 执行别名 |
| 启动命令卡住不返回 | 用了 `&`，阻塞等待 GUI 进程 `[实测:LAB]` | 改 `Start-Process` |
| 装了插件但 skill 不出现 | 需要新会话/新对话才加载 bundled skills `[文档:DOC-PLG]` | 重开对话或 CLI 会话 |

## 9. 不要尝试

拦截机制细节见 `references/dont-try.md`。

- **asar 解包重打包**：WindowsApps ACL 用户只有 RX（仅 TrustedInstaller/SYSTEM 为 F）；fuse `EnableEmbeddedAsarIntegrityValidation=ENABLED`、`OnlyLoadAppFromAsar=ENABLED`；`ChatGPT.exe` 内嵌 PE 资源 `/INTEGRITY/ELECTRONASAR/#1033` 存 asar header JSON 段的 SHA256（已实测匹配）；`AppxBlockMap.xml` 2929 条分块哈希 + `AppxSignature.p7x` `[实测:LAB]`。
- **资源劫持**：`desktop6:FileSystemWriteVirtualization=disabled`、`RegistryWriteVirtualization=disabled`，无 `MutablePackageDirectory` `[实测:LAB]`。
- **DLL 进程注入**：未执行，不推荐 `[实测:LAB]`。
- 其余 fuse：`RunAsNode=DISABLED`、`EnableNodeOptionsEnvironmentVariable=DISABLED`、`EnableNodeCliInspectArguments=DISABLED`、`EnableCookieEncryption=ENABLED`、`LoadBrowserProcessSpecificV8Snapshot=DISABLED`、`GrantFileProtocolExtraPrivileges=DISABLED`、`EnableFuses=ENABLED` `[实测:LAB]`。
- 自动更新是整包 MSIX 落地 + Windows 验签，任何就地改动都会被覆盖或校验失败 `[实测:LAB]`。
- 官方外观入口（可用）：`appearanceTheme`（system/light/dark）、`appearanceLightChromeTheme`、`appearanceDarkChromeTheme`、`appearanceLightCodeThemeId` `[实测:LAB]`。

## 10. 未验证项

完整清单见 `references/unverified.md`。动这些之前先自己验一遍：

- 可移植格式（根 `plugin.json` + `extensions.com.openai` + 根 `mcp.json`）在本机 Codex 0.177.4 能否安装运行。
- marketplace entry 的 `source.source` 取值是 `url` 还是 `git`。
- `plugins.<plugin>.mcp_servers.*` 的 key 是否带 `@marketplace`。
- 插件根 `hooks.json`（非 `hooks/hooks.json`）是否被默认发现。
- 内联 hooks 的信任 key `<source>` 段长什么样。
- `$CODEX_HOME/.hook-trust/<64hex>` 文件名的推导规则（已知：两段 hash 都变时文件名不变；同一 key 在不同 `CODEX_HOME`、不同插件安装绝对路径下文件名不同；与 key、两段 hash 都无关）。
- `clear` / `compact` / `fork` / subagent start 是否触发 SessionStart。
- MCP Apps 面板在当前桌面端是否渲染（`enable_mcp_apps` 默认 false）、面板 CSP 对内联脚本是否放行、面板内 `tools/call` 是否受工具审批约束；`app-server` 资源读取不构成 UI 渲染证据。
- 人设插件的 role/工具 allow-list/技能可见性强制是否在当前宿主生效；插件面板的建议状态与宿主强制策略必须分开验证。
- 系统代理（WinINET 或 `HTTP_PROXY`）导致 `codex plugin add` / `marketplace add` 挂起。
- `bundledContentVariant` 的作用。
- `CODEX_ELECTRON_USER_DATA_PATH` 对 ProcessSingleton 锁键的影响。

## 11. references 索引

| 文件 | 内容 |
|---|---|
| `references/manifest-and-marketplace.md` | 清单字段、频次、marketplace 结构、官方文档差异 |
| `references/capabilities.md` | 六种载体的文件级细节、MCP Apps 面板 |
| `references/cli-and-install.md` | CLI 命令全集、安装行为、config.toml |
| `references/hooks.md` | hooks 配置形状、事件矩阵、matcher、stdin/env、信任门 |
| `references/desktop-cdp.md` | CDP 启动、能力清单、CSP、electronBridge |
| `references/dont-try.md` | asar / 资源劫持 / DLL 注入的拦截机制 |
| `references/skeleton.md` | 最小骨架与带 hooks / MCP / app 的变体 |
| `references/unverified.md` | 未验证项与验证方法 |
