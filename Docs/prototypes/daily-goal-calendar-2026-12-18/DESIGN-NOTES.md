# 目标日历原型说明（DAILY-GOAL-CAL-PROTO-2026-12-18）

对应设计：`Docs/design-daily-goal.md` §16（2026-12-18 卡 e4cd0fe7 用户拍板修订）。
本目录只有静态原型与自测脚本，不改 `apps/**`、`desktop/**` 与其它文档。

> **历史 legacy 说明（2026-12-18 二轮补注）**：本文件描述的是根目录 `index.html` + `app.js` 的**早期单页原型（历史 legacy）**，**不是最终选定的方向 C**。最终入口是 `directions/c-day-sheet/index.html`（方向 C「日期主屏 · 侧写清单」），其口径见 `directions/spec/spec.md`、`README.md` 与 `polish-log.md`。根原型保持历史行为不重写，与 C 的差异：
> - 存储键：`agentboard.proto.dailyGoalCalendar.legacy.v1`（独立 prototype 键；不读写产品键 `agentboard.home.dailyGoals.v1`）。
> - 日期过滤：仅 `d > today` 用「只显示 createdDate=d」；`d <= today` 仍用旧延续公式（legacy 的昨天列表为 g1,g2,g5）；最终 C 为「仅 d === today 用延续公式，过去与未来只显示 createdDate === d」。
> - 拖拽重排：legacy 只对当前可见条目重编 `createdOrder` 1..N，隐藏条目保持原值，`nextOrder` 不回退；最终 C 为全局 (createdOrder,id) 槽位替换后全部条目重编 1..N、`nextOrder = N + 1`。
> - legacy 的 28 项 jsdom 自测（`selftest.mjs`）按上述历史行为断言，全部通过；不作为 C 的验收。

打开方式（legacy 根原型）：浏览器直接打开 `index.html`（`file://` 可用，无外链、无 CDN、无框架、无 ES module）。
加 `?clean=1` 隐藏左下角控制条，供截图用。

## 0. 文件清单

| 文件 | 职责 |
| --- | --- |
| `index.html` | 页面骨架：左栏（App 外壳 SideBar 示意，常驻）、月历卡、选中日清单卡、非产品控制条（重置夹具/深浅色/主页入口示意） |
| `styles.css` | 视觉：`--ab-*` 亮/暗令牌复制自 `apps/web/src/index.css`，圆角按 RADIUS-HALF 刻度（卡 8px、控件 4px），字阶 body14/label13/micro11 近似值；月历网格、拖拽落点指示线（drop-above/drop-below）、超时红标签 |
| `app.js` | store 解析/写入（复制 `lib/dailyGoal.ts` 口径）、legacy 视图派生（仅未来日分支 + createdOrder 排序，过去日仍用旧延续公式）、夹具、月历渲染、清单渲染、HTML5 拖拽重排（legacy：可见条目重编 createdOrder 1..N）、新增/编辑/勾选/删除、localStorage 持久化（历史 legacy 键 `agentboard.proto.dailyGoalCalendar.legacy.v1`，不读写产品键）、自测钩子 `window.__proto_dg` |
| `selftest.mjs` | jsdom 无头交互自测（Node 直跑，依赖 apps/web 的 jsdom，不新增依赖；断言 legacy 键与历史行为） |
| `DESIGN-NOTES.md` | 本文件（描述 legacy 根原型；最终 C 见 `directions/c-day-sheet/` 与 `polish-log.md`） |

## 1. 拍板决策 → 原型落点

| # | 决策 | 原型落点 |
| --- | --- | --- |
| 1 | 月网格 + 选中日清单 | 上方月历卡（7 列、周一首列、徽标数=当日条目数，0 不显示、>9 显示 9+）；点选任意日期，下方清单切换并可直接操作 |
| 2 | 拖拽列表内改位、写入全局 createdOrder | legacy：清单行拖拽重排，drop 后当前可见条目重编 createdOrder 1..N（隐藏条目不动；selftest 断言 legacy 昨天列表翻转）。最终 C：全局 (createdOrder,id) 槽位替换后全部条目重编 1..N、`nextOrder=N+1`，见 `directions/c-day-sheet/app.js` |
| 3 | 只有「今天」额外显示之前未完成项；未来日只显示该日自己的目标 | legacy `entriesForDate`：d>today 仅取 createdDate=d；d<=today 取旧公式（自有+延续）。最终 C：仅 d===today 用延续公式，过去与未来都只取 createdDate=d |
| 4 | 入口改日历图标；旧 /daily-goal 重定向 | 控制条「主页入口示意」展示标题旁日历图标按钮（原「回看」文字位置）；路由为设计稿口径（§16.5），原型不实现路由 |
| 5 | 未来日期与今天同权限 | 选未来日可新增/编辑/勾选/删除/拖拽；doneDate=所看日期（D2） |
| 6 | 苹果日历/备忘录结构 + 现有设计系统 | 左栏+月历+清单三段结构；颜色/圆角全部来自 `--ab-*` 令牌；图标内联 SVG，无第三方资产 |

## 2. 夹具（相对当日生成，重置夹具按钮可恢复）

| id | 文本 | createdDate | done | 说明 |
| --- | --- | --- | --- | --- |
| g1 | 整理周报初稿 | 今天-2 | 否 | 延续项，今天列表带「超时」 |
| g2 | 回复评审意见 | 今天-1 | 否 | 延续项 |
| g3 | 准备日历评审材料 | 今天 | 否 | 今日自有 |
| g4 | 下午跑步 30 分钟 | 今天 | 否 | 今日自有 |
| g5 | 清理收件箱 | 今天-1 | 是（doneDate=今天-1） | 只在昨天视图显示已完成态 |
| g6 | 给看板提改进建议 | 今天 | 是（doneDate=今天） | 今天列表已完成态 |
| g7 | 规划下周三件事 | 今天+3 | 否 | 未来日自有 |
| g8 | 预约体检 | 今天+6 | 否 | 未来日自有 |

今天列表初始 = g1,g2,g3,g4,g6（5 条）；今天+3 = g7；今天+6 = g8；未来日不带入延续项。昨天列表：legacy 根原型（旧延续公式）= g1,g2,g5；最终 C（仅 createdDate=昨天）= g2,g5。

## 3. 自验方式与结果

- `node --check app.js`：语法校验通过。
- `node selftest.mjs`：jsdom 无头交互 28/28 通过（加载/夹具、切日、今天延续项、未来日规则、新增、编辑、勾选、拖拽重排与重编、跨日顺序影响、删除、切月往返、重置夹具）。2026-12-18 二轮把 `selftest.mjs` 的 `KEY` 断言从产品键同步为 legacy 键 `agentboard.proto.dailyGoalCalendar.legacy.v1` 后重跑仍为 28/28；该自测只覆盖 legacy 根原型，最终 C 的验收见 `polish-log.md`。
- 既有应用测试：dailyGoal.test.ts（18）、DailyGoalList.test.tsx（23）、dailyGoalsSync.test.tsx（6）、dailyGoalHistory.test.tsx（8）共 55 例全绿（本卡未改应用代码）。
- 真实浏览器（ZCode 内置 Chromium，`http://127.0.0.1` 临时静态服务）已验证：左栏常驻与整页结构（DOM 快照）、今天徽标 5、切日到未来日只显自有条目、未来日新增/编辑/勾选（createdDate=doneDate=2026-12-21）、今天列表不含未来条目、拖拽重排 [g2,g1,g3,g4,g6] 且 createdOrder 重编 1..5、跨日影响（昨天列表翻转为 [g2,g1,g5]）、刷新后持久化、切月往返、深浅色切换（computed style 核对）、重置夹具。截图存档：`screenshots/light-today.png`、`screenshots/dark-today.png`（未人工目检，供验收参考）。
- 未验证项（如实标注）：原生鼠标拖拽手势未在真实浏览器验证——内置浏览器合成鼠标路径不触发 HTML5 DnD（`cua.drag` 超时），拖拽链路以页面内合成 dragstart/dragover/drop 事件（真实 Chromium 事件循环）+ jsdom 断言覆盖；`file://` 直接双击打开未测（验证走 http 静态服务）；拖拽手感与像素级视觉未目检。

## 4. 与正式实现的偏差与简化（原型限定）

- localStorage 直连：正式实现走服务端 SQLite 主存储 + localStorage 缓存（§15），原型只有 localStorage 一层。
- 左栏是静态示意（非真实 SideBar 组件）；路由、重定向、主页入口替换均未实现（本卡非目标）。
- 「今天」取页面加载时的本机日期，未做跨零点 60s tick。
- 拖拽为 HTML5 DnD，桌面鼠标路径；legacy 原型未做键盘拖拽替代与 event.button 过滤（RW-2/RW-3）；最终 C 已实现（grip 聚焦 ↑/↓ 重排、pointerdown 仅接受主键 button===0），见 `directions/c-day-sheet/app.js` 与 `polish-log.md`。
- 未在当前列表的条目（历史已完成、未来新建）在重排时保持原 createdOrder，与重编值并列时由 id 裁决（§16.3）。
