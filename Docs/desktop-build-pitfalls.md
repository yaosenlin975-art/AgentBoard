# 桌面端构建环境坑（Windows）

适用：在 Windows 本机执行 `node scripts/desktop/build-all.mjs`（便携包 + NSIS）或任何带 `pnpm -r build` 的构建。
关联卡：D11（重打两份分发产物）、D12（本文档）、D13（容器内层校验）。

**首要原则：所有「容器套内容」的产物都必须验内层。** 外层时间戳只代表容器生成时刻，
zip 里的 exe、NSIS 里的 exe、asar 里的 node_modules 都属此类。见坑 4。

---

## 坑 4：容器套内容——外层时间戳永远是新的

### 现象

便携包 zip 外层 mtime 是**打包时刻**，看起来永远是新的。但里面可能装着上一轮编译的旧壳：

```
zip 外层 mtime     16:09:59   ← 打包时刻，新
zip 内层壳 PE      14:52:49   ← 实际编译时刻，旧
源码 release 壳 PE 16:11:22
```

内层壳缺失的界面文案（D7 的「正在停止服务」/「已在运行」、D10 的「逃出了资源根」）在 `strings` 检索中全部为 False。

### 判据原则

**所有「容器套内容」的产物都必须验内层，外层时间戳只代表容器生成时刻。**

| 产物 | 容器 | 必须验的内层 |
|---|---|---|
| 便携包 zip | zip 外层 mtime | `app/desktop/agentboard-desktop.exe` 的 PE |
| 便携包 zip | zip 外层 mtime | `app/apps/server/dist/index.js` 的 bundle 内容 |
| NSIS 安装包 | setup.exe mtime | 内嵌 `agentboard-desktop.exe` 的 PE |
| NSIS 安装包 | setup.exe mtime | `bundle-stage/apps/server/dist` 整树 |
| 任意 asar / tar | 归档文件 mtime | 归档内的 `node_modules` 与二进制 |

### 无效尝试

- 只比「产物 mtime vs 源码 mtime」：zip 外层 mtime 是打包时刻，必然通过，**漏掉内层**
- 只判 `existsSync(壳)` 就复用：旧壳文件一直存在，永远通过
- 比 sha256：打包会改写 exe 字节（见下文 `_NSIS` / `_UNK`），同一次编译也判不等

### 危险操作

无（本坑不破坏环境，只让缺陷静默通过）。

### 有效解法

1. **构建顺序**：`pnpm -r build` → **构建壳（`--no-bundle`）** → 打便携包 → 打 NSIS
   - 壳必须在打便携包**之前**编好；否则打便携包时 `target/release/` 还是上一轮的
2. **壳产物新鲜度门禁**（`package-portable.mjs` 的 `ensureDesktopExe`）：
   - 判据用 **PE 编译时刻 vs 壳源码最新 mtime**，不用文件 mtime
   - 不新鲜：非 `--skip-build` 重建；`--skip-build` 则 **fail 并说明**
3. **包内壳一致性校验**（`build-all.mjs` 的 `assertPackagedShellMatches`）：
   - 包内壳 PE 必须等于源码 release 壳 PE
   - 便携包与 NSIS 两侧都查
   - `--verify-only` 下同样查，不能只在构建期查

### 复现命令

```
# 看 zip 内层壳的编译时刻（7-Zip 直接列）
& 'C:\Program Files\7-Zip\7z.exe' l <zip> | Select-String 'agentboard-desktop'

# 解出并读 PE
& 'C:\Program Files\7-Zip\7z.exe' e <zip> -o<目录> 'AgentBoard\app\desktop\agentboard-desktop.exe' -y
# 再用 PE 读取法比对（见文末「安装包内嵌 exe 的新旧判定」）

# 校验（会同时查壳新鲜度与包内壳一致性）
node scripts/desktop/build-all.mjs --verify-only
```

---

## 坑 5：同一构建链路可能多次编译同一目标，PE 只可在同目标内比

### 现象

四段式构建里，壳被编译了**两次**：

```
▶ 构建桌面壳：tauri build --no-bundle     → Compiling agentboard-desktop（18.5s）
▶ 打 NSIS：  tauri build --bundles nsis   → Compiling agentboard-desktop（18.2s）
```

两次产物：

```
包内壳（便携包）  PE 08:55:13  12,344,320 B
源码 release 壳   PE 08:55:47  12,344,320 B   ← 同一份源码，仅重链接
```

**字节大小完全相同，PE 相差 34 秒。**

### 判据原则

**同一构建链路可能多次编译同一目标，PE 时间戳只在同一目标内可比。**

跨目标比对 PE，正确判据是「**PE ≥ 该目标的源码最新 mtime**」，不是「两个目标的 PE 相等」。

| 比较对象 | 错误判据 | 正确判据 |
|---|---|---|
| 包内壳 vs 源码 release 壳 | PE 相等 → **必失败** | 各自 PE ≥ 壳源码 mtime |
| NSIS 内嵌壳 vs 源码 release 壳 | PE 相等 → **必失败** | 内嵌壳 PE ≥ 壳源码 mtime |
| 同一个 exe 的两次读取 | — | PE 相等（同目标内可比）|

### 无效尝试

- 比 sha256：Tauri 打包会写 bundle 类型标记（`_NSIS` / `_UNK`），同一次编译的两个副本 sha256 也不同
- 比 PE 相等：如上，双编译导致必不相等
- 比字节大小：两次编译大小确实相同，但**大小相同不代表内容相同**，无法区分新旧源码

### 危险操作

无（本坑只导致校验误报，不破坏环境）。误报的代价是把好的产物判成坏的，逼人反复重打。

### 有效解法

```
包内壳 PE  >= 壳源码最新 mtime   ✔ 能抓「上一轮旧壳被打进新包」
                                ✔ 不受双编译影响
```

实现位置：`scripts/desktop/build-all.mjs` 的 `assertPackagedShellMatches()` 与
`assertNsisEmbedsShell()`。

### 复现命令

```
# 观察两次编译（日志里应有两条 Compiling agentboard-desktop）
node scripts/desktop/build-all.mjs 2>&1 | Select-String 'Compiling agentboard-desktop'

# 看两次 PE 差多少
node scripts/desktop/report-artifacts.mjs
```

---

## 坑 1：pnpm 非 TTY 构建阻塞【危险级】

### 现象

非 TTY 环境（后台任务、CI、被父进程 `spawn`）执行 `pnpm -r build` / `pnpm run <script>` 时，构建在启动阶段就失败：

```
Scope: all 7 workspace projects
[ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY] Aborted removal of modules directory due to no TTY

If you are running pnpm in CI, set the CI environment variable to "true", or set
"confirmModulesPurge" to "false".
[ERROR] Command failed with exit code 1: pnpm install --production
```

根因：pnpm 11 的 deps-status 检查在跑任何 script 之前，会先尝试 `pnpm install --production` 让依赖与 lockfile 同步；它判定需要清空 `node_modules` 重建，而清空操作要求 TTY 确认。

### 无效尝试

以下四种都**不能**解决问题（逐一实测）：

| 写法 | 结果 |
|---|---|
| `$env:npm_config_verify_deps_before_run = 'false'` | 无效，仍报同一错误 |
| `.npmrc` 写 `verify-deps-before-run=false` | 无效 |
| `.npmrc` 写 `confirmModulesPurge=false` | 无效 |
| `corepack pnpm config get verify-deps-before-run` | 返回 `undefined`，说明该键未被识别 |

### 危险操作

```
❌ $env:CI = 'true'
```

**它会"通过"，然后静默删掉全部 devDependencies。**

`CI=true` 让 pnpm 跳过 TTY 确认并真的执行 `install --production`，输出 `Packages: -333`，随后：

```
typescript : 不在     esbuild : 不在     prettier : 不在
eslint     : 不在     vite    : 不在     vitest   : 不在
```

构建随即在 `@agentboard/shared build: tsc -p tsconfig.build.json` 处失败（`tsc` 已不存在）。

**后果比构建失败严重**：这是静默的依赖破坏，不报"我删了你的依赖"，只在后续步骤以奇怪方式崩。仓库里若有人照抄这条"过 CI 的写法"，会把开发环境废掉。

**恢复**（约 85 秒）：

```
corepack pnpm install --frozen-lockfile --config.confirmModulesPurge=false
```

`--config.confirmModulesPurge=false` 必需：环境已处于"需清空重建"状态，不加它仍被 `ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY` 拦住。

### 有效解法

**显式传 `--config.verify-deps-before-run=false`**：

```
corepack pnpm --config.verify-deps-before-run=false -r build
corepack pnpm --config.verify-deps-before-run=false build:desktop:all
```

该参数必须给到 pnpm 本身，`npm run` / `pnpm run` 内部转发的写法不生效。

已固化位置：

- `scripts/desktop/build-all.mjs` 的 `runPnpm()`（所有 pnpm 调用都经它）
- `package.json` 的 `build` 脚本：`pnpm --config.verify-deps-before-run=false -r build`

### 复现命令

```
# 复现失败（非 TTY 下）
powershell -NoProfile -Command "corepack pnpm -r build"

# 验证有效解法
powershell -NoProfile -Command "corepack pnpm --config.verify-deps-before-run=false -r build"
```

---

## 坑 2：corepack 三层 Windows spawn 陷阱

### 现象

脚本内用 `spawnSync` 调 `corepack` 或 `pnpm`，逐层碰到三个错误：

| 尝试 | 错误 |
|---|---|
| `spawnSync('corepack', [...], { shell: false })` | `spawnSync corepack ENOENT` |
| 解析成 `C:\Program Files\nodejs\corepack.cmd` 后同样调用 | `.cmd` 不能 `CreateProcess`，静默失败或 ENOENT |
| 改走 `cmd.exe /d /s /c <shim>` | `'C:\Program' is not recognized as an internal or external command` |
| 给 shim 路径加引号 | 引号被二次包裹，报 `'\"C:\Program Files\nodejs\corepack.cmd\"' is not recognized` |

原因链：PATH 里 `corepack` 有两份（无扩展名的 `corepack` 与 `corepack.cmd`），`shell: false` 只按 CreateProcess 语义找 `.exe`；`.cmd` 必须经 `cmd.exe`；而 `cmd /c` 在含空格的路径上按空格截断，`spawnSync` 的数组参数又会给引号再包一层。

### 无效尝试

- `spawnSync('corepack', …)` 与 `spawnSync('corepack.cmd', …)`：都是 ENOENT / 静默失败
- `shell: true`：能跑，但触发 Node DEP0190（参数拼接不转义），且仍受空格截断影响
- 给数组里的 shim 路径加 `"`：被二次包裹，见上表最后一行
- 按 `PATHEXT` 手动解析扩展名：能拿到 `.cmd` 全路径，但仍卡在第 3 层（空格截断）

### 危险操作

无（本坑不破坏环境，只阻塞构建）。

### 有效解法

**用 `node` 直接执行 pnpm 的 JS 入口，完全绕开 shim**：

```
node "C:\Program Files\nodejs\node_modules\corepack\dist\pnpm.js" --config.verify-deps-before-run=false -r build
```

实测可用，不受路径空格影响，也不触发 DEP0190。

已固化位置：`scripts/desktop/build-all.mjs` 的 `resolvePnpmEntry()` + `runPnpm()`。解析顺序：

1. `<dirname(process.execPath)>/node_modules/corepack/dist/pnpm.js`（Node 自带 corepack 的标准位置）
2. `%LOCALAPPDATA%/node/corepack/v1/pnpm/<version>/dist/pnpm.mjs`（`corepack enable` 后的缓存，取最高版本）
3. 都没命中才回退 `corepack pnpm …`（保留可用性，但会撞上面的坑）

### 复现命令

```
# 复现 ENOENT
node -e "require('child_process').spawnSync('corepack', ['--version'], { shell: false })"

# 验证有效解法
node -e "require('child_process').spawnSync(process.execPath, ['C:/Program Files/nodejs/node_modules/corepack/dist/pnpm.js', '--version'], { shell: false, stdio: 'inherit' })"
```

---

## 坑 3：产物归档约定

### 现象

`package-portable.mjs` 用**构建那一刻**的 HEAD 给 zip 命名（`AgentBoard-win-x64-<HEAD>.zip`）。每次重打都会在仓库根留下一个新 zip，旧的不自动清理。仓库根堆积多个 zip 时：

- 容易拿错产物发出去
- `build-all.mjs --verify-only` 可能校验到旧包

### 约定

| 位置 | 内容 |
|---|---|
| 仓库根 | **同一时刻只留一个** `AgentBoard-win-x64-*.zip`（当前有效产物） |
| `.logs/archive/` | 旧产物移入此处；`.logs/` 已在 `.gitignore`，不进历史 |
| `dist-package/` | 便携包解压树（127MB 级），已 gitignore，可随时再生 |
| `desktop/src-tauri/bundle-stage/` | NSIS 打包前的运行时暂存树，已 gitignore |

归档命令：

```
New-Item -ItemType Directory -Force .logs\archive
Move-Item AgentBoard-win-x64-<旧HEAD>.zip .logs\archive\
```

### 无效尝试

直接删除旧 zip —— 失去回滚与对比能力。archive 保留成本接近零（gitignore，不占仓库体积指标）。

### 危险操作

无。

### 有效解法

1. 旧包移到 `.logs/archive/`，仓库根只留当前有效产物
2. `build-all.mjs --verify-only` 的多 zip 处理：取 mtime 最新的那个并打印提示，不静默挑任意一个
3. 双判据防止校验到旧包（见下）

### 复现命令

```
# 查看仓库根有几个 zip
Get-ChildItem AgentBoard-win-x64-*.zip | Select-Object Name, LastWriteTime, Length

# 校验（应 exit 0，且不打印「多个 zip」提示）
node scripts/desktop/build-all.mjs --verify-only
```

---

## 附：`--verify-only` 的 zip 判据口径

判据演进过一次，两处都容易写错：

### 判据 1：zip 名 HEAD 用「祖先」而非「相等」

`package-portable.mjs` 用构建那一刻的 HEAD 命名 zip。若要求「zip 名 == 当前 HEAD」，则**每次「构建 → 提交 → 复验」都必然失败**——提交让 HEAD 前进，产物永远落后于它自己的提交。

正确写法：

```
git merge-base --is-ancestor <zipHead> HEAD
# exit 0 → 是祖先，通过
# exit 1 → 非祖先，失败（拒绝其它分支/未合并提交打的包）
# exit 128 → 无效对象名，失败
```

### 判据 2：必须叠加 mtime

**单靠祖先判定会放过残留旧包**：实测 `git merge-base --is-ancestor b83a269 HEAD` 返回 0，旧包同样是祖先。

因此追加：`zip mtime ≥ 其内部 bundle mtime`。旧包 mtime 早于新 bundle，被拦住。

两条判据缺一不可：祖先判据挡「别的分支」，mtime 判据挡「本分支的历史包」。

### 反例验证

| 用例 | 预期 | 实测 |
|---|---|---|
| 造 `<非祖先HEAD>.zip` 并设最新 mtime | 失败 | exit 1 |
| zip 名合法但 mtime 改到早于 bundle | 失败 | exit 1 |
| 正例：zip 名是当前 HEAD 的祖先 | 通过 | exit 0 |
| 回归：提交产生新 HEAD 后再复验 | 通过 | exit 0 |

---

## 附：安装包内嵌 exe 的新旧判定

**不要用 sha256 比对**安装包内嵌的 `agentboard-desktop.exe` 与 `target/release/` 下的同名文件。

Tauri 打包时会对 exe 写 bundle 类型标记（构建日志：`Patching … with bundle type information: nsis`），导致两者字节不同：

```
PE 时间戳   相同（如 16:11:22）
大小        相同（12,361,728 B）
sha256      不同
差异字节    仅 3 个，位于 0x8a5b9a
3 字节解码  `_NSIS`（内嵌） vs `_UNK`（release）
```

判定方法：**PE 时间戳 + 大小字节数**。两者相同即同一次编译。

静态解包比对（7-Zip，无需安装）：

```
& 'C:\Program Files\7-Zip\7z.exe' x <安装包> -o<输出目录> -y 'agentboard-desktop.exe'
```

PE 时间戳读取：`PE+8` 处为 COFF `TimeDateStamp`（Unix 秒）。

---

## 坑 6：NSIS 自启与 CLI/PATH 安装钩子（真实安装验收）

`desktop/src-tauri/windows/installer-hooks.nsh` 在安装后配置桌面自启并把 `<安装目录>\cli` 写进对应 `Environment\Path` 首位，卸载时删除桌面自启值与该 PATH token。真实静默安装暴露多类问题，验收脚本 `scripts/desktop/test-installed-cli.mjs` 逐项记录。

### 自启选择页、Run hive 与 owner

- 交互安装在目录页后显示「开机自启」页，默认勾选；静默 `/S` 跳过页面回调，未设置变量时仍按默认勾选写入。
- 安装钩子使用 `WriteRegStr SHCTX` 写 `Run\AgentBoard`，值为 `"$INSTDIR\agentboard-desktop.exe" --autostart`。NSIS 的 `SHCTX` 随安装范围映射到 HKCU 或 HKLM；当前用户模式写 HKCU，所有用户模式写 HKLM。
- 卸载只在现有值与当前 `$INSTDIR` 的桌面 exe 命令完全一致时删除；`/UPDATE` 不改写或删除自启值。CLI 与桌面共用值名 `AgentBoard`，因此同一时间只有一个启动目标。
- 设置页读取 HKCU 与 HKLM，HKCU 优先；只有桌面 exe owner 才算已启用。设置页变更只写 HKCU；HKLM 桌面项可读但不由设置页删除。
- PATH 钩子的 PowerShell 需要真实 hive 名，不能直接解释 `SHCTX`。它先向 SHCTX 的产品键写哨兵，再从 HKLM 回读判定 hive；无 HKLM 写权限时按 HKCU 处理。该哨兵流程只用于 PATH 钩子，Run 值直接由 NSIS `SHCTX` 写入。
- 本机当前用户范围实测覆盖 Run 安装、重复安装与卸载断言；AllUsers/HKLM 真实安装需隔离提权环境，本轮未验证。

### 判据 1：`NSIS_MAX_STRLEN` 截断超长 PATH【数据丢失级】

tauri 自带 makensis（`%LOCALAPPDATA%\tauri\NSIS`）编译期 `NSIS_MAX_STRLEN=1024`。`ReadRegStr` 读超过该长度的值返回**空串**，不是截断。探针实测：

| 读取值 | 长度 | `ReadRegStr` 结果 |
|---|---|---|
| `HKCU\Environment\Path`（本机） | 1272 | 空串（len=0） |
| 自造 `REG_EXPAND_SZ` | 1023 | 完整读出 |
| `HKCU\Environment\TEMP` | 32 | 完整读出 |

后果链：钩子 `ReadRegStr $AgentBoardPathInput SHCTX "Environment" "Path"` 读到空 → `AgentBoard_FilterPath` 输入为空 → `WriteRegExpandStr` 写入的 PATH 只剩 `<安装目录>\cli`，用户原有 31 项 PATH 整段丢失；卸载再删掉唯一 token 后 PATH 变成空字符串。本机 26 项检查因此 3 项 FAIL（前置长度、安装后保留原内容、卸载后等于快照），其余 23 项 PASS。

升级方向（AUTO-5 已落地，见下）：钩子改为分段读取拼接、或 makensis 带 `/DNSIS_MAX_STRLEN=8192` 重编模板、或安装前把原 PATH 导出为 `.reg` 供回滚。

### AUTO-5 修复口径（已落地）

三条候选路线的实测结论：

- `/DNSIS_MAX_STRLEN=8192` **不可行**：该宏是 makensis 自身的编译期常量，脚本层取不到值（`!warning "${NSIS_MAX_STRLEN}"` 输出空），命令行 `/D` 注入不改变已编译好的 makensis 行为；Tauri 也不暴露 makensis 参数入口。
- 钩子内改用 `reg.exe query` 解析**同样不可行**：探针证实 `reg query` 对 1272/2000/4000/8000 字符都能单行完整返回、PS 侧解析无损，但解析结果仍要存进 NSIS 变量才能交给 `AgentBoard_FilterPath`，照样撞 1024 上限。任何「读进 NSIS 变量再写回」的形态都走不通。
- 落地方案：PATH 的读-改-写整体交给 PowerShell（.NET Registry API 无字符串长度上限），NSIS 只用 `FileWrite` 生成脚本与 UTF-8 参数文件，全程不把完整 PATH 装进 NSIS 变量。

实施中三个 makensis 3.13 的坑（探针实测，否则下次必踩）：

1. `FileOpen "$PLUGINSDIR\x.ps1"` 写出的文件，`nsExec` 子进程**看不到**：`-File` 报「argument does not exist」、`Test-Path` 返回 `False`、`CopyFiles` 拷出空目录；改写 `$TEMP` 绝对路径后子进程可见、PS 正常执行。
2. `FileWrite` 字符串里 `$` 必须写成 `$$`，且不能用 `$_`（NSIS 按变量解析）；`$"` 转义双引号不可靠 → 生成脚本正文纯 ASCII、只用单引号；动态值（hive/键/模式/cli 目录/旧安装目录）走 UTF-8 参数文件而非命令行（实测 `FileWrite` 按 UTF-8 写出，CJK 无损；命令行参数的引号与编码在 `nsExec` 下不可控）。
3. 本机 `[Microsoft.Win32.Registry]` 类型只有 `GetValue`/`SetValue` 两个静态方法（无 `OpenBaseKey`）→ 用静态属性 `::CurrentUser` / `::LocalMachine` 取根键。

SHCTX→hive 映射：NSIS 的 `SHCTX` 在 PowerShell 里没有对应物。钩子向 SHCTX 的 `${MANUPRODUCTKEY}` 写哨兵值再从 HKLM 回读判定当前 hive，与模板安装模式（both/perMachine/currentUser）解耦，测试壳同样可跑；无权限写 HKLM 时读不到哨兵 → 按 HKCU 处理，只碰当前用户 PATH。

安全降级：PowerShell 被策略拦截或不存在时退出码非 0、PATH 原样保留——宁可不加 cli 目录，不能丢用户 PATH（旧行为是读空后整段抹掉）。

验收证据（本机 HKCU PATH 长 1272，超长场景）：`node scripts/desktop/test-installed-cli.mjs --run` 全绿；安装后 PATH = cli + 原 31 项、类型 `REG_EXPAND_SZ` 保持、重复安装幂等（长度 1331 > 1024）；卸载后精确等于快照。单测 `node --test scripts/desktop/nsis-path.test.mjs` 7 项全绿（含新增超长 PATH 用例，临时键，测后清理）。

### 判据 2：`installMode=both` 必须 ShellExecute 提权

`tauri.conf.json` 的 `installMode=both` 生成 `MULTIUSER_EXECUTIONLEVEL Highest` → `RequestExecutionLevel highest`。非提升进程用 `CreateProcess`（Node `spawnSync`）直接起安装包报 `EACCES`（`ERROR_ELEVATION_REQUIRED`）。必须走 ShellExecute：PowerShell `Start-Process -Verb` 默认按 manifest 提权。本机 `ConsentPromptBehaviorAdmin=0`（静默提权）才能无人值守跑通；该值为 5 时会弹 UAC 交互卡住。

### 判据 3：`/D` 被注册表旧安装目录覆盖

`installer.nsi` 的 `RestorePreviousInstallLocation`（`MULTIUSER_INSTALLMODE_FUNCTION`）在 `.onInit` 里读 `HKCU\Software\agentboard\AgentBoard` 默认值并覆盖 `$INSTDIR`，**优先级高于命令行 `/D=`**。探针实测：`/D=<临时目录>` 在 `.onInit` 开头生效，`MULTIUSER_INIT` 结束后变成注册表里的旧目录。

因此把包打到临时目录的正确做法不是只给 `/D=`，而是先把 `HKCU\Software\agentboard\AgentBoard` 默认值预置成临时目录（验收脚本 `reg add … /ve /d <临时目录>`），让安装器自己的恢复机制把 INSTDIR 钉在临时目录。

### 静默模式跳过 Page custom（生产安装不被卸载）

`Page custom PageReinstall PageLeaveReinstall` 在检测到旧安装时会 `ExecWait` 旧卸载器。探针实测：`/S` 静默模式下 custom page 的 create 与 leave 函数**都不执行**，只有 Section 执行。所以 `/S` 安装不会触发旧卸载器，`D:\Program Files\AgentBoard` 生产安装不被卸载——但 Section 仍会覆盖写 `Uninstall\AgentBoard`、`agentboard\AgentBoard`、快捷方式与 HKCU Run，验收脚本必须先 `reg export` 快照、结束后回灌。

### Windows 通知点击只在 toast 横幅存活期间上报

`tauri-plugin-notification` 在 Windows 上只在 toast 仍显示于桌面时报告 `tap`；通知进入操作中心后再点击不会上报。验收须从真实安装包触发通知，并在横幅消失前点击；记录通知是否发出、点击是否送达，以及最终打开的 workspace 与 issue。壳日志中的 `show()` 成功只证明通知已提交给 Windows 通知服务，不等于横幅已显示或点击链路已完成。

运行交互验收时，Windows 用户会话须保持解锁；验收脚本先截取屏幕右下角并确认 toast 卡片已绘制，再点击横幅；锁屏状态不作为点击验收环境。

### 复现命令

```powershell
# 逐项验收（快照 + 无论成败一律回灌）
node scripts/desktop/test-installed-cli.mjs --run --sha256 <安装包哈希>
# 探针：NSIS_MAX_STRLEN 与 ReadRegStr 超长值行为
& "$env:LOCALAPPDATA\tauri\NSIS\makensis.exe" /V2 .logs\nsis-cli-4-probe\probe-strlen.nsi
```

## 坑 7：NSIS 覆盖安装不清旧 web dist 资源

安装包只做「解包 + 覆盖写」，`bundle.resources` 里 `apps/web/dist` 的新载荷不含旧版本的 hash 资源，于是每装一版都在 `$INSTDIR\apps\web\dist\assets` 里多留一批上一版的 chunk。2026-12-13 实测：安装目录 108 文件 / 7.5 MB，当前载荷 25 文件，多出 83 个历史 chunk；`index.html` 与当前载荷逐字节一致（sha256 相同），入口只引用当版 `index-*.js`/`index-*.css`，旧 chunk 不被引用。

风险不是崩溃而是掩盖版本偏移：服务端用 `express.static(webDist)` + SPA fallback 托管该目录，浏览器侧只要还缓存着旧 `index.html`，旧 chunk 仍在就能继续加载旧前端，`vite:preloadError` 的一次自动 reload 也就不会触发。清掉旧资源后同样场景变成 404 → 触发既有恢复逻辑 → 回到当前版本。

修法：`desktop/src-tauri/windows/installer-hooks.nsh` 的 `NSIS_HOOK_PREINSTALL` 里，在 `AgentBoard_StopRunningInstance` 之后（因实例未退出而 Abort 时不留下没有前端的半装状态）、解包之前执行 `RMDir /r "$INSTDIR\apps\web\dist"`。钩子在 `installer.nsi` 中的位置由 `tauri.conf.json` 的 `bundle.windows.nsis.installerHooks` 决定，生成的 `Section Install` 里 PREINSTALL 位于 `File` 解包之前（`target/release/nsis/x64/installer.nsi` 可核对行号）。

验收：`node --test scripts/desktop/nsis-web-dist.test.mjs`（用真实钩子编译最小安装器，对临时目录做覆盖安装，断言旧 chunk 清空、新产物完整、同级 `apps\server`/`cli` 不受影响）；`node tests/desktop/static-asserts.mjs` 的 A25 锁住「清理在停实例之后」与钩子接线。整包真机验收仍需按「判据 3」预置注册表安装目录。
