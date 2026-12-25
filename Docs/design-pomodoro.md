# 设计文档：番茄钟（Pomodoro）与「今日目标」绑定

状态：已批准（approved，2026-12-16）。
上游决策：用户在访谈中拍板的 10 条决策为硬约束，本文不得更改或打折；标「默认」的条目为派工建议，用户未否决即采用。
格式基准：`Docs/design-daily-goal.md`（同密度，同章节口径）。

## 1. 意图

专注时容易被别的东西拉走。要一个「一直看得见」的倒计时：无论主窗口是可见、被最小化还是被关到托盘，屏幕上始终有一个正在跳秒的东西提醒「你现在在第几轮、还有多久」。

形态采用完整版番茄钟：专注 25 分钟、短休 5 分钟、长休 15 分钟，每完成 4 轮专注进一次长休，休息结束由用户手动开始下一轮。番茄数记在用户当天选定的那一条「今日目标」上，于是「今天做了几个番茄」与「今天的目标推进了多少」在同一处可见。

复用现有两条既有链路，不新建第三套：

- 今日目标的本机存储与视图（`apps/web/src/lib/dailyGoal.ts`、`apps/web/src/components/dailyGoal/useDailyGoals.ts`）；
- 桌面任务浮窗（`apps/web/src/components/taskWidget/TaskWidgetWindow.tsx` 与 `desktop/src-tauri/src/main.rs` 的窗口显隐逻辑）。

## 2. 代码事实（已核实）

| 事实 | 位置 |
| --- | --- |
| 今日目标存储 key 与结构 | `apps/web/src/lib/dailyGoal.ts:28`（`agentboard.home.dailyGoals.v1`）、`:13-20`（`DailyGoalEntry`）、`:22-26`（`DailyGoalStore`） |
| 今日目标纯函数 | `apps/web/src/lib/dailyGoal.ts:76-84`（parse）、`:90-96`（`entriesForDate`）、`:99-101`（`isOverdue`）、`:104-117`（add）、`:120-128`（setText）、`:131-141`（toggle）、`:144-150`（remove） |
| 本机日期工具 | `apps/web/src/lib/dailyGoal.ts:30-35`（`localDateStr`）、`:153-167`（`useLocalToday`，60s tick + visibilitychange） |
| 读写与隐私降级 | `apps/web/src/lib/dailyGoal.ts:170-176`（read，storage=null/抛错回空库）、`:179-194`（write，返回是否落盘） |
| 共享状态 hook 的跨窗口径 | `apps/web/src/components/dailyGoal/useDailyGoals.ts:28-34`（browserStorage）、`:37-43`（readCurrent）、`:56-59`（apply）、`:61-70`（reread）、`:72-85`（storage/focus/visibilitychange 监听）、`:106-125`（Web Locks 按 key 串行完整读改写，无锁退回同步读改写） |
| 内存态降级标记 | `apps/web/src/components/dailyGoal/useDailyGoals.ts:53`（`memoryOnlyRef`）、`:89-101`（读失败或写失败后转内存态） |
| 目标列表组件与 props | `apps/web/src/components/dailyGoal/DailyGoalList.tsx:8-16`（props）、`:18-89`（行组件）、`:41`（超时）、`:78-86`（删除按钮）、`:91-157`（列表 + 输入框） |
| 首页今日目标区 | `apps/web/src/components/home/HomeDailyGoalSection.tsx:12`（section testid `home-daily-goal`）、`:26-33`（挂 `DailyGoalList`） |
| 首页两列栅格 | `apps/web/src/components/home/HomeView.tsx:258-261` |
| 回看页 | `apps/web/src/components/dailyGoal/DailyGoalHistoryPage.tsx`；路由 `apps/web/src/main.tsx:87` |
| 浮窗组件常量 | `apps/web/src/components/taskWidget/TaskWidgetWindow.tsx:26-31`（`IDLE_MS=1500`、`MOTION_MS=180`、`MAX_HEIGHT=700`、`LONG_PRESS_MS=350`、`DRAG_DISTANCE=4`） |
| 浮窗无壳降级 | `apps/web/src/components/taskWidget/TaskWidgetWindow.tsx:42-48`（`invokeWidget` 无 `__TAURI_INTERNALS__` 直接 return，失败只 `console.error`） |
| 浮窗收起态结构 | `apps/web/src/components/taskWidget/TaskWidgetWindow.tsx:204-218`（`<main data-expanded>`）、`:220-223`（frame + sr-only summary）、`:224-262`（28px 圆环按钮 `task-widget-expand`、`task-widget-ring-outline`、`task-widget-compact-count`） |
| 浮窗展开态结构 | `apps/web/src/components/taskWidget/TaskWidgetWindow.tsx:263-275`（`section.task-widget-panel`）、`:278-292`（收起按钮）、`:293`（`task-widget-content`）、`:294-316`（今日目标区 `task-widget-daily-goal`） |
| 浮窗展开测高 | `apps/web/src/components/taskWidget/TaskWidgetWindow.tsx:153-167`（ResizeObserver 调 `set_widget_compact({compact:false,height})`） |
| 浮窗收起调原生 | `apps/web/src/components/taskWidget/TaskWidgetWindow.tsx:182-187`（`set_widget_compact({compact:true})`）、`:189-198`（`agentboard:task-widget-hidden` 重置） |
| 浮窗样式 | `apps/web/src/components/taskWidget/taskWidget.css:1-6`（`--widget-ring-size:28px`）、`:8-19`（`.task-widget-frame`）、`:29-42`（`.task-widget-ring`，`:37` `clip-path: circle(50%)`）、`:44-51`（`.task-widget-ring-outline`）、`:53-57`（`data-complete`）、`:59-73`（`.task-widget-panel`）、`:75-82`（展开态覆盖）、`:84-91`（keyframes + reduced-motion） |
| 浮窗测试读 CSS 源文件 | `apps/web/src/test/taskWidget.test.tsx:12`（`readFileSync` 读 `taskWidget.css`），`:85`/`:114`（`__TAURI_INTERNALS__.invoke` mock），`:235-287`（`set_widget_compact` 断言） |
| 原生常量 | `desktop/src-tauri/src/main.rs:48`（`MAIN_WINDOW`）、`:51`（`TASK_WIDGET_WINDOW`）、`:52`（`TASK_WIDGET_STATE_FILE`）、`:53`（`TASK_WIDGET_EXPANDED_WIDTH=400`）、`:54`（`TASK_WIDGET_MAX_HEIGHT=700`）、`:55`（`TASK_WIDGET_RING_SIZE=28`） |
| 浮窗几何结构 | `desktop/src-tauri/src/main.rs:82-90`（`TaskWidgetGeometry`）、`:92-96`（`TaskWidgetPreferences`）、`:99-104`（`TaskWidgetAnchor`）、`:106-127`（`TaskWidgetStore`，含 `compact_anchor`）、`:130-136`（`TaskWidgetWorkArea`） |
| 几何夹紧纯函数 | `desktop/src-tauri/src/main.rs:138-174`（`fit_task_widget_geometry`） |
| 工作区与边框扣除 | `desktop/src-tauri/src/main.rs:1595-1604`（`task_widget_work_area`）、`:1606-1620`（`task_widget_fit_area`） |
| 几何捕获/保存/恢复 | `desktop/src-tauri/src/main.rs:1622-1639`（capture）、`:1641-1653`（save）、`:1655-1695`（restore，`:1683-1687` 强制宽高为 `TASK_WIDGET_RING_SIZE`）、`:1697-1721`（set） |
| 浮窗建窗 | `desktop/src-tauri/src/main.rs:1723-1765`；`:1735` `inner_size(RING, RING)`、`:1737` `transparent(true)`、`:1746` `always_on_top(true)`、`:1748` `visible(false)`、`:1751` 调 `restore_task_widget_geometry` |
| 显隐判定 | `desktop/src-tauri/src/main.rs:1767-1774`（`should_show_task_widget`，当前仅「主窗不可见或最小化」为真） |
| 显隐同步 | `desktop/src-tauri/src/main.rs:1776-1806`（非 Windows 直接 return `:1777-1779`；懒创建 `:1792-1803`） |
| 显隐同步调用点 | `desktop/src-tauri/src/main.rs:297`、`:1141`、`:1281`、`:1584`、`:1587`、`:1799`、`:1933` |
| 收起/展开命令 | `desktop/src-tauri/src/main.rs:1808-1839`（`set_widget_compact`）；`:1821-1825` 收起走 anchor 还原；`:1826-1836` 展开记 anchor 并置 400 宽 |
| 圆环几何还原 | `desktop/src-tauri/src/main.rs:1841-1850`（`restore_ring_geometry`，宽高硬编码为 28） |
| 命令注册 | `desktop/src-tauri/src/main.rs:2015-2040`（`invoke_handler`，`:2019` `set_widget_compact`） |
| 壳全局状态 | `desktop/src-tauri/src/main.rs:203-220`（`ShellState`，`:219` `task_widget`）、`:2070-2089`（`app.manage(ShellState{...})`） |
| Rust 单测入口 | `desktop/src-tauri/src/main.rs:2313`（`#[cfg(test)]`）、`:2318-2324`（use 列表）、`:2481-2524`（`task_widget_ring_returns_to_its_place_after_edge_expansion`，`:2496-2500` 断言 28x28） |
| 系统通知先例（Rust 侧） | `desktop/src-tauri/src/main.rs:176-192`（`notify_user`，tray tooltip + `tauri_plugin_notification` 的 `show()`） |
| 系统通知先例（web 侧） | `apps/web/src/components/decisions/notify.ts:22-25`（tauriInternals）、`:28-32`（`notificationChannel`）、`:35-48`（`isNotificationGranted`）、`:54-72`（`requestNotificationPermission`，注释写明 Web 必须用户手势）、`:83-116`（`notifyDecision`，invoke `plugin:notification|notify` 且参数为 `{options:{title,body}}`） |
| 通知插件依赖 | `desktop/src-tauri/Cargo.toml:28-30`（`tauri-plugin-notification = "2"`，注释写明不给 `apps/**` 加运行时依赖） |
| 主窗通知 capability | `desktop/src-tauri/capabilities/decision-notifications.json:5`（`windows:["main"]`）、`:7`（remote 固定 `http://127.0.0.1:8787`）、`:11`（`notification:default`） |
| 浮窗 capability | `desktop/src-tauri/capabilities/task-widget.json:5`（`windows:["task-widget"]`）、`:7`（remote `http://127.0.0.1:*`）、`:9-14`（无 `notification:default`） |
| 浮窗命令权限 | `desktop/src-tauri/permissions/task-widget.toml:1-9`（`allow-open-widget-issue`、`allow-set-widget-compact`） |
| 右下角浮标布局 | `apps/web/src/components/chat/FloatingChat.tsx:23`（`open` 是组件内 state）、`:64`（`view==='chat'` 且未开返回 null）、`:70-83`（`chat-task-fab`，`fixed bottom-[84px] right-6 z-40 size-12`）、`:84-102`（`chat-fab`，`bottom-6 right-6`）、`:112-116`（会话面板 `aside[data-testid=chat-floating]`，`fixed bottom-6 right-6 w-[420px] h-[600px] z-40`） |
| 浮标挂载点 | `apps/web/src/App.tsx:224-227`（`<Suspense><FloatingChat/></Suspense>`，位于 `ToastProvider` 内，`:229`） |
| 跨窗 toast 通道 | `apps/web/src/lib/toast.tsx:25`（`agentboard.toast-request`）、`:34-41`（`postToastToOtherWindows`，同源 localStorage + storage 事件）、`:72-95`（主窗 `ToastProvider` 接收） |
| 导航状态 | `apps/web/src/state/navStore.ts:27`（`NavView` 枚举）、`:36`（默认 `board`）、`:14`（只持久化 `view`） |
| 同源依据 | `desktop/src-tauri/src/main.rs:1726`（浮窗 URL 取 `server_process::base_url(state.port)`），主窗同源同端口 |
| 路由 | `apps/web/src/main.tsx:84`（`/task-widget`）、`:87`（`/daily-goal`）、`:88`（`*` → App）、`:42-53`（`/task-widget` 透明底处理） |
| 硬规矩 | `AGENTS.md:13-15`（RULE-1 先建卡）、`:19`（RULE-2 同文件单 owner）、`:21-23`（RULE-3 实现必须有接线） |
| 测试入口 | `apps/web/package.json`（`test: vitest run`，build 含 `tsc --noEmit`）、`Docs/test-baseline.md`（全量口径 `corepack pnpm --config.verify-deps-before-run=false test:ci`） |
| 既有测试风格 | `apps/web/src/test/dailyGoal.test.ts`（225 行，U1-U16 纯函数口径）、`apps/web/src/test/taskWidget.test.tsx`、`apps/web/src/test/homeView.test.tsx`、`apps/web/src/components/dailyGoal/DailyGoalList.test.tsx`（`:36-48` 内存 Storage） |

补充事实：全仓检索 `pomodoro` / `番茄` 零命中，本功能从零新增，无既有实现、无原型遗留、无服务端表或端点可复用。

## 3. 目标 / 非目标 / 反目标

### 目标

- 一条「一直可见」的倒计时：番茄钟模式期间，桌面浮窗无视主窗状态持续置顶显示；主窗内另有应用内浮标。
- 完整番茄钟状态机：专注 / 短休 / 长休 + 轮次计数，每 4 轮专注后长休 15 分钟。
- 专注对象是「今日目标」的一条，且必须恰好一条；完成的番茄计数落到该条目，每条显示今天完成几个。
- 收起态浮窗在番茄钟模式变成胶囊：左侧沿用现有圆环动画，右侧紧靠目标文本与 `mm:ss` 倒计时。
- 展开态浮窗顶部也显示倒计时；未开始番茄钟时，同一位置显示开启番茄钟的交互界面。
- 首页「今日目标」区提供完整的番茄钟交互界面（选目标、开始、暂停、继续、停止、设置、看计数）。
- 跨窗口一致：主窗与浮窗看到同一会话、同一剩余时间、同一番茄数；刷新与重启不丢。

### 非目标

- 不做番茄历史统计页、不做图表、不做导出。
- 不做服务端存储、不做 REST 路由、不做 WS 事件、不做服务端 ticker、不做 CLI 命令、不做 DB 迁移。本设计**服务端零改动**。
- 不做跨设备同步（浏览器版与桌面版各存各的，与今日目标 D5 同口径）。
- 不做专注白噪音。休息提示音（卡 67a7af12）见 §11.6：只做「进入休息态」这一种提示音。
- 不做「专注期间屏蔽其它应用」、不做专注目标与任务（issue）的联动。
- 不改展开态面板的整体布局与 400x700 上限；不改收起态左侧圆环的旋转语义（仍是「已领取任务数」的转圈描边，不改成倒计时进度环）。

### 反目标（明确不做且要防止的）

- 不在 `apps/**` 新增任何运行时依赖（不引 `pomodoro` 类库、不引日期库、不引状态库）。轮询与格式化全部手写，与 `dailyGoal.ts:30-35` 同口径。
- 不用「递减计数器」实现计时。节流、休眠、页面重建都会让计数器漂移。
- 不让原生侧去读 localStorage 猜番茄钟状态。真相源只有一个：web 侧存储。
- 不为了置顶而改动浮窗窗口属性。`always_on_top(true)` 已在 `main.rs:1746`，本次只改「什么时候显示」。
- 不把番茄钟状态写进 `ShellState` 之外的持久化（不新增 Rust 侧状态文件）。
- 不做「一次专注跨两次写盘」的计数：番茄只在该专注相位真正推进时 +1，停止不计。

## 4. 约束

### 4.1 用户拍板（硬约束，不得更改）

1. 动机：专注时容易被拉走，要一个一直可见的倒计时。
2. 专注对象：今日目标条目，必须选择且仅选择一条。
3. 形态：完整版番茄钟，专注 / 短休 / 长休 + 轮次计数，每 4 轮长休 15 分钟。
4. 衔接：半自动。专注结束提示并自动开始休息；休息结束等用户手动开始下一个专注。
5. 计数：完成的番茄记到今日目标条目上，每条显示今天完成几个；胶囊显示当前第几轮。
6. 收起态：番茄钟模式下圆环浮窗变胶囊浮窗，左圆环动画，右侧紧靠当前专注目标文本与倒计时。
7. 显示规则：番茄钟模式下浮窗任何情况置顶显示（主窗口可见也不隐藏）；非番茄钟模式保持现有规则（主窗可见隐藏，主窗隐藏或最小化时显示圆环）。
8. 展开浮窗顶部也显示番茄钟倒计时；未开始时显示开启番茄钟的交互界面。
9. 首页（今日目标区）也要做番茄钟交互界面。
10. 番茄钟状态下软件主窗口内也显示倒计时浮标（可秒数倒计时圆环），参照右下角新建 / 会话按钮浮标。

### 4.2 默认假设（用户已确认采用的设计约束）

- **番茄钟模式** = 存在未结束会话（含暂停中的专注、暂停中的休息、以及休息结束等待开始下一轮专注的 `awaiting` 状态）。会话结束后回到现有圆环显示规则。
- 浮窗窗口创建时已是 `always_on_top(true)`（`main.rs:1746`），本次只改显示规则，不改窗口层级属性。
- 胶囊左侧圆环保持现状（转圈描边 + 已领取任务数），不改倒计时进度环。
- 点击胶囊仍展开原面板，收起回到胶囊；展开态布局不受番茄钟影响。
- 时长默认专注 25 / 短休 5 / 长休 15 分钟，每 4 轮一次长休；主窗口提供简单设置可调。
- 结束提示：桌面端用现有系统通知（Windows Toast），浏览器版页面内提示；进入休息态另有提示音（§11.6）。
- 轮次规则：第 4 个完成的专注之后进长休；长休结束轮次归零；停止会话不涨番茄数。
- 目标绑定边界：只能给未完成的今日目标开新会话；会话中目标被勾选完成或被删除不影响进行中的会话（胶囊显示目标文本快照），但不能给已完成或已删除的目标开新会话；会话中换目标需先停止。
- 存储：localStorage 新 key，与今日目标同源共享；主窗与浮窗共享会话状态；计时用绝对时间戳续算，刷新或重启不丢；番茄数按条目加日期记录今天完成数。
- 主窗口入口：今日目标每行加「专注」按钮与今日番茄数；浮窗展开面板里的今日目标同样加。
- 非目标见 §3。

### 4.3 工程约束

- 前端栈沿用 React 19 + TypeScript + Tailwind class；`data-testid` 命名沿用现有习惯（`daily-goal-*`、`task-widget-*`，新增 `pomodoro-*`）。
- 纯函数模块必须可在无 DOM 环境测试：storage 与「现在」都通过参数注入（对齐 `dailyGoal.ts` 的注入风格）。
- 写盘失败、storage 不可用（隐私模式）、JSON 损坏三种情况都必须不抛异常、不白屏。
- 两窗口必须能共存：主窗与浮窗都完整读写同一个 localStorage key，任何一侧不得假设自己是唯一写者。
- 浮窗内不得出现需要 `ToastProvider` 的调用（`ToastProvider` 只在 `App.tsx:229` 内），跨窗提示走 `postToastToOtherWindows`（`toast.tsx:34`）。
- 新增 Tauri 命令必须同时出现在 `permissions/*.toml` 与相关 `capabilities/*.json`，否则被 ACL 拒绝（先例见 `main.rs:2011-2013` 注释）。
- 既有断言不得破坏：`taskWidget.test.tsx:235-287` 的 `set_widget_compact` 调用形态、`:2496-2523` 的 28x28 圆环还原、`dailyGoal.test.ts` 全部用例。

## 5. 方案对比

### 5.1 存储与跨窗同步

| 方案 | 做法 | 取舍 | 结论 |
| --- | --- | --- | --- |
| A. 单 localStorage key + Web Locks 串行读改写 + storage 事件（推荐） | 全部状态存一个 key；写操作包在 `navigator.locks.request(key, ...)` 里做「完整读、纯函数变换、写回」；另一窗口靠 `storage` 事件重读 | 复用 `useDailyGoals.ts:61-125` 已验证的口径；同源两窗天然共享；无服务端改动。代价：隐私模式下两窗各存内存，跨窗同步失效 | **采用** |
| B. 服务端 SQLite 表 + REST | 新表 + 端点 | 违反「不做服务端存储」；且服务端无法区分用户与 agent（`Docs/design-daily-goal.md:24` 记录的 `permission.ts:39-55`：无 `X-AgentBoard-Actor` 头即 `user`），agent 写入会混进用户番茄数 | 淘汰 |
| C. BroadcastChannel 主从（主窗唯一写者） | 主窗持真相，浮窗只读 + 发命令 | 主窗被关到托盘后页面仍在，但页面 reload、崩溃恢复、或浮窗先启动时会出现无写者；还要实现写者选举与超时接管 | 淘汰（复杂度不成比例） |
| D. 按日期分桶 key | `pomodoro.2026-12-16` | 与 `Docs/design-daily-goal.md` 方案 C 同类问题：写放大、桶间一致性靠约定；且会话本身跨日存在 | 淘汰 |

结论：方案 A。会话只有一份（key 内 `session`），计数按 `focusCounts[goalId][date]` 内嵌，不按日期拆 key。

### 5.2 计时驱动

| 方案 | 做法 | 取舍 | 结论 |
| --- | --- | --- | --- |
| A. 绝对时间戳 + 250ms tick 只做渲染与到期检查（推荐） | 存 `phaseEndsAt`（epoch ms）；渲染时 `remaining = phaseEndsAt - Date.now()`；tick 只触发重算与「是否到期」判断 | 后台节流、系统休眠、页面重建都不影响正确性；两窗各自 tick 也能得到同一结果。代价：必须处理「两窗同时到期」，用幂等推进 + 锁解决（§6.4） | **采用** |
| B. 递减计数器 + `setInterval` 每秒 -1s | 存 `remainingSec`，定时减一 | 节流与休眠累积漂移；两窗计数会分叉；暂停/继续也要重算 | 淘汰 |
| C. Rust 侧 ticker + 事件广播 | 壳里跑定时器，到点推事件给 web | 需要新的 IPC 广播或 WS 事件（违反「不加服务端 ticker」）；且 web 仍需知道剩余时间用于渲染，等于两套时钟 | 淘汰 |
| D. Web Worker 计时 | 独立线程不受主线程节流 | 只解决渲染节拍，不解决正确性；休眠一样停摆 | 淘汰 |

结论：方案 A，tick 间隔 250ms（保证跳秒响应 ≤ 250ms 误差，同时对 CPU 无感）。`prefers-reduced-motion` 下不降低 tick 频率（跳秒不是动画）。

### 5.3 原生显示触发（原生如何知道番茄钟处于活动状态）

| 方案 | 做法 | 取舍 | 结论 |
| --- | --- | --- | --- |
| A. 新增 Tauri 命令 `set_pomodoro_active(bool)`（推荐） | 命令写 `ShellState.pomodoro_active: AtomicBool`，然后立即调 `sync_task_widget_visibility`；`should_show_task_widget` 纳入该布尔 | 单一真相源仍在 web（localStorage）；原生只镜像一个布尔；命令幂等，重复调用无副作用；主窗与浮窗都能调。代价：新增一条 permission 与两处 capability 引用 | **采用** |
| B. 原生读 localStorage | Rust 侧直接读 WebView2 用户数据目录里的 LevelDB | WebView2 的 localStorage 无稳定读取 API，要自己解析存储格式；版本一变就坏 | 淘汰 |
| C. 用主窗窗口事件推断 | 主窗隐藏就认为在专注 | 主窗隐藏与番茄钟无因果关系；番茄钟可以在主窗可见时进行（决策 7 明确要求此时也显示） | 淘汰 |
| D. 浮窗常驻显示 | 干脆永不隐藏 | 与「非番茄钟模式保持现有规则」直接冲突（决策 7） | 淘汰 |

结论：方案 A。命令设计成幂等 setter 而非 toggle，避免两窗各发一次导致状态翻转。

### 5.4 胶囊几何与窗口尺寸

| 方案 | 做法 | 取舍 | 结论 |
| --- | --- | --- | --- |
| A. web 实测宽度 + 扩展 `set_widget_compact` 带 `pillWidth` + 原生夹紧（推荐） | web 用隐藏尺子元素测目标文本 + 倒计时的像素宽，调 `set_widget_compact({compact:true, pillWidth})`；原生 `clamp(pillWidth, 132, 240)`，高固定 28 | 宽度贴合内容；原生夹紧保证不越界；高度与圆环一致避免收起态视觉跳变。代价：`TaskWidgetAnchor` 要记宽度；重启后先呈圆环再变胶囊（见 §7.3） | **采用** |
| B. 固定 200px + CSS 截断 | 窗口宽写死 | 短目标留白、长目标截断过度；200px 在 125% 缩放下也不一定合适 | 淘汰 |
| C. 原生按字符数估算宽度 | Rust 侧 `len * 7px` | 中英混排、字重、系统字体、缩放全都影响，估算必然不准 | 淘汰 |
| D. 胶囊撑满 240px 恒定 | 取上限 | 丢失「紧靠文本」的观感（决策 6 明确要求右侧紧靠目标文本与倒计时） | 淘汰 |

结论：方案 A。宽度区间取 `[132, 240]`：132 是夹紧下限，不是典型短目标的自然宽（圆环 28px + 徽标 + 5 字符倒计时 + 内边距已占约 150px；原型实测 3 字目标「写周报」自然宽 165px，只有更窄的字体或更短内容才夹到 132），240 是「不遮挡过多桌面」的上限。原型实测（含徽标）：常规目标「写周报大纲」189px、超长截断到 240px；暂停态徽标换「暂停」后短 159px、常规 183px、超长 240px。

## 6. 数据模型与状态机

### 6.1 存储 key 与结构

key：`agentboard.home.pomodoro.v1`

```ts
export type PomodoroPhase = 'focus' | 'shortBreak' | 'longBreak';
export type PomodoroStatus = 'running' | 'paused' | 'awaiting';

export interface PomodoroSettings {
  focusMinutes: number;       // 默认 25；夹紧到 [1, 120] 的整数
  shortBreakMinutes: number;  // 默认 5；夹紧到 [1, 60] 的整数
  longBreakMinutes: number;   // 默认 15；夹紧到 [1, 120] 的整数
  roundsPerLongBreak: number; // 默认 4；夹紧到 [2, 8] 的整数
}

export interface PomodoroSession {
  id: string;                 // crypto.randomUUID()
  goalId: string;             // 今日目标条目 id
  goalText: string;           // 开始时的文本快照：目标被改名/删除后胶囊仍能显示
  round: number;              // 当前轮次，1..roundsPerLongBreak
  phase: PomodoroPhase;
  status: PomodoroStatus;
  durationMs: number;         // 当前相位时长快照（settings 改动不影响进行中的相位）
  phaseStartedAt: number;     // epoch ms
  phaseEndsAt: number | null; // epoch ms；status='awaiting' 时为 null
  remainingMs: number;        // paused 时为冻结剩余；running 时仅作 UI 参考；awaiting 时为 0
  startedAt: number;          // 会话创建时刻，epoch ms
  notifiedFor: string | null; // 已发过通知的相位键，见 §6.4
}

export interface PomodoroStore {
  version: 1;
  settings: PomodoroSettings;
  session: PomodoroSession | null;
  /** focusCounts[goalId][YYYY-MM-DD] = 该条目当天完成的番茄数 */
  focusCounts: Record<string, Record<string, number>>;
  /** 最近一次完成专注的时刻，仅用于 UI「刚刚完成」提示与裁剪基准 */
  lastCompletedAt: number | null;
}
```

默认库：

```ts
const DEFAULT_SETTINGS: PomodoroSettings = {
  focusMinutes: 25, shortBreakMinutes: 5, longBreakMinutes: 15, roundsPerLongBreak: 4,
};
const EMPTY_STORE: PomodoroStore = {
  version: 1, settings: DEFAULT_SETTINGS, session: null, focusCounts: {}, lastCompletedAt: null,
};
```

### 6.2 phase × status

`phase` 表示「当前在哪个象限」，`status` 表示「这个象限在干什么」。

| status \ phase | focus | shortBreak | longBreak |
| --- | --- | --- | --- |
| `running` | 主用例：专注计时中 | 短休计时中 | 长休计时中 |
| `paused` | 专注暂停 | 休息暂停 | 休息暂停 |
| `awaiting` | **不允许**（不变量 I4） | 短休已结束，等用户开始下一轮专注 | 长休已结束，等用户开始下一轮专注 |

`awaiting` 只有休末一种来源：休息到点后系统不自动开下一轮专注（决策 4 半自动）。`awaiting` 时 `phase` 保留刚结束的休息相位，因为它决定下一轮的轮次（长休之后归 1，短休之后 +1）。

### 6.3 状态转移表

所有转移都是纯函数 `(store, now) => store`，`now` 一律注入以便测试。

| # | 触发 | 前置 | 新状态 | 副作用 |
| --- | --- | --- | --- | --- |
| T1 | `startFocus(store, goalId, goalText, now)` | `session === null`，且该目标在今天的可见列表里、`done !== true` | `phase='focus'`、`status='running'`、`round=1`、`durationMs=focusMinutes*60000`、`phaseEndsAt=now+durationMs` | 写 `startedAt=now`、`remainingMs=durationMs`、`notifiedFor=null`；不动 `focusCounts` |
| T2 | `pause(store, now)` | `status==='running'` | `status='paused'` | `remainingMs = max(0, phaseEndsAt-now)`，`phaseEndsAt=null`，`pausedAt` 不单独存（用 `remainingMs` 表达） |
| T3 | `resume(store, now)` | `status==='paused'` | `status='running'` | `phaseStartedAt=now`、`phaseEndsAt=now+remainingMs` |
| T4 | `stop(store)` | `session !== null`（`awaiting` 也可停） | `session=null` | **不写 `focusCounts`**（决策：停止会话不涨番茄数） |
| T5 | `advancePhase(store, now)` 且 `phase==='focus'` 到期 | `status==='running'` ∧ `phaseEndsAt <= now` | `phase = round >= roundsPerLongBreak ? 'longBreak' : 'shortBreak'`、`status='running'`、`round` 不变、`phaseEndsAt = now + breakMs` | `focusCounts[goalId][localDateStr(now)] += 1`；`lastCompletedAt=now`；`notifiedFor = 旧相位键`；返回 `notice={kind:'focusEnded', nextPhase, round}` |
| T6 | `advancePhase(store, now)` 且 `phase` 是休息且到期 | `status==='running'` ∧ `phaseEndsAt <= now` | `status='awaiting'`、`phaseEndsAt=null`、`remainingMs=0`、`phase` 不变 | `notifiedFor = 旧相位键`；返回 `notice={kind:'breakEnded', nextRound}` |
| T7 | `startNextFocus(store, now)` | `status==='awaiting'` | `phase='focus'`、`status='running'`、`round = phase==='longBreak' ? 1 : min(round+1, roundsPerLongBreak)`、`phaseEndsAt=now+focusMs` | `notifiedFor=null`；不动 `focusCounts` |
| T8 | `updateSettings(store, patch)` | 任意 | `settings` 被夹紧后更新 | **不改 `session.durationMs`**（不变量 I10） |
| T9 | `setGoalSnapshot` 不提供 | 会话中换目标必须先 `stop`（决策边界） | 无 | 无 |

补充规则（写死，不再讨论）：

- 休息相位也允许 pause/resume（统一状态机，避免「休息时按钮可点但没反应」）。
- `awaiting` 不参与 `advancePhase`，即使用户离开一整天也不会自动开下一轮。
- 停止后不做「恢复上次会话」：`session=null` 即结束，不存档草稿。
- 番茄只在 T5 记一次。T5 之后即使立刻 `stop`，已记的番茄不回收（番茄是既成事实）。

### 6.4 跨窗口幂等推进规则

`advancePhase` 是幂等纯函数，返回 `{ store, notice }`：

- `notice === null` 且 `store === input`（引用相等）表示「本次调用没有推进任何东西」；
- 只有推进成功才有 `notice`，且推进后新 `phaseEndsAt` 必在未来（`now + breakMs`），因此同一 `now` 再调一次必然不满足 `phaseEndsAt <= now`，第二次必然 no-op。

两窗同时到期时的裁决完全依赖 `web Locks`（同 `useDailyGoals.ts:106-125` 的串行完整读改写）：

1. 两窗各自 tick 到 `now >= phaseEndsAt`，都调用 `commit(advancePhase)`。
2. 锁串行：窗口 X 先进，读到 `running` + 已过期，推进成功，写盘，发通知。
3. 窗口 Y 后进，重读时已拿到新状态（`phaseEndsAt` 在未来），`advancePhase` 返回 `notice=null` 且引用不变，`commit` 判定为 no-op，**不写盘、不发通知**（避免无意义 storage 事件与重复 Toast）。
4. 极端情况：窗口 X 推进入内存后写盘失败（`writePomodoro` 返回 false）→ 两窗都转内存态（`memoryOnlyRef` 同口径），不再跨窗同步，UI 仍在本地推进，不弹错误。

相位键（`phaseKey`）用于通知去重：`${session.id}:${phase}:${phaseStartedAt}`。写进 `notifiedFor` 与推进在**同一次 mutate** 内完成，所以「发过通知」与「推进过相位」天然原子。二窗读到 `notifiedFor === 当前相位键` 时也视为已通知（防止历史脏数据导致重发）。

`phaseStartedAt` 而非 `phaseEndsAt` 作为键组成部分，是因为 pause/resume 会改 `phaseEndsAt`，但同一个相位的通知仍应只发一次。

### 6.5 番茄计数键

- 键：`focusCounts[goalId][localDateStr(完成时刻)]`。
- 日期取**完成时刻**的本机日期（`dailyGoal.ts:30-35` 的 `localDateStr`），不取会话开始日期。23:50 开始、次日 00:15 完成的专注算次日。
- 「今天完成几个」= `focusCounts[goalId][today] ?? 0`。
- 「今日总番茄数」= 今日可见目标条目的计数求和。
- 保留窗口：60 天。每次写入或读取时做一次裁剪（删掉 `today - 60` 之前的日期键），避免无界增长。
- 目标被删除后其计数键成为孤立键，不主动清理（自然被 60 天裁剪回收）；UI 只渲染当前可见条目，孤立键不显示。

### 6.6 不变量

- **I1**：`session !== null` ⟺ 番茄钟模式 ⟺ 主窗内浮标渲染 ∧ 浮窗以胶囊态显示 ∧ 原生 `pomodoro_active = true`。
- **I2**：`status === 'running'` ⇒ `phaseEndsAt !== null ∧ phaseEndsAt > phaseStartedAt`。
- **I3**：`status === 'paused'` ⇒ `remainingMs ∈ [0, durationMs]`。
- **I4**：`status === 'awaiting'` ⇒ `phase ∈ {shortBreak, longBreak} ∧ phaseEndsAt === null ∧ remainingMs === 0`。
- **I5**：`round ∈ [1, roundsPerLongBreak]`；且 `phase === 'longBreak'` ⇒ `round === roundsPerLongBreak`。
- **I6**：单次 `advancePhase` 最多推进一格（不允许一次调用连推两个相位，即使 `now` 跨过多个到期点）。
- **I7**：一次完成的专注恰好写 1 个番茄；`stop` 与 `pause` 都写 0 个。
- **I8**：`focusCounts[goalId][date]` 单调不减（只有 60 天裁剪与用户「重置今天」可以降低）。
- **I9**：`settings` 的任何修改不影响进行中相位的 `durationMs` 与 `phaseEndsAt`。
- **I10**：`goalText` 是快照。目标改名或删除后 `session.goalText` 不变。
- **I11**：胶囊与浮标显示的 `round`/`phase`/剩余时间全部从同一份 `store` 派生，不各自计时。
- **I12**：`notifiedFor === phaseKey(session)` ⇒ 该相位已经推进过（通知与推进原子）。

## 7. 跨窗口同步 / 跨日 / 重启恢复 / 隐私降级 / 损坏容错

### 7.1 跨窗口同步

- 两窗口同源：浮窗 URL 由 `server_process::base_url(state.port)` 生成（`main.rs:1726`），主窗同一端口，因此共享同一份 localStorage。
- 写：`commit(mutate)` → `navigator.locks.request(KEY, ...)` 内完整读改写。无 Web Locks 时退回同步读改写（与 `useDailyGoals.ts:109-112` 同策略，注释写明不保证跨线程同时读写）。
- 读：`storage` 事件（`event.key === null || event.key === KEY`）、`window.focus`、`document.visibilitychange` 三路触发 `reread()`。
- 渲染同步：本地 250ms tick 各自重算剩余时间；由于用的是同一个绝对时间戳，两窗墙钟一致时显示一致（允许 ≤ 250ms 的跳秒错位，可接受）。
- 浮窗关闭（`agentboard:task-widget-hidden`，`TaskWidgetWindow.tsx:189-198`）时仍持有最新的 store 内存副本；重新显示时靠 `storage` 事件或下次 tick 对齐。

### 7.2 跨日

- 会话不因跨零点自动结束。深夜连续工作是真实场景，强制断会话会让用户丢进度。
- 番茄计数按完成时刻日期落桶（§6.5）。跨零点会话的下一个番茄会落到新日期。
- 「今天完成几个」在跨零点后自动切换：`useLocalToday`（`dailyGoal.ts:153-167`）已有 60s tick + visibilitychange 机制，直接复用。
- 历史日期（回看页 `/daily-goal`）不显示专注按钮：番茄只能记在今天。历史计数只读展示（若后续需要，属 U 项，本期不做）。

### 7.3 重启恢复

- 会话以绝对时间戳存在 localStorage，进程重启或页面 reload 后直接续算：
  - `running`：`remaining = phaseEndsAt - Date.now()`。若已过期，挂载后第一次 tick 立即触发 `advancePhase`（可能一次推进一格，符合 I6）。
  - `paused`：`remainingMs` 直接可用，`phaseEndsAt = null`。
  - `awaiting`：直接显示「休息结束，开始第 N 轮」。
- 原生侧 `restore_task_widget_geometry`（`main.rs:1655-1695`）在 `:1683-1687` 强制把宽高改回 `TASK_WIDGET_RING_SIZE`，所以**重启后浮窗必然先呈 28x28 圆环**。web 挂载后若发现 `session !== null`，立刻调 `set_widget_compact({compact:true, pillWidth})` 切回胶囊。这段过渡（一帧到几百毫秒）是可接受的已知行为，不做原生侧持久化胶囊宽度。
- 若重启后会话仍在 `running` 且已过期很久（比如关机一夜），只推进一格进入 `awaiting` 或休息，不会一次补推多轮（I6）。

### 7.4 隐私模式降级

- `localStorage` 不可用（`browserStorage()` 返回 null，`useDailyGoals.ts:28-34` 同口径）→ `memoryOnlyRef = true`，状态只在当前窗口内存里。
- 后果（已知限制，写入文档但不额外处理）：
  - 两窗不同步。浮窗可能看不到会话，于是浮窗不显示胶囊、原生 `pomodoro_active` 保持 false。用户在隐私模式下只得到主窗内浮标与页面内提示。
  - 刷新丢会话与计数。
- 不做「隐私模式禁用番茄钟」：主窗内计时仍然可用，禁用反而更差。

### 7.5 损坏存储容错

`parsePomodoroStore(raw)` 两级容错：

1. **整库级**：`raw === null`、JSON 解析失败、`version !== 1` → 返回 `EMPTY_STORE`（与 `parseDailyGoalStore` 同口径）。
2. **字段级**（`version === 1` 但字段坏）：
   - `settings` 逐字段夹紧：非法/NaN/负数/超界回默认值，非整数取 `Math.round` 后夹紧。
   - `session` 任一必填字段非法（缺 `id`/`goalId`/`phase` 越界/`status` 越界/时间戳非有限数/`round` 越界）→ `session = null`。**宁可不显示倒计时，也不显示错误的倒计时**。
   - `focusCounts` 只保留「key 非空字符串 + 日期形如 `^\d{4}-\d{2}-\d{2}$` + 值为正整数（否则丢弃该日期键）」，并做 60 天裁剪。

为什么不像 dailyGoal 那样整库回空：番茄计数是用户已经付出专注换来的数据，会话坏了不该连带清空计数。这是刻意的差异化口径，需在实现卡里写明。

## 8. 形式化规则的单测用例清单

模块：`apps/web/src/test/pomodoro.test.ts`（纯函数，注入 `now` 与 storage）。每条对应上节规则。

| # | 用例 | 验证的规则 |
| --- | --- | --- |
| P1 | `startFocus`：`phase='focus'`、`status='running'`、`round=1`、`phaseEndsAt = now + 25*60000`、`focusCounts` 不变 | T1、I2 |
| P2 | 对 `done === true` 的目标调 `startFocus` → 返回原 store（引用相等），不建会话 | §4.2 绑定边界 |
| P3 | 对不在今天可见列表里的 `goalId` 调 `startFocus` → 返回原 store | §4.2 绑定边界 |
| P4 | `session !== null` 时再调 `startFocus` → 返回原 store（不覆盖进行中会话） | 单会话约束 |
| P5 | `pause` 后 `status='paused'`、`remainingMs = phaseEndsAt - now`、`phaseEndsAt = null` | T2、I3 |
| P6 | `pause` 后 `resume`：`phaseEndsAt = now2 + remainingMs`，剩余时间不含暂停时长 | T3 |
| P7 | 专注到期 `advancePhase`：`focusCounts[goalId][today] = 1`、`phase='shortBreak'`、`status='running'`、`round` 不变、`phaseEndsAt = now + 5*60000` | T5、I7 |
| P8 | `roundsPerLongBreak=4` 且 `round=4` 的专注到期 → `phase='longBreak'`（不是 `shortBreak`） | T5、I5 |
| P9 | 短休到期 → `status='awaiting'`、`phase='shortBreak'`、`remainingMs=0`、`phaseEndsAt=null`、番茄数不变 | T6、I4 |
| P10 | 长休到期 → `status='awaiting'`、`phase='longBreak'` | T6 |
| P11 | `awaiting`（来源为短休）调 `startNextFocus` → `round` 从 2 变 3，`phase='focus'`、`status='running'` | T7 |
| P12 | `awaiting`（来源为长休）调 `startNextFocus` → `round=1` | T7 |
| P13 | `advancePhase` 幂等：同一 `now` 连调两次，第二次 `notice === null` 且 store 引用不变 | §6.4、I6 |
| P14 | `advancePhase` 未到期（`now < phaseEndsAt`）→ no-op | §6.4 |
| P15 | `status='paused'` 且 `now > phaseEndsAt`（构造脏数据）→ `advancePhase` no-op | I3 守卫生效 |
| P16 | `stop` 清空 `session`，`focusCounts` 与 `lastCompletedAt` 不变 | T4、I7 |
| P17 | 模拟两窗串行 `commit(advancePhase)`：番茄只 +1，`notice` 只出一次 | §6.4 跨窗幂等 |
| P18 | 序列化往返（`JSON.stringify` → `parsePomodoroStore`）后，同一 `now` 算出同一 `remaining`；连续推进 3 次相位总和无漂移 | §7.3 重启恢复 |
| P19 | `parsePomodoroStore`：损坏 JSON / `version=2` / `null` → `EMPTY_STORE` | §7.5 整库级 |
| P20 | `parsePomodoroStore`：`session.phase='bogus'` → `session=null` 但 `settings` 与 `focusCounts` 保留 | §7.5 字段级 |
| P21 | `settings` 夹紧：`focusMinutes=0/-5/NaN/9999` → 25 或 120；`roundsPerLongBreak=1` → 2；`=10` → 8 | T8 |
| P22 | `updateSettings` 不改进行中相位的 `durationMs` / `phaseEndsAt` | T8、I9 |
| P23 | `focusCounts` 裁剪：注入 61 天前的日期键，读写各跑一次后该键消失，60 天内的保留 | §6.5 |
| P24 | 跨日：23:59 完成的专注记在当天，次日 00:30 完成的记在次日，两键独立 | §7.5 日期口径 |
| P25 | `formatCountdown`：`0 → '00:00'`、`61000 → '01:01'`、`1500000 → '25:00'`、负数 → `'00:00'`；`ceil` 取整（剩 0.4s 仍显示 `00:01`） | UI 派生 |
| P26 | `pillWidthFor`：自然宽低于下限时夹到 132（空文本或极窄字体）、超长中文夹到 240；典型 3 字中文按自然宽落在区间内（原型实测 165px，常规 189px），中英混排随字数单调不减 | §5.4 |
| P27 | `readPomodoro` storage 抛错 / null → `EMPTY_STORE` 不抛异常；`writePomodoro` 抛错返回 false | §7.4 |

组件测试（既有框架追加）：

- 新 `apps/web/src/test/pomodoroUi.test.tsx`：
  - 首页番茄卡未开始时显示目标选择器与「开始专注」，无 `mm:ss`；
  - 开始后 `mm:ss` 随 `vi.useFakeTimers()` 推进逐秒变化；
  - 每条今日目标行显示今日番茄数（无记录显示 0）、有「专注」按钮；
  - `done === true` 的行「专注」按钮禁用；
  - `awaiting` 时番茄卡显示「休息结束，开始第 N 轮」按钮；
  - 圆环 `pomodoro-toggle` 单击切换暂停/继续；按住 180ms 出现 `.is-holding`，满 3000ms 直接停止且今日番茄数不变、不弹确认框；按住 500ms 松开不改变状态。
- `apps/web/src/test/taskWidget.test.tsx` 追加：
  - 有活跃会话 → `main[data-compact-mode='pill']`，含 `task-widget-pill-goal` 与 `task-widget-pill-countdown`，且 `invoke` 收到 `set_widget_compact` 带 `pillWidth`；
  - 无会话 → 仍是 28px 圆环（既有断言 `:235-287` 保持全绿）；
  - 胶囊里 `task-widget-expand` 只包圆环与目标文本，倒计时是独立按钮（`task-widget-pill-timer`），外层有 `task-widget-pill-hold` 灌水层；
  - 在 `task-widget-pill-countdown` 上按住满 3000ms 触发停止且不出现确认框；按住 500ms 松开不改变暂停/运行；
  - `awaiting` 时倒计时是非交互 `span`（无按钮、无 `task-widget-pill-timer`）；
  - 展开态顶部出现 `pomodoro-strip`。
- 新 `apps/web/src/test/pomodoroFab.test.tsx`：
  - `session === null` 时不渲染 `pomodoro-fab`；
  - `session !== null` 时渲染，含 `mm:ss`，点击调用 `setView('home')`；
  - 会话面板打开时（若采纳 U5 默认）不渲染。
- 新 `apps/web/src/test/pomodoroNotify.test.ts`：
  - 推进成功且 `isNotificationGranted() === true` → `invoke('plugin:notification|notify', {options:{title,body}})` 被调用一次；
  - 未授权 → 返回 `'inapp'`，主窗走 toast、浮窗走 `postToastToOtherWindows`。

Rust 单测（`desktop/src-tauri/src/main.rs` 的 `#[cfg(test)]`，`main.rs:2313` 起）：

| # | 用例 | 验证点 |
| --- | --- | --- |
| R1 | `task_widget_visible` 真值表：`(boot_ok, quitting, pomodoro_active, main_visible, main_minimized)` 五种组合；含「主窗不存在」一行：`None` → `(true, false)`，非番茄钟模式下不显示浮窗 | 决策 7 与既有规则并存 |
| R2 | `pomodoro_active=true` 且主窗可见 → true（旧逻辑为 false） | 决策 7 关键差异 |
| R3 | `pomodoro_active=true` 且 `boot_ok=false` → false（不抢在启动完成前显示） | 保留既有前置 |
| R4 | `pomodoro_active=true` 且 `quitting=true` → false | 退出流程不被浮窗拖住 |
| R5 | `clamp_pill_width(100) = 132`、`(180) = 180`、`(400) = 240` | §5.4 夹紧 |
| R6 | `restore_ring_geometry` 泛化后：`anchor.width=200` → 200x28；`anchor.width=28` → 28x28 | 兼容既有 `main.rs:2481-2524` |

真实桌面端验收路径（人工，Windows）：

| # | 步骤 | 期望 |
| --- | --- | --- |
| A1 | 主窗可见，首页选一条目标点「开始专注」 | 浮窗从隐藏变为可见，呈胶囊：左圆环在转、右侧目标文本 + 倒计时在跳 |
| A2 | 主窗内看右下角 | 出现倒计时浮标，秒数在动，位置在「新建任务」浮标之上、互不重叠 |
| A3 | 在首页圆环或胶囊倒计时上单击（< 250ms） | 首页圆环、胶囊与浮标倒计时同时冻结；胶囊徽标显示「暂停」，圆环悬停/聚焦时动作图标变播放 |
| A4 | 再单击一次圆环或胶囊倒计时 | 三处同时恢复跳动，剩余时间不含暂停时长 |
| A5 | 把专注时长改成 1 分钟并跑到期 | 系统 Toast 弹出**一次**（不是两次），胶囊自动切成「短休」并开始 5 分钟倒数 |
| A6 | 短休跑到期 | 胶囊与浮标显示「休息结束」，不自动开始下一轮 |
| A7 | 点「开始第 2 轮」 | 胶囊徽标显示第 2 轮 |
| A8 | 主窗点关闭（收进托盘） | 胶囊仍置顶显示（此时与非番茄钟模式的观感一致，但要注意 A1 已证明主窗可见时也显示） |
| A9 | 在首页圆环上按住 3 秒（期间出现危险色累计环）后松手 | 会话停止、不涨今日番茄数、不弹确认框；浮窗立即回到圆环规则：主窗可见则浮窗隐藏 |
| A10 | 重启应用 | 浮窗先闪一下圆环再回到胶囊；倒计时按真实时间续算，不重置 |
| A11 | 拖动胶囊到屏幕右边缘 | 宽度被夹在工作区内，不溢出 |
| A12 | 拖到副屏再切回 | 位置按 `monitor_name` 还原，宽高正确 |
| A13 | 隐私模式（禁用 storage） | 主窗浮标与番茄卡可用；浮窗不出现胶囊；无报错 |
| A14 | 手改 localStorage 成非法 JSON 并刷新 | 无白屏；番茄钟区域回到未开始；今日目标不受影响 |
| A15 | 在浮窗胶囊倒计时上按住 1 秒后松开 | 整颗胶囊自左向右灌水约三分之一后回退；会话不暂停也不停止 |
| A16 | 在浮窗胶囊倒计时上按住满 3 秒 | 灌水铺满后直接停止，不弹确认框，今日番茄数不变 |
| A17 | 在首页圆环上按住 1 秒后按 Esc | 累计环消失，会话保持原状态（运行或暂停） |

验收命令：

```
pnpm --filter @agentboard/web exec vitest run src/test/pomodoro.test.ts
pnpm --filter @agentboard/web exec vitest run src/test/pomodoroUi.test.tsx src/test/pomodoroFab.test.tsx src/test/pomodoroNotify.test.ts src/test/taskWidget.test.tsx
cargo test --manifest-path desktop/src-tauri/Cargo.toml
pnpm --filter @agentboard/web exec tsc --noEmit
corepack pnpm --config.verify-deps-before-run=false test:ci
```

## 9. UI 改动点

### 9.1 首页「今日目标」区

新增 `apps/web/src/components/pomodoro/PomodoroPanel.tsx`，在 `HomeDailyGoalSection.tsx:12-34` 的 section 内、`DailyGoalList`（`:26-33`）之前插入。三种形态：

| 会话状态 | 面板内容 | testid |
| --- | --- | --- |
| 无会话 | 目标下拉（只列今天可见且未完成的条目，含「未选择」占位）+「开始专注」按钮 + 齿轮（设置，固定在卡片首行右上角）+ 今日总番茄数 | `pomodoro-start`、`pomodoro-goal-select`、`pomodoro-settings-open`、`pomodoro-today-total` |
| `running` / `paused` | 无标题行（卡片里不出现「番茄钟」字样），左侧文本 + 右侧计时圆环（原型实测卡片高约 86px）：左侧 = 目标文本（快照，22px、650、line-height 1.3、letter-spacing -.1px，单行省略，带 `title`，可占约 474px）+ 轮次行（「第 N 轮 / 共 M 轮」与下一相位提示「完成后短休 5 分钟」，暂停时带「已暂停」标签）；右侧 = 64×64 计时圆环（环带 4px、内圈 56px，内嵌 `mm:ss` 15px/650 `tabular-nums` 始终可见，剩余进度由 `--p` 驱动进度弧）；28×28 齿轮按钮固定在卡片首行右上角（与未开始态位置一致，距卡片顶 11px、右边距 13px），不再与圆环垂直居中对齐。圆环交互：悬停或聚焦时时间渐隐、暂停/继续图标渐显；单击（< 250ms）切换暂停/继续；按住满 180ms 换停止图标并用 `--hold` 画危险色累计环；满 3000ms 直接停止，不弹确认、不涨番茄数；250ms 至 3000ms 之间松开只取消；Esc 或失焦取消。旧右栏三按钮（64×28 设置/暂停/停止）已删除 | `pomodoro-toggle`（圆环按钮）、`pomodoro-countdown`（圆环内时间）、`pomodoro-stop`（长按累计层）、`pomodoro-round`、`pomodoro-settings-open` |
| `awaiting` | 「休息结束」+「开始第 N 轮专注」按钮 + 停止 | `pomodoro-next-round`、`pomodoro-stop` |

设置入口用齿轮 popover（`PomodoroSettingsPopover.tsx`）：四个数字输入（专注/短休/长休分钟、每几轮长休）+ 恢复默认。改动只写 `settings`，不影响进行中相位（I9）。

### 9.2 今日目标每行

改 `DailyGoalList.tsx`（props `:8-16`、行组件 `:18-89`、删除按钮 `:78-86`）：

- props 新增三个**可选**字段，不传则行为完全不变（回看页不传，历史日期不能开专注）：
  ```ts
  onFocus?: (id: string) => void;
  focusCount?: (id: string) => number;
  focusDisabled?: (id: string) => boolean;
  ```
- 行内、删除按钮（`:78-86`）之前插入：
  - 今日番茄数徽标 `data-testid={`daily-goal-pomodoro-count-${entry.id}`}`，文案 `🍅 N`（`N === 0` 时显示 `0` 并弱化颜色）；
  - 「专注」按钮 `data-testid={`daily-goal-focus-${entry.id}`}`，`entry.done === true` 或 `focusDisabled(id)` 时 `disabled` 且 `title` 说明原因。
- 首页（`HomeDailyGoalSection.tsx:26-33`）与浮窗（`TaskWidgetWindow.tsx:308-315`）都传新 props；回看页不传。

### 9.3 浮窗收起态：胶囊

改 `TaskWidgetWindow.tsx:204-262` 与 `taskWidget.css`：

- `<main>` 增加 `data-compact-mode={pomodoroActive ? 'pill' : 'ring'}`（`pomodoroActive` 来自 hook 的 `session !== null`）。
- 胶囊态 DOM（`running` / `paused`）：外层 `div.task-widget-pill`（`position: relative; overflow: hidden; border-radius: 999px`）承载灌水层、两个子按钮与徽标，避免按钮套按钮：

```
div.task-widget-pill（外层：灌水层 + 两个子按钮 + 徽标）
  span.task-widget-pill-hold        灌水层，data-testid="task-widget-pill-hold"，--hold 驱动 scaleX
  button.task-widget-pill-open      data-testid="task-widget-expand"，只包圆环与目标文本
    [ring-outline + compact-count]  [目标文本（截断，task-widget-pill-goal）]
  button.task-widget-pill-timer     id="pill-timer"，data-testid="task-widget-pill-countdown"，只包时间与图标
    span.task-widget-pill-time      mm:ss，tabular-nums
    span.task-widget-pill-icon      绝对定位的暂停/继续/停止图标，不参与布局
  span.task-widget-pill-badge       第N轮 / 短休 / 长休 / 暂停 / 待开始
```

  - 左侧圆环仍用 `task-widget-ring-outline`（`:255-260`）与 `task-widget-compact-count`（`:261`），**testid 不动**，`data-complete` 语义不变（仍按已领取任务数）；
  - 目标文本 `data-testid="task-widget-pill-goal"`；倒计时按钮 `data-testid="task-widget-pill-countdown"`（时间与图标分两层，图标绝对定位叠在时间上，悬停换图标时胶囊宽度不跳）；
  - 徽标位（圆环里那个数字）在胶囊态额外显示轮次/相位文本，`data-testid="task-widget-pill-badge"`，取值 `第N轮` / `短休` / `长休` / `暂停` / `待开始`；
  - 胶囊倒计时与首页圆环共用同一套按住手势（§9.1）：悬停或键盘聚焦只让时间渐隐、暂停/继续图标渐显；单击（< 250ms）切换暂停/继续；按住满 180ms 换停止图标并启动灌水层（`--hold` 从 0 到 1 写在外层胶囊上，`scaleX` 自左向右铺满整颗胶囊，危险色 32% 叠层）；满 3000ms 直接停止，不弹确认、不涨番茄数；250ms 至 3000ms 之间松开只取消；Esc、失焦、`pointercancel` 取消。任一时刻只允许一个活动长按（同一状态机）；
  - `awaiting` 时倒计时区仍是非交互 `span`（无 `task-widget-pill-timer` 按钮、无手势、不灌水）；对照块与隐藏尺子 `#pill-ruler` 里的胶囊保持非交互标记。
- CSS 追加（不删任何既有选择器，`taskWidget.test.tsx:12` 会读源文件做断言）：

```css
.task-widget-pill {
  position: relative;
  overflow: hidden;
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  height: var(--widget-ring-size);      /* 28px，与圆环等高，避免视觉跳变 */
  padding: 0 8px 0 4px;
  border-radius: 999px;
  clip-path: none;                       /* 覆盖 :37 的 circle(50%) */
}
.task-widget-pill-open {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
}
.task-widget-pill-hold {
  position: absolute;
  inset: 0;
  transform-origin: left center;
  transform: scaleX(var(--hold, 0));     /* 自左向右灌满整颗胶囊 */
  background: color-mix(in srgb, var(--ab-del) 32%, transparent);
  opacity: 0;
}
.task-widget-pill.is-holding .task-widget-pill-hold { opacity: 1; }
.task-widget-pill-timer { position: relative; flex: 0 0 auto; display: inline-grid; place-items: center; }
.task-widget-pill-icon { position: absolute; inset: 0; display: grid; place-items: center; opacity: 0; }
.task-widget-pill-timer:hover .task-widget-pill-icon,
.task-widget-pill-timer:focus-visible .task-widget-pill-icon { opacity: 1; }
.task-widget-pill .task-widget-ring-outline {
  position: static;                      /* 覆盖 :46 的 inset: 3px */
  flex: 0 0 auto;
  width: 22px;
  height: 22px;
  margin: 3px;
}
```

- 宽度：用隐藏尺子 `span`（`position:absolute; visibility:hidden; white-space:nowrap`）测「圆环 + 目标文本 + `mm:ss` + 徽标 + padding」的自然宽，`useLayoutEffect` 里调 `invokeWidget('set_widget_compact', { compact: true, pillWidth })`。原型用 `getBoundingClientRect().width` 取亚像素值，`Math.ceil(natural) + 1` 后夹到 `[132, 240]`：`offsetWidth` 四舍五入会把内容需要的零点几像素让出去，未到 240px 上限就触发省略号。原型实测（含徽标）：短目标「写周报」165px、常规「写周报大纲」189px、超长 240px；暂停态徽标换「暂停」后短 159px、常规 183px、超长 240px。132px 是夹紧下限，不是典型短目标的自然宽（圆环 28px + 徽标 + 5 字符倒计时 + 内边距已占约 150px）。目标文本变化（不可能，是快照）或徽标文字变化时重测；倒计时固定 5 字符宽（`tabular-nums` + 补零），位数变化不改变宽度。

### 9.4 浮窗展开态顶部

改 `TaskWidgetWindow.tsx:293-316`，在 `task-widget-daily-goal` 区（`:294-316`）之前插入 `pomodoro-strip`：

- 有会话：一行紧凑条，目标文本（截断）+ `mm:ss` + 轮次 + 暂停/继续/停止三个小按钮；
- 无会话：一行紧凑条，目标下拉 + 「开始专注」按钮（与首页同一个 `PomodoroPanel` 的 `compact` 变体，复用组件只切换密度类名）。
- 展开态其余布局不动；展开高度仍由 `:153-167` 的 ResizeObserver 上报，`MAX_HEIGHT=700` 不变。番茄条把内容高度顶高约 36px，属预期。

### 9.5 应用内倒计时浮标

新增 `apps/web/src/components/pomodoro/PomodoroFab.tsx`，挂载在 `App.tsx:224-227` 同级（`ToastProvider` 内，`App.tsx:229`）：

- 仅在 `session !== null` 时渲染（决策 10 + 默认假设）。
- 位置：`fixed bottom-[144px] right-6 z-40 size-12 rounded-full`。既有浮标占位：`chat-fab`（`bottom-6`，24..72px）、`chat-task-fab`（`bottom-[84px]`，84..132px），本浮标占 144..192px，三者不重叠。
- 视觉：外层 48px 实心圆与另两个浮标同款（`--ab-card` 底 + 1px `--ab-hairline` 边框 + `--shadow-fab`，hover 换 `--ab-raised`）；进度圆环内嵌在浮标内部（`conic-gradient` 按 `remaining / durationMs` 画弧，`inset: 4px`，`reduced-motion` 下退化为纯色边框），中心 32px 内圈承载 `mm:ss`（`text-[10px] tabular-nums`，`awaiting` 的「待开始」降到 9px 保证不裁切）。
- 点击行为见 U4（默认 `useNavStore.getState().setView('home')`）。
- 与「会话」浮窗的关系见 U5（默认：会话面板打开时不渲染）。

### 9.6 通知与降级

见 §11。

## 10. 原生侧改动（满足 RULE-3）

### 10.1 `ShellState` 新增活动标记

`main.rs:203-220` 的 `ShellState` 增加字段：

```rust
/// 番茄钟模式镜像：由 web 侧 set_pomodoro_active 写入，只影响浮窗显隐判定。
pomodoro_active: AtomicBool,
```

`app.manage(ShellState{...})`（`main.rs:2070-2089`）里初始化 `AtomicBool::new(false)`。

### 10.2 新增 Tauri 命令 `set_pomodoro_active`

```rust
#[tauri::command]
fn set_pomodoro_active(app: AppHandle, active: bool) -> Result<(), String> {
    app.state::<ShellState>().pomodoro_active.store(active, Ordering::SeqCst);
    sync_task_widget_visibility(&app);
    Ok(())
}
```

- 在 `invoke_handler`（`main.rs:2015-2040`）里，紧跟 `:2019` 的 `set_widget_compact` 之后注册。
- 幂等：重复写同一值只会多跑一次 `sync_task_widget_visibility`，无副作用。
- 不做「值没变就跳过」的优化：多跑一次的代价是读几个窗口状态，比引入「值变没变」的判断分支更简单。

### 10.3 显隐判定提取纯函数

`main.rs:1767-1774` 改为：

```rust
/// 浮窗显隐判定（纯函数，便于单测）。
/// 番茄钟模式（决策 7）：无视主窗状态一律显示；
/// 非番茄钟模式：沿用原规则，仅主窗不可见或最小化时显示。
fn task_widget_visible(
    boot_ok: bool,
    quitting: bool,
    pomodoro_active: bool,
    main_visible: bool,
    main_minimized: bool,
) -> bool {
    boot_ok && !quitting && (pomodoro_active || !main_visible || main_minimized)
}

fn should_show_task_widget(app: &AppHandle) -> bool {
    let state = app.state::<ShellState>();
    let (visible, minimized) = match app.get_webview_window(MAIN_WINDOW) {
        Some(main) => (
            main.is_visible().unwrap_or(false),
            main.is_minimized().unwrap_or(false),
        ),
        // 主窗不存在（重建中）：映射为「可见」，非番茄钟模式因此不显示浮窗，与旧行为一致。
        None => (true, false),
    };
    task_widget_visible(
        state.boot.boot_ok.load(Ordering::SeqCst),
        state.quitting.load(Ordering::SeqCst),
        state.pomodoro_active.load(Ordering::SeqCst),
        visible,
        minimized,
    )
}
```

`sync_task_widget_visibility`（`main.rs:1776-1806`）不改结构，只继续用 `should_show_task_widget`。既有 7 个调用点（`:297`、`:1141`、`:1281`、`:1584`、`:1587`、`:1799`、`:1933`）全部保留，新增的 1 个调用点在 `set_pomodoro_active` 内部。

`None => (true, false)` 是保持旧行为的唯一口径：旧逻辑 `is_some_and(...)` 对主窗不存在返回 false（不显示浮窗），映射为「可见」后非番茄钟模式的 `!main_visible || main_minimized` 为 false，结果一致。该分支由 R1 的「主窗不存在」用例覆盖。

### 10.4 扩展 `set_widget_compact` 支持胶囊宽度

`main.rs:1808-1839` 签名增加可选 `pill_width: Option<u32>`：

```rust
#[tauri::command]
fn set_widget_compact(
    app: AppHandle,
    window: WebviewWindow,
    compact: bool,
    height: Option<u32>,
    pill_width: Option<u32>,
) -> Result<(), String>
```

收起分支（`:1821-1825`）：

```rust
if compact {
    if let Some(anchor) = store.compact_anchor.lock().unwrap().take() {
        restore_ring_geometry(&mut geometry, &anchor);
    }
    let width = clamp_pill_width(pill_width).unwrap_or(TASK_WIDGET_RING_SIZE);
    geometry.width = width;
    geometry.height = TASK_WIDGET_RING_SIZE;
}
```

展开分支额外把当前宽度记入 anchor（`TaskWidgetAnchor` 增加 `width: f64`，`main.rs:99-104`）：

```rust
*anchor = Some(TaskWidgetAnchor {
    monitor_name: geometry.monitor_name.clone(),
    x: geometry.x,
    y: geometry.y,
    width: geometry.width,   // 新增：展开前是圆环还是胶囊
});
```

`restore_ring_geometry`（`:1841-1850`）泛化为按 anchor 宽度还原：

```rust
geometry.width = anchor.width.max(TASK_WIDGET_RING_SIZE).min(TASK_WIDGET_PILL_MAX_WIDTH);
geometry.height = TASK_WIDGET_RING_SIZE;
```

新增常量（`main.rs:51-55` 区域）：

```rust
const TASK_WIDGET_PILL_MIN_WIDTH: f64 = 132.0;
const TASK_WIDGET_PILL_MAX_WIDTH: f64 = 240.0;
const TASK_WIDGET_PILL_HEIGHT: f64 = 28.0;   // 与 RING_SIZE 同值，语义分开
```

`clamp_pill_width`：

```rust
fn clamp_pill_width(width: Option<u32>) -> Option<f64> {
    width.map(|w| f64::from(w).clamp(TASK_WIDGET_PILL_MIN_WIDTH, TASK_WIDGET_PILL_MAX_WIDTH))
}
```

**兼容性**：`pill_width` 为 `Option`，既有调用 `set_widget_compact({compact:true})`（`TaskWidgetWindow.tsx:184`、`:194`）不传该字段时，宽度回落到 `TASK_WIDGET_RING_SIZE`，与当前行为完全一致。`taskWidget.test.tsx:263`/`:273` 断言 `{ compact: true }` 的调用形态不变（Tauri 会补 `null`，但 mock 层看到的是调用参数对象，测试断言的是前端传参，无需改）。

**注意**：`set_widget_compact` 的现有测试断言 `invoke` 的参数对象只含 `{compact, height}`。新增可选字段时前端**不得**在圆环态传 `pillWidth`（传 `undefined` 与不传在 mock 断言里不等价），否则 `:263`/`:273` 会红。实现规则：只有 `pomodoroActive` 时才构造带 `pillWidth` 的参数字面量。

### 10.5 `restore_task_widget_geometry` 不改

`main.rs:1655-1695` 保持强制 28x28（`:1683-1687`）。重启后先圆环后胶囊的过渡是已知且可接受的行为（§7.3）。

### 10.6 权限与 capability

新增 `desktop/src-tauri/permissions/pomodoro.toml`：

```toml
[[permission]]
identifier = "allow-set-pomodoro-active"
description = "允许 web 侧（主窗与任务浮窗）上报番茄钟模式开关"
commands.allow = ["set_pomodoro_active"]
```

`capabilities/task-widget.json`（`:9-14`）追加两项：

```json
"notification:default",
"allow-set-pomodoro-active"
```

`capabilities/decision-notifications.json`（`:9-19`）追加一项：

```json
"allow-set-pomodoro-active"
```

理由：`set_pomodoro_active` 需要主窗（首页开始专注）与浮窗（浮窗内也能开始）都能调用。`notification:default` 需要浮窗，因为「第一个发现相位到期的窗口」可能是浮窗（`decision-notifications.json:11` 目前只给 `main`）。

端口说明：主窗 capability remote 固定 `http://127.0.0.1:8787`（`decision-notifications.json:7`），浮窗是 `http://127.0.0.1:*`（`task-widget.json:7`）。若用户改了 `config.json` 的端口，主窗的 `notification:default` 与 `allow-set-pomodoro-active` 会失效。这是既有问题（`notification:default` 已在承担同样风险），本次不扩大范围，记录为 U 项。

### 10.7 RULE-3 接线证据

`AGENTS.md:21-23` 要求新增能力必须证明外部可触达。`set_pomodoro_active` 与 `set_widget_compact` 的 `pillWidth` 不是 REST/WS/ticker/CLI/迁移，但仍需接线证明：

1. **web 侧真实调用点**：`usePomodoro.ts` 里 `useEffect` 监听 `session !== null` 的变化，调 `invokeWidget('set_pomodoro_active', { active })`（浮窗侧）与 `invokeShell(...)`（主窗侧，同一个 `__TAURI_INTERNALS__.invoke`）。
2. **权限放行证据**：`permissions/pomodoro.toml` 存在且被两个 capability 引用；否则命令会被 ACL 拒绝（先例注释 `main.rs:2011-2013`）。
3. **单测覆盖**：R1-R6 覆盖纯函数判定与夹紧；组件测试覆盖 web 侧实际调用参数。
4. **真机验收**：A1（主窗可见时浮窗显示）、A9（停止后浮窗回到旧规则）证明命令端到端生效。

缺任一项都不算完成（不得 `kb done`）。

## 11. 通知与降级

### 11.1 通知归属

「第一个发现相位结束并持有锁推进成功的窗口」发通知。由 §6.4 的原子 mutate 保证跨窗只发一次。

### 11.2 通道选择

新增 `apps/web/src/components/pomodoro/notifyPhase.ts`，直接复用 `apps/web/src/components/decisions/notify.ts` 已导出的 `notificationChannel()`（`:28-32`）、`isNotificationGranted()`（`:35-48`）、`requestNotificationPermission()`（`:54-72`），不复制实现：

| 通道 | 条件 | 行为 |
| --- | --- | --- |
| `tauri` | 有 `__TAURI_INTERNALS__` | `invoke('plugin:notification|notify', {options:{title,body}})`（与 `notify.ts:90-92` 同形态）；未授权回 `inapp` |
| `web` | 无壳且有 `window.Notification` 且 `permission === 'granted'` | `new Notification(title, {body, tag: 'pomodoro-'+sessionId})`；`onclick` 里 `window.focus()` |
| `inapp` | 其余 | 主窗 `useToast().success(body)`；浮窗 `postToastToOtherWindows(body)`（`toast.tsx:34`） |

### 11.3 文案

| 事件 | 标题 | 正文 | 应用内 fallback |
| --- | --- | --- | --- |
| 专注结束（T5） | `第 N 轮专注完成` | `休息一下：短休 5 分钟`（长休时 `长休 15 分钟`） | `第 N 轮专注完成，开始短休 5 分钟` |
| 休息结束（T6） | 不发（默认，见 U1） | 不发 | `休息结束，随时开始第 N 轮` |

时长数字从 `store.settings` 取，不在文案里写死。

### 11.4 权限申请时机

`requestNotificationPermission` 的注释（`notify.ts:50-53`）写明 Web Notification 必须由用户手势调用。因此：

- 用户点「开始专注」时，若 `notificationChannel() === 'web'` 且 `Notification.permission === 'default'`，先 `await requestNotificationPermission()` 再开始会话；
- `tauri` 通道同样在这一次点击里申请（Tauri 无手势限制，但放在同一处更简单）；
- 拒绝则永不再问（不弹二次请求），后续一律走 `inapp`。

### 11.5 不做的事

- 不做「休息结束」提示音（休息结束仍按 U1 静默，只发应用内提示）。
- 不做通知点击跳转（除了 `web` 通道的 `window.focus()`）。
- 不用 Rust 侧 `notify_user`（`main.rs:186-192`）：那是给「窗口已消失，用户需要一句解释」用的，且会写 tray tooltip；番茄钟是周期性事件，写 tooltip 会污染托盘状态。

### 11.6 休息提示音（卡 67a7af12，2026-12-25 追加）

原 §11.5「不做声音」的决策被本节推翻：用户要求进入任意休息态都有声音提醒，并可配置。

#### 触发

- 触发点：`focusEnded` 通知，即专注结束进入 `shortBreak` 或 `longBreak`（含第 N 轮长休循环）。
- 不触发：`breakEnded`（休息结束仍按 U1 只发应用内提示）。
- 位置：`components/pomodoro/notifyPhase.ts` 的 `dispatchPomodoroNotice` 内部。通知消费方
  （主窗 `PomodoroFab.tsx`、浮窗 `TaskWidgetWindow.tsx`）都不改。

「任意休息状态」的路径覆盖（会话相位只有三处赋值：`startFocus` / `advancePhase` / `startNextFocus`）：

| 路径 | 产出通知 | 是否发声 |
| --- | --- | --- |
| focus → shortBreak（第 1 到 N-1 轮） | `focusEnded` | 是 |
| focus → longBreak（第 N 轮到顶） | `focusEnded` | 是 |
| longBreak → focus（轮次归 1） | 无通知 | 否 |
| shortBreak → focus（轮次 +1） | 无通知 | 否 |
| shortBreak / longBreak 结束 | `breakEnded` | 否 |

实查结论：不存在「手动跳过专注直接进休息」的入口 —— `startFocus` 永远开 `focus` 相位，
进休息只有 `advancePhase` 的 focus 分支一条路径，因此上表覆盖了全部可能。

#### 声音实现

- WebAudio 合成（`components/pomodoro/pomodoroSound.ts`），不引入二进制音频资源：
  零包体、无许可问题、跨端一致；音色是电子合成音。
- 音色目录在 `lib/pomodoro.ts` 的 `POMODORO_SOUNDS`：叮咚 / 钟声 / 短哔 / 水滴 / 柔波，
  每个音色是「波形 + 频率 + 包络」参数。

#### 设置

`PomodoroSettings` 新增三个字段（老 localStorage 数据由 `normalizeSettings` 逐字段回落默认）：

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `soundEnabled` | `true` | 提示音开关 |
| `soundId` | `'chime'` | 音色 id |
| `soundVolume` | `60` | 音量 0-100，0 为静音 |

设置在 `PomodoroSettingsPopover` 里暴露：开关、音色下拉、音量滑杆、试听按钮。

默认值由用户拍板（2026-12-25）：默认音色 `chime` 叮咚，默认音量 60%。

资源落点由用户拍板（2026-12-25）：WebAudio 合成，不在 `apps/web/public` 放音频文件。
代价是电子合成音观感不如真实采样音色，换来零包体、无许可风险、跨端一致。

未拍板的项按现状实现并可在设置里调整：休息结束不发声（保持 U1）、免打扰时段本次不做
（仓库内无既有勿扰实现）、双窗抢权由先到者发声。

#### 自动播放限制与降级

- 浏览器自动播放策略要求用户手势：`usePomodoro` 在「开始专注」手势里调用
  `bindPomodoroAudioUnlock()`，建 AudioContext 并 resume；设置弹层的「试听」也是手势。
- 无手势且上下文被挂起 → 播放返回 `blocked`，此时追加一条应用内提示告诉用户去设置里试听解锁。
- 浏览器没有 WebAudio → 返回 `unsupported`，追加应用内提示。
- 两种降级都不静默。

#### 跨窗去重

主窗与任务浮窗可能消费同一条 notice（id = `phaseKey`）。现有的 `consumePomodoroNotice`
去重是「每窗口各自」的，声音必须跨窗只响一次：

- 优先 `navigator.locks`（Chromium / WebView2 支持）按 notice id 加锁，锁内检查本地 claim 记录，
  严格互斥。
- 无 Web Locks 时退到 localStorage 的 claim 记录（按 notice id 分键，含写入者 owner）：
  已有记录即落败；并发抢同一条时后写者覆盖记录，沉降后回读，只有一方仍是 owner → 恰好一个赢家。
- 存储完全不可用（隐私模式）时退化为窗口内去重。

## 12. 测试计划与验收

### 12.1 分层

| 层 | 文件 | 覆盖 |
| --- | --- | --- |
| 纯函数 | `apps/web/src/test/pomodoro.test.ts` | P1-P27（状态机、幂等、夹紧、解析、裁剪、格式化、宽度） |
| 组件 | `apps/web/src/test/pomodoroUi.test.tsx` | 首页番茄卡三形态、每行按钮与计数、假时钟跳秒 |
| 组件 | `apps/web/src/test/taskWidget.test.tsx`（追加） | 胶囊渲染、`pillWidth` 传参、圆环态不传 `pillWidth`、展开态番茄条 |
| 组件 | `apps/web/src/test/pomodoroFab.test.tsx` | 浮标显隐、点击导航、与会话面板避让 |
| 单元 | `apps/web/src/test/pomodoroNotify.test.ts` | 三通道选择与降级、通知只发一次 |
| 单元 | `apps/web/src/test/pomodoroSound.test.ts`（卡 67a7af12） | 声音合成、进入休息态各路径发声、跨窗只响一次、失败降级可见、老数据升级 |
| Rust | `main.rs` `#[cfg(test)]`（`:2313` 起） | R1-R6 |
| 人工 | §8 的 A1-A14 | 真机端到端 |

### 12.2 整体验收标准

- 上述五条验收命令全绿（含 `tsc --noEmit` 与全量 `test:ci`）。
- A1 到 A14 全部通过，且逐条在卡面留操作步骤、期望、实际，附截图或窗口快照（可参照 `main.rs:1876-1953` 的 `--probe-tray-ms` / `--probe-out` / `window_snapshot` 探针先例，必要时新增 `--probe-pomodoro-ms` 自动验证「主窗可见时浮窗可见」）。
- 番茄数正确性：跑满 4 轮，目标条目显示 4，第 4 轮后进长休；长休结束后下一轮显示第 1 轮。
- 跨窗正确性：主窗与浮窗倒计时差 ≤ 1 秒；只有一条 Toast。
- 回滚可验证：单独 revert 前端卡后，浮窗行为回到旧规则，无报错（见 §13）。

### 12.3 破坏性检查

- `taskWidget.test.tsx` 既有 100% 用例必须保持绿，特别是 `:235-287` 的 `set_widget_compact` 参数断言与 28x28 几何断言。
- `dailyGoal.test.ts` 全部用例保持绿（`DailyGoalList` props 只加可选字段）。
- `homeView.test.tsx` 的 `home-daily-goal` 断言保持绿（番茄卡是新增子元素，不改既有 testid）。
- `node scripts/check-docs-taxonomy.mjs`：本文档已登记于 `Docs/INDEX.md` 第 3 节（索引覆盖不再报「新增文档缺索引行」，判定位置 `scripts/check-docs-taxonomy.mjs:150`）。

## 13. 回滚方案

- **纯前端回滚（最常见）**：revert 引入番茄钟的提交。`localStorage` 里 `agentboard.home.pomodoro.v1` 残留无副作用（旧代码不读）。用户如需彻底清理，手动清 key，不做自动删除（与 `design-daily-goal.md:249` 同口径）。
- **原生命令兼容**：`set_pomodoro_active` 与 `set_widget_compact` 的 `pillWidth` 都是**新增**，旧前端不会调用新命令、不会传新字段。所以「前端回滚 + 原生保留」是安全的（原生 `pomodoro_active` 永远是 false，浮窗回到旧规则）。
- **原生回滚**：必须与前端同批回滚。若只回滚原生而保留前端，`invoke` 会因 ACL 拒绝而失败，但 `invokeWidget`（`TaskWidgetWindow.tsx:42-48`）已 `catch` 并 `console.error`，主窗侧需同样包 `try/catch`，表现为「浮窗不置顶」而不是崩溃。
- **不动的东西**：`always_on_top(true)`（`main.rs:1746`）、`restore_task_widget_geometry` 的 28x28 强制（`:1683-1687`）、既有 7 个 `sync_task_widget_visibility` 调用点、`TaskWidgetAnchor` 的 `monitor_name/x/y` 语义。回滚不涉及这些。
- **数据**：`focusCounts` 只是本机计数，回滚即不可见，不需要迁移或备份。

## 14. 拆卡建议（供 lead 建卡，本设计不建卡）

依赖图：

```
卡1（纯函数与存储）─┬─> 卡2（共享 hook）─┬─> 卡4（首页与列表 UI）──> 卡5（浮窗胶囊与展开态）
                     └─> 卡3（原生侧）────┴─> 卡6（应用内浮标与通知）
卡3 ──> 卡5（pillWidth 命令）、卡3 ──> 卡6（set_pomodoro_active 命令）
```

| 卡 | 标题 | 可写路径 | 验收命令 | 不做什么 |
| --- | --- | --- | --- | --- |
| 1 | 番茄钟纯函数与存储 | `apps/web/src/lib/pomodoro.ts`、`apps/web/src/test/pomodoro.test.ts` | `pnpm --filter @agentboard/web exec vitest run src/test/pomodoro.test.ts`；`pnpm --filter @agentboard/web exec tsc --noEmit` | 不写任何 UI；不建 hook；不动任何既有文件 |
| 2 | 番茄钟共享状态 hook | `apps/web/src/components/pomodoro/usePomodoro.ts`、`apps/web/src/test/pomodoroHook.test.ts` | 同上（本卡测试文件）；`tsc --noEmit` | 不写 UI 组件；不改 `useDailyGoals.ts`；不调原生命令 |
| 3 | 原生侧活动标记与胶囊几何 | `desktop/src-tauri/src/main.rs`、`desktop/src-tauri/permissions/pomodoro.toml`、`desktop/src-tauri/capabilities/task-widget.json`、`desktop/src-tauri/capabilities/decision-notifications.json` | `cargo test --manifest-path desktop/src-tauri/Cargo.toml`（R1-R6 全绿，既有几何测试全绿） | 不改窗口属性（`always_on_top` 等）；不改 `restore_task_widget_geometry` 的 28x28；不改既有 `sync_task_widget_visibility` 调用点 |
| 4 | 首页番茄卡与今日目标行 | `apps/web/src/components/pomodoro/PomodoroPanel.tsx`、`apps/web/src/components/pomodoro/PomodoroSettingsPopover.tsx`、`apps/web/src/components/home/HomeDailyGoalSection.tsx`、`apps/web/src/components/dailyGoal/DailyGoalList.tsx`、`apps/web/src/test/pomodoroUi.test.tsx`、`apps/web/src/components/dailyGoal/DailyGoalList.test.tsx` | `pnpm --filter @agentboard/web exec vitest run src/test/pomodoroUi.test.tsx src/components/dailyGoal/DailyGoalList.test.tsx src/test/homeView.test.tsx`；`tsc --noEmit` | 不改 `TaskWidgetWindow.tsx`（浮窗侧传 props 由卡5 做）；不动回看页；`DailyGoalList` 新 props 必须全部可选 |
| 5 | 浮窗胶囊与展开态番茄条 | `apps/web/src/components/taskWidget/TaskWidgetWindow.tsx`、`apps/web/src/components/taskWidget/taskWidget.css`、`apps/web/src/test/taskWidget.test.tsx` | `pnpm --filter @agentboard/web exec vitest run src/test/taskWidget.test.tsx` | 不改圆环的 `data-complete` 语义与两个既有 testid；圆环态不得传 `pillWidth`；不动 `main.rs` |
| 6 | 应用内浮标与阶段通知 | `apps/web/src/components/pomodoro/PomodoroFab.tsx`、`apps/web/src/components/pomodoro/notifyPhase.ts`、`apps/web/src/App.tsx`、`apps/web/src/state/navStore.ts`（或新增 `overlayStore.ts`）、`apps/web/src/test/pomodoroFab.test.tsx`、`apps/web/src/test/pomodoroNotify.test.ts` | 本卡两个测试文件；`apps/web/src/test/shortcuts.test.tsx`（导航回归）；`tsc --noEmit` | 不改 `FloatingChat.tsx` 的既有浮标位置；不动 `App.tsx` 的其他挂载；不改 `decisions/notify.ts` |

串行与冲突说明（RULE-2）：

- 卡1 是卡2 的前置；卡2 是卡4/5/6 的前置。
- 卡3 与卡4 无文件交集，可并行；卡5、卡6 需要卡3 的命令存在（否则 `invoke` 报错但会被 `catch`，功能缺失），按 blocks 边串行。
- 卡4 必须先合入 `DailyGoalList` 的可选 props，卡5 才能在 `TaskWidgetWindow.tsx:308-315` 传新 props。**卡4 blocks 卡5**。
- 卡6 改 `App.tsx:224-227` 区域，与其它卡无交集。

## 15. 原型要点（供下一步 HTML 原型）

原型要能演示下面 7 组界面与状态，每组都要有「可点击切换」，不能只出静态图：

1. **首页未开始**：今日目标区里番茄卡显示「未选择目标」下拉 + 「开始专注」+ 齿轮 + 今日总番茄数；下方目标列表每行右侧有「专注」按钮与 `🍅 0`。
2. **首页进行中**：番茄卡不再出现「番茄钟」标题，也不再有右栏按钮排：左侧目标文本（22px/650/1.3，单行省略，可占约 474px）+ 轮次行（「第 1 轮 / 共 4 轮」与「完成后短休 5 分钟」）；右侧 64×64 计时圆环（环带 4px、内圈 56px，内嵌 15px/650 `tabular-nums` 的 `24:59`，要真的跳秒，剩余进度由 `--p` 驱动进度弧），28×28 齿轮固定在卡片首行右上角（与未开始态位置一致，距卡片顶 11px、右边距 13px，不再与圆环垂直居中对齐）；圆环悬停或聚焦时时间渐隐、暂停图标渐显，单击切换暂停，按住 180ms 露出停止图标与危险色累计环，满 3 秒直接停止（不弹确认）；卡片高约 86px；目标列表中该行高亮且「专注」按钮变成「进行中」禁用态。
3. **首页暂停**：倒计时冻结，圆环内时间不变、动作图标换成播放图标（单击即继续），卡片边框与底色强调并出现「已暂停」标签。
4. **首页休息结束（awaiting）**：番茄卡显示「休息结束」+「开始第 2 轮专注」+ 停止；目标行显示 `🍅 1`。
5. **浮窗收起态圆环 vs 胶囊对照**：同一屏左右并列。左：28px 圆环（转圈 + 数字）。右：胶囊（左圆环 + `写周报大纲` + `24:59` + 徽标），演示超长目标截断到 240px 上限；实测宽度短目标「写周报」165px、常规「写周报大纲」189px，暂停态 159px / 183px，132px 只是夹紧下限。番茄钟模式下的胶囊倒计时可交互：悬停或聚焦时时间渐隐、暂停或继续图标渐显，单击切换暂停/继续，按住 180ms 后整颗胶囊自左向右灌水（危险色叠层），满 3 秒直接停止且不弹确认，提前松开只取消；`awaiting` 时倒计时不可交互。
6. **浮窗展开态**：顶部出现番茄条（进行中：目标 + `24:59` + 三个小按钮；未开始：下拉 + 开始按钮），下方仍是今日目标区与任务分组；右上角收起按钮回胶囊。
7. **主窗右下三个浮标叠放**：`会话`（bottom 24）、`创建任务`（bottom 84）、`番茄钟倒计时`（bottom 144，48px 实心圆与另两个同款，进度圆环内嵌在圆内，中心 32px 内圈显示 `24:59`）；再演示点开「会话」面板时番茄浮标隐藏。

另外原型要演示 3 个「可见规则」状态切换（这是本设计最容易做错的地方）：主窗可见 + 无会话 → 无浮窗；主窗可见 + 有会话 → 胶囊浮窗显示；主窗最小化 + 有会话 → 仍显示胶囊。

## 16. 未决问题（报 lead，由 lead 决定是否问用户）

| # | 问题 | 默认（未否决即采用） | 备选 |
| --- | --- | --- | --- |
| U1 | 休息结束（T6）是否也发系统通知 | **不发**，只做应用内提示（决策 4 的「休息结束等用户手动开始」不需要打断） | 与专注结束同样发 Toast |
| U2 | `awaiting` 态胶囊右侧显示什么 | 显示 `休息结束`（不显示 `00:00`），徽标显示 `待开始` | 显示 `00:00` |
| U3 | `paused` 态胶囊是否显示冻结的 `mm:ss` | **显示**冻结值 + 徽标 `暂停` | 只显示徽标不显示时间 |
| U4 | 应用内浮标点击行为 | `setView('home')` 切到首页 | 切首页并滚动到番茄卡；或展开浮窗面板；或不响应 |
| U5 | 「会话」浮窗面板打开时番茄浮标是否避让 | **不渲染**（面板 `bottom-6` 高 600px 会完全盖住浮标）。需要 `navStore` 增加一个不持久化的 `floatingChatOpen` 字段，或新增 `overlayStore` | 不避让（被面板盖住即可） |
| U6 | 设置入口位置 | 首页番茄卡内齿轮 popover | 进 `SettingsDialog` |
| U7 | 是否允许同时存在多个会话 | **不允许**，全局唯一 `session`（本设计如此） | 每目标一个会话 |
| U8 | 专注结束进休息是否需要确认 | **不需要**，自动进休息（决策 4） | 弹确认 |
| U9 | 「停止」是否二次确认 | 展开条与弹层上的停止按钮：专注进行中（`phase==='focus'`）需确认，避免误点丢番茄；休息/`awaiting` 不确认。首页圆环与浮窗胶囊倒计时是长按 3 秒停止（§9.1、§9.3），本身已是高成本动作，长按满即直接停止，不再弹确认 | 一律确认；一律不确认 |
| U10 | 会话中目标被勾选完成 | 会话继续，番茄照常记到该 `goalId`，胶囊显示快照文本（§4.2 已定） | 自动停止会话 |
| U11 | 目标删除后的计数残留 | 保留到 60 天裁剪，不主动清理 | 删除目标时同步删计数 |
| U12 | macOS 是否纳入验收 | **不纳入**。`sync_task_widget_visibility` 有 `cfg!(target_os = "windows")` 守卫（`main.rs:1777-1779`），所以 macOS 上番茄钟只有主窗内浮标与页面内提示，没有胶囊浮窗。若纳入需要先解决 macOS 浮窗的既有缺失（超出本设计范围） | 纳入，并补齐 macOS 浮窗 |
| U13 | 浏览器版（非桌面壳）是否有胶囊 | **没有**。浏览器版只有主窗浮标 + 页面内提示 | 用独立弹出窗口模拟 |
| U14 | 是否需要键盘快捷键（开始/暂停） | **不做**，避免与既有快捷键冲突（`apps/web/src/lib/shortcuts.ts`） | 加 `Ctrl+Alt+P` |
| U15 | 番茄卡是否显示「今日总番茄数」 | 显示，等于今日可见目标条目计数之和 | 不显示 |
| U16 | 主窗 capability 的 remote 端口硬编码 8787（`decision-notifications.json:7`）在改端口时会让通知与 `set_pomodoro_active` 失效 | 沿用现状，不扩大范围；若真遇到改端口场景，单独开卡把 remote 改成 `http://127.0.0.1:*` | 本设计内一并改 |

---

定稿记录：2026-12-16 用户确认原型其余部分均通过，批准整体设计并按 U1-U16 默认口径实施；附加一项调整：首页专注态设置齿轮位置与未开始态保持一致，其余按本文档执行。
