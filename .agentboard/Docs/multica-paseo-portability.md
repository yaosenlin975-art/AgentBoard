---
id: 4805ce8a-fab2-41a5-af29-68258c75af32
slug: multica-paseo-portability
title: "multica / paseo 可移植性结论"
revision: 4
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: board
category: open
landed: landed
sources:
  - source_id: "file:Docs/research/refs-portability.md"
    source_type: file
    locator: Docs/research/refs-portability.md
    captured_at: 1796130028319
    content_hash: f91fb940df636cc672fc15194c4daca8baf106859db54f4fe4a9244f246a80b0
  - source_id: "file:Docs/research/ours-vs-refs.md"
    source_type: file
    locator: Docs/research/ours-vs-refs.md
    captured_at: 1796130028319
    content_hash: 8bb948ef8c6a6aa5e4639437b6846ceab834b59d275f9035f91b7bb5f808c177
evidence:
  - source_id: "file:Docs/research/ours-vs-refs.md"
    locator: "Docs/research/ours-vs-refs.md:9-76"
  - source_id: "file:Docs/research/ours-vs-refs.md"
    locator: "Docs/research/ours-vs-refs.md:77-132"
  - source_id: "file:Docs/research/ours-vs-refs.md"
    locator: "Docs/research/ours-vs-refs.md:133-155"
  - source_id: "file:Docs/research/refs-portability.md"
    locator: "Docs/research/refs-portability.md:7-99"
  - source_id: "file:Docs/research/refs-portability.md"
    locator: "Docs/research/refs-portability.md:101-181"
  - source_id: "file:Docs/research/refs-portability.md"
    locator: "Docs/research/refs-portability.md:183-293"
content_hash: 0c9d4b2079f40b82e66bf06ff77e19795f4ef2d3c7b44791f40f4582dc0ed296
expires_at: null
created_at: 1796125889135
updated_at: 1796137516390
created_by: kb-cli
updated_by: kb-cli
change_note: ""
---

---
id: 4805ce8a-fab2-41a5-af29-68258c75af32
slug: multica-paseo-portability
title: "multica / paseo 可移植性结论"
revision: 2
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: board
category: open
landed: proposed
sources:
  - source_id: "file:Docs/research/refs-portability.md"
    source_type: file
    locator: Docs/research/refs-portability.md
    captured_at: 1796130028319
    content_hash: f91fb940df636cc672fc15194c4daca8baf106859db54f4fe4a9244f246a80b0
  - source_id: "file:Docs/research/ours-vs-refs.md"
    source_type: file
    locator: Docs/research/ours-vs-refs.md
    captured_at: 1796130028319
    content_hash: 8bb948ef8c6a6aa5e4639437b6846ceab834b59d275f9035f91b7bb5f808c177
evidence:
  - source_id: "file:Docs/research/ours-vs-refs.md"
    locator: "Docs/research/ours-vs-refs.md:9-76"
  - source_id: "file:Docs/research/ours-vs-refs.md"
    locator: "Docs/research/ours-vs-refs.md:77-132"
  - source_id: "file:Docs/research/ours-vs-refs.md"
    locator: "Docs/research/ours-vs-refs.md:133-155"
  - source_id: "file:Docs/research/refs-portability.md"
    locator: "Docs/research/refs-portability.md:7-99"
  - source_id: "file:Docs/research/refs-portability.md"
    locator: "Docs/research/refs-portability.md:101-181"
  - source_id: "file:Docs/research/refs-portability.md"
    locator: "Docs/research/refs-portability.md:183-293"
content_hash: 00859211364c41e809defbda050ea816fd2488e3871c154fa4b852f989149138
expires_at: null
created_at: 1796125889135
updated_at: 1796130028330
created_by: kb-cli
updated_by: kb-cli
change_note: ""
---

# multica / paseo 可移植性结论

40 条候选逐条对照本仓库：已有 9、值得补 5、不划算 14、架构不适用 12。只留执行结论。

## 判定口径

- A 已有等价实现：不重复造。
- B 缺失且值得补：给落点，按成本排序。
- C 缺失但投入产出不划算。
- D 架构里无对应概念：缺的是前提层，不是这条建议本身。

## 一 值得补（5 条）——已全部落地

| 编号 | 条目 | 实际落点 | 状态 |
| --- | --- | --- | --- |
| 10 | 占用徽章区分租约有效与已过期 | `apps/web/src/components/board/IssueCard.tsx`（leaseExpired 分支，卡 c9b62df6，commit 4066c10） | 已落地 |
| 33 | 侧栏未选工作区时给出选择入口 | `apps/web/src/components/shell/SideBar.tsx`（sidebar-select-workspace 按钮，卡 b191234c，commit 718cf9a） | 已落地 |
| 25 | 新建任务提交按钮禁用附理由 | `apps/web/src/components/topbar/NewIssueDialog.tsx`（submitDisabledReason，卡 f478c946，commit 50b251e） | 已落地 |
| 23 | 长文本截断时才提示 tooltip | `apps/web/src/components/ui/TruncatedTooltip.tsx`（新公共组件，IssueCard/SideBar 接线，卡 83e8f4a0，commit f6c6d1a） | 已落地 |
| 37 | 默认全局快捷键与设置页改键（含冲突检测） | `apps/web/src/lib/shortcuts.ts`（新）+ `SettingsDialog.tsx` 快捷键段（卡 d750d823，commit 53a357b） | 已落地 |

落地口径与原表差异：#37 原写「新增 settings 契约键」不成立——用户级界面偏好走 localStorage `agentboard.shortcuts`，服务端不消费（详见卡 d750d823 评论 3c9e92ba）。

验证基线：web 测试 129 files/1174 → 131 files/1191 tests 全绿；每张卡父会话独立复算（diff 审阅 + 定向 + 全量复跑 + 反向验证证据核对）。
## 二 已有，不重复造（9 条）

| 编号 | 条目 | 现有实现 |
| --- | --- | --- |
| 7 | 上下文耗尽是终局、不自动重试 | `apps/server/src/services/messageSignals.ts:35` + `packages/shared/src/types.ts:225` |
| 9 | 密钥密封 | `apps/server/src/services/accounts/secretVault.ts` |
| 22 | 语音本地优先 | DSH 原生语音，无跨端设计决策 |
| 27 | 能力横幅/错误码中文口径 | `apps/web/src/lib/errorCodeText.ts:7` |
| 28 | 分段式 section 错误边界 | `apps/web/src/components/shell/ViewErrorBoundary.tsx:18` |
| 29 | 外观令牌一次写入全部主题 | `apps/web/src/theme.ts:35` |
| 31 | 骨架脉冲加载态 | `apps/web/src/components/ui/Skeleton.tsx:19` |
| 32 | 状态徽章多变体 | `apps/web/src/components/ui/Badge.tsx:3` |
| 36 | 拖拽插入位置与沉降 | `apps/web/src/lib/dnd.ts:37` |

## 三 架构不适用（12 条）

编号：1 失败原因分类学、2 Inbox 分组、3 Inbox 自动归档、5 披露保持、6 编排技能、8 不可恢复历史检测、11 调度器 JobSpec、12 维护作业 processor、13 Inbox 分层投递、19 插件通知限流、20 计划任务 heartbeat、26 Inbox 空态。

共同前提：服务端常驻 agent 轮次执行器与会话域已下线（`apps/server/src/index.ts:7`、`apps/server/src/api/routes.ts:355` 的 RETIRE-CHAT）。其余前提为后台作业调度器、inbox 域、多 agent 编排域、插件运行时、流式输出通道、会话历史与恢复。前提未重新引入前，上述条目不单独立项。

## 四 不划算（14 条）

编号：4 客户端能力协商、14 Daemon 日志 secret 脱敏、15 Git bundle 签名校验、16 语义权限 + additive grant、17 时间线 append-only 序列、18 Worktree 隔离、21 Provider usage sources、24 列折叠保持滚动、30 主题瓦片 16:9 预览、34 同步 loader 点阵、35 看板列虚拟滚动、38 主题预览自绘窗口、39 密度按指针/触摸分档、40 紧凑头 islands。

## 五 未验证

未跑构建、测试与 lint；Badge 对比度未在浏览器核对；35 无性能实测。未读源码：multica `board-view.tsx`、`inbox-bar.tsx`、`settings-layout.tsx`、`i18n/`；paseo `composer/`、`chat-rail/`、`tool-calls/`、`drag-reorder/`、`sidebar-projection.ts` 与两项目 `desktop/`。

## 六 底稿

- `Docs/research/refs-portability.md`：40 条原始清单（功能 22 + UI 18 + 放弃 13）。
- `Docs/research/ours-vs-refs.md`：逐条对照与证据（功能面 9-76、UI 面 77-132、结论 133-155）。


