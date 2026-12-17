# 番茄钟原型说明（POMODORO-PROTO-2026-12-16）

对应设计：`Docs/design-pomodoro.md`（§15 原型要点、§16 未决问题默认值、§9 UI 改动点、§11.3 文案）。
本目录只有静态原型文件，不改 `apps/**`、`desktop/**` 与任何既有文档。

打开方式：浏览器直接打开 `index.html`（`file://` 可用，无外链、无 CDN、无框架、无 ES module）。
加 `?clean=1` 隐藏顶部控制条，供截图用。

## 0. 文件清单

| 文件 | 行数 | 大小 | 职责 |
| --- | --- | --- | --- |
| `index.html` | 183 | 10072 字节 | 页面骨架：控制条、主窗口（首页今日目标区 `#dg-bar`）、桌面浮窗区、圆环/胶囊对照块、确认弹层、系统通知示意 |
| `styles.css` | 656 | 31947 字节 | 视觉：`--ab-*` 亮/暗令牌（含休息态淡绿 `--ab-rest`）、超时阶梯令牌、计时圆环与胶囊几何（含长按累计环）、首页与面板共用专注区四相位（`.pc-live` / `.pc-ring` / `.pc-ring-continue` PLAY 图标、悬停/聚焦放大 1.1）、休息态圆环/浮标/飞行层淡绿进度、活动会话列表隐藏火焰按钮（删除按钮保持可见）、往返飞行层盒形/标题字号/圆环外径/时间字号插值（`.focus-fly`，`@property --k`）、头部设置按钮、idle 启动条、控制条 |
| `app.js` | 1199 | 59657 字节 | 状态机、渲染、计时、首页/面板共用专注区四相位（`focusBlockHTML` app.js:376）、往返飞行层（`focusSnapshot` app.js:481 / `startFly` app.js:496）、胶囊统一真实计时按钮（`pillTimerHTML` app.js:690，`#pill-timer`）与静态徽标（`pillBadgeHTML` app.js:686）、正向休息计时（`clockText` app.js:101 / `progressOf` app.js:832）、首页专注区与胶囊/面板圆环共用的按住手势引擎（`LONG_PRESS_MS=1000` app.js:29，`HOLD_SELECTOR` app.js:941）；普通 `defer` 脚本，单 IIFE |
| `DESIGN-NOTES.md` | 本文件 | 本文件 | 对照说明、U 表、偏差与简化 |

## 1. 控制条（非产品 UI，`?clean=1` 隐藏）

| 分组 | 按钮 | 作用 |
| --- | --- | --- |
| 场景 | 未开始 / 专注中 / 暂停 / 短休 / 长休 / 休息结束 | 直接摆出对应会话状态（`applyScene`，app.js:130）；切换会顺手把展开态收起（`state.expanded=false`，app.js:132） |
| 目标文本 | 短 / 常规 / 超长 | 改 `g1` 文本，用于胶囊宽度演示 |
| 进行中 | 进行中 0 / 进行中 3 | 切 `state.inProgressCount`，验证圆环显示/隐藏（默认 0；app.js:1185-1189） |
| 显隐 | 主窗可见 · 无会话 / 主窗可见 · 有会话 / 主窗最小化 · 有会话 / 主窗最小化 · 无会话 | 演示浮窗可见规则（见 §8；`visKey` app.js:783） |
| 加速 | 1× / 60× / 600× | 只缩放 tick 步长，便于看相位切换，非产品 UI（app.js:1181-1184） |
| 其它 | 展开浮窗 / 深色 | 切浮窗展开态（`toggleExpanded` app.js:923 / 按钮 app.js:1191）；切亮/暗令牌（app.js:1192） |
| 提示条 | `#memo` | 显示当前动作对应的设计口径（3.6 秒后消失，`renderMemo` app.js:799） |

场景按钮摆出的初值：`paused` 冻结在时长的 62%，`shortBreak` / `longBreak` 从 60% 起跑，`awaiting` 视为短休刚结束（下一轮第 2 轮），其余场景 `counts.g1 = 0`。

## 2. 今日目标栏：首页与展开浮窗共用

- 渲染入口只有一个：`dailyGoalBarHTML(scope)`（app.js:432）。`scope='home'` 时头部为「今日目标 + 数量」→「回看」→ 设置齿轮，末尾追加设置 popover；`scope='panel'` 时头部为「今日目标 + 数量」→ 折叠按钮（`data-act="collapse"`，`margin-left:auto` 靠右），不渲染回看、齿轮与 popover。两者共用同一个 `goalRowsHTML()` 行列表、添加输入与「添加」按钮。
- 专注区插槽：`scope='home'` 或 `scope='panel'` 且 `state.session && state.session.goalId` 时，在头部与列表之间插入 `focusBlockHTML(scope)`，覆盖 `focus`（running / paused）、`shortBreak`、`longBreak`、`awaiting`；`idle` 不渲染。`focusBlockHTML(scope)` 按相位切换圆环内容：running focus 显示倒计时，paused / 短休 / 长休 / 休息结束在 64px 圆环内显示 `PLAY_SVG` 继续图标（`data-testid="pomodoro-continue"` / `"pomodoro-continue-panel"`），不显示时间；面板用独立 id（`#dg-focus-panel` / `#pomo-ring-panel` / `#pomo-ring-panel-arc`）保持 DOM id 唯一。
- 活动会话列表：只要存在 session（focus running/paused、shortBreak、longBreak、awaiting），`dailyGoalBarHTML` 就给 `ul.dg-list` 加 `is-focus`；CSS `.dg-list.is-focus .dg-focus` 用 `display:none` 彻底隐藏火焰按钮（移出 flex 布局与 tab 顺序，不占位，styles.css:200），删除按钮 `.dg-del` 保持可见可点、仍在行末；同时 `goalRowsHTML(excludeId)` 过滤掉当前会话目标行（app.js:309），首页与面板共用该过滤，其它行自然重排。idle（`state.session` 为空）保留全部目标行与正常火焰按钮。
 - 往返飞行层：仅「进入 focus（从目标行起飞）」与「退出 focus 到 idle（飞回目标行）」播飞行层；focus ↔ shortBreak ↔ longBreak ↔ awaiting 之间的相位切换保留并原地更新同一个 `#dg-focus`（`updateFocusNode` app.js:401），不播飞行层、不隐藏、几何不动。`startFly()`（app.js:496）用 `@property --k` 从 source rect 连续插值到 destination rect：盒形 `--w/--h`、左上角 `--tx/--ty`、标题与圆环间距 `--gap`、圆环外径 `--rs`、标题字号 `--tfs`、元信息字号 `--mfs`、元信息透明度 `--mop`、元信息与圆环间距 `--to`，字形全程真实尺寸渲染，不做非等比缩放；`reduced-motion` 时直接跳过飞行层（`startFly` 早退 + CSS 过渡归零）。飞行层与胶囊的进入/退场均一次性移除，不留空节点（见 §6）。
- 头部结构（app.js:433-437）：`<h2>今日目标 <span class="dg-count">` 后按 scope 二选一。`scope==='panel'`：`<button class="icon-btn dg-collapse" data-act="collapse" aria-label="收起为胶囊" title="收起为胶囊">` + `COLLAPSE_SVG`（`margin-left:auto` 靠右，styles.css:609）。`scope==='home'`：`<span class="dg-viewall">回看</span>`（`margin-left:auto` 顶到右侧，styles.css:171）+ `<button class="icon-btn dg-settings" data-act="settings" data-testid="pomodoro-settings-open" aria-haspopup="dialog" aria-expanded aria-label="番茄钟设置" title="番茄钟设置">` + `SUN_SVG`。齿轮在「回看」右侧。
- 设置 popover（`POPOVER_HTML` app.js:316；容器 `.pomo-popover#settings-popover`）：四输入 `set-focus` / `set-short` / `set-long` / `set-rounds`、`data-act="set-reset"` 恢复默认、`data-act="set-close"` 完成。`home` 末尾把它作为目标栏最后一段；`.home-daily-goal` 设 `position: relative`（styles.css:159），popover 以 `top:38px; right:12px` 锚在头部齿轮下方（styles.css:181）。
- 行结构（`goalRowHTML`，app.js:290）：`checkbox.dg-check` + 可编辑 `input.dg-text` + 超时标签 `.dg-overdue`（条件渲染）+ 今日番茄计数 `.dg-count-pill`（`🍅 N`）+ 火焰专注按钮 `.dg-focus` + 垃圾桶删除按钮 `.dg-del`。
- 计数标题：`今日目标 <span class="dg-count">`，数字为 `state.goals.length`；首页另有「回看」，浮窗没有「回看」，改为折叠按钮。
- 添加：`input#dg-add-<scope>` + `button#dg-addbtn-<scope>`，回车或点「添加」都调 `addGoal(scope)`（app.js:650）；新目标 `overdueDays=0`、未完成，排到未完成组末尾。
- 浮窗展开面板由 `panelHTML()`（app.js:735）调用 `dailyGoalBarHTML('panel')`（app.js:741），不再有旧版「超时 删除」文字行或 `.dg-text-static` 行。

## 3. 默认目标数据与超时阶梯

默认数据（app.js:51-58）覆盖 5 个等级各一行 + 1 条已完成：

| id | 文本 | overdueDays | data-overdue-level | done |
| --- | --- | --- | --- | --- |
| g1 | 写周报大纲 | 0 | 0 | 否 |
| g2 | 整理需求评审笔记 | 3 | 1 | 否 |
| g3 | 回复客户邮件 | 6 | 2 | 否 |
| g4 | 复盘本周发布 | 10 | 3 | 否 |
| g5 | 整理季度目标草稿 | 15 | 4 | 否 |
| g6 | 归档旧原型笔记 | 0 | 0 | 是 |

- 阶梯口径（`overdueLevel`，app.js:280）：`0-1 天 → 0`、`2-3 → 1`、`4-6 → 2`、`7-13 → 3`、`>=14 → 4`；已完成一律 0。
- 整行背景：level 0 用 `--ab-raised`（近白/中性），1-4 用 `--dg-l1..--dg-l4` 逐级加深的红色（styles.css:210-213；令牌 25-31，暗色 59-65）。
- 「超时」标签：`!done && overdueDays > 0` 就渲染（app.js:296），所以 1 天超时也显示红色「超时」，但底色仍是 level 0 白底。
- level 4 深红档（styles.css:213-222）：文字/输入/图标切浅色 `--dg-l4-ink`；`.dg-count-pill`、`.dg-focus`、`.dg-del`、`.dg-text:focus` 用透明底，`.dg-overdue` 与 `.dg-focus`/`.dg-del` 的 hover 用 `rgba(0,0,0,.28)` 深色半底，边框浅色，避免浅字浅底；亮/暗主题都适用。
- 未完成且超时的行仍显示「超时」标签、`🍅 N` 计数与垃圾桶删除按钮；火焰专注按钮在 idle 可见，活动会话期间按 §2 隐藏（删除按钮不受影响）。

## 4. 完成态：划线变灰并置底

- 排序（`goalRowsHTML`，app.js:309）：未完成保持原顺序在前，已完成统一排到末尾；比较器稳定，取消勾选后回到原未完成顺序。
- 样式：`.dg-item[data-done="true"]` 文字 `--ab-ink-3` 灰显，`.dg-text` 加 `line-through`，行背景回到中性（styles.css:232-233）。
- `data-overdue-level` 归 0，不渲染「超时」标签，不使用超时红底。
- 首页与浮窗共用同一排序结果。

## 5. 首页头部与设置入口

 - 首页不再有番茄钟卡片：`index.html` 的 `#dg-bar` 由 `dailyGoalBarHTML('home')` 渲染成「头部 + 专注区（`focus` / `shortBreak` / `longBreak` / `awaiting` 四相位）+ 列表 + 添加 + 设置 popover」，没有 `#pomo-card`、没有卡片标题 / 目标下拉 / 开始专注 / 今日番茄总数 / 提示文案（原 `cardHead` / `renderCard` 已删除）。
- 专注区结构（`focusBlockHTML(scope)`，app.js:376-399）：`.pc-live` 内左侧 `.pc-live-main` = `.pc-goal` + `.pc-meta`（轮次/休息提示；paused 加 `.pc-paused-tag`；awaiting 为「休息结束 · 第 N 轮待开始」）；右侧 `.pc-ring`（首页 `#pomo-ring` / 面板 `#pomo-ring-panel`，64×64，`data-phase` 标相位）内含弧、停止层与内容面；running focus 显示倒计时，paused / 短休 / 长休 / 休息结束显示 `.pc-ring-continue` span 内嵌 `PLAY_SVG` 继续图标（`.pc-ring-continue svg` 明确 22×22，`data-testid="pomodoro-continue"` / `"pomodoro-continue-panel"`）。悬停或聚焦时继续图标 `transform: scale(1.1)`，transform 不参与布局，不引起跳动。齿轮不在专注区里。
 - 专注区样式只恢复容器与圆环所需部分（styles.css:253-320）：`.pc-live` / `.pc-live-main` / `.pc-goal` / `.pc-meta` / `.pc-paused-tag` / `.pc-ring*` / `.pc-ring-continue`；未恢复 `.pc-head` / `.pc-row` / `.pc-foot` / `.pc-total` / `.pc-hint` / `.pc-awaiting` / `.pc-actions`。
 - 专注区几何（styles.css:253）：`.pc-live` 用 `align-items:center`，左侧 `.pc-live-main` 垂直中心与右侧 64px `.pc-ring` 对齐；`.pc-live` 加 `margin-bottom:12px`，与下方 `.dg-list` 保持稳定间隔。
- 设置齿轮保留全部可访问属性：`data-act="settings"`、`data-testid="pomodoro-settings-open"`、`aria-haspopup="dialog"`、`aria-expanded`、`aria-label="番茄钟设置"`、`title="番茄钟设置"`，图标仍是 `SUN_SVG`（app.js:22）。
- 打开：`toggleSettings()`（app.js:878）切 `hidden` 并 `fillSettingsInputs()`；关闭：完成按钮、Escape、或点 popover 与齿轮以外区域（app.js:1106）。
- 输入：`input` 事件即时 `readSettingsInputs(false)`（app.js:866），更新 `state.settings`、`renderFocusBlock()`（只换专注区，用于刷新休息提示）与 `renderMemo()`，不重建目标列表与 popover，焦点不丢；`change` 时 `readSettingsInputs(true)` 归一化并回写。
- 恢复默认：`state.settings = { ...DEFAULT_SETTINGS }` → `fillSettingsInputs()` → `renderProto()` → `showToast('已恢复默认设置')`（app.js:1087-1089）。

## 6. 浮窗圆环与「进行中任务数」

- `state.inProgressCount` 为可变的演示状态，默认 0；控制条「进行中 0 / 进行中 3」切换（app.js:1187-1191）。
- 可见规则（`ringVisible`，app.js:763）：无会话（非番茄钟模式）始终显示圆环与数字；有会话且计数为 0 时圆环与数字都不渲染，不留占位。
- 数字与圆环描边同属 `.tw-ring` 居中容器（`ringHTML`，app.js:661），不会跑到圆环外侧。
- 胶囊宽度测量 `measurePill(..., showRing)`（app.js:674）与实际渲染一致：隐藏圆环时尺子不量圆环宽度。
- 胶囊与尺子内边距一致（styles.css:530 / 641）：`.tw-pill` 与 `.pill-ruler` 均为 `padding: 0 8px`，尺子自然宽直接决定胶囊宽度（`ceil+1`），改单侧内边距不会让测宽与真实渲染脱节。
- 非番茄钟的对照圆环与无会话浮窗都显示 0。

## 7. 浮窗条（展开面板里的目标下拉与开始专注）

- `panelHTML()`（app.js:735）仅在无会话时于头部下方渲染 `.pomodoro-strip`（app.js:738）：`stripIdleHTML()` = `goalSelectHTML()` +「开始专注」按钮。活动会话（focus running/paused、shortBreak、longBreak、awaiting）不渲染顶条，避免与下方 `.pc-live` 专注区（目标、轮次、64px 圆环）重复；面板其余区域不受影响。
- 原 `stripSessionHTML()` 已删除，只服务会话顶条的 `.strip-goal` / `.strip-count` / `.strip-round` / `.strip-awaiting` 样式一并清理；`.pomodoro-strip` 容器与 `.pomodoro-strip .pc-select` / `.pomodoro-strip .btn`（styles.css:620-626）保留给 idle 启动条。`.pc-select` 基础样式在 styles.css:173；目标下拉变更写 `state.selectedGoalId`（app.js:1115）。
- 浮窗可见性由 §8 决定：主窗可见且无会话时浮窗不渲染，此时展开面板也不存在，属既有显隐规则。

## 8. 浮窗可见规则（§15 第 4 组）

| 主窗 | 会话 | 遮罩 | 浮窗 |
| --- | --- | --- | --- |
| 可见 | 无 | 无 | 只渲染 28px 圆环（数字取 `inProgressCount`，默认 0） |
| 可见 | 有 | 无 | 胶囊 |
| 最小化 | 有 | 有 | 胶囊 |
| 最小化 | 无 | 遮罩 | 无 |

判定式：`visible = !!session || mainMinimized`（`renderWidget` app.js:750），对应原生 `task_widget_visible = boot_ok && !quitting && (pomodoro_active || !main_visible || main_minimized)`。

## 9. 图标来源

- 设置：`SUN_SVG`（app.js:22）对齐正式应用 `apps/web/src/components/shell/SideBar.tsx:345-347` 的太阳形 SVG（`circle cx=12 cy=12 r=3` + 8 道光线，`viewBox=0 0 24 24`、`fill=none`、`stroke=currentColor`、`stroke-width=1.6`、round caps/joins）。
- 垃圾桶：`TRASH_SVG`（app.js:14）对齐正式应用 `DailyGoalList.tsx` 的 trash icon（`M4 7h16` 等）；默认前景 `--ab-del` 红色（styles.css:244），level 4 深红行切浅色。
- 火焰：`FLAME_SVG`（app.js:13），行内专注按钮。
- 继续 / 暂停 / 停止：`PLAY_SVG` / `PAUSE_SVG` / `STOP_SVG`（app.js:25-27）为 24×24 内联图标，用于圆环继续图标、胶囊计时按钮与长按停止层。

## 10. U1-U16 采用表

| # | 默认口径 | 原型 | 说明 |
| --- | --- | --- | --- |
| U1 | 休息结束只做应用内提示，不发系统通知 | 体现 | `notifyBreakEnded` 只 `showToast` |
| U2 | `awaiting` 胶囊右侧显示「休息结束」，徽标「待开始」 | 体现 | `pillHTML` 与 `badgeText` |
| U3 | `paused` 胶囊显示冻结的 `mm:ss` + 徽标「暂停」 | 体现 | 同上 |
| U4 | 浮标点击 `setView('home')` | 体现（示意） | 原型内滚动并高亮首页今日目标区 `#dg-bar`（`.is-flash`，app.js:1145-1148），memo 注明真实行为 |
| U5 | 会话面板打开时番茄浮标不渲染 | 体现 | `renderFabs`（app.js:774） |
| U6 | 设置入口为首页今日目标栏头部齿轮 popover | 体现 | 四输入 + 恢复默认 + 完成；popover 是目标栏最后一段，`.home-daily-goal` 为定位上下文，输入只 `renderFocusBlock()` + `renderMemo()`，不重建目标列表与 popover |
| U7 | 全局唯一会话 | 体现 | 有会话时其它行「专注」禁用 |
| U8 | 专注结束自动进休息，不确认 | 体现 | `completePhase` 直接切休息 |
| U9 | 专注相位停止需二次确认，休息/awaiting 直接停 | 体现（范围收窄） | 活动会话的展开面板不再渲染顶条，停止统一走长按手势：首页/面板专注区圆环与胶囊倒计时共用 `HOLD_SELECTOR = '#pomo-ring, #pomo-ring-panel, #pill-timer'`（app.js:941），长按满 1 秒直接 `doStop()`，不弹确认、不涨番茄数 |
| U10 | 会话中目标被勾选完成，会话继续 | 体现 | `toggleGoal` 保留会话并给 memo |
| U11 | 删除目标的计数保留到 60 天裁剪 | 不体现 | 属存储层，原型无持久化 |
| U12 | macOS 不纳入验收 | 不体现 | 原型按 Windows 桌面壳演示 |
| U13 | 浏览器版无胶囊浮窗 | 不体现 | 原型为桌面壳场景 |
| U14 | 不做键盘快捷键 | 体现 | 只保留 Escape 关浮层与面板 |
| U15 | 首页显示今日总番茄数 | 不体现（已移除） | 原番茄卡的「今日番茄总数」随卡片删除；专注相位改为目标栏内 `.pc-live` 专注区（当前目标 + 64px 圆环），今日计数仍在每行 `.dg-count-pill` 体现 |
| U16 | capability remote 端口沿用 8787 | 不体现 | 实现风险，原型无关 |

## 11. 与设计文档的偏差与理由

1. **长休上限**：原型 `set-long` 夹 `[1, 90]`，设计 §6.1 是 `[1, 120]`。理由：让演示输入框步进更小。实施必须按 `[1, 120]`。其余三项（专注 `[1,120]`、短休 `[1,60]`、轮数 `[2,8]`）与设计一致。
2. **目标文本长度切换会同步改 `session.goalText`**。理由：让胶囊宽度演示跟手。真实实现用文本快照，改目标文本不影响胶囊。原型里手动编辑目标行文本仍遵守快照口径，只给 memo 提示。
3. **`awaiting` 时番茄浮标内圈显示「待开始」**，不是 `00:00`。理由：与 U2 胶囊口径一致。内圈字号 9px，因为 32px 内圈放不下 10px 的三字「待开始」。
4. **多加了第 4 个显隐按钮「主窗最小化 · 无会话」**。理由：§15 只列 3 种组合，但原生判定式是 `pomodoro_active || !main_visible || main_minimized`，多出的组合会影响圆环是否显示，需要单独演示。
5. **设置弹层改用 `hidden` 属性显隐，并作为首页目标栏的最后一段**。理由：`hidden` 比 `.hidden{display:none}` 更语义化；popover 锚在 `.home-daily-goal`（`position: relative`）内，输入时只 `renderFocusBlock()` + `renderMemo()`，不重建目标列表与 popover，不会打断输入。
6. **键盘 Enter/Escape 走 keydown，且长按期间 Esc 只取消长按**。理由：U14 明确不做快捷键；但输入框回车添加、Escape 关浮层是基础可达性，且长按倒计时按 Esc 不应顺手关掉弹层。
 7. **设置长按窗口防误触**：反射要求「指针手势按跨端口径过滤非主键」，避免拖拽选中或误触发 1 秒停止；Ref 补了 `event.button === 0` 过滤。
 8. **设置确认层只补指针之外的可达等价路径**：`beginHold` / `stepHold` / `endHold` 的 Space/Enter 分支属可达性补全，不新增任何全局快捷键（Ref: "U14 明确不做键盘快捷键"，"无独立按键处理新增"，"确认层与停止行为不变"，app.js:969 / 988 / 1014）。
9. **超时阶梯与「超时」标签为原型演示数据**：`overdueDays` 只存在于原型 `state.goals`，用来摆出 0/3/6/10/15 天五档；正式应用的阶梯口径以设计文档与 `DailyGoalList.tsx` 为准。

10. **休息态改用正向经过时间与淡绿进度**：短休/长休内部仍存递减的 `remainingMs`，显示用 `clockText`（`durationMs - remainingMs`）、浮标弧用 `progressOf`（`1 - remaining/duration`），时间与进度从 0 递增到满；圆环/浮标/飞行层用新令牌 `--ab-rest` 淡绿，专注保持琥珀。
11. **胶囊右侧统一为真实 `#pill-timer` 按钮**：删除 `.tw-pill-ops` 两按钮方案与 awaiting 徽标 `tabindex=0` 变通；短休/长休/休息结束右侧都是同一个按钮，悬停/聚焦显示 PLAY 图标，单击进下一轮，长按 1 秒停止。
12. **继续图标、胶囊 cluster 与面板刷新修正（卡 82c97662）**：`.pc-ring-continue` 改为 span 内嵌 `PLAY_SVG`，`.pc-ring-continue svg` 的 22×22 才命中真实子元素；删除多余 `.tw-pill-cluster` 包裹，`#pill-timer` 与徽标直接继承 `.tw-pill` 的 `gap:6px`；`pillTimerHTML` 文案按相位区分「单击暂停 / 单击开始下一轮专注 / 单击开始下一轮 / 单击继续」；`renderFocusBlock()` 同时就地刷新 `#dg-focus` 与 `#dg-focus-panel`。

## 12. 简化 / 不做的

- 无持久化、无系统通知、无真实 capability 端口；目标增删改只在内存 `state.goals`。
- 新增目标入口：原型提供添加输入与「添加」按钮（演示用，`addGoal`）；设计文档「不做新增目标入口」的结论以正式应用为准。
- 设置四档为专注/短休/长休/轮数，间距用 `.pop-row`；无「跳过休息」「自动开始下一轮」等额外开关。
- 胶囊的长按累计环、长按停止为原型自建（RW-2 只覆盖 `apps/**`，见 §13 与审查回写记录）。
- 首页不再有番茄钟卡片，故没有卡片内的「开始专注 / 停止」主按钮切换；专注相位的当前目标与 64px 圆环改为目标栏内的 `.pc-live` 专注区（见 §5）。

## 13. 视觉来源（对齐生产代码）

- 亮/暗令牌：`apps/web/src/index.css:10-63`。
- 浮窗圆环/胶囊几何：`apps/web/src/components/taskWidget/taskWidget.css:64-141`；灌水层 `waterMask`（`TaskWidgetFloating.tsx:592-602`）。
- 首页今日目标区：`apps/web/src/components/home/HomeDailyGoalSection.tsx:64-147`（标题计数胶囊、行布局、图标按钮、添加行）。
- 目标行操作：`apps/web/src/components/tracker/DailyGoalList.tsx:145-172`（`homeActionIcons` 火焰 + 垃圾桶）。
- 计时圆环：`apps/web/src/components/pomodoro/PomodoroRing.module.css` + `PomodoroPanel.tsx:98-124`（进度弧、计时数字、悬停显停止图标、确认层）。
- 设置图标：`apps/web/src/components/shell/SideBar.tsx:345-347` 的太阳形 SVG。

## 14. 键盘 / 长按引擎 / 长按与上键

- 键盘长按：Space/Enter `keydown`（非重复）→ `beginHold(kind,'key')`，`keyup` → `endHold(true)`。
- `Escape` 在 `keydown` 处理，优先级：取消长按 → 关确认层 → 关设置 popover → 关会话面板（app.js:1128 起）。
- 其余按键（Tab/方向键）不拦；`keyup` 的 `allowToggle` 只给 Space/Enter，Ref 明确写「U14 不新增快捷键，只补指针之外的可达等价路径」。
 - 长按累计进度用 rAF 直写 `--hold`，满 1 秒直接 `doStop()`；250ms 内松手算单击，250ms-1s 之间松手只取消。
- 长按 hint 用 `hidden` 显隐，避免打断按住手势（Ref 明确该 hint 不接指针）。
- 指针手势按跨端口径过滤非主键（只接受 `event.button === 0`），避免右键/中键误触发。

- 胶囊休息态与暂停态右侧由真实 `#pill-timer` 按钮承担（`pillTimerHTML`，app.js:690）：`data-run="false"` 时 `.tw-pill-act` 显示 PLAY，`data-run="true"` 时显示 PAUSE；`#pill-timer:hover` / `:focus-visible` 让时间文本淡出、动作图标淡入（styles.css:588-599），鼠标与键盘同一口径。`#pill-timer` 与 `pillBadgeHTML` 的徽标直接作为 `.tw-pill` 的 flex 子项，继承外层 `gap:6px`（已删除多余的 `.tw-pill-cluster` 包裹），与隐藏尺子 `measurePill` 结构一致。
- `#pill-timer` 的 `aria-label` / `title` 按相位区分实际动作：awaiting「休息结束，单击开始下一轮，长按 1 秒停止」、paused「单击继续，长按 1 秒停止」、focus running「单击暂停，长按 1 秒停止」、shortBreak / longBreak running「单击开始下一轮专注，长按 1 秒停止」。
- `awaiting` 的「休息结束」是 `button#pill-timer`（不再是 span），单击 `toggleSession()` 进下一轮，长按 1 秒 `doStop()`；`shortBreak` / `longBreak` 同理。徽标 `pillBadgeHTML` 始终为静态 `span`，不再承担操作入口。
- `prefers-reduced-motion: reduce` 下全局 `* { transition-duration: 0ms !important; }`，悬停/聚焦图标切换即时生效且仍可操作。
## 15. 验证结论

- `node --check Docs/prototypes/pomodoro-2026-12-16/app.js` 通过；`git diff --check` 无空白错误。
- 本轮（卡 6475bddb，`verify-proto8.mjs`，无头 Edge `--headless=new` + CDP 9333，45 秒看门狗，结束关闭浏览器进程，17 项断言 ALL_PASS、页面 console error 0）：
  - 暂停：`#pomo-ring` 内 `[data-testid=pomodoro-continue]` 是 24×24 SVG（PLAY path），无「继续」文本；`#pill-timer` 是真实 `button`，`.tw-pill-act` 为 PLAY，圆环 64×64。
  - 悬停/聚焦：继续图标 computed `transform=matrix(1.1,0,0,1.1,0,0)`，圆环仍 64×64（无布局跳动）；胶囊悬停时 `.tw-pill-act` opacity 1、`.tw-pill-time` opacity 0。
  - 正向计时：短休 60× 下 `.tw-pill-time` 03:15 → 04:15，`#pomo-ring-arc` `--p` 0.6500 → 0.8500（0→1 递增）。
  - 休息结束：`#pill-timer` 是 `button` 且文本含「休息结束」；单击进第 2 轮 focus（`.pc-meta` 含「第 2 轮」）；长按 1.25 秒停止，`#pomo-ring` / `#pill-timer` 均消失。
  - 面板：`#dg-focus-panel` / `#pomo-ring-panel` 存在，`#pomo-ring` 仅 1 个，`#pomo-ring-arc` 与 `#pomo-ring-panel-arc` 同时存在且 id 不重复；focus 相位面板列表不含当前目标「写周报大纲」；面板圆环 `data-phase=focus`。
  - 颜色：短休 `#pomo-ring` / `#pomo-fab` 的 `data-phase=shortBreak`，弧背景含 `142`（淡绿）；focus 弧含 `49.46`（琥珀）且不含 `142`；`.focus-fly.is-rest .focus-fly-ring` 背景含 `142`。
- 本轮（卡 82c97662，`check-proto-82c9.mjs`，无头 Edge `--headless=new` + CDP 9357，60 秒看门狗，结束杀浏览器进程，24 项断言 ALL_PASS、页面 console error 0）：
  - 继续图标：暂停态首页与面板 `.pc-ring-continue` 均为 `SPAN` 内嵌 `PLAY_SVG`，svg 实测 22×22、中心与 `.pc-ring-face` 偏差 0、不裁切；悬停 computed `matrix(1.1,...)` 且圆环仍 64×64。
  - 飞行层：短休长按停止退场的 `[data-focus-fly=out]` 快照非空，内部 svg 22×22。
  - 胶囊：`.tw-pill-cluster` 0 个，`#pill-timer` 与徽标均为 `.tw-pill` 直接子项，间距 6px、不重叠；默认目标宽 153px、短目标 132.240px，均在 132..240 内且无 scroll 溢出。
  - 文案：paused「单击继续，长按 1 秒停止」、shortBreak/longBreak running「单击开始下一轮专注，长按 1 秒停止」、awaiting「休息结束，单击开始下一轮，长按 1 秒停止」、focus running「单击暂停，长按 1 秒停止」，`aria-label` 与 `title` 一致。
  - 面板刷新：面板展开时改 `set-short` 5→9，首页与 `#dg-focus-panel` 的 `.dg-rest` 同时变为「完成后短休 9 分钟」，`#pomo-ring-panel` 仍 `data-phase=focus`。
  - 面板手势：短休短按面板圆环进第 2 轮 focus；长休长按 1 秒停止回 idle；focus 态 Space 长按 1 秒停止回 idle。
  - 正向计时与淡绿：短休/长休 FAB 内圈文本递增，`#pomo-fab-ring` / `#pomo-ring-arc` / `#pomo-ring-panel-arc` 背景均含 `142`。
- 本轮（卡 02124849，`check-proto-0212.mjs`，无头 Edge `--headless=new` + CDP 9412，60 秒看门狗，结束杀浏览器进程，44 项断言 ALL_PASS、页面 console error 0）：
  - 活动会话列表：focus running、focus paused、shortBreak、longBreak、awaiting 五态首页列表均为 `is-focus`、行数 5、排除当前会话目标（`applyScene` 固定用 g1 时排除 g1）；行内删除按钮 `display:block`、宽 22px、行末、距右 9px（行 border 1px + padding 8px），火焰按钮 computed `display:none`；idle 保留 6 行完整列表、火焰可见、删除宽 22px、距右 9px。
  - 点击删除：focus 态点 g2 行删除后列表 5→4、g2 消失、再点删除后 4→3、删除仍可见，证明活动会话期间删除可点且生效。
  - 面板顶条：idle 且主窗最小化时展开浮窗有启动条 `[data-testid=pomodoro-strip]`（365×40，含目标选择与「开始专注」）；focus 展开面板 `[data-testid=pomodoro-strip]` 节点数 0、`.strip-*` 残留 0，不再出现蓝框重复顶条；面板专注区与列表 is-focus 正常，行数 5，删除按钮宽 22px、行末、距右 9px。
  - 胶囊回归：进度 0/3 时 `.tw-pill` 159px、无 `#pomo-ring`；进度 3 时 193px、圆环 64×64；行内删除不占位。
- 本轮（卡 e5c2827b，`check-proto-panel-head.mjs`，无头 Edge `--headless=new` + CDP 9413，60 秒看门狗，结束杀浏览器进程，122 项断言 ALL_PASS、页面 console error 0）：
  - 头栏移除：idle / focus / paused / shortBreak / longBreak / awaiting 六态展开面板 `.tw-panel-head` 与 `.tw-panel-title` 均为 0，面板可见文本不含「任务浮窗」。
  - 折叠按钮：每态面板内 `[data-act=collapse]` 唯一，位于 `.dg-head` 内、与 `<h2>今日目标` 的矩形垂直中心差 0px（阈值 <=1.5px），按钮右缘与 `.dg-head` 右缘间隙 0px（阈值 <=2px），`aria-label` / `title` 均为「收起为胶囊」，含 `COLLAPSE_SVG`。
  - 分隔：活动会话无启动条时 `.tw-panel` 首个子元素即 `[data-testid=task-widget-daily-goal]` section，`border-top-width=0px`、`padding-top=0px`，面板顶隙 10px（仅面板 padding），无旧头栏残留；idle 有启动条时 daily-goal section 保留 `border-top=1px`、`padding-top=8px`。
  - 折叠行为：focus 展开点折叠后面板消失、`.tw-pill` 存在、`expanded=false`；idle 且主窗最小化展开点折叠后面板消失、`.tw-ring` 存在、`expanded=false`。
  - idle 闭环与回归：启动条选目标 + 开始专注进入胶囊；无重复 DOM id；`#dg-focus` 与 `[data-testid=pomodoro-countdown]`、`.pc-ring-stop` 存在；短休 `#dg-focus-panel .pc-ring` 为 `data-phase=shortBreak` 且弧背景含 `oklch`（`--ab-rest`）；`#pill-timer` 存在；模拟 `prefers-reduced-motion: reduce` 后 transition-duration 为 0s。
- 以下为历史轮次结论；其中「休息相位无 `#dg-focus`」「圆环内显示『继续』文本」「awaiting 徽标 `tabindex=0` / `.tw-pill-ops`」已被本轮实现取代。
  - 未开始：`#dg-focus` 与 `#pomo-ring` 均为 0；齿轮存在且 x=722，在「回看」x=690 右侧。
  - 专注中：`#dg-focus` 出现，`.pc-goal` = 写周报大纲，`.pc-meta` =「第 1 轮 / 共 4 轮完成后短休 5 分钟」；`#pomo-ring` 64×64，内含 `#pomo-ring-arc`、`[data-testid=pomodoro-stop]`、`[data-testid=pomodoro-countdown][data-dyn=countdown]`；专注区内无齿轮；`aria-label=暂停专注`。
  - 悬停圆环：`.pc-ring-time` opacity 0、`.pc-ring-action` opacity 1。
  - 单击圆环：出现 `.pc-paused-tag`「已暂停」、`aria-label=继续专注`；再单击恢复「暂停专注」。
  - 长按圆环 3 秒：直接停止回未开始，`#dg-focus` / `#pomo-ring` 均消失。
  - `shortBreak` / `longBreak` / `awaiting`：均无 `#dg-focus` / `#pomo-ring`。
  - 展开浮窗（短休场景）：`#dg-count-panel` 存在，`.dg-settings` / `.dg-viewall` / `#dg-focus` 均不在面板内，行数 6。
  - 设置：打开后改 `set-short=9`，`document.activeElement` 仍是 `set-short`，`.dg-rest` 变为「完成后短休 9 分钟」，`#dg-focus` 与 popover 仍在。
- 本轮布局复核（卡 107fbb59）：`.pc-live-main` 中心Y 291.63 与 `.pc-ring` 中心Y 291.64，偏差 0.01px；圆环底 323.64 到第一条 `.dg-item` 顶 335.64，间隔 12px；胶囊 `.tw-pill` 与 `.pill-ruler` 左右 padding 均为 8px，尺子自然宽 157.2px、胶囊宽 159px（`ceil+1`），`scrollWidth` 不溢出；console error 0。
- 本轮动画复核（卡 99e9ec39，`check-proto-fly.mjs`，40 项断言 ALL_PASS、console error 0）：从 g3 行开始专注，入场飞行层 `.focus-fly-goal` 等于原行目标「回复客户邮件」、`.focus-fly-time` 为 `25:00`、`.focus-fly-ring` 的 `--p=1.0000` 与真实弧一致；飞行层从原行 top=394.4 移动到 333.6（70ms）→308.3（180ms）→目标 306.4，真实 `#dg-focus` 隐藏、列表剩 5 行且 g3 不在列；到达后飞行层移除、圆环 64×64、中心偏差 0.008px、圆环底到首行 12.00px。退场前把进度推到 `--p=0.9693`，`[data-focus-fly="out"]` 立即带入同一标题、倒计时与 `--p=0.9693`（非默认满环），中段仍显示内容且高度从 64 收缩到 42.0，到达后 6 行与按钮恢复。g1 首行入场同样带入完整内容。确认停止路径：展开浮窗点「停止」弹出「停止本轮专注？」，点确认后回未开始。另跑 `check-proto-focus.mjs`（21 项断言 ALL_PASS、console error 0）：长按圆环 3 秒直接停止回未开始。
 - 本轮四相位与 1 秒长按复核（卡 b2125d97，`check-proto-b2125.mjs`，无头 Edge Edg/159.0.4402.55 + CDP 9333，39 项断言 ALL_PASS、console error 0）：idle 不渲染 `#dg-focus`；focus running 显示 `.pc-live` 与 25:00 倒计时、无继续按钮、圆环 64×64、垂直中心偏差 0.0078px、与列表间距 12px、稳定后无飞行层；paused / shortBreak / longBreak / awaiting 圆环内均显示「继续」且无倒计时，awaiting 元信息为「休息结束 · 第 2 轮待开始 / 随时继续」；点「继续」：paused 恢复倒计时、短休进第 2 轮 focus、长休 / awaiting 进 focus；长按 950ms 时 `--hold=0.950`、约 1.2s 停止回 idle、80ms 短按只暂停；相位切换 left/top 保持 140,149 且无飞行层、无隐藏；入场飞行层中途存在、`aria-hidden=true`、0 按钮、`pointer-events:none`，到达后移除；胶囊 hover 展开 `.tw-pill-ops`（max-width 120px、opacity 1）含「继续 / 停止」，继续进 focus、停止长休直接回 idle，focus 态无 ops；胶囊 `aria-label`/`title` 为「单击暂停，长按 1 秒停止」；页面文案无「3 秒」残留。
- 本轮键盘可达与减弱动效复核（卡 e9c4c546，`check-proto-e9c4.mjs`，无头 Edge Edg/159.0.4402.55 + CDP 9345，20 项断言 ALL_PASS、console error 0）：awaiting 徽标为 `tabindex=0 role=group aria-label=待开始，可继续或停止`，从展开按钮 Tab 进入后 `.tw-pill-ops` computed `visibility=visible / opacity=1`、徽标 `outline-width=2px`；再 Tab 到「继续」按钮，Space 触发 click 并进第 2 轮 focus（`.pc-meta`=「第 2 轮 / 共 4 轮…」、圆环 25:00）。短休 / 长休 `#pill-timer`（button）聚焦同样展开动作区（opacity 1）。圆环 Space 与 Enter 长按 1150ms 均直接停止回 idle。`prefers-reduced-motion: reduce` 下 `.tw-pill-ops` computed `transition-property=none / duration=0s / delay=0s`，聚焦仍展开且「继续」点击生效。飞行层 12 次采样 `transform` 均为 `matrix(1,0,0,1,…)`（无 scale），`.focus-fly-goal` 字号 12→22px 连续变化（11 档），结束后飞行层移除、`.pc-goal` 22px。对照：CDP 合成的 Enter 对原生 `<button>` 亦不产生 click（rawEnter=0），且继续按钮 Enter keydown `defaultPrevented=false`，故 Enter 激活由原生 button 语义保证，非应用层缺陷。
- 真实浏览器目视验收（截图/布局细节）由主会话执行，本节只覆盖脚本可断言项。
