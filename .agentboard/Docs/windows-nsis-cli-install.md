---
id: 30504ca7-a505-4ed1-ad90-2138508937cb
slug: windows-nsis-cli-install
title: "Windows NSIS 安装 kb CLI"
revision: 12
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: infra
category: design
landed: landed
sources:
  - source_id: "file:desktop/src-tauri/tauri.conf.json"
    source_type: file
    locator: desktop/src-tauri/tauri.conf.json
    captured_at: 1795683354619
    content_hash: 802a216e3e85fb7912c9e2ac912de19c0ea3563220742461867e30a3c55c2f9e
  - source_id: "file:desktop/package.json"
    source_type: file
    locator: desktop/package.json
    captured_at: 1795683354619
    content_hash: f3d966553551c7aa2afa21aaaf783f78119babbb2930029bbb1c6dbd98e8a035
  - source_id: "file:scripts/desktop/build-windows.mjs"
    source_type: file
    locator: scripts/desktop/build-windows.mjs
    captured_at: 1795683354619
    content_hash: ca0b31757b95ad552b71be284f89b87ae3129983fa81c4a915a3048f723aaed3
  - source_id: "file:scripts/assemble-payload.mjs"
    source_type: file
    locator: scripts/assemble-payload.mjs
    captured_at: 1795683354619
    content_hash: 16130268584c512a24eb17ce83f9b9c6cca1bea22ee552a5639af0c9ab19ad8a
  - source_id: "file:scripts/portable/kb.cmd"
    source_type: file
    locator: scripts/portable/kb.cmd
    captured_at: 1795683354619
    content_hash: 1b40fe4f7994a6aaae0bf45544281f5e7732c95b1bb2bc87a90e122fdd41a6ee
  - source_id: "file:scripts/desktop/build-all.mjs"
    source_type: file
    locator: scripts/desktop/build-all.mjs
    captured_at: 1795683354620
    content_hash: 236c913d41b27ac9fbdf6b0d7f53e7dbc6bfc405747179792d9a697a29480924
  - source_id: "url:tauri-windows-installer"
    source_type: url
    locator: "https://v2.tauri.app/distribute/windows-installer/"
    captured_at: 1795680791854
    content_hash: 7013f26989f8618b5fad2505091f7698f35635488102f83e5ffd8e73ff99db80
    snapshot: "Tauri v2 Windows Installer: NSIS installerHooks and installMode both/currentUser/perMachine; POSTINSTALL and PREUNINSTALL hooks; perMachine requires admin."
  - source_id: "url:tauri-nsis-installer-source"
    source_type: url
    locator: "https://raw.githubusercontent.com/tauri-apps/tauri/dev/crates/tauri-bundler/src/bundle/windows/nsis/installer.nsi"
    captured_at: 1795680791854
    content_hash: 13396182dc1d8050cdeb7b513f24be685d730f39209d04f8003ee52e5a02f20b
    snapshot: "Tauri NSIS template includes hooks before constants, runs POSTINSTALL after resource copy, and uses SHCTX with MultiUser install mode."
  - source_id: "url:nsis-environment-variables"
    source_type: url
    locator: "https://nsis.sourceforge.io/Environmental_Variables:_append,_prepend,_and_remove_entries"
    captured_at: 1795680791854
    content_hash: 2209c91f74028f2eaadd7d0c02575dbb8c8047c82656112a5a8cb61430d0d234
    snapshot: "NSIS environment variable append/prepend/remove guidance; registry PATH updates and uninstall cleanup."
  - source_id: "file:packages/cli/src/version.ts"
    source_type: file
    locator: packages/cli/src/version.ts
    captured_at: 1795683354621
    content_hash: 2625c1ae8e259320117435dab20b037ea4c8a0a3e6ec1bf942ea5765a209af3d
  - source_id: "file:packages/cli/package.json"
    source_type: file
    locator: packages/cli/package.json
    captured_at: 1795683354621
    content_hash: 2a5a88c732684bf9f5c9e5bf6efba32bcd66a1342a3dda5c12f2a97382a65cf0
  - source_id: "file:scripts/desktop/cli-payload.test.mjs"
    source_type: file
    locator: scripts/desktop/cli-payload.test.mjs
    captured_at: 1795683354621
    content_hash: dc008a47d045ab363e917193d3960bf59737cb8a7d8856a983ea782e18a33ce3
  - source_id: "file:scripts/desktop/test-installed-cli.mjs"
    source_type: file
    locator: scripts/desktop/test-installed-cli.mjs
    captured_at: 1795742545848
    content_hash: e9f46bc193ee6dd995995c972ab95181bb7c6f337ba4e943f05747a8d7d7cc0a
  - source_id: "file:Docs/desktop-build-pitfalls.md"
    source_type: file
    locator: Docs/desktop-build-pitfalls.md
    captured_at: 1795742545848
    content_hash: 3c6d19d59d948b263f49293e1f2a1e27ea3b7873a9b915e2c09cec32e90894e8
  - source_id: "file:desktop/src-tauri/windows/installer-hooks.nsh"
    source_type: file
    locator: desktop/src-tauri/windows/installer-hooks.nsh
    captured_at: 1795742545848
    content_hash: 85827af7f15e308e94bad46e790fce6e1ca6c4764cde0d94f9954692b0ee9115
  - source_id: "file:scripts/desktop/nsis-path.test.mjs"
    source_type: file
    locator: scripts/desktop/nsis-path.test.mjs
    captured_at: 1795742545848
    content_hash: 7a1fa400e8b5e3c042e7888ee0f860009c0bd3cae59af5d82be9ac73913d357e
  - source_id: "file:scripts/desktop/nsis-path-test.nsi"
    source_type: file
    locator: scripts/desktop/nsis-path-test.nsi
    captured_at: 1795765001657
    content_hash: 1269e1857d9b58aa2f5a651ca792b1de4320e11d91055907bbdae4dbd7c9837d
evidence:
  - source_id: "file:desktop/src-tauri/tauri.conf.json"
    locator: "desktop/src-tauri/tauri.conf.json:15-31"
  - source_id: "file:desktop/package.json"
    locator: "desktop/package.json:10-13"
  - source_id: "file:scripts/desktop/build-windows.mjs"
    locator: "scripts/desktop/build-windows.mjs:305-350"
  - source_id: "file:scripts/assemble-payload.mjs"
    locator: "scripts/assemble-payload.mjs:183-232"
  - source_id: "file:scripts/portable/kb.cmd"
    locator: "scripts/portable/kb.cmd:1-2"
  - source_id: "file:scripts/desktop/build-all.mjs"
    locator: "scripts/desktop/build-all.mjs:630-676,938-1027"
  - source_id: "url:tauri-windows-installer"
    locator: "cmd:webfetch https://v2.tauri.app/distribute/windows-installer/"
  - source_id: "url:tauri-nsis-installer-source"
    locator: "cmd:webfetch https://raw.githubusercontent.com/tauri-apps/tauri/dev/crates/tauri-bundler/src/bundle/windows/nsis/installer.nsi"
  - source_id: "url:nsis-environment-variables"
    locator: "cmd:webfetch https://nsis.sourceforge.io/Environmental_Variables:_append,_prepend,_and_remove_entries"
  - source_id: "file:packages/cli/src/version.ts"
    locator: "packages/cli/src/version.ts:1-7"
  - source_id: "file:packages/cli/package.json"
    locator: "packages/cli/package.json:1-8"
  - source_id: "file:scripts/desktop/cli-payload.test.mjs"
    locator: "scripts/desktop/cli-payload.test.mjs:1-60"
  - source_id: "file:scripts/desktop/test-installed-cli.mjs"
    locator: "scripts/desktop/test-installed-cli.mjs:1-289"
  - source_id: "file:Docs/desktop-build-pitfalls.md"
    locator: "Docs/desktop-build-pitfalls.md:389-445"
  - source_id: "file:desktop/src-tauri/windows/installer-hooks.nsh"
    locator: "desktop/src-tauri/windows/installer-hooks.nsh:20-87"
  - source_id: "file:scripts/desktop/nsis-path.test.mjs"
    locator: "scripts/desktop/nsis-path.test.mjs:46-139"
  - source_id: "file:scripts/desktop/test-installed-cli.mjs"
    locator: "cmd:node scripts/desktop/test-installed-cli.mjs --run --sha256 E9514A1643A528C103ED3F5AD8C2750929A75EB439EBB100224E65B09D57BEC3 -> 26/26 PASS (AUTO-5, 2026-11-27)"
  - source_id: "file:scripts/desktop/nsis-path.test.mjs"
    locator: "cmd:node --test scripts/desktop/nsis-path.test.mjs -> 7 passed 0 failed (AUTO-5, 2026-11-27)"
  - source_id: "file:desktop/src-tauri/windows/installer-hooks.nsh"
    locator: "desktop/src-tauri/windows/installer-hooks.nsh:5-34"
  - source_id: "file:scripts/desktop/nsis-path.test.mjs"
    locator: "cmd:node --test scripts/desktop/nsis-path.test.mjs -> 9 passed; HKCU/HKLM subkey mapping probe used isolated keys under .logs"
content_hash: b8aeeade5398b4d6e06defdf6f806a8fe9b05de13be8bad175c5194c46b6f6c4
expires_at: null
created_at: 1795680797413
updated_at: 1795765328714
created_by: kb-cli
updated_by: codex-resume-w1
change_note: ""
---

# Windows NSIS 安装 kb CLI

## 1. 意图与批准

让 Windows NSIS 安装包在安装或升级时携带并更新 `kb` CLI，安装时由用户选择“当前用户”或“所有用户”。用户已批准方案 A，并允许在临时目录执行可回滚的真实安装/卸载测试。

## 2. 目标与非目标

目标：

- NSIS 安装包含 `kb` CLI，不依赖系统 Node 或 npm。
- 安装页提供当前用户 / 所有用户选择。
- 对应 PATH 精确去重并前置 `$INSTDIR\cli`。
- 升级覆盖 CLI；安装目录变化时清理旧路径。
- 卸载只删除完全匹配的 AgentBoard 路径，保留其它 PATH 项。
- 便携包行为不变。

非目标：

- 不修改 CLI 命令语义、agent-v1 输出协议或服务端 API。
- 不修改数据库、依赖版本或产品版本号。
- 不为 macOS 增加等价安装器。
- 不删除或改写用户已有的全局 npm CLI；安装版通过 PATH 优先级生效。

## 3. 现状与约束

- `tauri.conf.json` 当前只映射 server、web、node，NSIS 安装目录没有 CLI。
- 便携包 CLI 位于 `app/cli`，包装器调用 `../../runtime/node.exe`；NSIS 将 `cli` 与 `runtime` 放在 `$INSTDIR` 下作为兄弟目录，安装版包装器调用 `../runtime/node.exe`。
- CLI bundle 的 `version.ts` 通过 `require('../package.json')` 读取版本；NSIS 需在 `$INSTDIR\package.json` 放入 CLI 的 name/version metadata。
- `scripts/assemble-payload.mjs` 已用 esbuild 将 CLI 打成单文件，目标 `node20`。
- `scripts/desktop/build-windows.mjs` 在出 NSIS 前预置 `bundle-stage`，由 `bundle.resources` 收集。
- Tauri CLI 实际版本为 `2.12.4`，官方支持 `bundle.windows.nsis.installerHooks` 与 `installMode: both`。
- PATH 必须保持 `REG_EXPAND_SZ`；不能使用会把类型改成 `REG_SZ` 的写入方式。
- 安装器钩子可以使用运行时 `SHCTX`，它随当前用户 / 所有用户选择映射到 HKCU / HKLM。

## 4. 方案选择

采用方案 A：Tauri 双模式安装 + NSIS 钩子管理 PATH。

备选方案：

- 始终只配置 HKCU：与“所有用户”选择不一致，否决。
- 只安装文件不改 PATH：用户不能直接运行 `kb`，否决。

依赖调研：

- `@tauri-apps/cli 2.12.4`：内置 NSIS 安装钩子，MIT / Apache-2.0；官方文档和源码已验证，直接复用，无移植成本。
- NSIS 注册表与字符串函数：使用现有构建工具，不新增运行依赖。
- 外部 `EnvVarUpdate`：版本和许可证不明确，且检索到 PATH 损坏案例，不采用。

## 5. 安装包布局与接口

安装后新增：

```text
$INSTDIR\cli\index.js
$INSTDIR\cli\kb.cmd
$INSTDIR\runtime\node.exe   # 已存在
$INSTDIR\package.json       # CLI name/version metadata
```

NSIS `kb.cmd` 使用与 `$INSTDIR\cli` 布局匹配的相对路径：

```bat
@echo off
"%~dp0..\runtime\node.exe" "%~dp0index.js" %*
```

便携包继续使用 `scripts/portable/kb.cmd`，其 CLI 位于额外的 `app` 子目录。

Tauri 配置增加：

- `bundle.resources` 映射 `bundle-stage/cli` → `cli`、`bundle-stage/package.json` → `package.json`。
- `bundle.windows.nsis.installMode` → `both`。
- `bundle.windows.nsis.installerHooks` → `./windows/installer-hooks.nsh`。

构建脚本增加 CLI 暂存与清单信息：

- `bundle-stage/cli/index.js`：由共享 CLI bundling helper 生成。
- `bundle-stage/cli/kb.cmd`：生成调用兄弟目录 `runtime/node.exe` 的包装器。
- `bundle-stage/package.json`：从 CLI package metadata 生成根级版本文件。
- `runtime-manifest.json` 记录 CLI 入口、包装器和 package metadata 的路径、字节数与 SHA256。
- 构建记录增加 NSIS CLI 产物校验结果。

## 6. PATH 数据与算法

PATH 根据安装 hive 映射：当前用户安装写入 `HKCU\Environment\Path`，所有用户安装写入 `HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment\Path`，保持 `REG_EXPAND_SZ`。读写由钩子生成的 PowerShell 脚本用 .NET Registry API 完成（`GetValue(..., DoNotExpandEnvironmentNames)` + `SetValue(..., RegistryValueKind::ExpandString)`），不再使用 `ReadRegStr`/`WriteRegExpandStr`：makensis 编译期 `NSIS_MAX_STRLEN=1024`，`ReadRegStr` 读更长的值返回空串，会把超长 PATH 整段抹掉（AUTO-5）。NSIS 只生成脚本与 UTF-8 参数文件，完整 PATH 不经过 NSIS 变量。

规则：

- 以 `;` 拆分 PATH，逐项比较；比较不区分大小写。
- 忽略空项；其它项保持原顺序和原文本。
- 删除所有与 `$INSTDIR\cli` 完全相同的项。
- 将 `$INSTDIR\cli` 放到结果最前，不产生重复项。
- 使用边界完整的 token 比较，不使用子串替换。
- 写入后广播 `WM_SETTINGCHANGE`，超时 5 秒。
- 卸载使用同一 token 算法，只移除 AgentBoard 路径。
- `SHCTX` 在 PowerShell 内无对应物：钩子向 `SHCTX\${MANUPRODUCTKEY}` 写哨兵值再从 HKLM 回读判定真实 hive；HKCU 使用 `Environment`，HKLM 使用 `SYSTEM\CurrentControlSet\Control\Session Manager\Environment`；写不进 HKLM 时按 HKCU 处理，只碰当前用户 PATH。

## 7. 关键流程

### 构建

1. `pnpm -r build` 生成当前 CLI dist。
2. `build-windows.mjs` 用共享 bundler 生成 CLI，准备安装版包装器与根级 package metadata。
3. Tauri 将 `bundle-stage/cli` 与 `bundle-stage/package.json` 作为资源收集进 NSIS。
4. `build-all.mjs` 校验暂存与 NSIS 内嵌 CLI 入口、包装器和 package metadata 的哈希。

### 安装与升级

1. PREINSTALL 记录旧安装目录（若存在）。
2. Tauri 按用户选择设置 `SHCTX` 与 `$INSTDIR`，复制新资源。
3. POSTINSTALL 由 PowerShell 读取对应 PATH，移除旧安装目录的 CLI 路径（若变化）与当前 `$INSTDIR\cli`，前置新 `$INSTDIR\cli`。
4. 重复安装幂等；不产生重复 PATH 项。

### 卸载

1. PREUNINSTALL 在非更新模式下由 PowerShell 移除 `$INSTDIR\cli`，其余项原文本原顺序保留。
2. `/UPDATE` 流程保留 PATH，避免升级失败时丢失入口。
3. POSTUNINSTALL 广播环境变量变化。

## 8. 验收

- `node scripts/desktop/build-all.mjs` 退出 0，NSIS 内含 `cli/index.js`、`cli/kb.cmd` 与根级 `package.json`。
- `node scripts/desktop/build-all.mjs --verify-only` 退出 0，校验暂存与内嵌 CLI 运行文件哈希。
- 包内规则自检退出 0。
- 临时目录静默安装当前用户模式：新进程 `where.exe kb` 指向 `$INSTDIR\cli\kb.cmd`；`kb list-spaces --current` 为 agent-v1；`--raw-json` 可解析。
- 静默卸载后 HKCU PATH 恢复到安装前快照。
- PATH token 单元测试覆盖：空 PATH、末尾分号、大小写不同、重复项、相似前缀、含空格路径、`%SystemRoot%` 展开项保留。
- `git diff --check`、BOM、相关 ESLint 与构建脚本测试通过。

测试前保存 HKCU/HKLM PATH 快照；测试失败立即恢复对应快照。测试安装目录位于工作区 `.logs` 下，不触碰现有 `D:\Program Files\AgentBoard` 安装。

## 9. 风险与回滚

- PATH 写入错误会影响用户命令解析：使用完整 token 算法、`REG_EXPAND_SZ` 与快照回滚。
- 升级切换安装目录可能留下旧路径：PREINSTALL 记录旧目录并在 POSTINSTALL 清理。
- 旧版安装器没有 PATH 钩子：新版首次安装时只清理当前目录；已有旧路径若与当前目录不同，由 PREINSTALL 捕获的旧目录处理。
- 安装器模式从 currentUser 改为 both：所有用户模式需要管理员权限，安装页明确提示。
- 回滚代码后重新构建安装包即可；PATH 清理仍由已安装的卸载器执行。

## 10. 实现边界

预计改动集中在：

- `desktop/src-tauri/tauri.conf.json`
- `desktop/src-tauri/windows/installer-hooks.nsh`（新增）
- `scripts/assemble-payload.mjs`
- `scripts/desktop/build-windows.mjs`
- `scripts/desktop/build-all.mjs`
- `scripts/verify-agent-output.mjs`（仅在需要复用 CLI 探针时）
- 对应构建/NSIS 测试与 README/Docs 安装说明

不改 `packages/cli/src/**`、服务端、MCP、Web、数据库 schema、依赖版本或产品版本号。

## 11. 实际验收结果（NSIS-CLI-4，2026-11-26）

验收对象 `AgentBoard_0.1.0_x64-setup.exe`（SHA256 8FA2D0544328EAFB8A347F10ECE8B879A6E7601A9CE262BD4C575BEC66F17DB0），脚本 `scripts/desktop/test-installed-cli.mjs`，安装到 `.logs\nsis-cli-4-install\AgentBoard`，26 项检查 23 PASS / 3 FAIL。

通过：静默安装退出码 0（`installMode=both` + `MULTIUSER_EXECUTIONLEVEL Highest` → `RequestExecutionLevel highest`，必须 ShellExecute 提权，非提升进程 CreateProcess 直接起报 EACCES）；文件落进临时目录；`cli\kb.cmd` 与 `runtime\node.exe` 就位；PATH 保持 `REG_EXPAND_SZ`、cli 目录唯一且最前、新进程可见；重复安装 PATH 幂等；`where kb` 指向临时目录 `cli\kb.cmd`；`kb list-spaces --current` 输出 agent-v1（首行 `SPACES 1`）；`--raw-json` 可 JSON.parse（items=1）；静默卸载退出码 0、cli 目录移除；HKLM PATH 与 `D:\Program Files\AgentBoard` 未被触碰；快照回灌全部有效。

失败（安装包源码缺陷，本卡按边界只记录根因、不先改后补）：

- tauri 自带 makensis 编译期 `NSIS_MAX_STRLEN=1024`。本机 HKCU PATH 长 1272，`ReadRegStr` 读超过上限的值返回空串（探针实测：1023 字符自造值可完整读出，1272 字符真实 PATH 读出 len=0）。POSTINSTALL 钩子因此把 PATH 写成只剩 cli 目录，原 31 项整段丢失；卸载删掉该 token 后 PATH 变成空字符串。「静默卸载后 PATH 恢复到快照」验收项未过。
- 修复（AUTO-5，提交 9ee648c6）：`/DNSIS_MAX_STRLEN=8192` 实测无效——该宏是 makensis 自身编译期常量，脚本层 `${NSIS_MAX_STRLEN}` 取不到值，`/D` 注入不改变已编译 makensis 的行为，且 Tauri 不暴露 makensis 参数入口；钩子内改用 `reg.exe query` 解析同样不可行（输出无损，但结果仍要进 NSIS 变量，照样撞上限）。落地为 PATH 读-改-写整体交给 PowerShell，见 §6。

与 §6/§7 的差异：token 算法符合设计，但原实现隐含「`ReadRegStr` 能读到完整 PATH」前提，该前提仅对长度 ≤1024 成立；AUTO-5 已按 §6 改为 PowerShell 读写，前提消除。

实测补充：`RestorePreviousInstallLocation` 用 `HKCU\Software\agentboard\AgentBoard` 默认值覆盖命令行 `/D=`，验收脚本先把该默认值预置为临时目录以钉死 INSTDIR；`/S` 静默模式跳过 `Page custom`，`PageReinstall` 不会 ExecWait 旧卸载器，生产安装不被卸载，但 Section 仍覆盖卸载键、快捷方式与 HKCU Run，测试必须快照回灌。

遗留：所有用户模式仅静态确认（`tauri.conf.json` `installMode=both` + hooks 全程用 `SHCTX`，哨兵回读映射 HKCU/HKLM），未真实写 HKLM PATH。PATH 超长缺陷已由 AUTO-5 修复并验收。

## 12. AUTO-5 修复验收结果（2026-11-27）

验收对象 `AgentBoard_0.1.0_x64-setup.exe`（SHA256 E9514A1643A528C103ED3F5AD8C2750929A75EB439EBB100224E65B09D57BEC3，34.44 MB），提交 9ee648c6。

`node scripts/desktop/test-installed-cli.mjs --run --sha256 <上>`：26/26 PASS（NSIS-CLI-4 的 3 项 FAIL 全部转绿）。本机 HKCU PATH 长 1272，正是超长回归场景。

- 安装后 PATH = `<临时目录>\cli` + 原 31 项，类型 `REG_EXPAND_SZ` 保持；新进程可见 cli 目录。
- 重复安装幂等：两次安装 PATH 长度均为 1331（> 1024），无重复 token。
- 卸载后 PATH 精确等于安装前快照（len 1272）；HKLM PATH 与 `D:\Program Files\AgentBoard` 未被触碰。

`node --test scripts/desktop/nsis-path.test.mjs`：7 passed（既有 6 项 + 新增「PATH longer than NSIS_MAX_STRLEN survives install and uninstall intact」）。新增用例在修复前精确复现缺陷：安装后 PATH 只剩 cli token，原 44 项全丢。

makensis 3.13 实施坑（探针实测，详见 Docs/desktop-build-pitfalls.md 坑 6）：

- `FileOpen "$PLUGINSDIR\x.ps1"` 写出的文件在 nsExec 子进程里不可见（`Test-Path`=False、`-File` 报不存在、CopyFiles 拷出空）；改写 `$TEMP` 绝对路径后正常。
- `FileWrite` 字符串里 `$` 须写成 `$$`、不可用 `$_`（NSIS 按变量解析），`$"` 转义不可靠 → 生成脚本正文纯 ASCII 且只用单引号；动态值走 UTF-8 参数文件（实测 FileWrite 按 UTF-8 写出，CJK 无损）。
- 本机 `[Microsoft.Win32.Registry]` 只有 GetValue/SetValue 静态方法（无 OpenBaseKey）→ 用静态属性 `::CurrentUser`/`::LocalMachine`。


