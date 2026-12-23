# 桌面端 CDP 前端注入

来源标记含义见 `../SKILL.md` 第 0 节。本节全部来自端到端实测 `[实测:LAB]`，官方文档未覆盖桌面端前端（`openai/codex` 仓库只含 CLI `[文档:DOC-PLG]`）。

## 1. 启动命令

```powershell
Start-Process "$env:LOCALAPPDATA\Microsoft\WindowsApps\chatgpt-desktop.exe" -ArgumentList '--remote-debugging-port=9333'
```

三个前提缺一不可：

1. **必须非提权 PowerShell。** 提权窗口里直接跑 `C:\Program Files\WindowsApps\...\app\ChatGPT.exe`，进程根本没创建（profile 目录都没生成、无 second-instance 日志）。走执行别名才成。
2. **必须用执行别名。** `$env:LOCALAPPDATA\Microsoft\WindowsApps\chatgpt-desktop.exe`。
3. **必须 `Start-Process`。** `&` 会阻塞等待 GUI 进程。

## 2. 为什么能开第二个实例

MSIX 把 `%APPDATA%` 重定向进：

```
…\Packages\OpenAI.Codex_2p2nqsd0c76g0\LocalCache\Roaming\Codex\web\chatgpt-desktop\
```

叶子名 `chatgpt-desktop` ≠ 主实例的 `Codex` → 独立 ProcessSingleton lockfile → 两实例并存。

坑：

- 主实例若带 `--remote-debugging-port` 启动会撞单实例锁直接退出，必须配独立 userData。
- 新 profile 是空的，需要重新登录。
- `CODEX_ELECTRON_USER_DATA_PATH` 在 app.asar 出现 8 次（`early-bootstrap-719` 读取）；它对 ProcessSingleton 锁键的实际影响 `[未验证]`。

## 3. 端点

- `/json/version` → `Browser: Chrome/159.0.8154.59`、`Protocol-Version: 1.3`、`V8-Version: 15.9.128.52`。
- `/json/list` → page target `url="app://-/index.html"`。

## 4. 已验证可用的 CDP 方法

| 方法 | 验证方式 |
|---|---|
| `Runtime.enable` | 成功 |
| `Page.enable` | 成功 |
| `Runtime.evaluate` | 写入 + 读回 |
| `insertAdjacentHTML` 注入 `<style>` | 读回 `getComputedStyle(...).getPropertyValue('--cdp-probe')` = `"1"` |
| 创建 DOM 元素 | 读 `getBoundingClientRect()` |
| `Page.addScriptToEvaluateOnNewDocument` + `Page.reload` | 新文档自动注入生效 |
| `Page.captureScreenshot` | 成功 |

## 5. 能力边界

- `allowDevtools=false`（prod 构建）**只禁用 DevTools 面板 UI，不阻断 CDP 协议**。
- CSP：

  ```
  default-src 'none';
  script-src 'self' 'sha256-…' 'wasm-unsafe-eval' <https 白名单>;
  style-src 'self' 'unsafe-inline';
  connect-src 'self' blob: https://… wss://*.api.openai.com/ws …
  ```

  内联样式放行；CDP `Runtime.evaluate` 不受 CSP 约束。
- `contextIsolation` 已开启：页面内 `typeof require` / `process` / `module` 全为 `"undefined"`。
- `window.codexWindowType` = `"electron"`。
- `window.electronBridge` 键：`windowType`、`usesStagingWidgetSandbox`、`acknowledgeChunkedMessage`、`preloadStartedAtMs`、`getTileMemoryBudgetCounts`、`sendMessageFromView`、`getPathForFile`、`startFileDrag`、`connectGitWorker`、`initialDisplays`、`initialReducedMotionPreference`、`initialOpaqueWindowSurfaceEnabled`、`sentryInitOptions`、`desktopUserAgent`、`buildFlavor`、`deviceCheckSupported`、`intelMacBuild`。
- IPC 通道命名 `codex_desktop:*`。

## 6. 官方外观入口（可用）

`appearanceTheme`（system/light/dark）、`appearanceLightChromeTheme`、`appearanceDarkChromeTheme`、`appearanceLightCodeThemeId`。

## 7. 相关但不属于插件开发的能力

- 插件自带 UI 面板走 MCP Apps 资源（`capabilities.md` 第 2.1 节）；CDP 注入只在要改宿主自带前端时才需要。宿主侧另有 visualize 技能的 `visualize{"path":"<abs>"}` 引用标签与 artifact session `[实测:LAB]`。
