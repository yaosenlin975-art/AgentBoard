# 不要尝试

来源标记含义见 `../SKILL.md` 第 0 节。以下路径全部已实测锁死 `[实测:LAB]`。

## 1. asar 解包重打包

拦截机制：

- WindowsApps ACL：用户只有 RX，仅 TrustedInstaller / SYSTEM 为 F。
- fuse：`EnableEmbeddedAsarIntegrityValidation=ENABLED`、`OnlyLoadAppFromAsar=ENABLED`。
- `ChatGPT.exe` 内嵌 PE 资源 `/INTEGRITY/ELECTRONASAR/#1033` 存 asar header JSON 段的 SHA256（已实测匹配）。
- `AppxBlockMap.xml` 2929 条分块哈希 + `AppxSignature.p7x`。

## 2. 资源劫持

拦截机制：

- `desktop6:FileSystemWriteVirtualization=disabled`。
- `desktop6:RegistryWriteVirtualization=disabled`。
- 无 `MutablePackageDirectory`。

## 3. DLL 进程注入

未执行，不推荐。

## 4. 其余 fuse（全部 DISABLED / ENABLED 锁死）

| fuse | 状态 |
|---|---|
| `RunAsNode` | DISABLED |
| `EnableNodeOptionsEnvironmentVariable` | DISABLED |
| `EnableNodeCliInspectArguments` | DISABLED |
| `EnableCookieEncryption` | ENABLED |
| `LoadBrowserProcessSpecificV8Snapshot` | DISABLED |
| `GrantFileProtocolExtraPrivileges` | DISABLED |
| `EnableFuses` | ENABLED |

## 5. 自动更新会覆盖一切

自动更新是整包 MSIX 落地 + Windows 验签，任何就地改动都会被覆盖或校验失败。

## 6. 可用的替代路径

- 插件自带 UI 面板：MCP server 的 MCP Apps 资源（`ui://…` + `mimeType: text/html;profile=mcp-app` + 面板工具 `_meta`），见 `capabilities.md` 第 2.1 节 `[实测:SKLAB]` `[实测:HOST]`。渲染开关 `enable_mcp_apps` 默认 false，用 `codex features enable enable_mcp_apps` 打开。
- 宿主内联渲染：visualize 技能输出的 `visualize{"path":"<abs>"}` 引用标签、artifact session `[实测:LAB]`。
- 官方外观入口：`appearanceTheme`（system/light/dark）、`appearanceLightChromeTheme`、`appearanceDarkChromeTheme`、`appearanceLightCodeThemeId`。
- 改宿主自带前端：CDP 注入，见 `desktop-cdp.md`。
