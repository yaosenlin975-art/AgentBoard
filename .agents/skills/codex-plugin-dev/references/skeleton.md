# 骨架与变体

来源标记含义见 `../SKILL.md` 第 0 节。最小三件套见 `../SKILL.md` 第 4 节；本文件给带 hooks / MCP / app 的变体。

## 1. 目录总览

```
my-marketplace/
├── .agents/plugins/marketplace.json
└── plugins/my-plugin/
    ├── .codex-plugin/plugin.json     # 必需
    ├── .mcp.json                     # 可选：mcpServers 字段指向它
    ├── .app.json                     # 可选：apps 字段指向它
    ├── assets/                       # logo / composerIcon / 截图
    ├── skills/<skill>/SKILL.md       # 可选
    ├── commands/*.md                 # 可选，目录约定，清单无字段
    ├── agents/openai.yaml            # 可选，目录约定，清单无字段
    ├── hooks/hooks.json              # 可选，默认发现路径
    └── scripts/                      # 可选
```

`[实测:CUR]` `[文档:DOC-BUILD]`。

## 2. 带 MCP server 的清单片段

```json
{
  "name": "my-plugin",
  "version": "0.1.0",
  "description": "Plugin with a bundled stdio MCP server.",
  "author": { "name": "Your Name", "email": "you@example.com", "url": "https://example.com" },
  "homepage": "https://example.com/my-plugin",
  "repository": "https://github.com/example/my-plugin",
  "license": "MIT",
  "keywords": ["demo", "mcp"],
  "skills": "./skills/",
  "mcpServers": "./.mcp.json",
  "interface": { "displayName": "My Plugin", "shortDescription": "…", "longDescription": "…",
                 "developerName": "Your Name", "category": "Productivity",
                 "capabilities": ["Read", "Write"],
                 "defaultPrompt": ["Use My Plugin to …"],
                 "logo": "./assets/logo.png", "composerIcon": "./assets/icon.png" }
}
```

`.mcp.json` `[实测:CUR]`：

```json
{
  "mcpServers": {
    "my-server": {
      "command": "node",
      "args": ["./scripts/server.mjs"],
      "env": { "MY_FLAG": "1" },
      "startup_timeout_sec": 30,
      "tool_timeout_sec": 120
    }
  }
}
```

## 3. 带 app 连接器的清单片段

```json
{ "apps": "./.app.json" }
```

`.app.json` `[实测:CUR]`：

```json
{ "apps": { "figma": { "id": "connector_68df038e0ba48191908c8434991bbac2" } } }
```

连接器 id 来自 ChatGPT 里已注册的连接；插件不含实现 `[实测:LAB]`。含 `apps` 的 ZIP 不能提交公开目录 `[文档:DOC-SUB]`。

## 4. 带 hooks 的两种写法

### 默认发现（推荐）

`plugins/my-plugin/hooks/hooks.json`：

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "python3 hooks/session_start.py",
            "statusMessage": "Loading plugin context"
          }
        ]
      }
    ]
  }
}
```

清单里不写 `hooks` 字段即可 `[文档:DOC-HOOKS]`。

### 清单显式指向

```json
{ "hooks": "./hooks/hooks.json" }
```

或路径数组、或内联对象（带外层 `hooks` 键）`[文档:DOC-HOOKS]` `[实测:BUN]`。显式值**替换**默认发现，不叠加。

命令里可用 `PLUGIN_ROOT` 指向已安装插件根 `[文档:DOC-HOOKS]`；实际取值 `[未验证]`。

## 5. agents / commands

`plugins/my-plugin/agents/openai.yaml` `[实测:CUR]`：

```yaml
interface:
  display_name: "My Plugin"
  short_description: "What it does"
  icon_small: "./assets/icon-small.svg"
  icon_large: "./assets/icon.png"
  default_prompt: "Use My Plugin to …"
```

`plugins/my-plugin/commands/my-command.md` `[实测:CUR]`：

```markdown
---
description: What this command does.
argument-hint: [arg]
---

# /my-command

Steps…
```

frontmatter 可省略，省略时首行写 `# /<name>` `[实测:CUR]`。

## 6. 注册到验证

```powershell
$env:CODEX_HOME = 'D:\tmp\codex-home-plugin-dev'   # 隔离，避免污染真实配置 [实测:LAB]
codex plugin marketplace add D:\path\to\my-marketplace
codex plugin marketplace list --json
codex plugin list --available --json
codex plugin add my-plugin@my-marketplace
codex plugin list --json
Get-Content "$env:CODEX_HOME\config.toml"
Get-ChildItem "$env:CODEX_HOME\plugins\cache\my-marketplace\my-plugin" -Recurse -Depth 1
# hooks：先看信任状态
codex plugin remove my-plugin@my-marketplace
codex plugin marketplace remove my-marketplace
```

验收检查点：

1. `marketplace list --json` 里出现你的 marketplace 与 root。
2. `plugin list --available --json` 里 `available[]` 出现你的插件。
3. 安装后 `config.toml` 出现 `[plugins."my-plugin@my-marketplace"]` + `enabled = true` `[实测:LAB]`。
4. 缓存目录里 `plugin.json` 字节数与源一致 `[实测:LAB]`。
5. 新开会话后 skill 可见 `[文档:DOC-PLG]`。
6. 有 hooks 时，`/hooks` 里能看到并信任；未信任一律不跑 `[实测:LAB]`。
