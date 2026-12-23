# 首页与浮窗共用完整今日目标面板
状态：设计已批准（用户于 2026-12-22 确认方案 A，并要求保留浮窗外壳收起能力）。本文不包含产品实现。

## 1. 意图
用户已选择方案 A：任务浮窗不再各自拼一套今日目标面板，直接复用首页同一张目标卡的组件。这样标题、按钮、专注块、添加栏、列表和样式只有一个来源，避免首页与浮窗再次分叉。

当前 `HomeDailyGoalSection` 同时负责数据 hook、卡片 JSX、首页专属飞行动画与导航；它不能原样塞入 `/task-widget`，否则浮窗会操作自己的路由，且将首页 DOM 动画逻辑一并带入。因此抽取完整、由 props 驱动的 `TodayGoalPanel`，由首页和浮窗宿主共同渲染。

## 2. 用户已确认的目标
1. 首页与浮窗使用同一个今日目标面板组件，不保留第二套面板结构。
2. 浮窗里的日历入口点击后唤醒、显示并聚焦主窗口，进入主窗口首页的目标日历 `/daily-goal/calendar`。
3. 展开态浮窗背景不透明；收起态圆环与番茄钟胶囊仍保持透明。
4. 浮窗显示和首页同一套番茄钟设置、目标行启动入口和专注状态；移除浮窗专属的 idle 目标下拉启动条。

## 3. 显式收起按钮
保留原有一键「收起为胶囊」能力，但不把按钮放进共享面板。按钮由浮窗外壳独立工具条承载，固定在目标卡滚动区之外；工具条需要占实际布局空间，不遮挡共享卡片头部，目标很多或工作区较矮时仍可见。Esc、鼠标离开 1.5 秒后的自动收起、原生隐藏等既有路径也全部保留。首页不显示此按钮。

## 4. 现有事实与边界
### 4.1 组件与状态
- 首页在 `apps/web/src/components/home/HomeDailyGoalSection.tsx:57-243` 自行组合头部、番茄钟专注块、`DailyGoalList`，并持有 `useDailyGoals`、`usePomodoro`、`useFocusFlight` 状态。
- 浮窗在 `apps/web/src/components/taskWidget/TaskWidgetWindow.tsx:491-584` 自行拼目标区头部、收起按钮、idle `pomodoro-strip`，只共用 `PomodoroFocusBlock` 与 `DailyGoalList`。
- 两个窗口分别挂载自己的 hooks；跨窗口数据同步仍走既有 daily goal / pomodoro 存储与事件，不新增产品数据源。
- 共享列表已统一 `compact` 密度。目标卡不能在 `taskWidget.css` 另写第三份行尺寸或头部规则。

### 4.2 专注飞行动画
- 首页 `useFocusFlight` 使用当前 WebView 内目标行和专注区 DOM 坐标（`HomeDailyGoalSection.tsx:83-150`、`useFocusFlight.ts`）。浮窗当前不运行它。
- 「共用整张面板」意味着首页与浮窗的开始专注动作和结果一致，包含同一套往返飞行动画。将现有 `useFocusFlight` 接线并入共享 `TodayGoalPanel`，不复制第二套动画实现。每个 WebView 只读取本窗口 DOM 坐标，在本窗口局部执行飞行动画；不跨 WebView 访问 DOM。
- 共用组件接收起专注动作。点击目标行启动后，共享面板先在本窗口捕获 source rect，再启动番茄会话并按现有 hook 驱动入场飞行；结束会话时共享面板从专注区飞回本窗口目标行。Reduced-motion 沿用现有立即收束行为。
- 若现有动画对浮窗透明背景、ResizeObserver 或小屏裁切有副作用，必须在方案 A 范围内调同一组件/动画实现；不得以静默关闭浮窗动画或留两套行为绕过一致性要求。

### 4.3 路由与跨窗口导航
- `/task-widget` 与主窗口是同一 SPA 的不同 WebView 路由，但各自有独立的 Router 和 Zustand `navStore`。直接从浮窗调用 `setView('dailyGoalCalendar')` 会影响浮窗自身路由，不能实现主窗口导航。
- Rust 已有 `wake_main_window`（`main.rs:1123-1150`），处理 show、unminimize、focus 和窗口重建；`open_widget_issue` 使用 pending target、页面 ready 后 `eval` 派发 DOM 事件（`main.rs:780-825`）。日历跳转沿用该唤醒和待处理事件模式。
- 主窗口的 `DailyGoalRouteSync` 将主窗口 `navStore` 的 `dailyGoalCalendar` 映射到 `/daily-goal/calendar`（`DailyGoalRouteSync.tsx:8-26`）。导航 consumer 只挂在主应用入口，不在浮窗调用本地 `setView`。
- 浮窗权限必须同时接入 Rust `generate_handler!`、Tauri permission 和 `capabilities/task-widget.json`。真实桌面 WebView 的权限/唤醒/导航需要实测；只 mock `invoke` 不满足 RULE-3。
- 保留现有显隐策略：日历动作唤醒主窗口后，无番茄钟活动时浮窗按现有规则隐藏；有活动会话时按现有规则继续显示。此次不重做托盘与浮窗显隐策略。

### 4.4 高度与透明背景
- 展开态宽 400px，当前前端 ResizeObserver 测量内容高度，前端与 Rust 均将请求高度限制到 700px。浮窗滚动容器 `overflow:auto`；屏幕工作区较矮时 Rust 还会按可用工作区夹小窗口，超出内容继续滚动。
- `Docs/design-daily-goal.md:432` 的 589px 是旧浮窗 12 行布局的内容高度，不是共享首页卡在 400px 下的实测总高度。当前没有 400px 下完整首页卡的实测尺寸，不得把估算冒充测量。
- 30 条目标仅紧凑行与行距约为 `30×26 + 29×6 = 954px`，未计标题、padding 和添加栏，必然需要浮窗外层滚动；目标列表本身不新增内部滚动容器。
- 展开态 frame 的 `color-mix(in srgb, var(--ab-page) 92%, transparent)` 改为不透明 `var(--ab-page)`。`.task-widget-pill` 独立 `background: transparent` 保留，收起圆环和胶囊透明行为不改。

### 4.5 专注设置弹层
- 首页设置入口 28×28；日历入口触区 44×44，同一 header 行由日历按钮决定头部高度。设置弹层宽 240px，绝对定位，不增加常规内容流高度。
- 浮窗 400px 宽度下复用同一按钮尺寸与弹层。真实浏览器要检查弹层不被窗口滚动边界裁切、目标卡不因按钮而横向溢出；必要时只调整共享面板的弹层定位逻辑，不复制浮窗版弹层。

## 5. 方案与边界
### 方案 A：共享整张面板组件（用户已选择）
抽取唯一的 `TodayGoalPanel`，由首页和浮窗都挂载。它接收日期、目标条目、CRUD/排序回调、番茄会话与设置、专注回调、日历回调等显式 props，输出唯一的卡片 DOM、样式和按钮。面板组件承载设置弹层、目标专注启动和现有 `useFocusFlight`；每个 WebView 只对本窗口 DOM 做同一套动画。

浮窗宿主只保留窗口生命周期、任务分组、窗口尺寸/拖拽/展开折叠及跨窗日历回调。浮窗外壳折叠工具条不属于共享卡。宿主只提供必要的运行上下文差异，例如浮窗标题拖动区域属性和日历回调，不允许分叉卡片结构、文案、密度或操作。

**取舍：**满足“浮窗直接复用首页目标面板”，共享范围最大；需要重排首页 `HomeDailyGoalSection` 与浮窗的 hook/props，更新两边 DOM 测试，并测量 400px 浮窗的真实高度。

### 方案 B：共享受控面板与控制器，保留两边取数宿主
`TodayGoalPanel` 只负责头部、设置弹层、专注块和目标列表；首页/浮窗各自从本窗口 hook 取数并传给同一组件。动画控制器也抽为共享 hook。日历按钮与浮窗外壳仍通过回调接线。

**取舍：**组件边界清晰，浮窗任务查询仍隔离在宿主；但 props 面更大，两个宿主仍可能在数据、动作或默认值上分叉。只有当 A 需要跨 WebView 共享数据状态才采用此拆分；当前两个窗口的 hooks 本来就各自运行，不以此为目标。

### 方案 C：直接挂载现有 `HomeDailyGoalSection`（不采用）
只在浮窗渲染现有首页组件，代码改动看起来最少。

**不采用原因：**它直接调用当前 WebView 的 `navStore`。`/task-widget` 下点击日历会导航浮窗自身，不会导航主窗口；专注飞行动画也会将首页布局假设直接带进浮窗。不能满足用户指定的日历跳转流程。

### 明确移除的旧浮窗结构
不保留浮窗 idle 下拉启动条，它与共享面板目标行中的 🍅 专注入口重复；移除手写 `.dg-head`、`.dg-count` 与旧目标卡壳。任务分组与其查询逻辑仍留在浮窗窗口面板里。

## 6. 日历跨窗流程
1. `TodayGoalPanel` 只接收 `onOpenCalendar`；它不直接依赖 Tauri 或窗口全局 API。
2. 首页传入 `useNavStore.setView('dailyGoalCalendar')`。
3. 浮窗传入 `open_widget_daily_goal_calendar` Tauri command。
4. Rust command：退出中则不处理；设置一个 pending 日历意图；调用既有 `wake_main_window`；若 main 页面 ready 则立即派发固定的 `agentboard:open-daily-goal-calendar` DOM 事件，否则留待主页面 ready 时派发。
5. 主窗口 App 层 consumer 同时处理事件与启动时 pending 标记，然后调用 `useNavStore.getState().setView('dailyGoalCalendar')`。`DailyGoalRouteSync` 更新 URL。消费成功后清除 pending，重复请求幂等。
6. 不重载主窗口，不传任意脚本/路径，不将日历意图写成供浮窗读取的共享导航键。
7. command 进入 `generate_handler!`、task-widget permission 与 capability 白名单。桌面端真实可达性、页面未 ready pending 和聚焦/URL 结果须写入卡面证据。

## 7. 目标、非目标与反目标
### 目标
- 首页和浮窗用一个组件渲染完整今日目标卡：标题/数量、日历与设置按钮、设置弹层、专注块与往返飞行动画、添加栏、目标行、空状态。
- 浮窗日历入口准确导航主窗口。
- 展开态底板不透明，圆环/胶囊仍透明。
- 浮窗「收起为胶囊」按钮留在独立外壳工具条，固定于共享卡滚动区之外；不进入共享卡，也不改变首页。
- 保留现有数据同步、目标 CRUD/排序、番茄计时、任务跳转和浮窗窗口几何策略。

### 非目标
- 不改回看日历的数据/布局（包括已知日历右侧遮挡卡 4afc5da7）；不改目标数据模型、番茄算法、主题同步、托盘策略。
- 不改圆环/胶囊外观、拖拽语义或活动会话下的显隐策略。
- 不强求跨 WebView 共享同一个 React store 或跨窗口飞行动画 DOM。
- 不把 700px 上限提高；长列表由既有浮窗外层滚动承接。

### 反目标
- 不保留第二份浮窗面板、第二份目标行 CSS 或浮窗专属 idle 目标下拉。
- 不让浮窗日历按钮切换浮窗自己的 URL。
- 不因跨窗导航重载主窗口。
- 不把浮窗外壳显式收起按钮放进共享面板；该按钮只由浮窗外壳呈现并保留。

## 8. 验收方式
1. 单测证明首页/浮窗都挂载同一个 `TodayGoalPanel`，共享同一组 head/button/add/list/empty/pomodoro/flight 结构及 testid；host 传入不同日历导航回调；外壳显式折叠按钮与 Esc/idle/hidden 收起入口分别保留且可用。
2. 真实 Chromium：首页 1440×900 与浮窗 400×700 使用同一份 12 条数据。逐项截图/测量共享卡宽度约束、header、行高/行距、握柄与 action 尺寸、字体；共享区域的 DOM 结构及 CSS 计算样式相同。报告实际高度，禁止以历史 589px 代替。
3. 真实 Chromium 检查 0 条、12 条、30 条目标以及活动专注/休息状态。12 条时添加栏在顶部；30 条或可用工作区低于内容高度时外层滚动，折叠工具条仍固定可用；目标行不出现横向溢出。
4. 真实桌面 WebView 验证浮窗日历点击 → 主窗显示/解除最小化/聚焦 → URL 与页面为日历。分别覆盖主窗隐藏/最小化、页面尚未 ready，以及主窗已有输入未提交（不得因命令 reload 丢失）。
5. 计算样式验证展开底板 alpha 为 1；圆环和胶囊仍为 transparent；真实桌面确认展开背景不透出桌面内容。
6. 目标新增、编辑、完成、删除、排序、开始专注、暂停/继续/停止、短休显示、设置弹层，及 Esc/自动收起/外壳显式折叠/胶囊展开/原生隐藏测试全绿。测试设置有限 timeout。
7. `pnpm lint`、review guards、相关 Web 测试、Rust 测试通过。无新增 RW-1/2/3 命中。新 command 必须按 RULE-3 提供真实桌面触达证据，不得只以 mock `invoke` 或 command 注册测试收尾。
8. 更新 `Docs/design-daily-goal.md` 中已过时的浮窗紧凑/入口描述，以及 `Docs/design-pomodoro.md` 的展开态说明；因这些文档与未验收卡有关，先查卡占用并在相应卡面写改动声明/依赖，不无声明地覆盖他人归属内容。

## 9. 风险与回滚
- 完整首页卡在 400px 的真实高度未知；header、设置弹层、列表行需实测。若空间不足，保持卡片单一结构，调整响应式布局，不做独立浮窗副本。
- 700px 高度是有意设定的上限；30 条紧凑行已超过上限，依赖外层滚动。设置弹层需验证边界裁剪。
- 主窗 page-ready 时序可能丢事件；Rust pending 意图与 React 启动消费必须共同测试。
- Tauri permission/capability 未接通会导致浏览器单测绿而桌面 IPC 被拒。
- 回滚恢复两个宿主对同一共享面板的调用结构，并移除新 command、permission 与 consumer；不保留兼容的双实现。

## 10. 留给实现任务
- 共享组件实际目录和 prop 类型名称，可由实现卡按现有目录职责决定。
- Rust pending 日历状态用 bool/enum 或现有模式的选择；以最小、可测试且不丢事件为准。
- 共享设置弹层的焦点管理与窗口边缘避让，在 400×700 和小工作区实测，不得复制浮窗版弹层。
