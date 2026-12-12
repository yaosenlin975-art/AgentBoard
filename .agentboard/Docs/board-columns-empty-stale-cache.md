---
id: edfdbd02-32d5-42c1-b10d-63ef75afcfd4
slug: board-columns-empty-stale-cache
title: "看板状态列空但侧栏计数非零：列表缓存陈旧 + WS 新建帧不入列"
revision: 1
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: ui
category: solved
landed: null
sources:
  - source_id: s1
    source_type: file
    locator: apps/web/src/api/ws-updaters.ts
    captured_at: 1797058634382
    content_hash: 54c79caf95ccc72b3f81dca47590963432713a4ebe0777a6494706783d96ea9c
evidence:
  - source_id: s1
    locator: "apps/web/src/api/ws-updaters.ts:172-181"
  - source_id: s1
    locator: apps/web/src/test/boardColumnVisibility.test.tsx
content_hash: 1ebf4f1552699c43bc9c9bd18526d14336f3842ec530bd05b0b8d1e29fed5cf1
expires_at: null
created_at: 1797058700837
updated_at: 1797058700837
created_by: agentboard-mcp
updated_by: agentboard-mcp
change_note: ""
---

## 适用症状
看板某（几）个状态列空，但左侧工作区栏计数非零；MCP/HTTP 直读列表能取到这些卡。典型为「待规划/进行中」两列空而「待验收/已关闭」正常。

## 排查顺序（先排除服务端，再定位 web 缓存）
1. 服务端无过滤：`GET /api/issues?workspace=`（web 仅传 workspace，见 apps/web/src/api/endpoints.ts:37-39）→ issueRoutes.ts:376-410 无 status/kinds/unclaimed/limit 时全量返回。直读 HTTP 对比 `/api/issues` 与 `/api/issues/counts` 口径是否一致。一致 ⇒ 数据在，非服务端过滤。
2. 字典/分桶：`GET /api/workspaces/:id/statuses` 是否内置五态；groupByColumn（apps/web/src/lib/dnd.ts:165-175）按 status 名分桶，无 kind 错配。
3. 根本在 web 列表缓存陈旧：main.tsx:58 `staleTime:Infinity`，WS 为唯一新鲜源；列计数取 grouped[status].length（Board.tsx:203/714/730）。

## 根因
修复前 ws-updaters.ts `writeIssue` 对新建帧 `if(!current||updated_at<…)return existing`：新卡只 patchIssueCounts +1（侧栏非零），却不追加进列表 → 对应列空。ws.ts:132-144 PERF-8 400ms 去重可吞掉 ['issues',ws] 失效，放大陈旧；侧栏 counts 走独立 15s 轮询（endpoints.ts:87）→ 与陈旧列表分叉，呈现「列空、侧栏非零」。staleTime:Infinity 使陈旧在同会话内持续（重挂载不重取）。

## 修复（d73a701 [cca73f23]）
writeIssue 改 upsert（ws-updaters.ts:175-179）：`if(!current)return[...existing,issue]`。关键：ws.ts handleEvent(217-232) 先 patchServerEvent 直补缓存、后 invalidate，故直补不受 PERF-8 去重影响，新建帧（含 claimed_by=agentboard-mcp 占用卡）即时入列。

## 验证方法
- 回归：apps/web/src/test/boardColumnVisibility.test.tsx（commit 919355b）①新鲜取数各列计数与服务端一致（含父子树、占用卡）；②陈旧缓存停两列空快照时，WS 新建帧（模拟失效被去重吞掉）仍入列。临时禁 append 复现红、恢复绿。
- 红绿取证：把 `if(!current)return[...existing,issue]` 临时改回 `return existing` 跑②必红（count 恒0），恢复必绿。

## 未验证项
真机验收需重新构建 web 并部署（安装目录 D:\Program Files\AgentBoard 为旧 dist）；数据路径已用 HTTP 实测 + 渲染回归佐证。关联卡：cca73f23（新建不刷新）、4f885659（两列空）。