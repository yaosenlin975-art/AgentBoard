# AgentBoard

本地任务看板：人管理任务流转（待规划 → 进行中 → 待验收 → 已关闭），codebuddy / codex / opencode / dsh 四家 CLI agent 经统一适配层无头执行任务。带占用锁（一任务一占用者）与 `kb` 命令行。

## 前置要求

- Node.js ≥ 20
- pnpm（经 corepack：`corepack enable`）
- 可选：四家 CLI agent（codebuddy / codex / opencode / dsh）；未安装的项在看板中标"未安装"禁用

## 安装与使用总览（Windows / macOS / Docker）

三种运行形态：Windows 宿主（已实测）、macOS 宿主（未实测）、Docker 单容器（Windows 11 + Docker Desktop 实测 linux/amd64 镜像，Apple Silicon 未实测）。服务默认 `127.0.0.1:8787`。

### 安装

| 形态 | 安装 | 说明 |
| --- | --- | --- |
| Windows 宿主 | `corepack pnpm install` → `corepack pnpm -r build` → `pnpm server:ensure` | 详见下文「启动」「后台常驻（Windows）」；免 Node 环境用便携包，见「便携包（Windows x64）」 |
| macOS 宿主 | 同上（纯 Node 实现，未实测） | 见下文「macOS 宿主（未实测）」 |
| Docker | `docker build` + `docker run` | 详见下文「Docker（单容器）」；镜像自带 `kb` |

### 把 skills 放到哪里

9 个 agent 技能在仓库 `skills/` 下：`using-agentboard` / `writing-task` / `executing-task` / `handoff` / `swing-dev` / `ask-user` / `brainstorming` / `kb-curator` / `grill`（详见下文「Skill（agent 自助领任务）」节）。

| 形态 | 放哪 | 说明 |
| --- | --- | --- |
| Windows / macOS 宿主 | 复制或软链 `skills/<技能名>/` 到 agent 生态的 skills 目录（如 `~/.agents/skills/using-agentboard`），或随工作空间提供 | macOS 用 `ln -s`，Windows 用 `mklink /J`；或设 `AGENTBOARD_SKILL_ROOT` |
| Docker | 镜像内没有（`.dockerignore` 排除了 `skills/`） | 运行时挂载或宿主 agent 直连，见「Docker（单容器）」节 |
| Windows 便携包 | 包内 `app/rules/` | 9 技能齐全自检（`check-rules.cmd`），仅 Windows x64 包 |

### 使用入口

| 形态 | 服务地址 | 使用方式 |
| --- | --- | --- |
| Windows / macOS 宿主 | `http://127.0.0.1:8787` | 浏览器开 web；agent 经 `kb` 命令行 / MCP / Skill 交互，见下文各节 |
| Docker（容器内 agent） | `http://127.0.0.1:8787`（同容器） | `docker exec agentboard kb ...`；无桌面会话，容器内 agent 派发/进程启停/autostart/shortcut 不支持 |
| Docker（宿主 agent 直连容器） | `http://127.0.0.1:<宿主映射端口>` | `KB_SERVER` 或 `kb --server` 指向容器，见「Docker（单容器）」节 |

### macOS 宿主（未实测）

前置依赖（Xcode CLT / rustup + apple target / Node ≥20 / pnpm 11.18.0）与「独立 Node 无 corepack」的安装口径见 [Docs/macos-build.md](Docs/macos-build.md)，本节命令与该文档一致。

安装/构建/启动命令与 Windows 同款：

```bash
corepack pnpm install
corepack pnpm -r build
pnpm server:ensure   # = node scripts/server-detached.mjs，纯 Node 实现，未在 macOS 实测
```

DB 默认路径在非 Windows 回退 `~/.config/AgentBoard/agentboard.db`，附件自动派生为同目录 `attachments`。后台常驻：

```bash
nohup node apps/server/dist/index.js > server.log 2>&1 &
```

`kb autostart` 已支持 macOS（写 `~/Library/LaunchAgents/com.agentboard.server.plist` 并 `launchctl bootstrap`，见下文「macOS 开机自启」）；`kb shortcut` 仍是 Windows-only。macOS 也可临时用上面的 nohup。（原「已知缺口」清单中的账号凭据 vault/签到、WorkBuddy 桌面探针、MiniMax 客户端探测已随账号服务下线，见 `Docs/api.md` 头部下线总注。）

**托盘「退出」与 LaunchAgent 托管的口径（B11）**：桌面壳退出只停「壳自己拉起的 server」；启动时端口已健康（如 LaunchAgent 开机拉起、或手动先起的服务）则为附着态，退出只断开不停服，服务 pid 不变。LaunchAgent 托管下壳启动若遇端口未就绪，先给 launchd 15s 宽限再回落自拉（避免与 launchd 抢端口/单例锁）。自拉场景退出停服后，若 plist 设了 `KeepAlive=true`（仓库 `kb autostart` 默认 `KeepAlive=false`，不会复活），launchd 会按其语义再拉起——这是自启配置行为，不是拉锯；要彻底停服并取消自启：`kb autostart uninstall`，或临时停当前实例 `launchctl bootout gui/$(id -u) com.agentboard.server`。

### cargo 镜像与离线构建（capture-1）

桌面壳（`desktop/src-tauri`）的 Rust 依赖统一走仓库内 `.cargo/config.toml` 配置的 rsproxy 稀疏镜像（`sparse+https://rsproxy.cn/index/`）：部分网络环境直连 crates.io 会 TLS 握手失败（`[35] SSL connect error`），镜像只改下载源、不改构建行为。该文件随仓库跟踪，clone 即生效，无需用户级配置。

- 备选镜像（同样验证可用，替换 `[source.rsproxy-sparse]` 的 `registry` 即可）：`sparse+https://mirrors.ustc.edu.cn/crates.io-index/`、`sparse+https://mirrors.tuna.tsinghua.edu.cn/crates.io-index/`。
- 离线替代：本机 `~/.cargo/registry` 已有解包 crate 缓存时，`cargo build --offline --manifest-path desktop/src-tauri/Cargo.toml` 可完全断网构建；缓存不足的机器先联网跑一次 `cargo build` 补齐。
- rustup 组件（rustfmt/clippy）下载失败时同样可设 `RUSTUP_DIST_SERVER=https://rsproxy.cn` 后 `rustup component add rustfmt clippy`。
- 要新增任何 registry 依赖（含 `[target.'cfg(...)'.dependencies]` 里的平台专用 crate）前，先在缓存里查：`~/.cargo/registry/src` 没有、`.cargo/config.toml` 指向的镜像也拉不到时，`cargo build` 会以 `failed to load source for dependency ... download of config.json failed` 失败，且失败发生在解析阶段——Windows 日常构建也会一起被挡住。此时先确认镜像可达（`Invoke-WebRequest https://rsproxy.cn/index/config.json` 应返回 200），再决定是等网络还是改成不引入新依赖的实现。

### 桌面壳打包与分发（macOS）

桌面壳是 Tauri v2 工程（`desktop/src-tauri`），macOS 打包统一走 `scripts/desktop/build-macos.mjs`。先明确手上产物属于哪条路径：

| 路径 | 用途 | 凭据 | 产物能给别人吗 |
| --- | --- | --- | --- |
| 本机自用（未签名） | 自己这台 Mac 上用 | 不需要 | 不能：外部分发会被 Gatekeeper 拦 |
| 外部分发（Developer ID + 公证） | 发给别人 / 公开下载 | `APPLE_SIGNING_IDENTITY` + 公证凭据 | 能：签名 + notarize + staple 后 `spctl` 判 accepted |

**本机自用（未签名）**

```bash
node scripts/desktop/build-macos.mjs --dry-run   # 任意平台可跑：只核查并打印计划，不构建
node scripts/desktop/build-macos.mjs             # 仅 macOS：构建 → 尝试签名/公证（无凭据则跳过）
```

- 不设任何 Apple 凭据时脚本会 skip 签名与公证，产物是未签名 `.app` / `.dmg`。**本机构建、本机安装没有 quarantine 属性，可直接运行**；Gatekeeper 拦截只发生在「下载来的文件」场景，所以这条路径不能用于外部分发。
- 产物位置：`desktop/src-tauri/target/<rust-target>/release/bundle/macos/AgentBoard.app` 与 `.../bundle/dmg/*.dmg`（`<rust-target>` 为 `aarch64-apple-darwin` / `x86_64-apple-darwin`）。
- 只要 `.app`/`.dmg` 但不想走公证时用 `--no-notarize`（dmg 仍会构建；有签名身份时签名照常）。

**随包 node runtime（免装 Node，B10）**

- mac 产物自带 server payload（server bundle + web dist + darwin 原生模块，与 Windows 便携包同一布局，组装逻辑在 `scripts/assemble-payload.mjs`），并按需自带 darwin 版 node。
- node 来源只认两种，命中即随包（复制到 `.app` 的 `Contents/Resources/payload/runtime/darwin-arm64/node`）：
  1. 环境变量 `AGENTBOARD_NODE_DARWIN=<darwin node 可执行文件路径>`；
  2. 仓库 `runtime/darwin-<arch>/node`（`<arch>` 为 `arm64` / `x64`；nodejs.org 官方 tarball 解压出的 Mach-O 二进制，必须是 darwin 版，`.exe` 会被脚本拒绝）。
  PATH 上的 node 仅作构建期兜底，**不随包**——此时目标机需自备 Node；要免装 Node 就把 node 放进上述任一来源。
- 落位机制：`scripts/desktop/build-macos.mjs` 先把 payload 组装到 `desktop/src-tauri/payload/`，`desktop/src-tauri/tauri.macos.conf.json` 把它声明为 `bundle.resources`，tauri build 时复制进 `.app` 与 `.dmg` 的 `Contents/Resources/payload/`（两产物同源）；壳启动时按该路径找 node 与服务入口（`desktop/src-tauri/src/server_process.rs` 的 mac 候选）。Windows 便携包不受影响（平台覆盖配置只在 mac 构建时合并，Windows 仍走 `runtime/node.exe`）。
- 免装 Node 验收口径：PATH 不含 node 的 mac 上 `open AgentBoard.app` 后 `curl -s -o /dev/null -w %{http_code} http://127.0.0.1:8787/api/version` 返回 200。

**外部分发（Developer ID 签名 + notarytool 公证）**

前置：Apple Developer Program 账号，钥匙串里有 `Developer ID Application: <你的名字> (<TEAMID>)` 证书。

```bash
# 1) 签名身份（脚本在 bundle 完成后用它 codesign --force 重签，并加 hardened runtime）
export APPLE_SIGNING_IDENTITY='Developer ID Application: Your Name (TEAMID)'

# 2) 公证凭据：二选一
export APPLE_ID='you@example.com'
export APPLE_TEAM_ID='TEAMID'
export APPLE_APP_SPECIFIC_PASSWORD='xxxx-xxxx-xxxx-xxxx'   # appleid.apple.com 生成的 App 专用密码

# 或者 API Key 三件套（CI 推荐）
export APPLE_API_KEY='/path/to/AuthKey_XXXX.p8'
export APPLE_API_KEY_ID='XXXXXXXXXX'
export APPLE_API_ISSUER='xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx'

# 3) 构建 + 签名 + 公证 + staple（脚本内依次执行）
node scripts/desktop/build-macos.mjs --arch universal
```

脚本实际执行的动作（与代码逐条对应）：

1. `pnpm --dir desktop exec tauri build --bundles app,dmg --target <target>`（`--arch arm64|x64|universal`；universal 会按 `aarch64-apple-darwin` + `x86_64-apple-darwin` 各跑一次）；
2. `codesign --force --deep --options runtime --sign <APPLE_SIGNING_IDENTITY> AgentBoard.app`（存在 `desktop/src-tauri/entitlements.plist` 时附带 `--entitlements`）；
3. `xcrun notarytool submit <dmg> --wait` + `xcrun stapler staple <dmg>`（凭据取上面的 Apple ID 三件套或 API Key 三件套；都没有则跳过公证并打 `SKIP`）。

**判定产物属于哪条路径**（在 mac 上可复算）：

```bash
codesign --verify --deep --strict --verbose=2 AgentBoard.app
# 已签名：AgentBoard.app: valid on disk / satisfies its Designated Requirement
# 未签名：code object is not signed at all

spctl -a -vv AgentBoard.app
# 已签名+公证：accepted / source=Notarized Developer ID
# 未签名或被拦：rejected

xcrun stapler validate AgentBoard_*.dmg
# 已 staple：The validate action worked!
# 未 staple：does not have a ticket stapled or stapling check failed
```

退出码：`0` 成功 / `1` 前置缺失或步骤失败 / `2` 非 darwin 且未加 `--dry-run`。`--json` 输出机器可读步骤报告。

**macOS 开机自启**

```bash
kb autostart install     # 写 ~/Library/LaunchAgents/com.agentboard.server.plist 并 launchctl bootstrap gui/<uid>
kb autostart status      # plist/加载状态 + 服务可达性 + 日志路径
kb autostart uninstall   # launchctl bootout 后删除 plist
```

端口取自 `~/.config/AgentBoard/config.json`（缺失回 8787），日志在 `~/.config/AgentBoard/logs/server.log`；前置是 `apps/server/dist` 已构建。`kb shortcut` 仍只支持 Windows。

**自动更新（当前未启用）**

选型为 Tauri updater v2（不选 Sparkle），但插件尚未接线、更新端点与签名密钥未配置：`desktop/src-tauri/tauri.conf.json` 现在是 `bundle.createUpdaterArtifacts: false`。发布新版本要改哪些文件、签名/公证怎么做、启用时要补哪些配置项，见 `Docs/updater.md`。

## 启动

```bash
corepack pnpm install
corepack pnpm -r build
node apps/server/dist/index.js
```

打开 http://127.0.0.1:8787 （web 已随 server 静态托管；未构建 web 时仅 API 可用）。

- **重启/拉起服务统一用 `pnpm server:ensure`**（= `node scripts/server-detached.mjs`）：探活 `/api/version`，健康则复用不重启进程，未监听则后台拉起并轮询到健康（≤30s），日志追加到 `.logs/server.log`。退出码 0 健康／1 拉起失败／2 端口被非看板服务占用／3 dist 缺失／4 已健康但需重启（dist 早于源码，或运行进程早于 dist／未上报 `started_at`）。不要手工 `Stop-Process` + `start /b`（停止成功而启动失败会留下无人监听且无日志的空窗）。
- **产物陈旧自检用 `pnpm check:stale`**（= `node scripts/check-stale.mjs`）：跑 5 条 `--help` 冒烟（`kb` / `knowledge` / `create-issue` / `dep` / `list-spaces`），并比对各包 `dist` 与 `src` 的 mtime；产物缺失/陈旧时 exit 1 并打印重建命令（`pnpm -r build` 或单包 `pnpm --filter <包名> build`）。
- **上下文预算自检用 `pnpm check:agent-context`**（= `node scripts/check-agent-context.mjs`）：读取真实 MCP `tools/list`，检查 9 个技能入口、`references/`、下降比例与引用完整性；`--self-test` 验证超限与跨技能引用解析。
- **工作区初始化默认在 `<工作区>/.agentboard/agentboard.db` 建库**：`kb create-space` 登记后自动启用本地库，任务与评论落工作区；自动启用失败时保留工作区登记并降级为中心库模式，用 `kb workspace-db enable` 补做。中心库仍保存工作区注册表和跨区资源；默认路径是 `%APPDATA%\AgentBoard\agentboard.db`，只受只读环境变量 `AGENTBOARD_DB` 覆盖。启动日志打印实际中心库路径与 `db_source=<env|default>`，附件目录跟随所在库目录的 `attachments/`。
- 环境变量覆盖：`AGENTBOARD_PORT`、`AGENTBOARD_DB`、`AGENTBOARD_HOST`（监听地址，缺省 `127.0.0.1`；容器里设 `0.0.0.0`，非法值启动即报错）。
- 附件目录无需单独配置：恒为实际使用库文件所在目录下的 `attachments/`。
- **无主任务定时退回（默认关闭）**：用 `kb list-spaces` 获取工作区 UUID，在 `%APPDATA%\AgentBoard\config.json`（无 `APPDATA` 时为 `~/.config/AgentBoard/config.json`）中将 `orphanCleanupWorkspaceIds` 设为要启用的 UUID 数组，再重启服务。服务启动后扫一轮，之后每 5 分钟扫描一次；无主且连续 30 分钟未更新的「进行中」任务退回「待规划」并留下系统评论。有占用者或等待决策的任务不处理。设置为 `[]` 并重启可停用。

### 快照进 git 与 clone 后恢复（STORE-5/6）

数据形态是「库为准、快照是派生物」：`.agentboard/` 目录可随仓库进 git，运行态数据库与附件本体不进。

看板任务、评论、依赖与变更日志随 `.agentboard/snapshot/*.jsonl` 同步；附件本体与会话正文默认不同步。快照与 `manifest.json` 进入 Git，SQLite 运行库及 WAL/SHM 永不进入 Git，不使用 Git LFS。拉取或合并后本地库存在时以本地库为准，快照落后只提示；只有本地库缺失时才校验并导入快照。

```bash
kb workspace-db snapshot export <工作区> --include-attachments   # 服务端单写者导出，写完回读自校验
kb workspace-db snapshot validate <工作区>                        # 只读校验：manifest + 每文件 sha256/行数 + 附件
kb workspace-db snapshot import <工作区>                          # 只允许空工作区库
kb workspace-db snapshot export <工作区> --include-messages        # 需要会话正文时显式打开
```

导出会同时落 `<工作区>/.agentboard/.gitignore`（排除 `*.db` / `-wal` / `-shm` / `localize.json` / `attachments/`）与 `.agentboard/README.md`（事实源与恢复命令），内容不变不重写；根 `.gitignore` 已有 `*.db`，不要加反向规则。

clone 后取回数据与图片：

1. `kb workspace-db enable <工作区>`（或对已存在的空工作区库直接 `import`）；
2. `kb workspace-db snapshot import <工作区> --replace` 导入行集，`--include-attachments` 导出的快照会把附件本体还原到 `<工作区>/.agentboard/attachments/<storage_key>`，图片接口即可 200；缺文件时 import 直接 422 `SNAPSHOT_ATTACHMENT_MISSING` 并列出 storage_key，不做「尽量导入」；
3. 快照里没有附件本体（未加 `--include-attachments`）时，行在而文件不在，图片仍是 404 —— 需要图片就重新带开关导出/导入。

中心库（注册表、成员、账号元数据）另有一套只读快照：`kb workspace-db snapshot center-export` / `center-validate`，落在中心库同级的 `center-snapshot/`，账号凭据引用一律脱敏为 `***`，不提供导入。公共知识页不进快照——知识已是文件事实源（公共页在 `~/.agentboard/Docs/`，工作区页在 `<工作区>/.agentboard/Docs/`，P2-01/P2-04），clone 后随文件系统与 git 直接取回。存量旧库知识页用 `kb knowledge export-legacy` 一次性导出为 `Docs/*.md`（fan-out 中心库 + 各 localized 工作区库，`--dry-run` 先看清单，manifest sha256 兜底，旧库只读保留）。

### Docker（单容器）

```bash
docker build -t agentboard:local .
docker run -d --name agentboard --restart unless-stopped -p 8788:8787 -v agentboard-data:/data agentboard:local
curl -fsS http://127.0.0.1:8788/api/version
```

宿主 8787 常被本机服务占用，容器冒烟请用别的宿主端口（上例 `8788`）。DB 与附件都在 `/data` 一个卷里；
bind mount 变体、冒烟 6 步、回滚与未证实项见 `Docs/decisions/2026-11-03-docker.md`。

镜像自带 `kb`（`/usr/local/bin/kb`，默认 `KB_SERVER=http://127.0.0.1:8787` 指向同容器的 server），容器内可直接操作看板：

```bash
docker run --rm agentboard:local kb --version
docker exec agentboard kb list-spaces
docker exec -e KB_AGENT=cagent agentboard kb create-issue docker-cli-ws 'container kb smoke'
```

镜像内没有 git，`kb done` 会提示「跳过自动提交：环境未安装 git（GIT_NOT_INSTALLED）」（与「工作区不是 git 仓库（NOT_A_GIT_REPO）」分开报；自动提交仍需宿主执行或另装 git）。

**容器里没有 skills**：`.dockerignore` 排除了 `skills/`，镜像内无技能目录。两种解法：

a) 运行时挂载宿主 skills 目录，给容器内 agent 设技能根：

```bash
docker run -d --name agentboard --restart unless-stopped -p 8788:8787 -v agentboard-data:/data \
  -v ./skills:/app/skills:ro -e AGENTBOARD_SKILL_ROOT=/app/skills agentboard:local
```

`AGENTBOARD_SKILL_ROOT` 是技能权威解析第一优先级环境变量，可指向技能根或 SKILL.md 全路径。

b) agent 留在宿主机跑，只把 `KB_SERVER=http://127.0.0.1:<宿主映射端口>` 指向容器。

**宿主 agent 直连容器**：`KB_SERVER` 环境变量或 `kb --server <url>`（见「kb 命令行」节），指向宿主映射端口即可；容器内无桌面会话，agent 派发/进程启停/autostart/shortcut 不支持。

### 后台常驻（Windows）

前台 `node apps/server/dist/index.js` 关终端即停。当前会话后台运行：

```bat
start /b node apps\server\dist\index.js
```

推荐用 CLI 配置开机自启与桌面快捷方式（先 `corepack pnpm -r build`；无需管理员权限）：

```bat
node packages\cli\dist\index.js autostart install
node packages\cli\dist\index.js shortcut create
```

- `autostart install` 写 HKCU Run 键（`wscript.exe ...\scripts\agentboard.vbs autostart`，登录即隐藏拉起服务，无闪窗），并把 node 路径/仓库/端口/日志写进 vbs 顶部常量区；日志在 `%APPDATA%\AgentBoard\logs\server.log`。
- `autostart status` 查看自启安装状态、服务可达性与日志路径；`autostart uninstall` 仅删自家 Run 键值（vbs 文件保留）。
- `shortcut create` 在桌面建 `AgentBoard.lnk`（图标 `apps\web\public\agentboard.ico`；双击时服务未起会先隐藏拉起再打开默认浏览器），需先 `autostart install` 配置 vbs；`shortcut remove` 移除。
- **改端口后需重新执行 `autostart install`**（端口写死在 vbs 常量区；重复 install 会刷新）。
- **安装后请勿卸载**：Run 键、`scripts\agentboard.vbs`（已配置状态）与桌面 lnk 是自启的组成部分，卸载任一环开机即不自启。
- 排障：`reg query HKCU\Software\Microsoft\Windows\CurrentVersion\Run /v AgentBoard` 看 Run 键是否在（无输出 = 未安装，重跑 `autostart install`）；启动错误看 `%APPDATA%\AgentBoard\logs\autostart.log`（记录时间戳/模式/Err.Number/Err.Description）；服务运行日志看 `%APPDATA%\AgentBoard\logs\server.log`。

备选：开机自启用计划任务（schtasks 无工作目录参数，用 `cd /d` 内嵌；需管理员权限执行，`node` 需在系统 PATH，否则换成 `where node` 查到的完整路径）：

```bat
schtasks /create /tn AgentBoard /sc onstart /tr "cmd /c cd /d D:\WorkSpaces\任务看板 && node apps\server\dist\index.js"
```

**MSYS/Git Bash 注意**

- curl 内联 JSON 带 Windows 路径（如 `-d '{"path":"D:\\WorkSpaces\\REA"}'`）报 `INVALID_JSON`：agent/脚本经 `bash -c` 调起 Git Bash 时 MSYS 先把 `\\` 折成 `\`，用 `echo` 写请求体文件同样中招。

  正确写法：Python `json.dumps` 生成请求体文件（路径用 raw 字符串写单反斜杠），`--data-binary @文件` 发送：

  ```bash
  python -c "import json;print(json.dumps({'name':'REA','path':r'D:\WorkSpaces\REA'}))" > body.json
  curl -X POST -H "Content-Type: application/json" --data-binary @body.json http://127.0.0.1:8787/api/workspaces
  ```

- 后台启动接管道（如 `node apps/server/dist/index.js | head -20 &`）：输出被管道缓冲看不到，`head` 退出后服务随 SIGPIPE 退出、8787 不再监听；管道下 AgentBoard 会话后台流同样会挂。

  正确写法：后台启动不接管道，日志重定向到文件（PowerShell 的 stdout/stderr 须分两个文件）：

  ```bash
  node apps/server/dist/index.js > server.log 2>&1 &
  ```

  ```powershell
  Start-Process node -ArgumentList 'apps\server\dist\index.js' -RedirectStandardOutput server.log -RedirectStandardError server.err.log -WindowStyle Hidden
  ```

## 便携包（Windows x64）

对外打包固定入口，产物 = 可运行单机包 + 配套工作流规则，对方机器无需安装 Node：

**主交付是 NSIS 安装包，便携包为附带产物。**

```bash
package-installer.bat                    # 一键出便携包 + NSIS 安装包（Windows 双击或 cmd 调用）
node scripts/desktop/build-all.mjs       # 同上，四段式：workspace build → 壳 → 便携包 → NSIS
pnpm package:portable                                  # 默认出 AgentBoard-win-x64-<HEAD>.zip
node scripts/package-portable.mjs --skip-build --no-zip  # 只重组装、不构建、不打 zip（验证用）
```

`package-installer.bat` 是仓库根的一键入口，参数透传给 `scripts/desktop/build-all.mjs`：`--skip-build`（复用现有 dist）、`--nsis-only`、`--portable-only`、`--verify-only`（只校验既有产物不重打）。缺失 Node 时自检报错并 `pause` 等待确认，失败退出码 1。

- 固定携带到包内 `app\rules\`：`AGENTS.md`、`README.md`、`Docs/api.md` 与 9 个技能（`using-agentboard` / `writing-task` / `executing-task` / `handoff` / `swing-dev` / `ask-user` / `brainstorming` / `kb-curator` / `grill`）。
- 技能来源：仓库 `skills/` 优先；缺失项从 `%USERPROFILE%\.agents\skills` 取（外部路径不受 git 跟踪），来源逐条写入 `app/rules-manifest.json`。禁用 `AGENTBOARD_SKILLS_SRC` 可改外部技能根。
- 包内自检：`app/rules-manifest.json` 记录文件清单与 sha256；解压后跑 `check-rules.cmd`（或 `runtime\node.exe app\verify-rules.mjs`），校验完整性、9 个技能与 `kb --help` 可用性，失败退出码 1。
- 不打包：`node_modules`（仅保留 better-sqlite3 / bindings / file-uri-to-path / sherpa 原生依赖）、测试文件、`.logs`、`Temp`、`Docs` 草稿、`.git`。
- 冒烟用独立端口，不动 8787 生产实例。

### NSIS 安装包：安装范围、自启、CLI 与 PATH

安装包 `desktop/src-tauri/target/release/bundle/nsis/AgentBoard_0.1.0_x64-setup.exe` 是 `installMode=both`，`MULTIUSER_EXECUTIONLEVEL Highest`：双击或 `Start-Process` 都走 ShellExecute 提权（非提升进程用 CreateProcess 直接起会 `EACCES`），加 `/CurrentUser` 才落到当前用户范围。

```powershell
# 静默安装到指定目录（当前用户范围）
AgentBoard_0.1.0_x64-setup.exe /S /CurrentUser /D=<安装目录>
# 卸载（同一用户范围）
<安装目录>\uninstall.exe /S /CurrentUser
# 安装/卸载验收（快照 + 无论成败一律回灌）
node scripts/desktop/test-installed-cli.mjs --run --sha256 <安装包哈希>
```

- 安装内容：主程序 `agentboard-desktop.exe`、`apps\`、`cli\kb.cmd`、`runtime\node.exe`（自带 Node，目标机不需要装 Node），并写卸载注册表、开始菜单与桌面快捷方式。
- 开机自启：交互安装在目录页后显示选项页，默认勾选；勾选后写入当前安装上下文的 `Run\AgentBoard`，目标为 `"<安装目录>\agentboard-desktop.exe" --autostart`。当前用户模式写 HKCU，所有用户模式写 HKLM；静默安装跳过页面并使用默认勾选值。卸载仅删除仍与当前安装目录完全匹配的值，`/UPDATE` 保留。
- 自启 owner：桌面设置读取 HKCU 与 HKLM 的 `Run\AgentBoard`，HKCU 优先；桌面设置只写 HKCU。CLI `kb autostart install` 与桌面共用 `AgentBoard` 值名，后写入的一方接管同一入口；设置页仅在桌面 exe 是当前目标时显示已启用，CLI owner 可确认后由桌面接管。
- CLI：`<安装目录>\cli\kb.cmd` 用包内 `runtime\node.exe` 跑 `cli\index.js`；安装钩子把 `<安装目录>\cli` 写入安装范围对应的 `Environment\Path` 首位（CurrentUser→HKCU，AllUsers→HKLM）并广播 `WM_SETTINGCHANGE`。PATH 只对新启动的进程生效，验证必须起新进程。
- 卸载：只删除与安装目录完全匹配的 `…\cli` token，其余 PATH 项与 `%变量%` 展开项原样保留；`/UPDATE` 流程不动 PATH。
- 已知缺陷（本机实测，见 `Docs/desktop-build-pitfalls.md` 坑 6）：tauri 自带 makensis 的 `NSIS_MAX_STRLEN=1024`，用户 PATH 超过该长度时安装钩子 `ReadRegStr` 读到空串，把 PATH 写成只剩 cli 目录，原有 PATH 整段丢失；卸载再把该 token 删掉后 PATH 变成空字符串。安装前若 `HKCU\Environment\Path` 长度 > 1024，先备份 PATH。
- 回滚：`reg add HKCU\Environment /v Path /t REG_EXPAND_SZ /d "<备份值>" /f`（必须保持 `REG_EXPAND_SZ`，否则 `%SystemRoot%` 一类展开项失效）。

### 与 DSH 任务看板插件的边界

- AgentBoard（默认 `http://127.0.0.1:8787`，SQLite `%APPDATA%\AgentBoard\agentboard.db`）与 DSH 桌面端插件 @linxin666/dsh-client-ui-task-board（读写 `~/.dsh/task-board/ledger-v2.json`，经 DSH web server + `DSH_TASK_BOARD_PROXY_TOKEN` 鉴权暴露）是两套独立服务与数据源。
- DSH 端口在监听 ≠ 看板服务已启动：`kb --server http://127.0.0.1:<DSH端口> list-spaces` 对着 DSH web server 报 unauthorized（HTTP 401），不是 AgentBoard 的鉴权问题。
- 两边任务互不可见；同步需额外桥接，暂未实现。

## kb 命令行

agent 或脚本经 `kb` 与看板交互：

```bash
corepack pnpm --filter @agentboard/cli build
cd packages/cli && npm link   # 或直接 node packages/cli/dist/index.js <命令>
```

```bash
kb create-space <name> <path>        # 创建工作空间；path 必须已存在且是目录
kb create-issue <workspace> <title> -d '<描述>'  # 创建任务；workspace 用 id 或名称，描述必填；长描述 --description-stdin 管道读入（与 -d 互斥），一次建卡
# PowerShell 中文标题：没有 --title 选项；先设 UTF-8 管道编码再走 stdin，否则报「疑似编码损坏」（U+FFFD）
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Get-Content title.txt -Raw -Encoding UTF8 | kb create-issue <workspace> --title-stdin -d '<描述>'
kb list-spaces
kb list-tasks [--workspace <id|名>] [--status 待规划] [--limit N]  # 缺省只列未完成无主卡；--status 给该状态全貌，不叠加无主筛选；--limit（1–500）本地截断输出，不支持 --tree
kb next [--workspace <id|名>] [--limit N] [--offset N]  # 找可领卡入口（待规划 · 无占用 · 前置已解除）；agent-v1 表头 READY，NEXT 游标配 --offset 续页，未解除前置出 BLOCKED 段
# list-tasks --all-status 为全量（整区全状态、含占用与已关闭），单次约 2.6 MB，仅在确需整盘时用
kb stats --workspace <id>          # 五状态计数 + 未完成无主 + 被阻塞（收尾复算用）
kb show <issue-id> [--mark-read] [--since <updated_ms>] [--comment <评论id> --offset N]  # --since 无变化只回单行 UNCHANGED；--comment 续读被截断评论
kb claim <issue-id>                # 原子领取；已被占用退出码 2
kb work <issue-id>                 # 开工热路径：一次取齐卡面/依赖/知识/评论/fence；本 agent 已占用时续做（resumed=1）不重复领取；--raw-json 输出完整 JSON
kb comment <issue-id> "内容"       # 长文/中文用 --stdin
kb accept <issue-id>               # 待验收卡写结构化验收记录（不改状态）
kb done <issue-id> --notes "..."   # 完成 → 待验收；见下方「done 的三道门禁」
kb finish <issue-id> --title <标题> --type 修复 --notes-stdin  # done --close-record 的短入口；--no-changelog 等价无日志 done
kb fail <issue-id> --reason "..." [--to <状态>]  # 失败 → 待规划；--to 把需人介入的卡送去其它 open/blocked 状态，避免被 next 再捞出
kb release <issue-id>              # 释放占用 → 待规划（不是失败；仅当前占用者可执行）
kb reopen <issue-id> [--to <状态>] # 已关闭/已废弃 → 指定状态（默认待规划）；待验收卡不能用它退回
kb close <issue-id>                # 待验收 → 已关闭
kb knowledge list --scope common   # 知识页（文件事实源 Docs/*.md，P2-01/P2-04）；create/revise/rename/export-legacy 等全族见 kb knowledge --help
kb changelog list                  # 工作区变更日志；create/list/show 见 kb changelog --help
kb dep ls <issue-id>               # 任务依赖边：ls 列出 / add 建边 / rm 删边
kb status ls                       # 工作区状态字典：ls 列出 / add 新增 / rm 删除并强制迁移
kb ask <issue-id>                  # 提问并等待一轮宽限（默认 180s）；回答走 kb answer <id>
kb decisions                       # 列待决策；详情 kb decision <id>，延长 kb ask-extend
kb workspace-db status             # 工作区库下沉状态（enable/cleanup/revert/snapshot 子命令见 kb workspace-db --help）
```

本表只列**首小时高频**命令。完整命令表（含 `grep` / `update` / `move-issue` / `delete-issue` / `delete-space` / `autostart` / `shortcut` / `stop-check` / `accounts` 等）与退出码表一律以 `kb --help` 为准，本文不复制——避免与 CLI 漂移。

AgentBoard CLI 默认输出 agent-v1 文本：列表用 `<KIND> <count>` 与字段行，详情用带 Unicode 字符长度的正文块；记录字段按协议转义，错误写 stderr 为 `ERROR <code> <message>`。需要精确机器读数或排障时用全局 `--raw-json`，输出完整 JSON；标准运行期错误写为 JSON error envelope，退出码不变。`KB_OUTPUT=legacy` 恢复旧文本输出，且 `--raw-json` 优先于该环境变量。完整格式与 JSON 对象说明见 `Docs/api.md` §11.1a–b。

### `kb done` 的三道门禁

`kb done` 不是「写个 notes 就完成」。以下三道门禁任一未满足，`done` 都不会生效：

| 门禁 | 触发条件 | 放行方式 |
| --- | --- | --- |
| **变更日志** | 无归属本卡的变更日志 | ① 先 `kb changelog create --issue <卡 id>`；② `--close-record --changelog-title '<标题>' --type 修复`（自带日志，一步式）；③ 确实无用户可见变更时 `--no-changelog` |
| **设计页** | 关联设计页仍为 `landed=proposed` | 推进设计页后重试，或 `--design-not-advanced` 显式声明本卡不推进 |
| **提交范围 `--scope`** | 需要提交业务代码与知识页 | `--scope <路径>`，多个路径**重复传参**（`--scope a --scope b`，不要用逗号串）；`--all` 纳入全部未提交改动；`--board-only` 纯看板任务只提交看板快照 |

未写 `--scope` 时只提交 `.agentboard` 看板快照；显式 `--scope` 时提交业务路径，并由服务端追加同一组看板快照。

**能直接复制的完整闭环**（含三道门禁）：

```bash
kb create-issue <workspace> '<标题>' -d '<描述>'    # 建卡
kb claim <id>                                       # 领取
kb comment <id> '<进展>'                            # 汇报
kb done <id> --close-record --changelog-title '<标题>' --type 修复 --notes-stdin --scope <路径>
kb close <id>                                       # 若上一步未带 --close
```

`--close-record` 一次覆盖变更日志门禁（自带日志）；`--scope` 解决提交范围；设计页无关的卡通常无需 `--design-not-advanced`。要做到一步收口，把 `--close` 也加上：`kb done <id> --close-record --changelog-title '…' --type 修复 --scope <路径> --close`。

- 跨工作区写：非 GET 的 issues 请求自动带 cwd 工作区头，卡属别区且未授权时服务端 409 `CROSS_WORKSPACE_WRITE` 零写入；仅当轮授权后加全局 `--allow-cross-workspace` 放行。
- 服务地址：`--server <url>` 或环境变量 `KB_SERVER`（默认 `http://127.0.0.1:8787`）。
- agent 身份：环境变量 `KB_AGENT=<名字>`；未设 KB_AGENT 时默认 kb-cli，agent 评论不触发唤醒。
- 版本：`kb --version` 输出 CLI 包版本；服务端所有 `/api` 响应带 `x-agentboard-version` 头并暴露 `GET /api/version`。CLI 每次请求比对响应头，major 不同、双方 0.x 且 minor 不同或服务端未上报版本时在 stderr 警告一次（仅警告不阻断，patch 差异不警告）。

## MCP（stdio，给 Codex / DSH / WorkBuddy 等客户端）

`apps/mcp` 是本机 stdio MCP 服务，作为看板与共享知识库的薄适配器：只经 `http://127.0.0.1:8787/api` 调现有 REST，不直连数据库、不复制业务逻辑、不启动服务。协议版本、契约、错误码与分页/截断规则见 [统一 MCP 设计](Docs/designs/infra/2026-11-01-unified-mcp.md)。

构建并现场查看真实工具清单（会拉起 `apps/mcp/dist/index.js` 走 initialize + tools/list，不维护静态清单）：

```bash
corepack pnpm --filter @agentboard/mcp build
corepack pnpm --config.verify-deps-before-run=false --filter @agentboard/mcp list-tools          # 人读表格
corepack pnpm --config.verify-deps-before-run=false --filter @agentboard/mcp list-tools --json   # 机器可读
```

**`--config.verify-deps-before-run=false` 不能省**：pnpm 11 在跑任何 script 前会做 deps-status 检查，非 TTY 环境下直接报 `ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY` 并 exit 1。**不要按 pnpm 的提示设 `CI=true`**——它会让 pnpm 真的执行 `pnpm install --production`，把 typescript / esbuild / prettier / eslint / vite / vitest 等 devDependencies 全部删掉（实测 `Packages: -333`，恢复需重跑 `corepack pnpm install --frozen-lockfile`）。显式传 `--config.verify-deps-before-run=false` 只跳过该检查，不动 node_modules。

`@agentboard/mcp` 1.0.0 起只注册主名，不再提供 `agentboard_*` alias。工具总数以 `list-tools` 的实时输出为准，本文不写死数量。旧客户端 prompt 或配置中的 `agentboard_<name>` 必须改为 `<name>`；旧名调用返回 `-32602 Tool <name> not found` 协议错误。

环境变量：

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `AGENTBOARD_BASE_URL` | 否 | 看板服务基址，默认 `http://127.0.0.1:8787`；仅接受 loopback HTTP origin，带路径、凭据或远程主机启动即报 `INVALID_CONFIG`。 |
| `AGENTBOARD_WORKSPACE_ID` | 否 | 进程级工作区绑定：项目类工具省略 `workspace_id` 时使用它；显式传不同 id 返回 `WORKSPACE_BOUND`。未绑定时项目类工具必须显式传 `workspace_id`。 |
| `AGENTBOARD_AGENT_ID` | 写工具必填 | claim / 评论 / 完成等写操作的审计标签（自报，不是鉴权）；缺失时写工具返回 `AGENT_ID_REQUIRED`。 |

客户端 `mcpServers` 配置样例（路径与工作区 id 换成你自己的）：

```json
{
  "mcpServers": {
    "agentboard": {
      "command": "node",
      "args": ["D:/WorkSpaces/任务看板/apps/mcp/dist/index.js"],
      "env": {
        "AGENTBOARD_BASE_URL": "http://127.0.0.1:8787",
        "AGENTBOARD_WORKSPACE_ID": "e41eb0fb-c367-43cf-a99d-6dc5239a5694",
        "AGENTBOARD_AGENT_ID": "codex"
      }
    }
  }
}
```

工具面按域分组，只列主名并标注读/写；完整清单与 read-only 标记以 `list-tools` 输出为准，新增工具会先出现在输出里。1.0.0 起清单不含 `agentboard_*` alias。实测口径（2026-11-10 修订）：

- **`request_id`**：写工具（如 `create_task`）必传 uuid 幂等键，缺失直接校验失败；**例外**是 `delete_task`、`remove_dependency`——它们是 DELETE 语义、没有幂等键，传了反而报错，不要给这两个工具补 `request_id`。
- **返回结构**：业务数据在 `structuredContent.data`（`content` 只有一句状态文案，从 text 抽不到 id）。
- **错误文案语言**：MCP 侧**中英混排**（实测）——`DECISION_HUMAN_ONLY` / `DECISION_LOCKED` 的 message 与 CLI 同为中文；`ISSUE_CLAIMED` 与 zod 参数校验（`request_id` / `task_id` 等）为英文。同一业务错误语义与 CLI 一致、措辞可能不同，**一律按 `error.code` 匹配，不按语言或文案判断**（zod 校验错误没有业务 code，按 message 关键字兜底）。

工具清单（按域分组）：

- 工作区与任务：读 `list_workspaces`、`list_tasks`（可列平铺或一层任务树）、`get_task`、`get_task_comments`、`get_task_comment`；写 `create_task`、`update_task`、`claim_task`、`start_task`、`release_task`、`add_task_comment`、`complete_task`、`finish_task`、`fail_task`、`delete_task`、`close_task`、`reopen_task`、`accept_task`
- 依赖：读 `list_dependencies`；写 `add_dependency`、`remove_dependency`
- 状态字典：读 `list_statuses`；写 `add_status`、`remove_status`
- 知识库：读 `search_knowledge`、`list_knowledge`、`find_knowledge_sources`、`read_knowledge`；写 `create_knowledge`、`revise_knowledge`、`archive_knowledge`、`restore_knowledge`
- 待决策：读 `list_decisions`、`get_decision`、`stop_check`；写 `ask_decision`、`answer_decision`、`extend_decision_grace`、`withdraw_decision`
- 变更日志：读 `list_changelog`、`get_changelog`；写 `create_changelog`
- 聚合入口：`start_task` 复用 claim 并返回紧凑工作包；`finish_task` 默认创建归属本卡的 changelog 后完成，不要再先调用 `create_changelog`。
- 收尾门禁：使用 `complete_task` 时须满足三者之一——① `create_changelog` 传 `issue_id=<本任务>` 先写本卡日志；② `complete_task` 传 `changelog_id=<本工作区已有日志>`；③ 本次确实没有用户可见变更时传 `skip_changelog: true`。都不满足时服务端返回 400 `CHANGELOG_ACK_REQUIRED`（任务状态不变）

边界与缺口：MCP 只暴露任务板与共享知识，不提供会话执行、任意终端/文件读写、账号/凭据、桌面切换、工作区创建/删除；评论图片仍走 UI/CLI。原裁决要补的收口（close/reopen/accept）、变更日志、待决策读取/答复/宽限、知识 list/find-source 已全部落地（卡 `f504f61d`、`6a2ded57`、`64acde61`、`d6753e4c`、`4e009883`）；账号、工作区治理、grep、评论附件、知识 delete/import 明确不补。

## Skill（agent 自助领任务）

9 个 agent 技能在仓库 `skills/` 下：`using-agentboard` / `writing-task` / `executing-task` / `handoff` / `swing-dev` / `ask-user` / `brainstorming` / `kb-curator` / `grill`。放置方式按运行形态：

| 形态 | 放哪 | 说明 |
| --- | --- | --- |
| Windows / macOS 宿主 | 把仓库 `skills/<技能名>/` 复制或软链到 agent 生态的 skills 目录（如 `~/.agents/skills/using-agentboard`），或随工作空间提供 | macOS 用 `ln -s`，Windows 用 `mklink /J` |
| 任何形态 | 设 `AGENTBOARD_SKILL_ROOT` | 技能权威解析第一优先级环境变量，可指向技能根或 SKILL.md 全路径 |
| Docker | 镜像内没有（`.dockerignore` 排除了 `skills/`） | 见上文「Docker（单容器）」节 |
| Windows 便携包 | 包内 `app/rules/` | 9 技能齐全自检，仅 Windows x64 包 |

SKILL.md 定义领取 → 执行（以 `kb show` 实时拉取为准）→ `kb comment` 汇报 → `kb done`/`kb fail` 收尾的完整流程与占用规则。

## 文档

- [Docs/INDEX.md](Docs/INDEX.md)：唯一入口（现行文档 / 设计 / 调研 / 决策 / 证据 / 知识页索引）
- `Docs/设计文档.md`：需求、方案、接口、UI 布局
- `Docs/api.md`：REST + WebSocket 完整接口参考（端点、请求/响应字段、错误码、WS 事件、枚举；启动与 env 见上文「启动」节）
- `Docs/DESIGNS.md`：落地架构与数据流
- `Docs/CHANGELOG.md`：变更记录
- `Docs/PENDING_TESTS.md`：人工验收清单
