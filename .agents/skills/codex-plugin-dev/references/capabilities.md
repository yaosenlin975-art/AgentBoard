# 六种能力载体

来源标记含义见 `../SKILL.md` 第 0 节。

## 1. skill

- 清单字段：`"skills": "./skills/"`（本机 51 例全是这个值）`[实测:CUR/BUN/PRT]`。
- 落点：`skills/<name>/SKILL.md`，frontmatter 含 `name` + `description` `[实测:CUR]`。
- 本机 132 个插件共 315 个 `SKILL.md`；frontmatter 里除 `name`/`description` 外还出现过 `metadata`（24）、`license`（18）、`version`（11）、`disable-model-invocation`（6）、`compatibility`（5）、`references`（1）`[实测:CUR/BUN/PRT]`。
- 可移植包自动发现根 `skills/`，清单不需要 `skills` 字段 `[文档:DOC-BUILD]`。
- 安装后要新开会话或新对话才能用 bundled skills `[文档:DOC-PLG]`。

## 2. MCP server

- 清单字段：`"mcpServers": "./.mcp.json"`（本机 4 例）`[实测:CUR/BUN/PRT]`。
- 子进程 stdio `[实测:LAB]`。本机样本 `build-ios-apps/.mcp.json` `[实测:CUR]`：

```json
{
  "mcpServers": {
    "xcodebuildmcp": {
      "command": "npx",
      "args": ["-y", "xcodebuildmcp@latest", "mcp"],
      "env": { "XCODEBUILDMCP_ENABLED_WORKFLOWS": "simulator,ui-automation,debugging,logging" }
    }
  }
}
```

- `.mcp.json` 可用字段：`command`、`args`、`cwd`、`env`、`env_vars`、`enabled`、`enabled_tools`、`omit_tools_from`、`default_tools_approval_mode`、`tools.<name>.approval_mode`、`tools.<name>.output_token_limit`、`startup_timeout_sec`、`tool_timeout_sec` `[实测:LAB]`。
- 子进程环境是白名单：`env` 的键值直接给子进程；`env_vars` 只转发宿主里已存在的同名变量，宿主没有就不注入。宿主其它变量不继承，`PATH`、`CODEX_HOME`、`PLUGIN_ROOT` 都不在子进程里 `[实测:SKLAB]`。实测：`.mcp.json` 写 `env: {"PROBE_ENV":"from-mcp-json"}` 与 `env_vars: ["PROBE_HOST_VAR","PROBE_MISSING_VAR"]`，宿主设 `PROBE_HOST_VAR=from-host-env`，子进程 env 只有 `PROBE_ENV=from-mcp-json` 与 `PROBE_HOST_VAR=from-host-env` `[实测:SKLAB]`。
- `cwd` 相对插件根解析：`"."` 落到缓存目录 `<CODEX_HOME>/plugins/cache/<mk>/<name>/<version>/` `[实测:SKLAB]`。
- `codex mcp list --json` 的 `transport` 带 `type`、`command`、`args`、`env`、`env_vars`、`cwd`、`startup_timeout_sec`、`tool_timeout_sec` `[实测:SKLAB]`。

### 2.1 MCP Apps 面板（插件自带 UI）

清单无 UI 字段 `[实测:CUR]`。面板由 MCP server 的资源与工具 `_meta` 提供，桌面端渲染层具备读取路径 `[实测:SKLAB]` `[实测:HOST]`；隔离 `app-server` 资源读取不等于真实桌面端已渲染。

最小实现要素 `[实测:SKLAB]`：

1. `initialize` 声明 `capabilities: {tools:{listChanged:false}, resources:{listChanged:false, subscribe:false}}`。
2. `resources/list` 返回面板资源：`uri` 用 `ui://<name>/<file>.html`，`mimeType` 为 `text/html;profile=mcp-app`，`_meta.ui` 带 `prefersBorder` 与 `csp: {connectDomains, resourceDomains}`，可选 `openai/widgetDescription`。
3. `resources/read` 返回 `contents: [{uri, mimeType, text:<面板 HTML>, _meta}]`。
4. 面板工具的描述符带 `_meta: {"ui":{"resourceUri":"<面板 uri>"},"openai/outputTemplate":"<面板 uri>"}`；不带 `_meta` 的工具不渲染面板。
5. 面板 HTML 走 MCP Apps bridge：向 `window.parent` 发 `ui/initialize`，完成后发 `ui/notifications/initialized`，用 `tools/call` 调工具，监听 `ui/notifications/tool-result`。

宿主侧行为 `[实测:SKLAB]` `[实测:HOST]`：

- app-server `mcpServerStatus/list` 的每个 server 条目带 `tools`（含工具 `_meta`）与 `resources`（含 `mimeType` 与 `_meta`）。
- app-server `mcpServer/resource/read`（`params: {server, uri, threadId?}`）能取回面板 HTML。
- 渲染层读取面板 URI 的顺序：`data.ui.resourceUri` → `data["ui/resourceUri"]` → `data["openai/outputTemplate"]`；接受的 mimeType 是 `text/html;profile=mcp-app` 与 `text/html+skybridge`。
- 渲染层握手期望：收到 `ui/initialize`（`params` 含 `appInfo`、`appCapabilities`、`protocolVersion`）后，5 秒内没收到 `ui/notifications/initialized` 就报 `The app didn't finish initializing within 5 seconds. Check that it sends ui/notifications/initialized after ui/initialize completes.`
- 面板可用的其它宿主方法：`ui/request-display-mode`、`ui/message`、`ui/update-model-context`、`ui/notifications/host-context-changed`、`ui/notifications/sandbox-resource-ready`。
- 渲染开关 `enable_mcp_apps` 默认 false、stage `under development`；`codex features enable enable_mcp_apps` 写 `[features] enable_mcp_apps = true` `[实测:CLI]`；`codex features list --enable <未知名>` 报 `Error: Unknown feature flag: <名>` `[实测:SKLAB]`。
- `codex.exe` 字符串表含 `openai/outputTemplate` 与 `ui/resourceUri`，不含 `profile=mcp-app`、`ui/initialize`、`prefersBorder`；这三个只出现在 `webview.asar` `[实测:BIN]` `[实测:HOST]`。

当前桌面包 `26.1212.2500.0` / CLI `0.178.0-alpha.5` 已只读核对 `[实测:LIVE]`；真实桌面渲染仍由独立验收负责，未写成通过。

未验证 `[未验证]`：

- `enable_mcp_apps=true` 时面板在桌面端是否实际渲染。
- `_meta.ui.csp` 的 `connectDomains` / `resourceDomains` 为空数组时，面板内联脚本与外链资源是否被放行。
- 面板内 `tools/call` 是否受 `.mcp.json` 的 `approval_mode` 约束。
- 人设 role 文件、工具 allow-list 与技能可见性是否能被当前宿主强制执行；面板可读写状态不等于宿主策略已生效。
- `text/html+skybridge` 与 `text/x-dil;profile=mcp-app` 的用途。
- 安装后可在 Codex 配置里调插件级 MCP 策略，官方示例 `[文档:DOC-BUILD]`：

```toml
[plugins."my-plugin".mcp_servers.docs]
enabled = true
default_tools_approval_mode = "prompt"
enabled_tools = ["search"]

[plugins."my-plugin".mcp_servers.docs.tools.search]
approval_mode = "approve"
```

  官方示例的 key 不带 `@marketplace`，本机 `[plugins."<name>@<mk>"]` 都带；插件级 `mcp_servers` 的实际 key 形式 `[未验证]`。
- 便携格式用根 `mcp.json`，每个 server 要声明 `type`（如 `streamable-http`）与 `extensions.com.openai.auth` `[文档:DOC-BUILD]`；不要把 `.mcp.json` 直接改名成 `mcp.json`。
- 公开提交时远程 MCP 的 `auth.type` ∈ `none | oauth | mixed`；`oauth`/`mixed` 需 `authorizationUrl`、`tokenUrl`、`client.mode`（`provided`/`dcr`/`cimd`）`[文档:DOC-BUILD]`。固定 bearer token / API key 不支持公开远程 MCP 提交 `[文档:DOC-BUILD]`。

## 3. app 连接器

- 清单字段：`"apps": "./.app.json"`（本机 101 例）`[实测:CUR/BUN/PRT]`。
- `.app.json` 形状 `[实测:CUR]`：

```json
{ "apps": { "figma": { "id": "connector_68df038e0ba48191908c8434991bbac2" } } }
```

- **插件不含实现**，指向已注册的远程 ChatGPT 连接器 `[实测:LAB]`。
- OpenAI 扩展的 `apps` 字段只用于 `.app.json` 里已注册的 MCP server 映射 `[文档:DOC-BUILD]`。
- 含 `apps` / `.app.json` 的 ZIP 目前不能提交公开目录 `[文档:DOC-SUB]`。

## 4. hooks

完整内容见 `hooks.md`。要点：

- 清单内联 `hooks` 对象，或默认路径 `hooks/hooks.json`；两种写法都被官方认可，清单显式值**替换**默认发现 `[文档:DOC-HOOKS]` `[文档:DOC-BUILD]`。
- 内联值本身是 hooks.json 形状（带外层 `hooks` 键）`[实测:BUN]`。
- 仅手动安装到 Codex 桌面的插件支持 lifecycle hooks；含 hooks 的插件不能进公开目录 `[文档:DOC-BUILD]` `[文档:DOC-SUB]`。

## 5. commands

- 目录约定 `commands/*.md`，**清单无对应字段** `[实测:CUR]`。
- 本机 120 个 curated 里 5 个插件有 `commands/`（build-macos-apps、cloudflare、expo、figma、vercel）`[实测:CUR]`。
- frontmatter 不是必需的：16 个 `commands/*.md` 里 7 个有 frontmatter，其余首行是 `# /<name>` `[实测:CUR]`。
- 出现过的 frontmatter 键：`description`×7、`allowed-tools`×2、`argument-hint`×2 `[实测:CUR]`。
- 示例 `[实测:CUR]`：

```markdown
---
description: Deploy the current project to Vercel.
---

# Deploy to Vercel
```

## 6. agents

- 目录约定 `agents/openai.yaml` 或 `agents/*.md`，**清单无对应字段** `[实测:CUR]`。
- 本机 120 个 curated 里 11 个插件有 `agents/`：8 个只有 `openai.yaml`，`figma` 是 `openai.yaml` + 4 个 `*.md`，`vercel` 只有 `*.md`（另有 `.md.tmpl` 模板），`superpowers` 只有 `code-reviewer.md` `[实测:CUR]`。
- `openai.yaml` 出现位置有两类 `[实测:CUR]`：
  - 插件级：`<plugin>/agents/openai.yaml`
  - per-skill：`<plugin>/skills/<skill>/agents/openai.yaml`
- `openai.yaml` 字段 `[实测:CUR]`：

```yaml
interface:
  display_name: "Figma"
  short_description: "Use Figma for design-to-code work"
  icon_small: "./assets/figma-small.svg"
  icon_large: "./assets/figma.png"
  default_prompt: "Use Figma to inspect the target design."
  brand_color: "#37C38F"        # 部分插件有
dependencies:
  tools:
    - type: "mcp"
      value: "neon"
      description: "Neon MCP server"
      transport: "streamable_http"
      url: "https://mcp.neon.tech/mcp"
    - type: "cli"
      value: "adb"
      description: "Android Debug Bridge"
policy:
  allow_implicit_invocation: false
```

- `interface` 里实测出现过的键：`display_name`、`short_description`、`icon_small`、`icon_large`、`brand_color`、`default_prompt` `[实测:CUR]`。
- `dependencies.tools[]` 的 `type` 实测取值 `mcp` 与 `cli`；`mcp` 条目带 `transport` 与 `url` `[实测:CUR]`。
- `policy.allow_implicit_invocation` 实测取值 `true` / `false` `[实测:CUR]`。
- `agents/*.md` 是纯 Markdown 指令文件，无 frontmatter `[实测:CUR]`。

## 7. 插件 UI 入口

- 清单无 `ui` / `panel` / `iframe` 字段 `[实测:CUR]`。
- 插件自带面板走第 2.1 节的 MCP Apps 资源 `[实测:SKLAB]` `[实测:HOST]`。
- `figma` 插件带 `ui/figma-workbench.html`，清单不引用它；其 README 把 `commands/`、`hooks.json`、`scripts/`、`ui/` 称为 "example convention directories kept alongside the imported workflow bundle" `[实测:CUR]`。
- 宿主侧机制：visualize 技能输出的 `visualize{"path":"<abs>"}` 引用标签由宿主内联渲染；artifact session `[实测:LAB]`。
