# Hooks

来源标记含义见 `../SKILL.md` 第 0 节。

## 1. 配置形状

三层：事件 → matcher 组 → handler `[文档:DOC-HOOKS]`。

```json
{
  "description": "Optional lifecycle hooks for this workspace.",
  "hooks": {
    "SessionStart": [
      {
        "matcher": "startup|resume",
        "hooks": [
          {
            "type": "command",
            "command": "python3 ~/.codex/hooks/session_start.py",
            "statusMessage": "Loading session notes",
            "additionalContextLimit": 5000
          }
        ]
      }
    ],
    "PreToolUse": [
      { "matcher": "Bash", "hooks": [ { "type": "command", "command": "python3 pre_tool_use.py", "timeout": 30 } ] }
    ]
  }
}
```

- 顶层 `description` 只是元数据，不影响哪些 hook 运行 `[文档:DOC-HOOKS]`。
- `timeout` 单位秒；缺省 600 秒；`SessionEnd` 与 `Interrupt` 缺省 1 秒、最高 3 秒 `[文档:DOC-HOOKS]`。
- `statusMessage` 可选；`commandWindows`（TOML 里写 `command_windows` 或 `commandWindows`）是 Windows 专用命令覆盖；`async: true` 让 command hook 后台运行 `[文档:DOC-HOOKS]`。
- handler 类型：`command` 与 `mcp_tool` 支持；`prompt`、`agent` 会被解析但跳过 `[文档:DOC-HOOKS]`。
- 命令以会话 `cwd` 为工作目录 `[文档:DOC-HOOKS]` `[实测:LAB]`。
- 同一事件的多个匹配 command hook 并发启动，一个 hook 不能阻止另一个开始 `[文档:DOC-HOOKS]`。
- 同一层同时在 `hooks.json` 和 `config.toml` 里声明 hooks 时，两者都会加载并在启动时告警；每层只用一种格式 `[文档:DOC-HOOKS]`。

### `mcp_tool` handler

```json
{
  "hooks": {
    "PostToolUse": [
      {
        "matcher": "Write|Edit",
        "hooks": [
          {
            "type": "mcp_tool",
            "server": "scanner",
            "tool": "scan_patch",
            "input": { "patch": "${tool_input.command}" },
            "timeout": 30,
            "statusMessage": "Scanning edited files"
          }
        ]
      }
    ]
  }
}
```

`[文档:DOC-HOOKS]`：`server` 与 `tool` 必填，`input` 可选（默认 `{}`）。用 `${field.nested}` 从事件 JSON 取值；占位符独占整个值时保留原 JSON 类型，嵌在字符串里则渲染成文本，对象与数组递归展开。MCP tool hook 复用已有 MCP 连接，不启动也不重连 server；同步执行，不请求工具审批，不触发其他 hook；错误、server 缺失、工具不可用都不阻塞操作；`SessionEnd` 不支持 MCP tool hook。

本机内联 hooks 实例（`openai-bundled` 的 `browser`、`chrome`、`computer-use`、`unified-computer-use`）全是 `mcp_tool`，事件为 `Interrupt`、`SubagentStop`、`Stop`，`input` 里用 `${hook_event_name}`、`${session_id}`、`${agent_id}`、`${turn_id}` `[实测:BUN]`。

## 2. 插件里怎么声明 hooks

两种写法都被官方认可 `[文档:DOC-HOOKS]` `[文档:DOC-BUILD]`：

1. **默认发现**：插件根下的 `hooks/hooks.json`。
2. **清单字段**：`.codex-plugin/plugin.json`（或 `extensions.com.openai`）里的 `hooks`，取值可以是单个 `./` 路径、路径数组、内联 hooks 对象、内联对象数组。

清单显式值**替换**默认发现，不与 `hooks/hooks.json` 叠加。清单里的 hook 路径相对插件根解析，且必须留在插件根内。

内联值的形状带外层 `hooks` 键 `[实测:BUN]`：

```json
{
  "name": "unified-computer-use",
  "hooks": {
    "hooks": {
      "Stop": [
        { "hooks": [ { "type": "mcp_tool", "server": "cua_repl", "tool": "turn_ended",
                       "input": { "hook_event_name": "${hook_event_name}", "session_id": "${session_id}", "turn_id": "${turn_id}" } } ] }
      ]
    }
  }
}
```

`figma` 插件把 `hooks.json` 放在**插件根**（不是 `hooks/hooks.json`），且清单没有 `hooks` 字段 `[实测:CUR]`；根 `hooks.json` 是否被默认发现 `[未验证]`。

## 3. 事件与 matcher

事件全集 `[实测:LAB]` `[文档:DOC-HOOKS]`：

| 时机 | 事件 |
|---|---|
| turn 进行中 | `PreToolUse`、`PermissionRequest`、`PostToolUse`、`PreCompact`、`PostCompact`、`UserPromptSubmit`、`SubagentStop`、`Stop` |
| 每次模型请求尝试 | `PreModelRequest`、`PostModelRequest` |
| 中断活跃 turn | `Interrupt`（对 subagent 不跑） |
| 会话或 subagent 开始 | `SessionStart`、`SubagentStart` |
| 主线程结束 | `SessionEnd`（对 subagent 不跑） |

matcher 支持矩阵 `[文档:DOC-HOOKS]`：

| 事件 | matcher 过滤什么 | 取值 |
|---|---|---|
| `PreToolUse` / `PostToolUse` | 工具名 | `Bash`、`apply_patch`（也接受 `Edit`/`Write`）、`mcp__<server>__<tool>`、其他本地函数工具名（`spawn_agent` 也匹配 `Agent`） |
| `PermissionRequest` | 工具名 | 同上 |
| `PreCompact` / `PostCompact` | 压缩触发 | `manual`、`auto` |
| `SessionStart` | 启动来源 | `startup`、`resume`、`clear`、`compact`、`fork` |
| `SessionEnd` | 结束原因 | 目前只有 `other` |
| `SubagentStart` / `SubagentStop` | subagent 类型 | 取决于启动的 subagent |
| `PreModelRequest` / `PostModelRequest` / `UserPromptSubmit` / `Stop` / `Interrupt` | 不支持 | 配置了也忽略 |

`matcher` 是正则字符串；`*`、空串或省略表示匹配全部 `[文档:DOC-HOOKS]`。

工具覆盖 `[文档:DOC-HOOKS]`：shell 与 unified exec（`exec_command`）匹配为 `Bash`；`apply_patch` 匹配为 `apply_patch`/`Edit`/`Write`；MCP 工具匹配 `mcp__<server>__<tool>`；其他本地函数工具按函数名匹配；托管工具（如 WebSearch）不走本地函数工具 hook 路径，`PreToolUse`/`PostToolUse` 都看不到；`write_stdin` 只是已有 unified-exec 会话的传输，不再跑一次 `PreToolUse`。部分专用工具路径可以退出默认 hook 路径——把工具 hook 当护栏，不要当完整强制边界。

## 4. 输入与输出

### stdin 公共字段

`[实测:LAB]` 与 `[文档:DOC-HOOKS]` 一致：

| 字段 | 说明 |
|---|---|
| `session_id` | 当前 Codex 会话 id；subagent hook 用父会话 id |
| `turn_id` | turn 作用域 hook 才有 |
| `transcript_path` | 会话 transcript 路径，可能为 null；transcript 格式不是稳定接口 |
| `cwd` | 会话工作目录 |
| `hook_event_name` | 当前事件名 |
| `model` | 当前模型 slug |
| `permission_mode` | `default`、`acceptEdits`、`plan`、`dontAsk`、`bypassPermissions` |

事件专有字段 `[实测:LAB]`：`Stop` 加 `stop_hook_active`、`last_assistant_message`；`SessionStart` 加 `source`（实测 `startup`）；`UserPromptSubmit` 加 `prompt`；`PreModelRequest`/`PostModelRequest` 加 `kind:"sampling"`、`request_id`、`attempt_number`、`thread_id`，`PostModelRequest` 另有 `status`、`error`、`token_usage`、`response_id`。

### stdout 输出契约

`[文档:DOC-HOOKS]`：`SessionStart`、`PreCompact`、`PostCompact`、`UserPromptSubmit`、`SubagentStop`、`Stop` 支持 `continue`、`stopReason`、`systemMessage`、`suppressOutput`（已解析但未实现）；`SubagentStart` 接受同形状但 `continue: false` 不会停掉 subagent；`PreToolUse` 与 `PermissionRequest` 只支持 `systemMessage`，返回其他字段会把该次 hook 标记为失败并继续工具调用；`PostToolUse` 支持 `systemMessage`、`continue: false`、`stopReason`。exit 0 且无输出视为成功并继续。

大输出：默认每条模型可见 hook 输出约 2500 token，超出时全文落到 `<temp_dir>/hook_outputs/<session_id>/<uuid>.txt`，模型只拿到首尾预览加文件路径；用 `additionalContextLimit` 调整阈值 `[文档:DOC-HOOKS]`。

## 5. 环境变量

hook 子进程环境 = 启动 codex 的进程环境 + codex 注入的 4 个变量 `[实测:SKLAB]`。

codex 注入的变量只有四个 `[实测:SKLAB]`：

| 变量 | 实测取值 |
|---|---|
| `PLUGIN_ROOT` | `<CODEX_HOME>\plugins\cache\<marketplace>\<name>\<version>` |
| `CLAUDE_PLUGIN_ROOT` | 同 `PLUGIN_ROOT` |
| `PLUGIN_DATA` | `<CODEX_HOME>\plugins\data\<name>-<marketplace>`（目录不预建，用之前自己建） |
| `CLAUDE_PLUGIN_DATA` | 同 `PLUGIN_DATA` |

`CODEX_PLUGIN_ROOT`、`PLUGIN_ID` 不注入 `[实测:SKLAB]`。

`CODEX_VERSION`、`CODEX_CI`、`CODEX_SHELL`、`CODEX_PERMISSION_PROFILE`、`CODEX_APP_RUNTIME_CLI_PATH`、`CODEX_MCP_NODE_PATH`、`CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY`、`CODEX_INTERNAL_ORIGINATOR_OVERRIDE`、`CODEX_SESSION_ID`、`CODEX_THREAD_ID`、`CODEX_TOOL_CALL_ID` 在实测里全部已存在于启动 codex 的父进程环境，属继承值；换一种启动方式可能就没有 `[实测:SKLAB]`。

**陷阱**：`CODEX_SESSION_ID`、`CODEX_THREAD_ID` 不是当前会话 id。实测 `CODEX_SESSION_ID=01a26dc0-…`、`CODEX_THREAD_ID=01a26e5b-…`，同一 hook 的 stdin `session_id=01a26e81-…`；当前会话 id 必须从 stdin JSON 读 `[实测:SKLAB]`。

其它实测事实 `[实测:SKLAB]`：

- 命令 `cwd` = 会话 `cwd`。
- `hooks/list` 返回的 `command` 已把 `${PLUGIN_ROOT}` 替换成缓存绝对路径：`node "<CODEX_HOME>\plugins\cache\<mk>\<name>\<version>/hooks/probe.mjs"`。
- `timeout: 7` 在 `hooks/list` 里是 `timeoutSec: 7`。
- hook 命令的可执行名走继承的 `PATH`：清单写 `node` 时 `argv[0]` 是 `C:\Program Files\nodejs\node.exe`；`CODEX_MCP_NODE_PATH` 指向的内置 node 不用于 hook 命令。清单无 `dependencies` 字段，hook 依赖的运行时要在插件文档里写清前置条件。
- SessionStart 触发点：`codex exec`（`source: "startup"`）与 `codex exec resume <id>`（`source: "resume"`）会跑；app-server `thread/start`（ephemeral 与非 ephemeral）不跑。`clear`/`compact`/`fork`/subagent start `[未验证]`。

## 6. 信任门

### 机制

- 非 managed hook 运行前必须审阅并信任**确切的 hook 定义**；Codex 把信任记在 hook 的当前 hash 上，新增或改动的 hook 会被标记待审并跳过 `[文档:DOC-HOOKS]`。
- 安装或启用插件**不会**自动信任其 hook；插件 hook 属于非 managed hook `[文档:DOC-HOOKS]`。
- 插件更新改了 bundled 脚本时，即使 hook 定义没变也要重新审阅 `[文档:DOC-HOOKS]`。
- managed hook（system、MDM、cloud、`requirements.toml`）按策略视为已信任，用户 hook 浏览器里不能禁用 `[文档:DOC-HOOKS]`。
- 审阅入口：CLI `/hooks`；桌面端 composer 里的 `Review hooks` 或 `Settings > Hooks` `[文档:DOC-HOOKS]` `[实测:LAB]`。

### 信任记录

存在 `$CODEX_HOME/config.toml` `[实测:LAB]`：

```toml
[hooks.state."labplug@labmp:hooks/hooks.json:session_start:0:0"]
trusted_hash = "sha256:5dd0f482…"
trusted_content_hash = "sha256:7f6fd754…"
```

key 格式 `<source>:<event_snake_case>:<matcherIndex>:<handlerIndex>` `[实测:LAB]`：

- 插件 hook：`<source>` = `<pluginId>:<相对插件根的 hooks 文件路径>`。
- 用户 config hook：`<source>` = config 文件绝对路径。
- 内联 hooks 的 `<source>` 段长什么样 `[未验证]`。

信任记录有两处 `[实测:TIE]`：

- `$CODEX_HOME/config.toml` 的 `[hooks.state.<key>]`：`trusted_hash`（必需）与 `trusted_content_hash`（可选覆盖键）。
- `$CODEX_HOME/.hook-trust/<64hex>`：一行 `sha256:…`，由 Codex 在首次 `trusted` 时自动写入（`hooks/list` 单独调用即可触发，不需要 `codex exec`）。

**不要手工造基线文件** `[实测:TIE]`：文件名不可推导（与 key、两段 hash 都无关；两段 hash 都变时文件名不变；同一 key 在不同 `CODEX_HOME`、不同插件安装绝对路径下文件名不同），文件必须 UTF-8 无 BOM（带 BOM 会被读成不匹配 → `modified`）。`<64hex>` 文件名的推导 `[未验证]`。

### 取 hash 与写入

**不要自己算 hash** `[实测:LAB]`。

app-server RPC `hooks/list`（`experimentalApi: true`，`params:{"cwds":["C:\\path\\to\\work"]}`）返回每个 hook 的 `key` 与 `currentHash` `[实测:LAB]`：

- 插件 hook 的 `currentHash` 是复合值 `sha256:<handlerHash>/sha256:<bundleFingerprint>`。
- 用户 config hook 是单个 `sha256:<handlerHash>`。

写入方式一（推荐）`[实测:TIE]`：RPC `config/batchWrite`，`value` 取 `currentHash` 复合串，codex 自己拆成 `trusted_hash`（第一段）与 `trusted_content_hash`（第二段）落盘。**keyPath 只有两种写法可用**：

```json
{
  "edits": [
    { "keyPath": "hooks.state", "mergeStrategy": "replace", "value": { "<key>": { "trusted_hash": "<currentHash>" } } }
  ],
  "reloadUserConfig": true
}
```

```json
{
  "edits": [
    { "keyPath": "hooks.state.\"<key>\".trusted_hash", "mergeStrategy": "replace", "value": "<currentHash>" }
  ],
  "reloadUserConfig": true
}
```

**未加引号的点分写法静默失败**：`keyPath: "hooks.state.<key>.trusted_hash"` 会被 key 里的 `.`（如 `hooks.json`）切分，实际写成 `[hooks.state."probe-b@probe-mp:hooks/hooks"."json:session_start:0:0"]`，`hooks/list` 仍是 `untrusted`，而 batchWrite 返回 `status: ok` `[实测:TIE]`。

返回 `{"status":"ok","version":"sha256:...","filePath":...}`，随后 `hooks/list` 的 `trustStatus` 为 `trusted` `[实测:TIE]`。

写入方式二：手改 `config.toml` `[实测:LAB]`。**Windows 上 key 必须用 TOML 字面量字符串**：

```toml
[hooks.state.'C:\Users\...\config.toml:session_start:0:0']
```

用 `"..."` 会让 `\U` 变成非法 unicode escape → `Invalid configuration; using defaults`，`hooks/list` 返回空数组加 parse error（静默失败）。

值必须带 `sha256:` 前缀，去掉即 `modified` `[实测:TIE]`。手改 `config.toml` 后**运行中的 app-server 立即生效**，不需要重启进程 `[实测:TIE]`。

### 信任语义（实测）

判定模型（`H` = 当前第一段，`F` = 当前第二段）`[实测:TIE]`：

1. 没有 `trusted_hash` → `untrusted`，不看 `trusted_content_hash`，也不看基线文件。
2. `trusted_hash` ≠ `H`（写成 `F`、写成复合串 `H/F`、去掉 `sha256:` 前缀）→ `modified`。
3. `trusted_hash` == `H`：
   - 有 `trusted_content_hash`：与 `F` 比，相等 → `trusted`，不等 → `modified`（**优先于**基线文件）。
   - 没有 `trusted_content_hash`：读 `.hook-trust/<64hex>`，等于 `F` → `trusted`，不等 → `modified`。
   - 两者都没有 → `trusted`，并自动写入基线（内容 = `F`）。
4. `modified` 不自愈：连续两次 `hooks/list` 仍是 `modified`，基线不被覆盖。

实测矩阵（每格从干净状态开始）`[实测:TIE]`：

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
- 不跑时的 CLI 输出：`untrusted` 无 `hook:` 输出；`modified` 打印 `hook: SessionStart` 加 `hook: SessionStart Failed`，turn 继续 `[实测:TIE]`。
- 信任记录跨进程、跨会话、跨 `codex plugin remove` + `plugin add` 保留 `[实测:SKLAB]`。

插件专属文案 `plugin contents changed; hook approval required` `[实测:LAB]` `[实测:BIN]`。

### 绕过

`--dangerously-bypass-hook-trust` **在 0.177.4 有效**：无任何信任记录时未信任的插件 hook 也执行；输出两次 `warning: '--dangerously-bypass-hook-trust' is enabled. Enabled hooks may run without review for this invocation.` `[实测:TIE]` `[实测:BIN]` `[文档:DOC-HOOKS]`。

`bypass_hook_trust = true` 写进 `config.toml` 顶层**无效**，`-c bypass_hook_trust=true` 也无效：两种状态下 hook 都不跑；app-server `config/read` 的有效 `config` 里没有这个键，只出现在 `origins`；`codex.exe` 字符串表里 `bypass_hook_trust` 出现 15 次 `[实测:TIE]`。

### 项目级 hooks 是另一道门

项目级 `.codex/hooks.json` 由**项目信任门**管，不是 hook 信任 `[实测:LAB]`：

```
warning: Untrusted project-local configuration is disabled. Run 'codex exec --trust' to allow...
```

`--dangerously-bypass-hook-trust` 绕不过，需要 `--trust`，会写 `[projects.'<小写路径>'] trust_level = "trusted"`。

## 7. hooks 的查找位置（非插件）

`[文档:DOC-HOOKS]`：

| 作用域 | hooks.json 位置 |
|---|---|
| System（macOS/Linux） | `/etc/codex/hooks.json` |
| System（Windows） | `%ProgramData%\OpenAI\Codex\hooks.json` |
| User | `$CODEX_HOME/hooks.json`（未设时 Windows 为 `%USERPROFILE%\.codex\hooks.json`） |
| 受信任项目 | `.codex/hooks.json` |

Codex 从项目根到工作目录检查 `.codex`，只从受信任的项目层加载；用户层与系统层在未信任项目里仍可加载。`requirements.toml` 里可定义 managed hooks；`allow_managed_hooks_only = true` 会跳过用户、项目、会话与**插件**来源的 hook，只保留 managed hook `[文档:DOC-HOOKS]`。

## 8. 限制

- 含 lifecycle hooks 的插件不能进公开插件目录，只能手动安装到 Codex 桌面 `[文档:DOC-BUILD]` `[文档:DOC-SUB]`。
- 插件 hook 在云编排的 ChatGPT Work 里不支持；同步 Work 只支持 Agent Security 里配置的 admin MCP hook `[文档:DOC-PLG]`。
- hook 脚本必须存在于执行环境里；在网页上安装插件不会部署脚本；企业可用 MDM 部署 `[文档:DOC-PLG]`。
