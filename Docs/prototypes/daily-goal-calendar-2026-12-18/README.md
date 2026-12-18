# 今日目标日历 · C 方向静态原型（2026-12-18）

本目录是「今日目标日历」界面的**静态可点原型**（卡 `e4cd0fe7`）。用户已选定 C「日期主屏 · 侧写清单」，A/B 留作比稿历史。数据为**本地夹具**（独立 localStorage 原型键），**不调用真实 API、不写产品键** `agentboard.home.dailyGoals.v1`，尚未接入正式应用。

## 最终入口与历史文件

| 路径 | 角色 |
|---|---|
| `directions/c-day-sheet/index.html` | **最终入口**：已选定的方向 C「日期主屏 · 侧写清单」 |
| `directions/index.html` | 三方向历史比较页（A/B/C 截图卡与可点入口，C 已选定） |
| `directions/a-calendar-ledger/` | 方向 A 历史比稿，非最终 |
| `directions/b-compact-desk/` | 方向 B 历史比稿，非最终 |
| 根 `index.html` + `app.js` | 更早的单页旧原型（历史），非最终 |
| `directions/spec/`、`DESIGN-NOTES.md`（legacy 根原型说明）、`selftest.mjs` | 规格与自测记录（阅读用） |
| `polish-log.md` | 方向 C 两轮真实浏览器实测与打磨记录（首轮痛点/修改、二轮截图观察/发现/改动/重截确认、逐项 PASS/FAIL） |
| `directions/screenshots/c-day-sheet-round{1,2}-*.png` | 方向 C 两轮实证截图（1440×900 viewport/full 与 375×812 viewport/full）；`c-day-sheet-first.png` 等旧比稿截图保留不动 |

## 打开方式

本轮已验证通过本地静态 HTTP 服务打开最终 C 原型。在本目录运行：

```
python -m http.server 8000 --bind 127.0.0.1
# 然后访问 http://127.0.0.1:8000/directions/c-day-sheet/
```

方向 C 页内控制条提供：重置夹具、切换深浅色、跳「全部方向」比较页。加 `?clean=1` 隐藏原型控制条，看纯净界面。

## 存储边界

| 页面 | localStorage 键 |
|---|---|
| 方向 C | `agentboard.proto.dailyGoalCalendar.cSheet.v1` |
| 方向 A | 独立 prototype 键（见 `directions/a-calendar-ledger/app.js` 的 `KEY`） |
| 方向 B | 独立 prototype 键（见 `directions/b-compact-desk/app.js` 的 `KEY`） |
| 根旧原型 | `agentboard.proto.dailyGoalCalendar.legacy.v1` |

产品键 `agentboard.home.dailyGoals.v1` 不被任何原型读写；深浅色切换不持久化。

## 契约口径（最终 C 原型，正式应用待实施）

- 详细口径见 `directions/spec/spec.md` 与 `../../design-daily-goal.md` §16。
- 今天（d = today）：显示 `createdDate <= d && (!done || (doneDate !== null && doneDate >= d))` 的条目；
- 非今天：只显示 `createdDate === d` 的自有目标；
- 列表按全局 `createdOrder` 升序，相等以 **id 直接字典序**裁决；
- 拖拽改位 = 全局槽位替换（隐藏条目保持原槽位与相对次序），随后全量重编号 `createdOrder` 为 1..N，`nextOrder = N + 1`；
- 未来日可增 / 改 / 删 / 完成与恢复；新增使用 `nextOrder` 并递增，删除不回退；重排按上一条重建 `nextOrder`。
