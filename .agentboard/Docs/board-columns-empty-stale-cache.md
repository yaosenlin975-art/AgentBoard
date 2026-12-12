---
id: edfdbd02-32d5-42c1-b10d-63ef75afcfd4
slug: board-columns-empty-stale-cache
title: "看板列表与侧栏计数对账及WS漏帧自愈"
revision: 3
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: ui
category: solved
landed: landed
sources:
  - source_id: s1
    source_type: file
    locator: apps/web/src/api/ws-updaters.ts
    captured_at: 1797093648750
    content_hash: 49d0e30043a582f83f13100e622c0b99dd88447351534bf9376167641fc4d56c
  - source_id: reconciliation
    source_type: file
    locator: apps/web/src/components/board/useBoardReconciliation.ts
    captured_at: 1797093648750
    content_hash: 169c41713c8f2c5534ae3e0558c4bdc5a9c212dd7db038dce9152ea3644878fe
  - source_id: properties
    source_type: file
    locator: apps/web/src/test/boardReconciliation.test.tsx
    captured_at: 1797093648750
    content_hash: 599619a2d71b32fb05da1754e7dc21ec20e6a06197a3cd5f7a75c3b78851e471
evidence:
  - source_id: s1
    locator: "apps/web/src/api/ws-updaters.ts:172-181"
  - source_id: s1
    locator: apps/web/src/test/boardColumnVisibility.test.tsx
content_hash: 1e5108d0bc233975f758e5cf51aee6df76ec34142ff0c90be43e607c3b7f99bd
expires_at: null
created_at: 1797058700837
updated_at: 1797094837635
created_by: agentboard-mcp
updated_by: web-ui-exec
change_note: ""
---

## 适用症状
看板状态列计数小于侧栏计数，直接 GET /api/issues 与 GET /api/issues/counts 一致。列表和标签栏共用 ['issues', workspaceId]。

## 重要更正：实机原现象不等于缓存陈旧
2026-12-13 00:55 的新包实测：真实列表缓存190卡、状态17/3/34均与服务端一致，但列仍0/0/32。原因是持久化状态筛选select.value=待验收，且该筛选按叶子口径排除了2张父卡。清除筛选立即17/3/34。待规划由历史16变17是现场新增卡，不是计数错误。筛选隐蔽性另见9e208dee-8730-41d6-9fd7-05813dd7a8d7，尚未修复。下述对账补强真实有效，但不能宣称其解决原现象全部根因。

## 缓存自愈缺口链
- main.tsx 全局 staleTime: Infinity；列表旧快照在重挂载后仍可持续。
- ws.ts 的 400ms 失效去重与拖拽冻结可跳过列表重取；writeIssue upsert 只修复已收到的新建帧，不修复漏帧。
- 修复前首次 WS 成功不失效，首连失败空窗也没有补偿；冻结 release 只回放已收到的 issue.changed。
- WorkspaceList.tsx 的 countsQuery 无 refetchInterval。原页关于“counts 独立15s轮询”的结论不成立；15s 原本仅轮询 workspaces 元信息。

## 已落地的数据流
- Board 挂 useBoardReconciliation：当前 workspace 的轻量 counts 每15s刷新，queryKey 为 ['issues','counts',[workspaceId]]。
- 订阅 counts 网络 fetch-success；排除 WS 手工 setQueryData 投影。比较完整未筛选列表状态直方图（含子卡、关闭态和所有返回状态）。
- 不相等时 refreshIssueList 取消旧列表请求并精确 invalidate ['issues',workspaceId]；并发修复合并，绕过 WS 的400ms去重。
- 每次 WS open 补取已缓存列表，涵盖首次成功及重连；冻结期间跳过补取，最终 release 总是补取。
- release 引用计数且每个 release 闭包幂等；拖拽取消、PATCH失败、卸载均走现有 release 接线。
- workspaceLabels 不建第二份缓存，列表追平后标签 observer 同步更新。

## 不变量与边界
- 只有权威网络 counts 可以触发对账。WS 的 counts 投影不作为完整性证据。
- 比较原始完整列表，不比较折叠、筛选或列可见性后的 UI 数量。
- counts 相等只能证明状态数量相等，不能证明相同数量的卡内容、标签或身份相同。WS open 和冻结 release 补偿不依赖 counts 差异。
- 新鲜度保证条件：Board已挂载、应用前台、网络成功、counts与列表读取期间数据能收敛；15s是轮询调度周期，不是断网/后台下的硬性延迟上限。

## 验证入口
- boardReconciliation.test.tsx：陈旧0/0/32与新鲜16/3/34、标签共享缓存、15s定时器接线、WS投影排除、取消及PATCH失败释放。
- 生成属性：枚举255种四状态直方图，排列不影响相等性，漏任意首卡必须不相等。
- ws.test.ts：首次成功、首连失败后重试成功及重连恢复。
- 保留 wsUpdaters、dragSettle、boardCreateRefresh、boardColumnVisibility 回归。

## 未验证项
2026-12-13 已以0.1.0+2612130045/c46f737重建安装；清除筛选后三列与侧栏17/3/34一致。00:57:46真实QueryClient内存注入0/0/32，00:58:00轻量counts触发完整issues重取，14.35秒后恢复17/3/34，无服务端写入或reload，证据见fff59b91评论265e0b08。源码dist25个当前文件全部与安装同名文件一致，实际加载index-LaWahkMf.js；另63个历史hash资源滞留，整树不一致，另见30487c1f。

尚未逐条真机执行WS重连和拖拽失败；不能以单测替代实机。默认高并发全量时截图属性测试曾5s超时，限定2 workers后全量通过。
