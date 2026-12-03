# Screenshot + OCR 待办捕获 设计稿

状态：待用户确认已确认项 = 快捷键 `alt+t`、OCR 文本先编辑再生成、cargo 用仓库内 rsproxy 镜像。

## 1 目标

一次 `alt+t` 从屏幕任意位置抓取一块区域，可标注，可 OCR，落到「新建任务」浮窗并复用既有智能创建生成 1..10 张卡。

## 2 已定决策

| 项 | 决定 | 依据 |
|---|---|---|
| 快捷键 | `alt+t`（用户指定） | 不与 Ctrl+Shift+S/A 类冲突 |
| 截图方式 | 全屏冻结 + 拖框选区 | 用户选择 |
| 标注工具 | 圆环、矩形、文字、箭头 | 用户指定 |
| 浮窗形态 | 独立置顶小窗 | 用户选择；复用 `task-widget` 建窗先例 |
| 多卡拆分 | 复用现有智能创建 | `apps/server/src/services/smartCreateDraft.ts:108` `splitRequirementItems` |
| 工作区 | 每次显式选 | 用户选择，不记忆 |
| OCR 引擎 | 系统原生（`native-ocr` 0.2.1） | Windows/mac 同一 API，不打包模型 |
| OCR 流程 | 识别文本可编辑，再点生成 | 用户选择 |
| 依赖来源 | 仓库内 `.cargo/config.toml` → `sparse+https://rsproxy.cn/index/` | 本机 crates.io TLS 握手失败 |

## 3 链路

```
alt+t（全局热键，壳层）
  → 冻结全屏位图（xcap 抓每个显示器，合成到一张覆盖全屏的窗口）
  → 用户拖框选区 / Esc 取消
  → 标注画布（圆环、矩形、文字、箭头）
  → 确认：裁切选区 → RGBA 交给 OCR 工作线程 → 文本后处理（去 CJK 间空格）
  → 打开 capture 浮窗（始终置顶、跳过任务栏）
  → 浮窗内：选工作区（必选）+ 可编辑 OCR 文本 + 缩略图
  → 点「生成任务」→ POST /api/issues/draft（adapter 可切）
  → 1 张直接建卡；≥2 张进多卡编辑器，逐张确认
```

## 4 模块边界

| 层 | 职责 | 不做什么 |
|---|---|---|
| `desktop/src-tauri` | 全局热键注册、截图抓屏、冻结窗口、capture 窗口生命周期、剪贴板写入 | 不做 OCR 文本后处理的业务规则、不拼 API 请求、不读写业务数据（遵守 `Cargo.toml:3` 壳边界） |
| OCR | 壳层调用 `native-ocr`，只回传原始文本 | 不做任务拆分、不碰工作区 |
| Web `apps/web/src/routes/capture` | 标注画布、浮窗 UI、工作区选择、OCR 文本编辑、调 `/api/issues/draft` | 不做抓屏、不注册热键 |

OCR 文本后处理（去 CJK 间空格）放壳层，因为它是引擎特性修正，不是业务规则；Web 侧拿到就是干净文本。

## 5 数据流与契约

- 新增壳命令：`capture_start`（热键触发与前端 invoke 同一入口）、`capture_selection`（返回 `{ pngDataUrl }` 或 `null`）、`capture_close`（关 capture 窗口并清选区）、`ocr_text`（capture-5）。
- 选区与取消在壳内原生覆盖层完成，**不再有** `capture_confirm` / `capture_cancel` / `capture_frame_ready`。
- `capture_selection` 的 `pngDataUrl` 必须是 `data:image/png;base64,` 前缀；Web 侧 `apps/web/src/lib/captureBridge.ts` 按该前缀校验，不合规按无选区处理。
- capture 浮窗：窗口 label `capture`、URL `/capture`、`always_on_top`、`skip_taskbar`、不抢当前应用焦点；选区确认后由壳侧创建/显示。
- Web 到壳：`@tauri-apps/api` 的 `invoke`；壳到 Web：`emit('capture://ocr-ready', { text })`（`imagePath` 仅调试用，正常只发 `text`）。
- 复用既有 `POST /api/issues/draft`，请求体不变；OCR 文本作为 `requirement` 字段。
- 图片：选区 PNG 走既有附件上传（`/api/workspaces/:id/attachments`），与 `imageDraft.ts` 的 `imageMarkdown` 一致地把图插进描述。

## 6 权限与平台差异

- macOS：屏幕录制 TCC 授权（首次触发时必须给引导态）；Vision 走 native-ocr 内部；`minimumSystemVersion ≥ 10.15`。
- Windows：无特殊授权。
- 全局热键 `alt+t`：Win 用 `RegisterHotKey`、mac 用 Carbon，都不需要辅助功能授权。

**实现与设计的差异（capture-6 落地，以实际为准）**：

- 授权检测不用 `objc2-core-graphics`：该 crate 经 `objc2-quartz-core → objc2-metal` 把 Metal 全家桶拖进依赖解析（本机 cargo TLS 握手不稳，解析直接失败），只为两个 C 函数不值得。改为 `screen_access.rs` 里 `extern "C"` 直接声明 `CGPreflightScreenCaptureAccess` / `CGRequestScreenCaptureAccess`，`build.rs` 在 `CARGO_CFG_TARGET_OS == "macos"` 时补 `cargo:rustc-link-lib=framework=CoreGraphics`。
- 壳侧也不直接依赖 `objc2-vision`：OCR 走 Vision 由 `native-ocr` 内部完成，壳侧显式声明只会平白把 `objc2-av-foundation` 等解析拉进来。mac 侧 target 依赖因此只剩 `png`。
- 授权失败态复用 capture-5 的 `capture://ocr-ready` 的 `{ error }` payload，不新增事件；浮窗不存在时先建窗再发，用户能看见提示。
- 多屏/Retina 换算抽到 `capture_geom.rs`（纯函数 + 单测，Windows 上即可验证公式）；mac 侧窗口与抓屏接线仍需 mac 真机。
- 多显示器：每个显示器分别抓，冻结窗口按显示器分别创建。


## 7 依赖增量

| crate | 版本 | 许可证 | 增量代价 |
|---|---|---|---|
| `xcap` | 0.9.11 | Apache-2.0 | 传递依赖全部已在 Cargo.lock |
| `tauri-plugin-global-shortcut` | 2.4.1 | Apache-2.0 OR MIT | 新增插件 + capability |
| `native-ocr` | 0.2.1 | MIT | Windows 用已锁的 `windows 0.62.2`；mac 侧 Vision 由其内部依赖完成 |
| `png`（mac target） | 0.18 | MIT OR Apache-2.0 | 已在 lock 内，无新增下载 |

## 8 拆卡

| # | 卡 | 依赖 |
|---|---|---|
| 1 | 依赖与基础设施：cargo 镜像配置、三个 crate 接入、capability/permissions | 无 |
| 2 | 截图：全屏冻结 + 拖框选区 + 多显示器 | 1 |
| 3 | 标注画布：圆环/矩形/文字/箭头 | 2 |
| 4 | capture 浮窗：工作区选择 + OCR 文本编辑 + 生成 | 2 |
| 5 | OCR：native-ocr 接线 + CJK 空格后处理 + 失败态 | 4 |
| 6 | macOS 适配：TCC 引导、vision crate、多显示器验证 | 2,5 |

## 9 验收口径

- 卡 1：`cargo build` 通过；`pnpm --filter agentboard-desktop build` 不新增依赖错误；`.cargo/config.toml` 生效（`cargo build` 能拉到新 crate）。
- 卡 2：`alt+t` 后 300ms 内出现冻结层；拖框得到正确矩形；Esc 取消不残留窗口；双屏各自可抓。
- 卡 3：四种标注都能画、能删、能撤销；导出 PNG 与预览一致。
- 卡 4：浮窗不抢焦点、始终置顶；未选工作区时「生成」禁用；点生成发出一次 `POST /api/issues/draft`。
- 卡 5：中文识别文本无 CJK 间空格；`recognize` 返回 0 行时显示可读提示；引擎不可用（Linux 无 tesseract）时禁用 OCR 入口而非报错。
- 卡 6：mac 首次截图弹 TCC 授权引导；授权后正常；`minimumSystemVersion` 生效。

## 10 未决与风险

- mac 侧全部只能代码级确认，本机无机器，需在 mac 上补真机验收。
- macOS 14+ ScreenCaptureKit 授权不可一次点掉，需要引导文案。
- 冻结层在超宽/多屏拼接下的坐标换算要按每屏单独算，不假设统一 DPI。
- OCR 语言包缺失时（Windows 未装对应语言）返回 `Error::NoLanguage`，要落到「换语言或改手动输入」的提示。
