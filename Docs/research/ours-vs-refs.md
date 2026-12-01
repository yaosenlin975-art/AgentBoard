# 本仓库 vs 参考项目：40 条候选逐条核对

- 工作区：`D:\WorkSpaces\任务看板`（AgentBoard）
- 核对对象：`Docs/research/refs-portability.md` 的 40 条候选（功能面 1–22，UI 面 23–40）
- 判定口径：**A** 已有等价实现（不建议移植）｜**B** 确实没有、补齐能解决真实缺口（给落点）｜**C** 没有但投入产出不划算 / 收益弱｜**D** 架构里没有对应概念（点名缺哪个前提）
- 只读核对，未改动任何代码、未建卡、未提交 git
- 证据形态：`仓库相对路径:行号`，均为本次实读

## 功能面（1–22）

### 1. 失败原因分类学（multica Reason/Classify）
**D**｜证据：`packages/shared/src/types.ts:225` 已有 `SessionErrorCode`（QUOTA_EXCEEDED / RATE_LIMITED / AUTH_FAILED / CONTEXT_OVERFLOW / UNKNOWN_ERROR）+ `apps/server/src/services/messageSignals.ts:35` `classifySessionError` + `apps/server/src/db/repos/message.ts:20,77` 落 `error_code` 列；但承载它的会话域已下线（`apps/server/src/index.ts:7`、`apps/server/src/api/routes.ts:355`），issue 级失败只落自由文本 reason（`apps/server/src/services/claim.ts:354`，`packages/cli/src/commands/fail.ts:22-37`）。｜理由：缺的前提是**服务端常驻轮次执行器 + 自动重试决策点**——分类学只对「有轮次可重试」的系统有意义，本仓库唯一 `runTurn` 是 SMART-CREATE 一次性调用（`apps/server/src/api/routes/issueRoutes.ts:178`）。

### 2. Inbox 分组与静音默认值
**D**｜证据：`inbox` 在 apps+packages 全仓 0 命中。｜理由：缺的前提是**站内信/通知聚合域**（收件箱表 + 未读态 + 归档/静音字段 + 分组视图）。

### 3. Inbox 自动归档
**D**｜证据：同上，0 命中。｜理由：同 2，且还需要归档策略（时间/已读/类别）与可撤销窗口。

### 4. 客户端能力协商 CLIENT_CAPS（paseo）
**C**｜证据：本仓库的 capability 是**服务端按角色算的决策权限**（`apps/server/src/services/permission.ts:61` `assertWorkspaceRole`、`:85` `roleCapabilities` → `DecisionCapabilities`，前端消费见 `apps/web/src/components/decisions/types.ts:60-61`），不是客户端功能能力声明；`X-AgentBoard-Actor` 头（`apps/server/src/services/permission.ts:19`）只传身份。｜理由：唯一 web 客户端与 Tauri 壳同源构建，服务端不需要按客户端裁剪 payload，收益弱。

### 5. 披露保持与跟随锚点（paseo agent-stream-disclosure）
**D**｜证据：`disclosure` 0 命中；无服务端流式 agent 输出通道（`session.event` 全仓 0 命中）。｜理由：缺的前提是**服务端流式输出通道 + 前端跟随滚动锚点**。

### 6. 编排技能 handoff / committee / advisor（paseo）
**D**｜证据：`committee|advisor` 0 命中。｜理由：缺的前提是**多 agent 编排域**（角色、任务分派、技能注册表）。

### 7. 上下文耗尽是终局、不自动重试
**A**｜证据：`apps/server/src/services/messageSignals.ts:35` 已把 `CONTEXT_OVERFLOW` 归为 `retryable=false`（前四类均 false，仅 RATE_LIMITED / UNKNOWN 为 true）。｜理由：约束已在，全仓无自动重试器，无需移植。

### 8. 不可恢复历史检测（multica）
**D**｜证据：无会话历史与恢复机制（会话域已下线，见第 1 条）。｜理由：缺的前提是**会话历史持久化 + 恢复/重建路径**。

### 9. 密钥密封 AES-256-GCM + AAD（multica）
**A**｜证据：`apps/server/src/services/accounts/secretVault.ts`（Windows 当前用户 DPAPI 密文 + 额外 entropy 绑定产品/安装实例/身份 hash/用途），口径见 `Docs/DESIGNS.md:71`。｜理由：平台原生用户级密封，比自管 AES 密钥更贴合 Windows 单用户场景。

### 10. 状态生命周期四分类 + effective status（multica）
**B（低）**｜证据：四状态已有（`apps/web/src/lib/dnd.ts:11` `BOARD_COLUMNS`、`apps/server/src/services/issueTransitions.ts:19` `CLOSED_STATUS_NAME`），但「有效状态」没有——租约过期只在手动释放路径里判定（`apps/server/src/services/releaseRunning.ts:9-11`，接口 `POST /api/workspaces/:id/release-running`），看板徽章仍显示「占用中」（`apps/web/src/components/board/IssueCard.tsx:81`）。｜理由：过期占用卡会让用户以为不能领，是真实缺口；落点 `apps/server/src/services/releaseRunning.ts` + `IssueCard.tsx:81`。

### 11. 调度器 JobSpec / catch-up / 租约（multica）
**D**｜证据：`JobSpec|maintenance|cron` 0 命中。｜理由：缺的前提是**服务端后台作业调度器**（注册表 + 错过补跑 + 租约互斥）。

### 12. 维护作业 processor 契约（multica）
**D**｜证据：0 命中。｜理由：同 11。

### 13. Inbox 分层投递与 bystander（multica）
**D**｜证据：0 命中。｜理由：同 2。

### 14. Daemon 日志读取与 secret 脱敏（multica）
**C**｜证据：脱敏已有（`apps/server/src/api/routes/systemMiscRoutes.ts`、`apps/server/src/services/centerSnapshot.ts`、`apps/server/src/services/voiceModels.ts` 命中 `redact|脱敏`）；daemon 侧只有 `packages/cli/src/commands/autostart.ts` 拉起 node 服务进程，无日志回流。｜理由：日志回流需要常驻 daemon + 日志传输通道，收益弱。

### 15. Git bundle 签名校验（multica）
**C**｜证据：`apps/server/src/services/gitBaseline.ts:118,139,144` 只做只读 worktree 差异快照。｜理由：本仓库不分发 bundle，无签名校验对象。

### 16. 语义权限 + additive grant（paseo）
**C**｜证据：三级角色门槛 + capability 投影（`apps/server/src/services/permission.ts:26` `ROLE_RANK`、`:61`、`:85`）。｜理由：角色门槛已覆盖当前协作规模，动作级语义授权与权限叠加收益弱。

### 17. 时间线 append-only 序列 + 分页补齐（paseo）
**C**｜证据：无 `issue_events` 表；append-only 只出现在决策撤销墓碑（`apps/server/src/db/migrations/pendingDecision.ts:86`）与知识页修订（`apps/server/src/db/repos/knowledge.ts:72`）。｜理由：时间线需要事件流表 + 分页协议，当前评论流已够用。

### 18. Worktree 隔离与并行 agent（paseo）
**C**｜证据：`apps/server/src/services/gitBaseline.ts:118,139,144` 只读 worktree 快照，不做隔离执行。｜理由：真隔离需要多工作区 clone + 沙箱 + 并行轮次执行器，成本高，且与第 1 条同一前提缺失。

### 19. 插件通知限流（paseo）
**D**｜证据：无插件运行时（`plugin` 仅 5 处非体系命中）。｜理由：缺的前提是**插件运行时 + 通知通道**。

### 20. 计划任务 heartbeat（paseo）
**D**｜证据：无 cron；现有 heartbeat 是占用租约（`apps/server/src/services/claim.ts:75` SQL 含 `claim_lease_until` / `last_heartbeat_at`）。｜理由：缺的前提是**调度器**（同 11）。

### 21. Provider usage sources（paseo）
**C**｜证据：`usage` 相关类型与表都在已下线的 chat 域（`packages/shared/src/types.ts:236,293` RETIRE-CHAT 注释、`apps/server/src/db/migrations/sessionTurn.ts:7,28`）。｜理由：重启用量统计需先有轮次执行器，属第 1 条前提。

### 22. 语音本地优先（paseo）
**A**｜证据：`apps/server/src/services/voiceModels.ts`（27924B）、`voiceSessions.ts`、`apps/server/src/api/voiceRoutes.ts`、`packages/shared/src/voiceModels.ts`、`apps/web/src/components/settings/VoiceSection.tsx`、`apps/web/src/components/voice/{useLongPressVoice,VoiceFeedback}.tsx`、`apps/web/src/lib/voice/{contract,gesture,insertText,recorder,settings}.ts`（+ 5 个 voice 测试）。｜理由：本地模型 + 手势 + 插入链路已完整，无需移植。

## UI 面（23–40）

### 23. 截断才提示的 tooltip
**B（低）**｜证据：本仓库 tooltip 是纯 CSS `data-tip` 属性、全量显示（`apps/web/src/components/shell/SideBar.tsx:263`），不是「截断才提示」；卡片标题节点（`apps/web/src/components/board/IssueCard.tsx:48`）无 `title` 提示，而同级元素都有（`:35,58,81,88,97,106,115,219`）。｜理由：长标题被卡片宽度截断时无从得知全文；落点 `IssueCard.tsx:48`，用 `title` + 截断检测即可。

### 24. 列表列折叠保持滚动位置
**C**｜证据：`Column.tsx` 无折叠（列头 `:90-154`、列表容器 `:155-162`）；侧栏可收起（`SideBar.tsx:218`），看板列固定 4 列（`apps/web/src/lib/dnd.ts:11`）。｜理由：折叠长列并保持滚动位置是 paseo 列表页需求，本仓库列数固定，收益弱。

### 25. 提交按钮三态与 disabled 理由
**B（低）**｜证据：`apps/web/src/components/ui/buttonStyles.ts:1-26` 只有静态三级样式（PRIMARY/SECONDARY/DANGER）+ `disabled:opacity-40`，无 loading 态；`apps/web/src/components/topbar/NewIssueDialog.tsx:208` 已算出 `canSubmit`，`:722`、`:732` 直接禁用但不告诉用户为什么。｜理由：用户看不到「为什么不能提交」；落点 `NewIssueDialog.tsx:208,722,732`，加一句原因文案 + 提交中态。

### 26. Inbox 空态四态与内联撤销
**D**｜证据：无 inbox（第 2 条）。｜理由：同 2；内联撤销还需可撤销动作的通用机制。

### 27. 能力横幅（只读原因文案表）
**A**｜证据：`apps/web/src/lib/errorCodeText.ts:7` `CODE_TEXT` 已把服务端错误码映射成中文口径（`:39` `errorText()`），未登记码保留原样。｜理由：等价实现已在，且口径更贴本仓库错误码。

### 28. 分段式 section 错误边界
**A**｜证据：`apps/web/src/components/shell/ViewErrorBoundary.tsx:18` `ViewErrorFallback`（`role="alert"` + 摘要 `<pre>` + 重试）、`:47` `ViewErrorBoundary({view, children})`；注释明说「一个视图抛错时只让这块区域显示错误，左栏导航与其它视图照常可用」。｜理由：等价实现已在。

### 29. 外观令牌一次写入全部主题
**A**｜证据：`apps/web/src/theme.ts:35` `applyTheme` 只切 `document.documentElement.classList` 的 `.dark`，主题令牌走 CSS 变量（Tailwind 4 `@theme`），`:52-56` `updateTheme` 单一状态源 + listeners。｜理由：等价实现已在，且是单一写入点。

### 30. 主题瓦片 16:9 自绘预览
**C**｜证据：`apps/web/src/components/topbar/SettingsDialog.tsx:31-35` 主题只有三个文字选项（浅色/深色/跟随系统），`:145-160` 渲染为按钮，无预览图。｜理由：三主题 + 即时生效已够，自绘预览是装饰性投入。

### 31. 无文字加载态与骨架脉冲
**A**｜证据：`apps/web/src/components/ui/Skeleton.tsx:19` `animate-pulse` 骨架行；`apps/web/src/components/board/Board.tsx:461-471` 区分「加载中」与「真的没任务」，并配文字。｜理由：骨架基元已在，且比 paseo 多了文字说明。

### 32. 状态徽章四变体
**A**｜证据：`apps/web/src/components/ui/Badge.tsx` TONES 6 种（neutral/green/gray/blue/purple/red），支持 `title`。｜理由：变体数已多于参考项目。

### 33. 侧栏空态是「体」不是「屏」
**B（低）**｜证据：`apps/web/src/components/shell/SideBar.tsx` 无空态分支，未选工作区时只显示占位文案「未选择工作区」（`:204,207,235,237`），无引导动作。｜理由：新用户第一眼不知道下一步；落点 `SideBar.tsx:188-263` 工作空间段，加「创建/选择工作区」入口。

### 34. 同步 loader 点阵
**C**｜证据：无点阵 loader；`WindowTitleBar.tsx:123-127,267-290` 的圆点是 macOS 窗口按钮，不是加载指示。｜理由：纯装饰，且本仓库已有骨架与文字加载态（第 31 条）。

### 35. 看板列虚拟滚动阈值与 seed 兜底
**C**｜证据：`apps/web/src/components/board/Board.tsx:123,134` 用 dnd-kit PointerSensor/KeyboardSensor，列内 `overflow-y-auto`（`Column.tsx:157`）；全仓 `virtual|react-window|react-virtual|overscan` 在 apps/web/src 0 命中（`ChangelogPanel.tsx:289` 的 `virtualizeItems` 是内容可见性阈值，非虚拟滚动）。｜理由：dnd-kit 与虚拟滚动组合成本高，且无证据表明单列卡片数已影响滚动。

### 36. 插入位置不做预测 + 拖拽/沉降状态机
**A**｜证据：`apps/web/src/lib/dnd.ts:37` `detectDropCollision`、`:61` `resolveDrop`、`:135` `commitDrop`（PATCH 失败回滚缓存并提示）、`:161` `groupByColumn`；占用冲突走 409 回滚（`Board.tsx:4` 注释）。｜理由：放下时才定位 + 冲突回滚已在，语义一致。

### 37. 设置页快捷键录制与冲突检测
**B（中）**｜证据：`apps/web/src/components/topbar/SettingsDialog.tsx` 只有 server/theme/statuses/voice/skills-sync 段（`:97,138,207,214,220`），无快捷键段；`packages/cli/src/commands/shortcut.ts` 是创建 Windows 桌面 `.lnk` 快捷方式，与键盘快捷键无关；全局 keydown 只有标签过滤（`apps/web/src/components/board/LabelFilterBar.tsx:118,130`）。｜理由：键盘可达性是可验证的真实缺口；落点 `SettingsDialog.tsx` 新增 section + `apps/web/src/lib/` 存 localStorage + 全局 keydown + 冲突检测。

### 38. 主题预览自绘应用窗口
**C**｜证据：同第 30 条，主题选项无预览。｜理由：与 30 重复，收益弱。

### 39. 密度按指针/触摸分档
**C**｜证据：`apps/web/src/components/board/Board.tsx:382-388` 已有密度 `<select>`（compact/comfortable），由用户手动选；`IssueCard.tsx:266` 只改内边距。｜理由：自动按 pointer: fine/coarse 分档收益弱，手动档已覆盖。

### 40. 紧凑头 islands 无背景与标题骨架
**C**｜证据：头部已是独立 islands（`apps/web/src/components/right/RightPanel.tsx:318` `h-10 border-b`，标题投影到表头槽位 `DetailPanel.tsx:241-243`、`:110-112`），无标题加载骨架。｜理由：布局已在，骨架只在标题异步加载时有意义，当前标题随 issue 查询一次到位。

## 结论

计数：**A 9 条**（1–22 中的 7、9、22；23–40 中的 27、28、29、31、32、36）｜**B 5 条**（10、23、25、33、37）｜**C 14 条**（4、14、15、16、17、18、21、24、30、34、35、38、39、40）｜**D 12 条**（1、2、3、5、6、8、11、12、13、19、20、26）。合计 40。

### B 类按成本从低到高

1. **23 截断才提示的 tooltip**（低）— 一个 `title` + 截断检测。
2. **33 侧栏空态**（低）— 一段引导文案 + 一个入口按钮。
3. **25 提交按钮 disabled 理由**（低）— 一句原因文案 + 提交中态。
4. **10 effective status**（低）— 列表/徽章加「租约已过期」判定，复用 `releaseRunning.ts:9-11` 的既有口径。
5. **37 设置页快捷键录制与冲突检测**（中）— 唯一需要新增存储与全局键盘层的一项。

### D 类的共同前提

12 条 D 全部指向同一个缺失层：**服务端常驻 agent 轮次执行器与会话域**。`apps/server/src/index.ts:7` 与 `apps/server/src/api/routes.ts:355` 记录 RETIRE-CHAT 下线（sessions / personas / teams / expert-packages），全仓无 `/sessions` 路由、无 `session.event`；`packages/cli/src/commands/work.ts:56` 只做 claim 与卡面输出，不 spawn；唯一生产 `runTurn` 在 `apps/server/src/api/routes/issueRoutes.ts:178`（SMART-CREATE 草稿）。由此派生的次级前提：后台作业调度器（11、12、20）、通知/inbox 域（2、3、13、26）、多 agent 编排域（6）、插件运行时（19）、流式输出通道（5）、会话历史与恢复（8）。**在这些前提被重新引入之前，这 12 条不建议单独立项。**

### 未验证与待确认

- 未跑构建/测试：本次为纯只读核对，未执行 `pnpm` 任何命令，结论只依据源码阅读。
- 第 23 条「标题被截断」未逐像素验证，只确认标题节点无 `title` 提示、同级元素都有。
- 第 35 条「单列卡片数是否已影响滚动」无性能实测数据。
- `apps/web/src/components/ui/Badge.tsx` 的 TONES 数量按源码常量读取，未在浏览器中逐主题核对对比度。
- 参考项目侧的证据坐标见 `Docs/research/refs-portability.md`，本文件不重复。
