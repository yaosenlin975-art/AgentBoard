# 来源与借鉴记录 · Apple Calendar / Apple Notes

- 抓取日期：2026-12-18。既有记录的文件落盘时间为 09:21–09:24，UTC+08:00。
- 取证归属：既有抓取联网请求 support.apple.com，保存原始 HTML 与抽出的 TXT。主会话已实际回读下列三份主引来源的原始 HTML，并核对对应 TXT。本次 PM 仅据主会话已核实的缓存记录修订 Markdown，未联网、未重新读取 scratch。
- 原文证据位置（会话 scratch，不属于仓库交付物）：`C:\Users\31633\.pi-desktop\scratch\d4281c48-afa1-46dd-aa94-80b3594833fe\apple-sources\`，每个页面一份 `.html` 与一份 `.txt`。
- 页面版本以缓存中的 URL 为准。Calendar 路径带 `/27.0/mac/27`，Notes 路径带 `/4.13/mac/27`。Apple 会更新指南，以下取证记录只对应 2026-12-18 快照。

## 1. 主引来源（主会话已核实的缓存证据）

### Calendar · Change how you view events in Calendar on Mac

- 缓存 HTML 标题：Change how you view events in Calendar on Mac - Apple Support。
- 缓存 HTML `og:url`：https://support.apple.com/guide/calendar/change-how-you-view-events-icl28064/27.0/mac/27
- 证据文件：`apple-sources/calendar-views.html` / `.txt`。
- TXT 已核实短引："Select or deselect the calendar's checkbox in the Calendar list."
- 可引用事实：Calendar list 用复选框控制日历显示/隐藏。该页介绍日历视图，不支持把本项目「上方整月网格 + 下方日期页清单」称为 Apple 原生结构。

### Notes · Add lists in Notes on Mac

- 缓存 HTML 标题：Add lists in Notes on Mac - Apple Support。
- 缓存 HTML `og:url`：https://support.apple.com/guide/notes/add-lists-apd93c815aa0/4.13/mac/27
- 证据文件：`apple-sources/notes-add-lists.html` / `.txt`。
- TXT 已核实短引：
  - "you can also check or uncheck items, reorder items, and convert existing paragraphs into a checklist."
  - "Reorder items in a checklist: Click and hold a checklist item, then drag it to a new location."
- 可引用事实：笔记内容可使用 checklist；清单项可勾选/取消勾选，也可按住后拖到新位置重排。
- 借鉴边界：这些事实支持本项目清单的勾选与拖动机制，不规定本项目跨日期的排序作用域或 `createdOrder` 算法。

### Notes · View your notes in Notes on Mac

- 缓存 HTML 标题：View your notes in Notes on Mac - Apple Support。
- 页面 URL：https://support.apple.com/guide/notes/view-your-notes-apd8b73d28be/4.13/mac/27
- 证据文件：`apple-sources/notes-view.html` / `.txt`。
- TXT 已核实短引：
  - "Select a folder under an account in the sidebar."
  - "Notes in the selected folder appear to the right of the list of folders."
  - "Click a note in the notes list or double-click a note in gallery view to view its contents."
- 可引用事实：侧栏所选文件夹决定笔记列表，选中列表中的笔记可查看其内容。
- 借鉴边界：借「选中上下文决定显示内容」的层级，不照搬文件夹 + 笔记列表 + 正文的结构。C 方向用选中日期决定下方日期页内容，是本项目的映射设计。

## 2. 补充来源（沿用同日抓取记录）

### Calendar · Use reminders in Calendar on Mac

- 标题：Use reminders in Calendar on Mac - Apple Support。
- URL：https://support.apple.com/guide/calendar/use-reminders-icl873b9a527/27.0/mac/27
- 证据文件：`apple-sources/calendar-use-reminders.html` / `.txt`。
- 既有抓取短引：
  - "You can view, create, edit, and complete scheduled reminders from the Reminders app right in Calendar."
  - "Select the Scheduled Reminders checkbox in the calendar list."
  - "Complete reminders are dimmed."
  - "To mark a reminder as incomplete, deselect."
- 补充用途：Calendar 内处置定时提醒、完成项变暗与取消完成的机制参考。它属于 Calendar 与 Reminders 集成的补充来源，**不能替代 Notes 的 checklist 与选中内容两份主引证据**，也不是要求本项目变成 Reminders。

其他辅助页面保留为来源档案，不承担本轮上下布局或全局排序规则的证据责任。本次 PM 未联网复核这些页面。

| 标题 | URL | 既有抓取记录要点 |
|---|---|---|
| Calendar User Guide for Mac | https://support.apple.com/guide/calendar/welcome/mac | 指南入口；集中跟踪会议、事件与预约 |
| Get started with Calendar on Mac | https://support.apple.com/guide/calendar/get-started-iclc0d84c7fa/27.0/mac/27 | 加账户、建事件、加备注/附件、设提醒 |
| Notes User Guide for Mac | https://support.apple.com/guide/notes/welcome/mac | 指南入口 |
| Get started with Notes on Mac | https://support.apple.com/guide/notes/get-started-apd441e46563/4.13/mac/27 | "use longer notes to save checklists, images, web links"；工具栏可加 checklist |
| Create and edit notes on Mac | https://support.apple.com/guide/notes/create-and-edit-notes-not9474646a9/4.13/mac/27 | 笔记首行成为标题；编辑自动保存 |
| Sort and pin notes on Mac | https://support.apple.com/guide/notes/sort-and-pin-notes-apdb54e469b6/4.13/mac/27 | 默认按最近修改排序；可设默认排序或仅作用于所选文件夹；"The option you choose applies to notes in only this folder."；可置顶 |

## 3. 借一层，不借一身

| 证据或规则归属 | 在本项目映射成什么 | 不借的表达或边界 |
|---|---|---|
| Calendar 视图与 calendar list 复选控制显隐 | 用月网格表达日期上下文，目标数徽标提示密度；这是项目映射，不是复刻 Calendar list | 不做多日历/多账户复选列表，不借工具栏、分类配色与红白外观 |
| Notes checklist 可勾选/取消、拖动重排 | 目标勾选切换 `done`；列表内上下拖动与键盘 ↑/↓ 改序 | 不借黄色纸面、文件夹树、笔记编辑器工具条、置顶、画廊与标签 |
| Notes 选中笔记后查看内容 | 选日期后显示该日目标；C 已选布局为上方月网格，下方日期大字块 + 侧写清单 | 上下结构与日期大字块是本项目设计推断，不称 Apple 原生 |
| 用户拍板的全局排序 | `createdOrder` 为全局可编辑排序字段；按 `(createdOrder, id)` 排序，id 直接字典序；可见 ID 填回全局原槽位后，全量唯一编号 `1..N`，`nextOrder=N+1` | 不是 Apple 官方排序算法；不照搬每文件夹独立排序，不引入分数索引等替代方案 |
| Calendar 内 Reminders 集成（补充） | 完成项弱化、可取消完成的补充参考 | 不替代 Notes 主引来源，不增加提醒时间或 Reminders 数据接入 |

## 4. 明确不声称的事

- 本次核实的页面不支持把「上方月历 + 下方清单」或全局 `createdOrder` 说成 Apple 原生机制。它们是用户约束下的项目设计，不是 Apple 事实。
- Notes 已有主会话核实的缓存证据，不能再写「Notes 未实际取证」。本次 PM 未联网，也不把主会话的核验写成本次 PM 亲自抓取。
- 本原型不是 Apple Calendar、Notes 或 Reminders 的视觉复刻，不使用其图标、截图、品牌色、专用字体或商标资产。
- 本原型不接真实 Apple 数据，不需要 iCloud、Apple ID、账户授权或任何第三方 API。
- 本轮参考的仍是 Calendar + Notes 的机制层；Calendar 内 Reminders 仅作补充。

## 5. 已定边界与后续接线事项

1. 用户已选择 C 日期主屏 · 侧写清单，见 [`../../direction-approved.md`](../../direction-approved.md)。A/B 仅留档，本次选择不授权正式应用实现。
2. 日期规则已定。过去与未来仅 `createdDate === d`；只有今天带入之前未完成项。全局槽位替换、全量唯一 `1..N` 与 `nextOrder=N+1` 已定，不再把局部编号或分数索引列为待选方案。
3. 正式应用已有 §15 所记的本机 SQLite 主存储与 `GET/PUT /api/daily-goals`。静态原型不调用这些 API，只使用方向专用键，不读写产品键 `agentboard.home.dailyGoals.v1`，不改变产品缓存/迁移契约。
4. 主页入口仅计划替换「今日目标」标题旁的「回看」文字为内联 SVG 日历图标，不是首页内嵌月历，不新增侧栏项。新日历路由、旧 `/daily-goal` 重定向与正式视图保留左栏仍待实施；原型示意不代表真实接线。
5. 重复目标、提醒时间、多清单/分类等仍不在本阶段。没有新增待用户拍板的方向问题；原型运行验收与正式接线不在本次 Markdown 修订内。
