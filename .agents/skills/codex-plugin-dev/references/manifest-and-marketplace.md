# 清单与 marketplace

来源标记含义见 `../SKILL.md` 第 0 节。

## 1. 两种清单格式

| 格式 | 清单位置 | OpenAI 专有设置 | 本机样本 |
|---|---|---|---|
| Codex 兼容布局 | `<plugin>/.codex-plugin/plugin.json` | 根字段 `interface` / `apps` / `hooks` / `skills` / `mcpServers` | 132 个（120 curated + 7 bundled + 5 primary-runtime）`[实测:CUR/BUN/PRT]` |
| 可移植 Agent Plugins | `<plugin>/plugin.json`（根） | `extensions.com.openai` | 0 个 `[实测:CUR/BUN/PRT]` |

官方规则 `[文档:DOC-BUILD]` `[文档:DOC-SUB]`：

- 根 `plugin.json` 是可移植入口，需 `$schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json"`。
- `extensions.com.openai` 存在时，它**整体替换** `.codex-plugin/plugin.json` 的 OpenAI 设置，两者不合并。
- `extensions.com.openai` 缺席时，回退读 `.codex-plugin/plugin.json`。
- 可移植包自动发现根 `skills/` 与根 `mcp.json`；在扩展或兼容清单里写 `skills` / `mcpServers` 不能替换、禁用或追加这些组件，只对没有可识别根清单的包生效。
- 便携 `mcp.json` 与 `.mcp.json` 不通用：便携格式要为每个 server 声明 `type`（如 `streamable-http`），不要直接改名。
- 可移植格式能否在本机 Codex 0.177.4 安装运行 `[未验证]`。

## 2. `.codex-plugin/plugin.json` 字段（120 个 curated 实测频次）

来源：`C:\Users\31633\.codex\.tmp\plugins\plugins\` 下 120 个 `.codex-plugin/plugin.json` 全量解析 `[实测:CUR]`。

| 字段 | 频次 |
|---|---|
| `name` / `version` / `description` / `author` / `repository` / `license` / `keywords` / `interface` | 120 |
| `homepage` | 116 |
| `apps` | 100 |
| `skills` | 41 |
| `mcpServers` | 2 |
| `hooks` | 0（4 例内联对象全在 `openai-bundled`） |
| `bundledContentVariant` | 0（1 例在 `openai-bundled/visualize`，值 `"live-disabled"`） |

`author` 形状：`{name, email?, url?}` `[实测:CUR]`。

**清单里不存在**：`permissions`、`env`、`dependencies`、`sandbox`、`ui`、`panel`、`iframe` `[实测:CUR]`。

字段取值实测：

- `skills` 恒为 `"./skills/"`（本机 51 例，含 bundled 与 primary-runtime）`[实测:CUR/BUN/PRT]`。
- `apps` 恒为 `"./.app.json"`（101 例）`[实测:CUR/BUN/PRT]`。
- `mcpServers` 恒为 `"./.mcp.json"`（4 例）`[实测:CUR/BUN/PRT]`。
- `license`：MIT×113、Apache-2.0×4、Proprietary×2、`LicenseRef-Figma-Developer-Terms`×1 `[实测:CUR]`。
- `category`：Productivity×61、Coding×28、Research×21、Lifestyle×5、Design×4、Engineering×1 `[实测:CUR]`；bundled 与 primary-runtime 另出现 `Developer Tools` `[实测:BUN/PRT]`。

## 3. `interface` 子字段

| 字段 | curated 频次 | 说明 |
|---|---|---|
| `displayName` / `shortDescription` / `longDescription` / `developerName` / `category` / `capabilities` / `defaultPrompt` | 120 | — |
| `logo` | 119 | Codex 包校验必填 `[文档:DOC-SUB]` |
| `composerIcon` | 118 | Codex 包校验必填 `[文档:DOC-SUB]` |
| `screenshots` | 118 | — |
| `websiteURL` | 116 | MCP 审阅必填 `[文档:DOC-SUB]` |
| `privacyPolicyURL` | 115 | MCP 审阅必填 `[文档:DOC-SUB]` |
| `termsOfServiceURL` | 108 | MCP 审阅必填 `[文档:DOC-SUB]` |
| `brandColor` | 42 | `#RRGGBB`，浅色主题对比度 ≥2:1 `[文档:DOC-SUB]` |
| `supportURL` | 0（curated）；bundled 与 primary-runtime 有 | MCP 审阅必填 `[文档:DOC-SUB]` |
| `logoDark` | 0（curated）；`visualize`、`latex` 有 | `[实测:BUN]` |
| `brandColorDark` / `composerIconDark` | 0 | 仅文档 `[文档:DOC-SUB]` |

官方长度上限（提交公开目录时）`[文档:DOC-SUB]`：`displayName` ≤30、`shortDescription` ≤30、`longDescription` ≤4000、`developerName` ≤80、`defaultPrompt` 最多 3 条 × ≤128 字符、`capabilities` 最多 20 条 × ≤120 字符。`defaultPrompt` 超长会被截断 `[实测:LAB]`。

`capabilities`：本机 120 个 curated 只出现 `Write`×36、`Interactive`×33、`Read`×17 `[实测:CUR]`；官方示例用自由文本标签（如 `"Search notes"`）`[文档:DOC-SUB]`。**它是商店展示标签，不是执行沙箱授权** `[实测:CUR]` `[文档:DOC-PLG]`。取值不校验：写 `["Read","Write","BogusCapability"]` 的清单 `codex plugin add` 仍然 exit 0，app-server `plugin/installed` 的 `interface.capabilities` 原样返回这三个值 `[实测:SKLAB]`。

app-server `plugin/installed` 返回的 `interface` 全字段：`displayName`、`shortDescription`、`longDescription`、`developerName`、`category`、`capabilities`、`websiteUrl`、`privacyPolicyUrl`、`termsOfServiceUrl`、`defaultPrompt`、`brandColor`、`composerIcon`、`composerIconUrl`、`logo`、`logoDark`、`logoUrl`、`logoUrlDark`、`screenshots`、`screenshotUrls` `[实测:SKLAB]`。

## 4. 官方文档新增、但本机样本里没有的字段

`[文档:DOC-BUILD]` `[文档:DOC-SUB]`，本机 132 个插件均未出现 `[实测:CUR/BUN/PRT]`：

- `extensions.com.openai.onboardingSkill`：指向包内 `SKILL.md` 的相对路径；Codex 兼容格式把同名字段放 `.codex-plugin/plugin.json` 根部。
- `extensions.com.openai.review`：`test_cases.positive`（初次 MCP 审阅需 5 条）、`test_cases.negative`（3 条）、`demo_recording_url`、`commerce`、`commerce_description`。
- `extensions.com.openai.publication`：`countries`、`release_notes`、`translations.<locale>.{subtitle,description}`。
- `id`：managed plugin catalog 用的身份标识。
- ZIP 元数据拒绝 `test_credentials` 与 `reviewer_instructions`。

## 5. marketplace.json

结构 `[实测:LAB]` `[文档:DOC-BUILD]`：

```json
{
  "name": "local-example-plugins",
  "interface": { "displayName": "Local Example Plugins" },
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

- 顶层 `name` 是 marketplace 标识，`interface.displayName` 是商店里显示的标题 `[文档:DOC-BUILD]`。
- `source.path` 相对 marketplace root（不是相对 `.agents/plugins/`），以 `./` 开头且必须留在 root 内 `[文档:DOC-BUILD]`。
- local entry 的 `source` 也可以直接是字符串路径（如 `"./plugins/my-plugin"`）`[文档:DOC-BUILD]`。
- `policy.installation` ∈ `NOT_AVAILABLE | AVAILABLE | INSTALLED_BY_DEFAULT` `[实测:LAB]` `[实测:BIN]`。
- `policy.authentication` ∈ `ON_INSTALL | ON_USE` `[实测:LAB]` `[实测:BIN]`。
- 每条 entry 都要带 `policy.installation`、`policy.authentication`、`category` `[文档:DOC-BUILD]`。

### source 形态

| 形态 | 写法 | 证据 |
|---|---|---|
| local | `{"source":"local","path":"./plugins/x"}` | 120 个 curated 全是 local `[实测:CUR]` |
| git（仓库根） | `{"source":"url","url":"https://…","ref":"main"}` | `[文档:DOC-BUILD]` |
| git（子目录） | `{"source":"git-subdir","url":"https://…","path":"./plugins/x","ref":"main"}` | `[文档:DOC-BUILD]` |
| npm | `{"source":"npm","package":"@scope/x","version":"^1.2.0","registry":"https://registry.npmjs.org"}` | `[文档:DOC-BUILD]` |

- `codex.exe` 字符串表出现 `path git url ref sha git-subdir npm package registry sourceType` `[实测:BIN]`，据此推断 git 形态至少支持 `url` 与 `git-subdir` `[推断]`。
- 任务记录里 marketplace entry 的 `source.source` 记为 `local`/`git`/`npm` `[实测:LAB]`；与文档的 `url`/`git-subdir` 命名不一致，**以哪个为准 `[未验证]`**。
- git entry 可用 `ref` 或 `sha`；解析失败的 entry 会被跳过，不让整个 marketplace 失败 `[文档:DOC-BUILD]`。
- npm entry：`package` 必填、`version` 可选（不接受 path/URL 选择器）、`registry` 必须是不带凭据/query/fragment 的 HTTPS URL；下载时不跑 lifecycle script；需要本机有 npm CLI `[文档:DOC-BUILD]`。

### 索引路径

CLI 识别的四个路径 `[实测:LAB]`，`codex.exe` 字符串表含这四个文件名 `[实测:BIN]`：

1. `<root>/.agents/plugins/marketplace.json`
2. `<root>/.agents/plugins/api_marketplace.json`
3. `<root>/.claude-plugin/marketplace.json`
4. `<root>/.cursor-plugin/marketplace.json`

都不存在 → `marketplace root does not contain a supported manifest` `[实测:LAB]`。

官方文档只列了前三种位置里的 repo `.agents/plugins/marketplace.json`、legacy `.claude-plugin/marketplace.json`、personal `~/.agents/plugins/marketplace.json` `[文档:DOC-BUILD]`，未提 `api_marketplace.json` 与 `.cursor-plugin/marketplace.json`。以实测为准。

### 保留名

`openai-bundled`、`openai-bundled-alpha`、`openai-primary-runtime` 不能从外部源添加，报 `marketplace ? is reserved and cannot be added from this source` `[实测:LAB]` `[实测:BIN]`。桌面端是否同样拒绝 `[未验证]`。

### 命名一致性

`name` 为 kebab-case、≤64 字符 `[实测:LAB]` `[文档:DOC-SUB]`。安装时只校验一条：**清单 `name` 必须等于 marketplace entry 的 `name`；文件夹名不参与校验** `[实测:SKLAB]`。

| 文件夹名 | 清单 `name` | entry `name` | `codex plugin add` |
|---|---|---|---|
| `plugin-a` | `probe-a-manifest` | `probe-a-entry` | exit 1，报 ``Error: plugin.json name `probe-a-manifest` does not match marketplace plugin name `probe-a-entry` `` |
| `plugin-b` | `probe-b` | `probe-b` | exit 0，`Added plugin \`probe-b\` from marketplace \`probe-mp\`.` |

报错里的两个名字用反引号包裹 `[实测:SKLAB]`。

### 安装与缓存快照

- `codex plugin marketplace add <本地路径>` 只注册源目录，不拷贝文件：输出 `Installed marketplace root: <源目录>`；`marketplace list --json` 的 `root` 是源目录 `[实测:SKLAB]`。
- `codex plugin add` 把插件整包复制到 `$CODEX_HOME/plugins/cache/<marketplace>/<name>/<version>/`，目录名是清单 `version`（实测 `0.2.0`），本地源也不是 `local` `[实测:SKLAB]`。
- 缓存是快照：改源目录后缓存内容不变，`codex plugin list` 不刷新；对已安装插件重跑 `codex plugin add <id>` 会重新同步（exit 0，打印 `Added plugin …`）；`codex plugin remove <id>` 删除缓存目录 `[实测:SKLAB]`。

## 6. 路径规则

- `plugin.json`、`mcp.json`、`skills/`、`assets/` 放在插件根 `[文档:DOC-BUILD]`。
- 用 Codex overlay 时，`.codex-plugin/` 里只放 `plugin.json`；被引用的 hooks、`.app.json` 等资源留在插件根 `[文档:DOC-BUILD]`。
- `extensions.com.openai` 或兼容清单里的路径相对插件根、以 `./` 开头 `[文档:DOC-BUILD]`。
- 图标建议放 `./assets/`；支持 PNG/JPEG/WebP/SVG，≤5 MiB，方形且 ≥48×48，光栅图任一边 ≤4096 px；SVG 需方形数值尺寸或方形 viewBox ≥48 `[文档:DOC-SUB]`。
