# 设计文档：主页「今日目标」（Daily Goal）

状态：§1-14 记录原始设计与已实施历史（landed，2026-12-15），保留当时方案、代码位置及验收口径；其中 localStorage-only、「不进服务端」「无服务端接口」等存储表述已被 §15（2026-12-16 事故修订）的「本机 SQLite 服务端主存储 + localStorage 缓存/迁移」取代。当前应用存储契约不回退。
交付状态：用户已选择 **C 日期主屏 · 侧写清单**，见[方向选择记录](prototypes/daily-goal-calendar-2026-12-18/direction-approved.md)与[C 原型](prototypes/daily-goal-calendar-2026-12-18/directions/c-day-sheet/index.html)，A/B 仅留档。正式入口、App 外壳内日历路由、旧路由重定向、全局排序与首页/浮窗接线已按 §17 落地；本地隔离浏览器、定向测试与构建证据及未覆盖边界均见 §17。原始实现差异见 §14，存储事故修订见 §15，用户规则与方向规格见 §16。
上游决策：用户在 grill 访谈中已拍板的 7 条决策为硬约束，本文不得更改；带「默认」标注的条目为派工建议，用户未否决即采用。2026-12-18 卡 e4cd0fe7 用户拍板修订回看页形态、未来日期权限与拖拽排序（决策 6 的「独立回看页」由 §16 日历视图替代），后续设计以 §16 为准；当前应用存储仍以 §15 为准。

## 1. 意图

主页原「我的重点」位置改为「今日目标」：用户手输的当日方向清单，一行一条、可勾选、跨日自动延续；数据只存本机。同时彻底移除「我的重点」整条链路（前端组件、服务端五端点、数据表、文档、测试）。

## 2. 代码事实（已核实）

| 事实 | 位置 |
| --- | --- |
| 「我的重点」服务端服务 | apps/server/src/services/homeFocus.ts（listHomeFocus / addHomeFocus / removeHomeFocus / reorderHomeFocus / listHomeFocusCandidates） |
| 五端点路由 | apps/server/src/api/homeFocusRoutes.ts，挂载于 apps/server/src/api/routes.ts:354（`/api/home/focus`，在 `/issues/:id` 之前） |
| 数据表迁移 | apps/server/src/db/migrations/homeFocus.ts（表 user_focus_issue + 索引），schema.ts:230 调用 |
| shared 类型 | packages/shared/src/types.ts:241-263（HomeFocusItem / HomeFocusCandidate） |
| 前端查询键与 WS 失效 | apps/web/src/api/homeFocusKeys.ts；apps/web/src/api/ws.ts:44 在 issue.changed 时失效 |
| 主页组件 | apps/web/src/components/home/HomeFocusSections.tsx：同一文件含「待决策」（106-123 行，保留）与「我的重点」（125-157 行起，移除）两部分；HomeView.tsx:257 挂载 |
| 服务端测试 | apps/server/test/homeFocus.test.ts（259 行，全文件删除） |
| 前端测试 | apps/web/src/test/homeView.test.tsx 中 focus 相关 msw handler 与用例（65-66、236-237、450-463、508 行附近） |
| 浮窗 | apps/web/src/components/taskWidget/TaskWidgetWindow.tsx：`/task-widget` 独立路由（main.tsx:34、76），收起态 28px 圆环（main.rs:1723），展开态顶部为工作区标题与任务列表 |
| 浮窗窗口创建 | desktop/src-tauri/src/main.rs:1711-1738 |
| 身份模型 | apps/server/src/services/permission.ts:39-55：无 `X-AgentBoard-Actor` 头即 `user`，服务端无法区分用户与 agent |
| localStorage 纯函数先例 | apps/web/src/lib/displayOptions.ts（注入 storage 参数 + parse 纯函数 + 隐私模式降级）、commentDraft.ts、planningSort.ts:72-78 |
| 测试框架 | web：Vitest + jsdom + @testing-library + msw（apps/web/vitest.config.ts）；server：Vitest + supertest + 真库（homeFocus.test.ts 头注） |
| 日期工具先例 | planningSort.ts:85-99 dueTimestamp 按 `YYYY-MM-DD` 正则 + 本地时区合成 |

## 3. 目标 / 非目标 / 反目标

### 目标
1. 主页「今日目标」区：手输文本，回车新增一行，纵向列表，每条带勾选框；不与任务（issue）联动，不从任务中选。
2. 数据只存浏览器 localStorage，不进服务端；不提供任何 CLI / MCP / HTTP 入口。
3. 未完成条目自动出现在每一天的视图（含今天）；勾选状态与文字修改对「所有日期」同步生效（同一份条目数据）。
4. 勾选完成后，之后的新日期不再带入；历史日期仍显示该条（已完成态）。
5. 写入日期早于查看日期且未勾选的条目，保持写入顺序，行尾显示红色「超时」标签。
6. 任意一天都能补记与修改；提供独立回看页按日期查看/补记。
7. 「我的重点」彻底移除：组件区、`/api/home/focus` 五端点、user_focus_issue 表迁移、Docs/api.md 第 3A 节、相关前后端测试、shared 类型、WS 失效链。

### 非目标
- 不做跨设备/跨 origin 同步（浏览器版与桌面版 WebView 各存各的，互不同步——不同 origin 天然隔离）。
- 不做多用户/多身份（本机单份；桌面浮窗与主窗口同 origin，共享同一份）。
- 不做服务端存储、导入导出、CLI、提醒推送。
- 「待决策」区不做任何改动（同文件内保留）。

### 反目标（明确不做且要防止的）
- 不把今日目标写入 issue 表或任何服务端表。
- 不因本功能新增任何 REST 路由、WS 事件或定时器服务端进程。
- 不引入新依赖（日期处理用原生 Date + 手写 YYYY-MM-DD 格式化，与 planningSort.ts 同口径）。

## 4. 约束

- 决策 1-7 为硬约束；与它们冲突的设计选项一律淘汰。
- 前端栈：React 19 + TypeScript + Tailwind class（沿用现有 home/taskWidget 组件风格与 data-testid 惯例）。
- 测试：web 用 Vitest（jsdom）；纯函数模块必须可在无 DOM 环境测试（storage 与「今天」均可注入）。
- localStorage 不可用（隐私模式）：降级为内存态仅本次会话生效（沿用 decisionsScope.ts / planningSort.ts 先例）。
- 「待决策」区代码与 homeView.test.tsx 既有非 focus 用例不得破坏。

## 5. 方案对比

| 方案 | 做法 | 满足决策 | 取舍 | 结论 |
| --- | --- | --- | --- | --- |
| A. localStorage 单表 + 派生日期视图（推荐） | 条目列表整体存一个 key；「某天显示哪些条目」是从条目数据派生的纯函数，不落盘 | 1-7 全部满足 | 勾选/改文字天然对所有日期同步（只改条目本身）；无服务端改动；换日零迁移成本。代价：数据只在本机（正是决策 2 的要求） | **采用** |
| B. 服务端 SQLite 表 + API | 新表 daily_goal_entry + CRUD 端点，前端走 fetch | 违反决策 2（不进服务端）；服务端无法区分用户与 agent（permission.ts:39 无头即 `user`），会把 agent 写入的目标混进用户清单 | 需要新增端点、迁移、身份语义讨论；完全被决策 2 排除 | 淘汰（仅作对比） |
| C. localStorage 按日期分桶 | key 形如 `dailyGoals.2026-12-15`，每天一份条目数组 | 决策 3「多天共用同一条，勾选/改文字同步所有日期」需在勾选时写多个桶，桶间一致性靠约定，极易漂移；「删除后所有日期不再显示」需遍历所有桶 | 写放大 + 一致性风险；不满足决策 3 | 淘汰 |

结论：方案 A。唯一存的是「条目事实」（文本、创建日期、完成状态），日期视图与超时标签全部派生，不做任何按日期冗余存储。

## 6. 接口与数据结构

### 6.1 存储 key

```
agentboard.home.dailyGoals.v1
```

值结构（JSON）：

```ts
/** 单条今日目标 */
interface DailyGoalEntry {
  id: string;              // crypto.randomUUID()
  text: string;            // 用户输入；trim 后非空才入库
  createdDate: string;     // 'YYYY-MM-DD' 本机日期；补记时可设为过去日期
  createdOrder: number;    // 全局单调递增（写入时 max+1），同日内的写入顺序
  done: boolean | null;    // null 与 false 同义（未完成）；序列化时统一写 false，读取时把 null 归一 false
  doneDate: string | null; // 勾选日期 'YYYY-MM-DD'；取消勾选时清回 null
}

interface DailyGoalStore {
  version: 1;
  nextOrder: number;       // 下一个 createdOrder 取值；缺失时按现有 max+1 重建
  entries: DailyGoalEntry[];
}
```

说明：派工建议的模型 `{ id, text, createdDate, done, doneDate }` 缺少排序字段，而决策 5 要求「保持写入顺序」，故补充 `createdOrder`。`done: boolean|null` 保留 null 以兼容建议模型，但读写两侧都归一为 boolean 语义。

### 6.2 纯函数模块 apps/web/src/lib/dailyGoal.ts

日期来源可注入（`today` 参数），保证单测不依赖真实时钟：

```ts
/** 本机时区 YYYY-MM-DD（与 planningSort.dueTimestamp 同口径，用 getFullYear/getMonth/getDate） */
export function localDateStr(now: Date): string;

/** 解析存储值；非法/损坏 JSON、version 不符 → 空库（与 parseDisplayOptions 同口径） */
export function parseDailyGoalStore(raw: string | null): DailyGoalStore;

/** 日期视图：某天 d 应显示的条目（过滤 + 排序），纯函数 */
export function entriesForDate(entries: readonly DailyGoalEntry[], d: string): DailyGoalEntry[];

/** 超时判定，纯函数 */
export function isOverdue(entry: DailyGoalEntry, d: string): boolean;

/** 新增（trim 空串不入库，返回原 store）；默认 viewDate=写入日期 */
export function addEntry(store: DailyGoalStore, text: string, viewDate: string): DailyGoalStore;

/** 改文字（所有日期同步——只改条目本身） */
export function setEntryText(store: DailyGoalStore, id: string, text: string): DailyGoalStore;

/** 勾选/取消：doneDate 一律取操作时的视图日期（见 §7 默认 D2） */
export function toggleEntryDone(store: DailyGoalStore, id: string, viewDate: string): DailyGoalStore;

/** 删除：所有日期不再显示（条目整体消失） */
export function removeEntry(store: DailyGoalStore, id: string): DailyGoalStore;

/** React hook：返回 today 字符串并跨零点自动切换（60s tick + visibilitychange 时重取） */
export function useLocalToday(): string;

/** storage 读写封装（注入 Storage | null；null=隐私模式降级为内存态） */
export function readDailyGoals(storage: Storage | null): DailyGoalStore;
export function writeDailyGoals(storage: Storage | null, store: DailyGoalStore): void;
```

组件侧（主页区、浮窗、回看页）只调用以上函数，不各自实现日期逻辑。

### 6.3 无服务端接口

不新增任何端点、WS 事件、CLI 命令、MCP 工具。浮窗与主窗口同 origin，直接共享同一 localStorage key。

## 7. 跨日与超时规则（形式化定义）

记号：`D` = 'YYYY-MM-DD' 字符串全集（字典序即时间序）；`E` = 条目集合；`today` = 本机时区当日。

**视图定义**（派生，不落盘）：

```
V(d) = { e ∈ E | e.createdDate ≤ d ∧ (e.done = false ∨ e.doneDate ≥ d) }
排序：按 (createdDate, createdOrder, id) 升序
```

**超时定义**：

```
overdue(e, d) ⟺ d > e.createdDate ∧ e.done = false
```

超时条目行尾显示红色「超时」标签；超时仅是展示态，不改变任何存储数据。

**状态转移**：

```
toggleEntryDone(e, d):
  e.done = false → (done=true,  doneDate=d)
  e.done = true  → (done=false, doneDate=null)
```

**不变量**：

- I1：`done = true → doneDate ≠ null ∧ doneDate ≥ createdDate`（勾选日期不可能早于写入日期；addEntry/toggle 保证）。
- I2：`∀ d > doneDate：e ∉ V(d)`（勾选完成后新日期不带入——决策 4）。
- I3：`∀ d：createdDate ≤ d ≤ doneDate 时 e ∈ V(d) 且呈已完成态；d > doneDate 时不显示`（已完成条目只在写入日至完成日（含）显示，完成日之后不再显示——决策 4/6）。
- I4：`∀ e ∈ V(today)：e.done = false ⇒ e ∈ V(d) 对所有 d ≥ e.createdDate`（未完成自动延续到今天——决策 3）。
- I5：`text/createdDate 修改只发生在条目上，V(d) 全部随之同步`（多天共用同一条——决策 3）。

**换日规则**：主页、浮窗、回看页各自以 `useLocalToday()` 取本机日期；60s tick + 页面重新可见时重取，跨零点后视图自动切到新日期，无需刷新或服务端参与。

2026-12-18 修订（卡 e4cd0fe7 用户拍板）：V(d) 区分今天与所有非今天日期（过去和未来），排序键由 `(createdDate, createdOrder, id)` 改为全局 `(createdOrder, id)`，见 §16.2/§16.3。上述原公式与 I2-I4 的旧跨日延续语义保留为历史，后续实施按 §16.2 的日期分支验收。

### 默认设计（用户未否决即采用）

- **D1**：今天无目标时，主页与浮窗仍显示「今日目标」标题与空状态文案；浮窗收起态圆环不变（圆环只统计已领取任务，与本功能无关）。
- **D2（已定稿）**：doneDate 取「操作时的视图日期」：在回看页补记并勾选 2026-12-10 的条目，doneDate=2026-12-10；在主页操作则 doneDate=今天。使「补记某天已完成」语义自洽（I1 成立）。
- **D3**：回车新增、空行（trim 后）不保存；输入框常驻列表底部。本条仅定义输入行为，不表示 §16 拟议的新日历图标入口已存在于应用。
- **D4（2026-12-18 卡 e4cd0fe7 用户拍板修订，待实施设计）**：计划将回看升级为应用内日历视图 `/daily-goal/calendar`（经 App 外壳渲染，SideBar 常驻），并将旧 `/daily-goal` 重定向到 `/daily-goal/calendar`。未来日期与今天同权限（新增/编辑/删除/勾选/拖拽）。拟将主页「今日目标」标题旁的原「回看」文字链接改为日历图标按钮；新图标、新路由和重定向尚未在应用实施。布局与规则见 §16。
- **D5**：浏览器版与桌面版各存各的（不同 origin），不提示、不同步。
- **D6（已定稿）**：旧「我的重点」数据不迁移为今日目标条目，也不备份：该功能从未使用，直接删表（见 §11.1）。

## 8. 形式化规则的单测用例清单

模块：`apps/web/src/test/dailyGoal.test.ts`（纯函数，注入 today/storage）。每条对应上节规则：

口径说明：U1-U16 除 U9 更新外保留原始设计清单，其中 U2/U3/U4/U12 涉及跨日显示的旧预期已被 §16.2 修订。后续实施以 §16.2、§16.3 及新增 U17-U23 验收；本表不是本次测试执行结果。

| # | 用例 | 验证的规则 |
| --- | --- | --- |
| U1 | V(today) 含所有 done=false 且 createdDate≤today 的条目 | I4，决策 3 延续 |
| U2 | done=true、doneDate=昨天：今天不显示；昨天及更早历史日显示且为已完成态 | I2+I3，决策 4 |
| U3 | doneDate=今天：今天仍显示（已完成），明天起不显示 | I2 边界 |
| U4 | 勾选后再取消勾选（toggle 回 false）：今天及以后重新显示 | 状态转移 |
| U5 | 改文字后，构造三个不同 viewDate 的 V(d)，文本一致 | I5，决策 3 同步 |
| U6 | createdDate=2026-12-10、viewDate=2026-12-15、done=false → isOverdue=true | 超时定义 |
| U7 | 同一条目 viewDate=createdDate → isOverdue=false（当日不超时） | 超时边界 |
| U8 | done=true 的条目永不超时（任意 d） | 超时定义合取 done=false |
| U9 | 排序：所有目标列表统一按全局 `(createdOrder, id)` 升序，不按 createdDate 分组；id 仅为旧数据中重复 createdOrder 的稳定裁决 | §16.2/§16.3 全局排序 |
| U10 | addEntry 空串/全空白 → 返回原 store（不新增） | D3 |
| U11 | removeEntry 后任意 V(d) 均不含该条目 | 决策「删除后所有日期不再显示」 |
| U12 | 补记：addEntry(createdDate=过去日) → 该过去日及之后的 V(d) 都含它，过去日之前不含 | V(d) 过滤，决策 6 |
| U13 | doneDate 取传入 viewDate：回看页勾选历史条目，doneDate=历史日（I1：doneDate≥createdDate） | D2 |
| U14 | parseDailyGoalStore：损坏 JSON / version 不符 / 非 null done → 空库或归一 false | 存储健壮性 |
| U15 | localDateStr 在时区偏移下产生本机日期（构造 UTC 20:00 = 本地次日 04:00 的 Date 断言） | localDateStr |
| U16 | readDailyGoals storage 抛错/null → 空库不抛异常 | 隐私模式降级 |
| U17 | 今天保留 `createdDate <= d && (!done || doneDate >= d)`：包含之前未完成项、今天自有项及按原公式应保留的完成项；排除未来创建项与已在今天之前完成项 | §16.2 今天延续 |
| U18 | 过去日 d 仅含 `createdDate === d` 的条目（无论完成与否），不带入更早未完成项，也不混入更晚条目 | §16.2 历史只含当天目标 |
| U19 | 未来日 d 仅含 `createdDate === d` 的条目（无论完成与否），不带入今天或其它日期的未完成项 | §16.2 未来只含当天目标 |
| U20 | 全局 `[H1,A,H2,B,H3]` 中只可见 A/B，将 `[A,B]` 拖为 `[B,A]` 后得到 `[H1,B,H2,A,H3]`；H1/H2/H3 槽位及相对次序不变 | §16.3 交错隐藏项重排 |
| U21 | 每次重排后完整 entries 的 createdOrder 唯一且为 `1..entries.length`，`nextOrder=entries.length+1 > max(createdOrder)`；随后新增仍用 nextOrder 在全局末尾追加 | §16.3 唯一顺序与全局追加 |
| U22 | 夹具 A/B 同属某一过去日且未完成；今天将 `[A,B]` 改为 `[B,A]` 后，该过去日也按新全局顺序显示 B 在 A 前，createdDate 与各日可见 ID 集合均不变 | §16.3 跨日期相对顺序同步 |
| U23 | 拖拽只接受当前可见 ID 集合的排列；跨日期投放不得改变 createdDate，不产生跨日移动 | §16.3 不跨日期拖 |

组件测试（既有框架追加）：
- homeView.test.tsx：今日目标区的手输→回车→出现条目→勾选→出现已完成态；msw 移除 focus handler。
- taskWidget.test.tsx：展开态含「今日目标」标题、空状态、列表项；收起态圆环计数不受影响。
- 回看页测试：日期切换后显示对应 V(d)；勾选历史条目 doneDate=历史日。

## 9. UI 改动点

| 区域 | 改动 |
| --- | --- |
| 主页 | HomeFocusSections.tsx 拆分为 HomeDecisionSections.tsx（「待决策」区原样保留，含未选工作区时的排序提示）与 HomeDailyGoalSection.tsx（替换「我的重点」区）：标题旁原始实现为「回看」文字入口（指向 `/daily-goal`）；§16 拟改为日历图标并指向 `/daily-goal/calendar`，该新入口及新路由尚未实施。其余为今日列表（勾选框 + 文本 + 超时标签）、底部输入框。空状态显示占位文案。两区同处一行两列栅格，今日目标在左、待决策在右（2026-12-15 用户定稿）。 |
| 浮窗 | TaskWidgetWindow.tsx 展开态顶部（任务分组之前）加「今日目标」区：标题 + 空状态 + 只读程度条目（勾选可操作，新增入口可选；默认在浮窗可勾选、可新增）。收起态圆环不变。 |
| 回看页 | 原始设计为新组件 + 路由 `/daily-goal`（main.tsx Routes 追加，无需独立桌面窗口）。日期 ≤ today；显示 V(d) 与超时标签；可补记（createdDate=所看日期）、可改文字、可勾选。2026-12-18 修订：本行原设计由 §16 的待实施日历视图取代（§16.5），独立页与未来日期禁止条款不再作为新设计的实施要求；新日历页及旧路由重定向尚未实施。 |

## 10. 移除「我的重点」清单

| 文件 | 动作 |
| --- | --- |
| apps/web/src/components/home/HomeFocusSections.tsx | 「我的重点」区删除，文件保留「待决策」区（建议同时把文件改名为更准确的范围或拆分组件，随实施卡决定） |
| apps/web/src/api/homeFocusKeys.ts | 删除 |
| apps/web/src/api/ws.ts | 删除 HOME_FOCUS_EVENT_KEYS import 与 44 行展开 |
| apps/web/src/test/homeView.test.tsx | 删除 focus 相关 handler 与用例，保留其余 |
| apps/server/src/services/homeFocus.ts | 删除 |
| apps/server/src/api/homeFocusRoutes.ts | 删除 |
| apps/server/src/db/migrations/homeFocus.ts | 删除 |
| apps/server/src/db/schema.ts | 删除 70 行 import 与 230 行 migrateHomeFocus(db) 调用；在原位置新增一次性 drop 迁移（删 user_focus_issue 表 + 索引，见 §11.1） |
| packages/shared/src/types.ts | 删除 HomeFocusItem / HomeFocusCandidate（241-263 行） |
| apps/server/test/homeFocus.test.ts | 删除 |
| Docs/api.md | 删除第 3A 节（183-195 行）；其中「GET /api/decisions 的 DecisionListItem 另含 issue_system_id」一句是决策队列事实，若仅被 3A 引用则并入 decisions 章节后删 3A |

依赖顺序：shared 类型被前端 homeFocusKeys/HomeFocusSections 引用 → 前端移除卡先完成，服务端移除卡才能删类型（否则 build 挂）。

## 11. 回滚方案

### 11.1 user_focus_issue 删除迁移

- **删除迁移（实施服务端移除卡时）**：删除 schema.ts 的 import 与 migrateHomeFocus(db) 调用；按迁移框架既有惯例在原位置新增一次性 drop（删 user_focus_issue 表 + ix_user_focus_issue_user 索引），与既有迁移并列、幂等。
- **验证**：以真实库启动一次：既有库（含旧表）启动后表与索引已删、无报错；全新空库启动建表流程正常、无报错。结果写卡评论。
- **localStorage 回滚**：今日目标数据不进服务端，回滚即恢复旧前端代码；key `agentboard.home.dailyGoals.v1` 残留在浏览器中无害（旧代码不读）。如需清理由用户手动清 localStorage，不做自动删除。

### 11.2 回滚边界

- 本设计无 schema 变更、无新端点：回滚只需 revert 前端/服务端移除提交；旧数据不保留（用户已确认该功能从未使用，可接受），无备份与恢复步骤。

## 12. 拆卡建议（供 lead 建卡，本设计不建卡）

依赖图：卡1 → {卡2, 卡3, 卡4}（并行，文件不重叠）→ 卡5（依赖卡2，因 shared 类型与 ws.ts 由卡2 清空后才可删）。

| 卡 | 标题 | 可写路径 | 验收命令 | 不做什么 |
| --- | --- | --- | --- | --- |
| 1 | 本机存储模块与纯函数 | apps/web/src/lib/dailyGoal.ts、apps/web/src/test/dailyGoal.test.ts | `pnpm --filter @agentboard/web exec vitest run src/test/dailyGoal.test.ts`；`pnpm --filter @agentboard/web exec tsc --noEmit` | 不写任何 UI；不动其他文件；不接组件 |
| 2 | 主页「今日目标」区 + 前端移除「我的重点」 | apps/web/src/components/home/**、apps/web/src/api/homeFocusKeys.ts、apps/web/src/api/ws.ts、apps/web/src/test/homeView.test.tsx | `pnpm --filter @agentboard/web exec vitest run src/test/homeView.test.tsx`；`pnpm --filter @agentboard/web exec tsc --noEmit` | 不动 shared 类型（留待卡5）；不动浮窗与回看页；不删服务端文件 |
| 3 | 浮窗「今日目标」区 | apps/web/src/components/taskWidget/TaskWidgetWindow.tsx、apps/web/src/test/taskWidget.test.tsx | `pnpm --filter @agentboard/web exec vitest run src/test/taskWidget.test.tsx` | 不动收起态圆环逻辑与 main.rs；不实现回看入口 |
| 4 | 回看页 | 新组件目录（建议 apps/web/src/components/dailyGoal/）、apps/web/src/main.tsx（仅追加路由）、新测试文件 | 新测试文件 vitest run；`pnpm --filter @agentboard/web exec tsc --noEmit` | 不动主页与浮窗文件；main.tsx 只追加不重构 |
| 5 | 服务端移除「我的重点」 | apps/server/src/services/homeFocus.ts、apps/server/src/api/homeFocusRoutes.ts、apps/server/src/db/migrations/homeFocus.ts、apps/server/src/db/schema.ts、apps/server/src/api/routes.ts、packages/shared/src/types.ts、apps/server/test/homeFocus.test.ts、Docs/api.md | `pnpm --filter @agentboard/server exec vitest run test/homeFocus` 应为 0 用例（文件已删）后跑 `pnpm --filter @agentboard/server test`；`pnpm build`；真实库启动验证既有库表已删、新库正常、无报错 | 不做其他迁移；api.md 只删 3A 节 |

串行说明：卡2 先于卡5（shared 类型引用清空）；卡3、卡4 与卡2 无文件交集可并行；卡1 是卡2/3/4 的前置。

## 13. 未决问题（报 lead，由 lead 决定是否问用户）

1. **doneDate 语义——已定稿（2026-12-15 用户批准）**：记操作时的视图日期，即「记所看的那天」（见 D2）。
2. **旧「我的重点」数据——已定稿（2026-12-15 用户批准）**：不迁移、不备份，直接删表（见 D6、§11.1）。
3. **回看页挂载方式——已定稿设计、待实施（2026-12-18 卡 e4cd0fe7 用户拍板）**：拟采用应用内日历视图 `/daily-goal/calendar`（App 外壳内，SideBar 常驻），并将旧 `/daily-goal` 重定向；不是当前应用已有的新入口/新路由，见 §16.5。
4. **浮窗是否允许新增条目（默认允许）**：备选只读+勾选，新增只在主页做。影响浮窗展开态高度与交互密度。

---

定稿记录：用户 2026-12-15 批准本设计；doneDate=所看那天；旧「我的重点」数据不迁移不备份，直接删表。
定稿记录：2026-12-15 用户豁免本批卡「端到端 100x/整库减半」，验收按双绿+反向断言，父卡收尾核对净减码。
定稿记录：2026-12-15 用户定稿主页两区顺序为今日目标在左、待决策在右（保持实现现状）。
定稿记录：2026-12-15 用户豁免本批「端到端 100x / 整库减半」字面指标，实际有效行变化按实测口径记录为净增，不按净减汇报。
定稿记录：2026-12-18 卡 e4cd0fe7 用户拍板：月历+选中日清单、全局 createdOrder 拖拽排序、未来日期与今天同权限、入口改日历图标、旧 /daily-goal 重定向（见 §16）。

## 14. 落地记录（2026-12-15）

实现提交：deb36d4（本机存储与纯函数）、6eccf66（主页区）、c2f9a8c（浮窗）、1495c85（回看页）、0818dc4（回看页上限今天）、71db799（服务端移除）、eeac3d3（待决策区还原）、ea9f9dd3（写失败与双窗并发）、c56bbf96（组词回车与跨零点）。

与设计的差异：
- 主页两区顺序定为今日目标在左、待决策在右（用户 2026-12-15 定稿），设计原文只写「原位置」。
- 「待决策」区由 HomeFocusSections.tsx 拆为 HomeDecisionSections.tsx，未选工作区时的排序提示与旧实现一致保留。
- 写路径在原设计之外增加了三层防护：writeDailyGoals 返回落盘结果、写失败转内存态、支持 Web Locks 时按存储 key 串行读-改-写。原因是真实浏览器复现出写失败被 focus 重读抹掉、双窗延迟事件互相覆盖两类丢数据。
- 回看页选中日期记录「选中时的今天」，选中当天时跨零点跟随新日期。

验收口径：web 全量 180 文件 1755 例全过；隔离 Edge 真实浏览器 17 项全过；丢数据反例 F1/F2 旧版失败、新版通过；桌面壳隔离实跑主窗与浮窗渲染正常。未验证：桌面端浮窗内新增后主窗同步。

## 15. 落地记录（2026-12-16 事故修订：服务端 SQLite 主存储）

背景：2026-12-16 事故根因是 WebView2 LocalStorage LevelDB 损坏，导致今日目标数据丢失。原设计只写浏览器 localStorage，服务端无接口，LevelDB 损坏后没有第二份数据。

修订：

- 主存储改为本机 SQLite `%APPDATA%\AgentBoard\agentboard.db`（表 `daily_goal_store`，单行 id=1，payload 为 DailyGoalStore 原样 JSON，updated_at 为服务端毫秒时间戳）。数据仍只在本机，不上云。
- REST 接口：`GET /api/daily-goals` 返回 `{store, updatedAt}`，空库为 null/null；`PUT /api/daily-goals` body `{store}` 返回 `{store, updatedAt}`。非法结构、version 非 1、日期格式错、未知字段、entries 超 2000、text 超 2000 一律 400 VALIDATION_ERROR。
- localStorage 降级为缓存/迁移来源：前端仍读 key `agentboard.home.dailyGoals.v1` 作为离线缓存与旧数据迁移来源，服务端 SQLite 是权威。
- 服务端实现：zod schema 与路由在 `apps/server/src/api/routes/dailyGoalRoutes.ts`，repo 在 `apps/server/src/db/repos/dailyGoal.ts`，幂等迁移 `apps/server/src/db/migrations/dailyGoal.ts` 在 `schema.ts` 末尾注册。
- 验收：`apps/server/test/dailyGoals.test.ts` 14 例（含跨连接关闭重开同一路径的落盘用例、真实 `createApp()` 入口请求体上限用例），真实 createRouter / 真库 HTTP；`pnpm --filter @agentboard/server run build` 通过（实测退出码 0）。
- 请求体上限已修复（b7c3dc4a）：`apps/server/src/index.ts` 在全局 `express.json()` 之前为 `/api/daily-goals` 单独挂载 `express.json({ limit: '16mb' })`，覆盖 2000 条最坏载荷（2000 × (2000 中文字符 UTF-8 约 6000B + 单条结构约 140B) ≈ 12.3MB），其余端点仍 100kb。验证：真实 `createApp()` 入口下 PUT 2000 条、请求体 439,835 字节的合法 store 返回 200，2001 条（440,056 字节）与超长文本（150,144 字节）返回 400 VALIDATION_ERROR 而非 413。

## 16. 回看日历化与拖拽排序（2026-12-18 卡 e4cd0fe7 用户拍板修订）

修订依据为本卡用户拍板的共同规则及后续真实选择「我选C 日期主屏 · 侧写清单」，见[方向选择记录](prototypes/daily-goal-calendar-2026-12-18/direction-approved.md)。本节是本卡的设计/静态原型口径，**C 已选，A/B 仅留档**。选择只放行本卡设计与静态原型完善，不授权正式应用实现。本节取代 §9「回看页」行与 D4 原文中的独立回看页、未来日期禁止；日期过滤与排序按 §16.2/§16.3。D1/D2/D3 的输入规则/D5/D6 不变，§15 的 SQLite 主存储契约不变。§1-15 保留历史事实，不用旧存储与旧跨日公式覆盖本节。

### 16.1 C 选定布局

- 选定入口为 [C 日期主屏 · 侧写清单](prototypes/daily-goal-calendar-2026-12-18/directions/c-day-sheet/index.html)，[共同规格与 C 验收口径](prototypes/daily-goal-calendar-2026-12-18/directions/spec/spec.md)及[三方向评选历史](prototypes/daily-goal-calendar-2026-12-18/directions/spec/directions.md)保留可追溯链接。
- 位置为回看日历视图的 App 外壳主区，左栏常驻；原型只示意该外壳。不是首页内嵌月历，不新增侧栏导航项，正式应用的接线仍待实施。
- 结构为上方月网格，下方日期大字块 + 侧写清单。C 桌面初稿下方为左 188px 日期大字块、右侧目标清单，日数字 60px；清单保留完整日期语义标题、条数、行操作、底部新增与夹具说明。窄屏转为纵向，仍先呈现日期上下文、再呈现目标清单。
- 月历为 7 列网格，周一为首列（原型口径，实施卡可随系统 locale 调整）；标题行「‹ 年月 ›」+「今天」按钮，前后切月不限，过去/今天/未来月份均可浏览。
- 日期格显示日期数字 + 当日条目数徽标。徽标数等于该日清单条目数，0 不显示，>9 显示 9+；非本月日期弱化、可点选并切月。C 沿用细线墙历与今天标记、accent-soft 选中态，具体初稿记录见规格。
- 视觉沿用现有 surface-card / hairline / accent / accent-soft 等令牌、6px 卡与 4px 控件圆角（RADIUS-HALF 刻度）；正文、目标文本、行内提示与夹具说明 ≥ 14px，≤ 700px 窄屏正文与输入 ≥ 16px。标签/徽标 ≥ 12px，不用小字承载正文；可点触区均 ≥ 44×44px。原型控制条在主区顶部文档流内，不固定、不遮挡。
- 图标一律内联 SVG，不引入第三方资产与运行时依赖。左栏为常驻示意，主页「今日目标」旁日历入口也只作示意，不冒充已接正式路由。

### 16.2 选中日规则

- 点选任意日期（过去/今天/未来）后，清单切换为该日目标；均可新增、编辑文字、勾选/取消、删除、拖拽排序。
- 视图公式（`today` 为本机当日，`done` 沿用读取后归一的 boolean 语义）：
  - `d === today`：`createdDate <= d && (!done || (doneDate !== null && doneDate >= d))`。
  - `d !== today`（所有过去与未来日期）：仅 `createdDate === d`，不带入其它日期未完成项，不附加完成状态过滤。
- 仅今天带入之前未完成项；完成项是否留在今天仍按上述原公式判断。未来目标（`createdDate > today`）不进今天。过去与未来清单都只含当天自有目标，勾选/取消不会改变其自有日期。
- 排序适用于主页今日区、日历选中日清单与浮窗。`createdOrder` 是**全局可编辑排序字段**，不再只是 §6.1 历史注释中的创建顺序。展示时未完成项在前、已完成项统一置底，两组内部按全局 `(createdOrder, id)` 升序，不按 createdDate 分组；先比较数值 createdOrder，相同值时 id 直接按字符串字典序比较，不用 `localeCompare`。id 只稳定裁决旧数据重复序号，不作为重排产生重复值的理由。取消勾选后条目回到原全局顺序。
- 新增及补记仍用全局 nextOrder 追加到全局序列末尾，再按日期过滤；新增条目的 createdDate = 所看日期。全局重排规则见 §16.3，数据字段不新增。
- 超时标签不变。`d > createdDate && !done` 时行尾显示红色「超时」；只含当天自有目标的非今天视图不会因更早延续项出现超时。
- 新增/编辑沿用 D3，回车提交（组词回车不算）、trim 空串不入库、输入框常驻清单底部。勾选沿用 D2，doneDate 取操作时视图日期；取消勾选清为 null。删除移除同一条目，所有日期均不再显示。

### 16.3 拖拽/排序语义

- 可拖列表为主页今日区、日历选中日清单与浮窗今日目标区。这是后续应用实施的一致语义，不代表本卡已修改这些应用组件。
- 拖拽只在当前可见列表内改上下位置，不把目标拖到别的日期，不改变 createdDate。键盘上下改序与指针入口使用同一排序语义，不接受跨日期投放。
- 重排算法写回完整全局序列。正式实施沿用 §15 主存储；静态原型只写独立键。
  1. 按 §16.2 的全局 `(createdOrder, id)` 排出全部 entries，形成重排前的全局序列。旧重复值仅在此按 id 直接字典序稳定裁决。
  2. 按日期公式取得当前可见 ID 集合，记录这些 ID 在全局序列中的槽位；改序结果必须是同一可见 ID 集合的排列，不漏项、不重复。
  3. 将改序后的可见 ID 依次填回这些槽位。其它不可见条目的槽位及相对次序不变，不移位。
  4. 对重建后的**完整全局序列**唯一重编号 `createdOrder = 1..N`，其中 `N = entries.length`，并设 `nextOrder = N+1`。编号覆盖可见与不可见条目；不可见项的数值可更新，但槽位和相对次序不变。
- 不变量为全部 createdOrder 唯一、nextOrder 始终大于 max(createdOrder)，重排后精确为 `N+1`，后续新增仍在全局末尾追加。不得只把可见项编为 1..N 而保留隐藏项旧数值，该做法会制造重复值，不能靠 id 裁决补救。
- 验收例为全局 `[H1,A,H2,B,H3]`，只可见 A/B，将 `[A,B]` 改为 `[B,A]` 后全局成为 `[H1,B,H2,A,H3]`，再依次编号 1..5、nextOrder=6。H1/H2/H3 槽位及相对次序不变。
- 全局共享是用户拍板行为。另一日期按更新后的完整全局序列过滤显示，不维护独立日期顺序；同一批目标的相对先后同步变化，可见日期集合不变。
- DailyGoalEntry / DailyGoalStore 字段不变（§6.1、§15）。重排只改 createdOrder 与 nextOrder，不改变 id、createdDate、文字或完成状态。
- 后续实施需同步修改 entriesForDate 的排序键与今天/非今天分支，更新 U9、U17-U23 及相关组件断言；指针入口过滤非主键，键盘与指针共用同一手势规则（RW-2/RW-3）。本次只写 Markdown，不执行该实施工作。

### 16.4 未来日期权限

- 未来日与今天同权限，新增、编辑文字、勾选/取消（doneDate = 操作时视图日期，D2 不变）、删除、改序及持久化均完整可用，不留下只读或禁用状态。
- 未来日只含 `createdDate === d` 的目标，无论完成与否，不带入今天或其它日未完成项；未来创建目标也不进入今天清单。
- 静态原型的未来 CRUD 只改本方向夹具与独立键，刷新后保留；不调用真实 API、不操作真实目标。

### 16.5 入口与路由

- 主页「今日目标」标题旁使用内联 SVG 日历图标入口，可读名称「目标日历」，触区 ≥ 44×44px，指向 `/daily-goal/calendar`。主页今日清单仍在原处，不内嵌月历，不新增侧栏项。
- 日历视图位于 App 外壳内并保留左栏；旧 `/daily-goal` 以 replace 语义重定向到 `/daily-goal/calendar`。
- 本节记录用户批准的设计契约；正式应用实现与验证见 §17。

### 16.6 原型与验证

- 选定成果为 [C 原型](prototypes/daily-goal-calendar-2026-12-18/directions/c-day-sheet/index.html)，方向选择见[记录](prototypes/daily-goal-calendar-2026-12-18/direction-approved.md)。[历史三方向比较入口](prototypes/daily-goal-calendar-2026-12-18/directions/index.html)与 A/B 保留，不再作为待用户三选一。旧根目录 index.html / styles.css / app.js / DESIGN-NOTES.md / selftest.mjs 也仅作为历史原型记录，不是本轮选定版本。
- 原型保持静态、无外部依赖、内嵌夹具，含之前未完成、已完成与未来目标。正式应用仍以 §15 的服务端 SQLite 为主存储，localStorage 只作产品缓存/迁移来源；不能把原型持久化方式推广成生产方案。
- 原型只能用方向独立 localStorage key，不能读写产品键 `agentboard.home.dailyGoals.v1`，不能调用真实应用 API；不同方向不得互写，必须标明非真实数据。
- 旧根目录原型曾使用产品键，本轮已改为 `agentboard.proto.dailyGoalCalendar.legacy.v1`；A/B/C 也各用独立原型键。最终 C 的浏览器实测确认只写其独立键，产品键保持未写入；历史 legacy 的测试不替代 C 验收。

| 方向与当前状态 | 入口路径 | 独立 localStorage key（规格） |
| --- | --- | --- |
| A，仅留档 | `Docs/prototypes/daily-goal-calendar-2026-12-18/directions/a-calendar-ledger/index.html` | `agentboard.proto.dailyGoalCalendar.aLedger.v1` |
| B，仅留档 | `Docs/prototypes/daily-goal-calendar-2026-12-18/directions/b-compact-desk/index.html` | `agentboard.proto.dailyGoalCalendar.bDesk.v1` |
| C，已选 | `Docs/prototypes/daily-goal-calendar-2026-12-18/directions/c-day-sheet/index.html` | `agentboard.proto.dailyGoalCalendar.cSheet.v1` |

- C 运行验收应覆盖切月、切日、完整新增/编辑/删除/勾选与取消、列表内指针及键盘改序、刷新保留、未来日完整 CRUD；按日期公式精确核对可见 ID 和徽标数，过去/未来不混入延续项。
- 原型阶段的 C 验收口径：切月、切日、CRUD/勾选、指针与键盘改序、刷新、未来日期及日期过滤；原型结果见 §16.6 记录，正式应用另见 §17。
- 原型排序与隔离口径：交错隐藏项、全量连续编号、跨日期同步、布局、触区及独立存储键。正式应用对这些产品规则的真实浏览器验证见 §17.2，原型不请求真实 API、不读写产品键。

### 16.7 Apple 参考证据边界

证据归属为主会话对 2026-12-18 缓存原始 HTML 与对应 TXT 的实际核验，本次 PM 未联网、未重新读取 scratch。原文缓存位于 `C:\Users\31633\.pi-desktop\scratch\d4281c48-afa1-46dd-aa94-80b3594833fe\apple-sources\`，来源详见[取证与借鉴记录](prototypes/daily-goal-calendar-2026-12-18/directions/spec/notes.md)。

| 已核实的缓存页面 | URL | 缓存证据与可引用事实 |
| --- | --- | --- |
| Change how you view events in Calendar on Mac | https://support.apple.com/guide/calendar/change-how-you-view-events-icl28064/27.0/mac/27 | `calendar-views.html` 标题与 og:url 已核实；TXT 含 Calendar list 的 checkbox 显隐操作 |
| Add lists in Notes on Mac | https://support.apple.com/guide/notes/add-lists-apd93c815aa0/4.13/mac/27 | `notes-add-lists.html` 标题与 og:url 已核实；TXT 含 check/uncheck 与按住后 drag to a new location 重排 |
| View your notes in Notes on Mac | https://support.apple.com/guide/notes/view-your-notes-apd8b73d28be/4.13/mac/27 | `notes-view.html` 标题、页面 URL 与 TXT 已核实；选中列表中的笔记查看内容 |

Notes 的 checklist 勾选/取消、拖序与选中项决定内容已有缓存证据，不能再写「Notes 未取证」。上方月网格 + 下方日期页、日期大字块及全局可编辑 createdOrder / 全局槽位重排均属本项目设计推断或用户规则，不称 Apple 原生。Calendar 内 Reminders 的查看/完成与完成态弱化只作补充来源，不能替代 Notes；本项目也不接 Apple 数据或复刻其视觉。
## 17. C 日历正式接入与验证（2026-12-18）

### 17.1 正式行为

- 正式日历路径为 `/daily-goal/calendar`，挂在 App 主区并保留现有左栏；旧 `/daily-goal` 使用 replace 重定向。`NavView` 增加内部视图 `dailyGoalCalendar`，不加入侧栏或命令面板可见导航项。
- 首页标题旁使用内联 SVG「目标日历」入口，保留 44px 触区与 URL；普通点击经 navStore 在当前文档内导航，修饰键点击保留浏览器默认链接行为。
- 月历周一首列，按实际周数生成 28/35/42 格；下方为日期大字块与侧写清单，窄屏纵排。真实今天沿用旧目标，历史/未来仅显示该日新增项（含完成项）。
- 首页、日历与展开浮窗复用全局 `(createdOrder,id)` 排序。拖拽仅从握柄启动，键盘上下使用相同可见 ID 改序规则；隐藏日期及活动番茄钟目标保留全局槽位。重排仅更改顺序字段并重建连续编号与 `nextOrder`。
- 日历各日期允许新增、编辑、删除、完成/恢复与排序；新增/完成日期使用所选操作日期。选中当天时跨零点跟随真实今天并跨月/跨年，手选历史或未来日期保持固定。
- SQLite `GET/PUT /api/daily-goals` 仍为主存储，PUT body 为 `{store}`；localStorage 仍仅作缓存/迁移。无新增产品存储键、运行时依赖或原型夹具。

### 17.2 验证证据与边界

- 隔离 Chromium + 独立 APPDATA/SQLite/工作区 + 当前 Web 源码实测 **56/56**。覆盖首页实际入口与无文档重载、日历左栏/旧新路径/刷新、今天/过去/未来过滤、未来 CRUD、跨页/浮窗鼠标与键盘排序、活动专注隐藏槽位、顺序字段与编号、SQLite 持久化/无缓存读取、1440/375/320px 布局及跨年零点选择。运行时错误与非 favicon HTTP 失败均为 0；Chromium 对隔离 origin 授权通知，仅用于解除无头环境权限提示等待，不修改产品数据或授权设置。
- Web 定向回归：19 文件 **391/391**；服务端既有 `dailyGoals.test.ts` **14/14**。Web TypeScript 检查与 Vite build 退出码 0；根目录 `git diff --check` 与 `node scripts/check-bom.mjs` 退出码 0。
- 已生成的 1440px、375px、320px 与桌面隔离截图供本轮验证留档；截图和独立浏览器报告在会话 scratch，不是仓库产品资产。
- 未验证安装版 Tauri、真实触屏设备/系统原生拖窗，也未运行全仓测试或全仓 lint；隔离浏览器通过不代表这些环境通过。服务端测试是现有接口回归，本次未修改服务端实现。

### 17.3 正式实现位置

- 共享日期筛选与全局重排：`apps/web/src/lib/dailyGoal.ts`；远端写路径：`apps/web/src/components/dailyGoal/useDailyGoals.ts`。
- 共享清单与日历页：`apps/web/src/components/dailyGoal/DailyGoalList.tsx`、`DailyGoalList.css`、`DailyGoalHistoryPage.tsx`、`dailyGoalCalendar.css`。
- URL 与内部视图接线：`apps/web/src/components/dailyGoal/DailyGoalRouteSync.tsx`、`apps/web/src/App.tsx`、`apps/web/src/main.tsx`、`apps/web/src/state/navStore.ts`。
- 首页、浮窗与导航面板：`apps/web/src/components/home/HomeDailyGoalSection.tsx`、`apps/web/src/components/taskWidget/TaskWidgetWindow.tsx`、`apps/web/src/components/shell/SideBar.tsx`、`CommandPalette.tsx`。

## 18. 首页目标栏紧凑化与回看响应式（2026-12-18 卡 4143103e）

- 首页「今日目标」改用紧凑密度。引入时行高 58px → 20px，卡 b3db65a6 放大到 26px。`DailyGoalList` 的 `compact` 布尔 prop（原名 `homeCompact`，卡 5b45c4de 改名）让 `ul` 追加 `is-compact`，握柄、专注、删除触区 18px，行 padding 0 6px，gap 4px。首页与浮窗都传 `compact`，两处列表同密度。回看页不传，保持 `.dgc-page` 自定密度。
- 首页头部仅「目标日历」按钮加 `ml-auto`，日历与设置两按钮贴容器右侧；设置 popover 仍相对 header 定位（`right-2 top-11`）。首页与浮窗的专注按钮显示 🍅（`aria-label`/`title`/行为不变），添加输入栏与添加按钮在列表/空态上方。回看页不受影响。
- 回看页 `.dgc-stack` 改为 `repeat(auto-fit, minmax(min(100%, 460px), 1fr))` 网格：≥932px 左月历右所选日目标两列各 524px，窄屏上下堆叠。`.dgc-topbar` 内新增「返回首页」链接（`href="/"`、44px 触区），普通左键经 navStore 在当前文档内返回首页，修饰键保留默认行为。
- 隔离 Chromium 实测（1440/375/320，改前/改后对照）：行高 58→20（比例 0.3448）、控件均在行内；375/320 `scrollWidth == innerWidth`；CRUD/键盘与指针排序/🍅 专注飞入飞出（源与目标 `.dg-text` 16px）/日期选择/返回首页与再进入无文档重载全部通过；运行时与控制台错误 0。
- 浮窗并入同一密度（2026-12-20 卡 5b45c4de）。此前浮窗不传该开关，行高 58px（由 44px 握柄撑开），专注与删除按钮 28px，添加栏在列表之后，12 行时内容高 973px 超过浮窗 700px 上限，添加栏被推出可视区。改名后的 `compact` 由浮窗调用点同传，实测行高 26px、行距 6px、握柄 18px、字号 12px，添加栏置顶，12 行内容高 589px。浮窗删除按钮自 5f401254 起是图标按钮，与首页同一 svg，不是文字按钮。真实浏览器断言入口 `node apps/web/scripts/check-daily-goal-density.mjs`，自起隔离 dev server 与 headless Chromium，量首页 `/`、浮窗 `/task-widget`（main.tsx 的独立路由，无独立 html）、回看页 `/daily-goal/calendar` 三个真实路由。

## 19. 共享面板统一与跨端集成验收（2026-12-23 卡 d6b1c0e7 / c5f98ee0 / 13db3a90 / b3582e23）

- 首页与浮窗不再各自实现今日目标区：唯一 `TodayGoalPanel`（`apps/web/src/components/dailyGoal/TodayGoalPanel.tsx`）纯 props 契约，首页经 `HomeDailyGoalSection`、浮窗经 `TaskWidgetWindow` 挂载同一份卡 DOM，仅 `scope`（`home-daily-goal` / `today-goal-panel` testid）区分。浮窗自建 dg-head 与 idle 下拉启动条已移除，收起态圆环不变。
- 紧凑密度沿用 §18：首页与浮窗同传 `compact`，行高 26px、行距 6px、握柄/专注/删除触区 18px、条目字号 12px。
- 真实 Chromium 实测（隔离 dev server，1440x900 首页 / 400x700 浮窗，同一夹具 0/12/30 条）：首页 12 条面板高 490px、30 条 1066px（超出 900px 视口由 main 滚动区承担）；浮窗 12 条内容高 517px、30 条 1066px 由浮窗内容区滚动（首屏 17/30 行可见，末行可达）；0 条两处均为空态「今天还没有目标」+ 添加栏。设置弹层两宿主均完整落在视口内（浮窗 400x700 实测 right 367 / bottom 309）。
- 浮窗日历入口 IPC（卡 13db3a90）：`open_widget_daily_goal_calendar` 命令 + `__AGENTBOARD_PENDING_DAILY_GOAL_CALENDAR__` pending 槽 + 主窗消费端 `DailyGoalCalendarNotifier`（App 层常驻，setView + URL 更新，不 reload）。真实 Windows Tauri 隔离探针四场景全绿：主窗隐藏/最小化唤醒并聚焦、URL 落 `/daily-goal/calendar`、未提交输入 `draft-1` 保留、页面未就绪时 pending 保留并在就绪后消费、重复事件幂等。
- 跨端集成测试：`apps/web/src/test/sharedDailyGoalPanel.integration.test.tsx` 6 例平价断言（两宿主 testid 集、0/12/30 计数、CRUD/排序、相位渲染、设置弹层、日历入口），与 todayGoalPanel/taskWidget/pomodoroUi 合计 131 例全绿。证据 JSON/截图存 `.agentboard/b3582e23-*`。
