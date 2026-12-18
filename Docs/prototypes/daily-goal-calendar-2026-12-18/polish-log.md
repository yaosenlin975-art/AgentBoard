# 方向 C「日期主屏 · 侧写清单」两轮打磨记录（2026-12-18，卡 e4cd0fe7）

范围：只动 `Docs/prototypes/daily-goal-calendar-2026-12-18/**` 的方向 C 与 legacy 配套文档/自测；不接正式应用、不改 `apps/**` / `desktop/**` / API / 路由。最终入口 `directions/c-day-sheet/index.html`（方向 C）；根目录 `index.html` + `app.js` 是历史 legacy 原型，不是最终 C（见 `DESIGN-NOTES.md` 顶部边界说明）。

## 0. 实测方法

- 工具：Python Playwright（headless Chromium `C:\Users\31633\AppData\Local\ms-playwright\chromium-1243\chrome-win64\chrome.exe`）+ 仅监听 `127.0.0.1` 的临时静态 HTTP 服务；每个脚本有限超时，浏览器进程随上下文关闭。
- 首轮脚本（scratch）：`c_round_verify.py 1`（端到端交互 + 截图 + facts JSON）、`c_visual_audit.py 1`（截图边缘像素 + DOM 几何 + 对比度）、`c_probe_round1.py` / `c_probe_states.py`（深色对比度矩阵、滚动条宽、360 视口日格、跨日同步探针）。
- 二轮脚本：`c_round_verify.py 2`（在首轮基础上新增四态对比度、360/320 窄屏稳健性、键盘聚焦滚动检查）、`c_visual_audit.py 2`。
- 截图输出：`directions/screenshots/c-day-sheet-round{1,2}-{viewport,full}.png` 与 `c-day-sheet-round{1,2}-375-{viewport,full}.png`。旧比稿截图（`c-day-sheet-first.png` / `-full.png` / `-375.png` 及 A/B 同名文件）未触碰；旧 `verify_directions.py` 未运行（它会覆写共享截图且断言为旧口径）。
- 数据边界：C 只写 `agentboard.proto.dailyGoalCalendar.cSheet.v1`；产品键 `agentboard.home.dailyGoals.v1` 实测为 `null`（未读写）。源内无 `fetch` / `XMLHttpRequest` / 外链 / CDN。

## 1. 第一轮既有痛点与修改（本轮之前已完成，记录在案）

| 痛点（实物） | 修改 | 证据 |
| --- | --- | --- |
| grip 把手被 `pointer-events: none` 屏蔽，真实鼠标按不到把手、拖不起来 | grip 改为可命中的 44×44 按钮，由 grip `pointerdown` 武装整行拖拽，松开未拖由 `pointerup` 解除 | 首轮实测：真实鼠标从 g2 grip 拖到 g1 上方 → 列表 `['g2','g1','g3','g4','g6']`，`dragstart` 触发 1 次；向下拖 g1 到 g4 下方 → `['g2','g3','g4','g1','g6']` |
| 375 宽度下条目行内编辑被挤压 | 移动端 `.item-text` 16px / 行高 48px、`.agenda-add input` 16px/48px；行内布局压缩把手/勾选/删除间距 | 首轮实测：375 视口 item 305×48、`itemTextFont=16px`、`agendaInputFont=16px`，长文本新增后无横向溢出 |
| 日期选择语境 chip 与「今天」状态对比不清 | 清单头部增加日期 chip（今天/未来日/历史日）与选中日大字页；今天状态用 accent 圆点 + 选中内描边 | 首轮实测仍发现选中今日数字与 chip 对比度不足，见 §2 发现 3，二轮修复 |

## 2. 首轮（Round 1）真实浏览器基线实测

命令：`python c_round_verify.py 1`（scratch）。断言先按本卡逻辑真值校正了 5 条旧口径预期（不是产品 bug）：D3 标题为「12月18日（周五）」不含 ISO 日期；K9/M4/G1 昨天只显示 `createdDate===昨天` 的 `['g2','g5']`（旧延续公式才会出现 g1）；G5 徽标 `today=5 / future+3=1 / yesterday=2`。新增 M7–M9 跨日新条目同步用例。

首轮结果：**71 PASS / 2 FAIL**（校正后）。截图：desktop viewport `1440×900`、full `1440×976`；mobile viewport `375×812`、full `375×1122`。

首轮实测通过项（摘要）：
- 存储：localStorage 仅 `['agentboard.proto.dailyGoalCalendar.cSheet.v1']`；产品键 `null`。
- 桌面 1440×900：日格 145.42–145.44 × 58；grid 1026；day-sheet 1060×434；item 822×48；`body` 14px；`docScrollW=1440` 无横溢。
- 移动 375×812：`body` 16px/24px；`docScrollW=375`、`bodyScrollW=375`、`scrollXAfterToEnd=0`、越界元素 0；日格 44.14×50；item 305×48；正文/输入 16px；移动端可交互目标 <44 的 0 个。
- 键盘：Tab 首个到 skip-link、可达日历导航/今天；Enter/Space 选日且焦点留在日格；grip 聚焦 ↑ 使 g2 上移且焦点回 g2 grip；全局重编 1..8 唯一、`nextOrder=9`。
- 真实鼠标拖拽（grip 跨行上/下）：见 §1；checkbox/删除按钮按下拖动均不触发 `dragstart`、不改顺序；条目文本内拖选不触发拖动且选中字符；右键按 grip 首轮失败（见发现 2）。
- 未来日（今天+3）：只显 g7；新增 order=9、`nextOrder=10`、`createdDate=2026-12-21`；编辑持久；勾选完成 `doneDate=2026-12-21` 且留在未来清单；取消完成 `doneDate=null`；刷新后仍在；删除后 `nextOrder` 不回退；未来完成项不进入今天列表，今天列表不变。
- 日期过滤：昨天 `['g2','g5']`；前天 `['g1']`；今天+6 `['g8']`；今天 `['g1','g2','g3','g4','g6']`；徽标 5/1/2。
- 深色切换、`?clean=1`、console 无错/无 warning/无 pageerror/无失败请求。

首轮发现（均为实测，非 CSS 推算）：

1. **D9 FAIL — skip-link 触区 42px**：desktop `.skip-link` 实测 100×42（<44，focus-only）。移动端为 44。
2. **C5 FAIL — grip 右键会武装拖拽**：在 g1 grip 上右键按下后 `li.draggable` 为 `true`（`during=True after=False`）；`pointerdown` 未过滤主键（RW-3）。
3. **对比度 <4.5（3 处）**：light 选中今日数字 `span.day-num`（18）4.12（accent on accent-soft）；light `#agenda-date-chip.date-chip.is-today` 4.3；dark 选中今日数字 4.35。今日未选中时 accent on card 正常（light 5.84 / dark 8.06）。
4. **窄屏日格余量不足**：375 实测日格 44.14×50，仅 0.14px 余量；360 视口（等价 375 减 Windows 经典 15px 滚动条，或 360 宽设备）实测 35 格全为 42×50（<44）。headless 滚动条宽实测 0（`innerWidth-clientWidth=0`），无法直接模拟经典滚动条，以 360 视口实测作为依据。
5. **跨日同步（探针 + 脚本 M7–M9，通过）**：在昨天新增条目（order 9）→ 今天列表末尾可见；在今天的清单把它拖到 g1 上方 → 今天 `[new,g1,g2,g3,g4,g6]`，切回昨天 `[new,g2,g5]`；全局 `createdOrder` 1..9 唯一，`nextOrder=10`（g5 隐藏仍保槽位 5，g6 到 9）。
6. **视觉审计（PIL + DOM，round1）**：无 clipped / overlap / cardClip；today 格内圆点与数字/徽标不重叠；mobile demo-bar 折 3 行（原型控制条，非产品 UI，不改）；左右边缘非背景像素 0。

## 3. 第二轮改动（仅在上述实测发现后修改，保持设计简洁）

| 发现 | 改动 | 位置 |
| --- | --- | --- |
| 发现 1（skip-link 42px） | `.skip-link` 增加 `display:inline-flex; align-items:center; min-height:44px`，实测高 44 | `directions/c-day-sheet/styles.css:59-74` |
| 发现 2（右键武装拖拽） | grip `pointerdown` 首行加 `if (ev.button !== 0) return;` | `directions/c-day-sheet/app.js:375-379` |
| 发现 3（对比度） | 删除 `.cell.is-selected.is-today .day-num { color: var(--ab-accent) }` 覆盖，选中日数字统一 `--ab-ink`（保留今天圆点 + 2px accent 内描边）；补 `.cell.is-selected.is-outside:hover .day-num` 防 hover 覆盖；`.date-chip.is-today` 文字改 `--ab-ink`（保留 accent 边框与 accent-soft 底） | `directions/c-day-sheet/styles.css:270-272`、`styles.css:317` |
| 发现 4（窄屏日格 <44） | 月历周标题与网格包进 `.cal-scroll > .cal-inner`；移动端 `.cal-scroll { overflow-x:auto; overscroll-behavior-x:contain }`、`.cal-inner { min-width:320px }`；`.cal-card` 移动端水平 padding 4→2px（375 下不触发横滚，更窄时只在日历容器内部横滚，页面无横溢） | `directions/c-day-sheet/index.html:57-64`、`styles.css:194`、`styles.css:507-509` |

legacy 配套（不动根原型逻辑）：
- `selftest.mjs:24`：`KEY` 断言从产品键同步为 `agentboard.proto.dailyGoalCalendar.legacy.v1`；重跑 `node selftest.mjs` 为 28 passed / 0 failed（历史行为断言原样保留）。
- `DESIGN-NOTES.md`：顶部加「历史 legacy 说明」，标清根原型不是最终 C、legacy 键名、过去日旧延续公式、可见项重编 1..N 属 legacy 行为；夹具/自验/偏差小节同步标注。
- `README.md`：最终入口 `directions/c-day-sheet/index.html` 明确；登记 `polish-log.md` 与两轮截图文件；存储边界表根旧原型键为 legacy。

## 4. 二轮重截确认（Round 2）

命令：`python c_round_verify.py 2` → **91 PASS / 0 FAIL**；`python c_visual_audit.py 2`。

- 截图尺寸（实测 PNG 头）：round2 desktop viewport `1440×900`、full `1440×976`；mobile viewport `375×812`、full `375×1122`（与 round1 同尺寸）。
- 对比度（实测四态全量文字遍历）：`light_today` 71 行 / `dark_today` 71 行 / `light_future` 69 行 / `dark_future` 69 行，低于 4.5 的均为 0 行（含选中今日数字、今日 chip）。
- 桌面 1440×900：日格 145.42–145.44×58；`body` 14px；`docScrollW=1440`；可交互目标 <44 的 0 个（skip-link 已 44 高）。
- 移动 375×812：日格 44.70–44.72×50（grid 321）；`docScrollW=375`、`scrollXAfterToEnd=0`、越界元素 0；可交互目标 <44 的 0 个；item 305×48；正文/输入 16px。
- 360×800（等价经典滚动条宽度）：日格 44.56–44.58×50；`docScrollW=360`、`scrollXAfterToEnd=0`；`.cal-scroll` clientW 306 / scrollW 320（内部横滚 14px）；滚到末尾最后一列 right=352≤360、`window.scrollX=0`；键盘聚焦末格仍在视口内（left 307.42 / right 352）、页面未横滚；<44 目标 0。
- 320×700：日格 44.56–44.58×50；`docScrollW=320`；`.cal-scroll` 266/320（内部横滚 54px）；滚到末尾 lastRight=312≤320；键盘聚焦末格在视口内；<44 目标 0。
- 真实鼠标拖拽/手势（二轮复测）：g2 grip 上拖到 g1 上方 `['g2','g1','g3','g4','g6']`、g1 下拖到 g4 下方 `['g2','g3','g4','g1','g6']`，`dragstart` 触发；checkbox/删除/文本选择不触发拖动；右键按 grip `draggable` 保持 `False`（C5 转 PASS）。
- 跨日同步（M7–M9）：新增昨日项 order 9 → 今天末尾；今日拖到 g1 上方 → 今天 `[new,g1,g2,g3,g4,g6]`、昨天 `[new,g2,g5]`；orders 1..9 唯一、`nextOrder=10`。
- 持久化：刷新后未来日新增/编辑保留，localStorage 仅 C 键，产品键 `null`。
- 视觉审计（round2）：desktop/mobile 的 clipped、overlaps、cardClips、contrastBelow、small 均为空；四张截图左右边缘非背景像素 0；today 格内 dotOverlapsNum=false。
- 控制台：desktop、mobile、360、320 四个上下文均无 console error/warning、pageerror、requestfailed。

## 5. 逐项 PASS/FAIL 汇总（二轮）

| 项 | 结果 | 实测值 |
| --- | --- | --- |
| 截图尺寸 desktop viewport/full | PASS | 1440×900 / 1440×976（round1、round2 一致） |
| 截图尺寸 mobile viewport/full | PASS | 375×812 / 375×1122（round1、round2 一致） |
| 触区最小尺寸 desktop | PASS | 可交互目标最小 ≥44（skip-link 100×44；icon-btn 44×44；ghost/primary 44 高） |
| 触区最小尺寸 mobile 375 | PASS | 日格 44.70×50；可交互目标 <44 数量 0 |
| 触区最小尺寸 360 / 320 | PASS | 日格 44.56×50（容器内横滚 14 / 54px，页面无横溢） |
| 日期过滤 | PASS | 今天 `[g1,g2,g3,g4,g6]`；昨天 `[g2,g5]`；前天 `[g1]`；未来+3 `[g7]`；未来+6 `[g8]`；未来完成项不进今天 |
| 全局排序 / 拖拽 | PASS | 真实鼠标上下跨行；重编 1..N 唯一；`nextOrder=N+1`；跨日同步 `[new,g2,g5]`；隐藏项保槽位 |
| 持久化 / 存储边界 | PASS | 刷新保留；仅 `agentboard.proto.dailyGoalCalendar.cSheet.v1`；产品键 `null` |
| 未来日增改删/完成取消 | PASS | `createdDate=doneDate=选中未来日`；取消后 `doneDate=null`；删除不回退 nextOrder |
| 对比度（亮/暗 × 今日/未来选中） | PASS | 4 态共 280 行文字，<4.5 的 0 行 |
| 控制台 / 外链 / API | PASS | console/pageerror/requestfailed 0；源无 fetch/XHR/http(s)/CDN |
| 根 selftest（legacy） | PASS | 28 passed / 0 failed（KEY 已同步 legacy） |
| `node --check` 三方向 + 根 app.js | PASS | 4 个文件 exit 0 |

## 6. 说明与未决

- 375 视口下经典 15px 滚动条无法在 headless 直接复现（实测滚动条宽 0），以 360 视口等价验证；`min-width:320px` 留出约 0.56px 余量，375 无内部横滚。
- mobile demo-bar 折 3 行属原型控制条（非产品 UI），本轮不改。
- 旧 `verify_directions.py` 保持原样未运行；A/B 原型与既有截图未改动。
