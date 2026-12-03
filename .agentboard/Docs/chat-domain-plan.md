# chat 私聊域设计（卡 3699c9e5，父卡 88806e50）

状态：landed=partial（服务端已落地，前端进行中）

## 目标

人机私聊域：⌘J 浮窗 + 整页视图 + 会话续接。与 issue 绑定会话（既有 session 域）完全隔离，复用其底层设施（session/message 表、CLI 适配器、WS 通道）。

## 数据模型（工作区库，migration `chatSession.ts`）

- `chat_session(id, workspace_id, user_id, agent_cli, session_id→session.id, created_at)`，UNIQUE(workspace_id,user_id,agent_cli)：每用户×每 CLI 一个会话，持续续接。
- `chat_run(id, chat_session_id, prompt, status, error, created_at, completed_at)`：每轮 run 审计。
- `message.run_id`（ensureColumn 可空）：把消息行和 run 关联，前端 live/落库共享 key `task:<run_id>` 防重挂。
- 复用 `session`（issue_id=NULL，chat 轮懒建）与 `message` 表；不建 FK。

## 服务端

- `services/chatRunner.ts`：内存 Map<chatSessionId> 串行（同会话同时只允许一个 run）+ 路由层 DB 守卫（chat_run status IN queued/dispatched/running → 409 BUSY）。startRun：读 `chat_session.session_id` → `session.adapter_session_id` 传 CLI 续接；终态回填。事件经 broadcast：`chat:message`（流式 TaskEventMessage）与 `chat:status`（终态）。
- `api/routes/chatRoutes.ts`（挂 `/chat`）：
  - POST `/sessions` {workspace_id, agent_cli, model?} upsert；GET `/sessions?workspace_id=`。
  - POST `/:id/messages` {content}：懒建 session + user message + chat_run + startRun → 201 {run_id}。
  - GET `/:id/messages`：role IN (user,assistant,error) 按时间升序（含 run_id）。
  - POST `/runs/:id/stop`：kill；未产出 assistant 时删除该 run 的 user message 与 chat_run 行 → `{refunded:true, content}`（前端回填输入框）。
- WS：`packages/shared/src/types.ts` 增加 `ChatEvent`（type 'chat:message'|'chat:status'）并入 `WsEvent`。
- 身份：user_id='user'（DEFAULT_ACTOR）；cwd=workspace.path；未装 CLI 400。

## 前端

- `api/chat.ts`：REST 客户端与行类型。
- `ws-updaters.ts`：chat:message → ['chat-live', chatSessionId]（累加文本 delta，runId 变化重置）；chat:status → ['chat-status', chatSessionId] + 终态 invalidate ['chat-messages']。
- `components/chat/`（新目录，四件）：
  - `ChatMessages.tsx`：落库行 key `message.run_id ? 'task:'+run_id : message.id`；live 行 key `task:<runId>`；落库 assistant/error 行 run_id 命中 live 时由 live 行代渲染，落库到位后清 live（同 key 无重挂）；`splitStreamingFence`：未闭合尾 fence 不进 markdown（防逐帧抖动），闭合后随 MarkdownRenderer 升级富块；follow 状态机（距底 ≤24px 视为跟随，用户上滚即 pin，新消息/live-end 统一 latch 判断）。
  - `Composer.tsx`：Enter 发送、Shift+Enter 换行；运行中停止按钮 → 退款回填。
  - `ChatPage.tsx`：整页（会话 chips 按创建时间 + 新建会话选 CLI）。
  - `FloatingChat.tsx`：FAB + 右下浮窗 420×600；SHORTCUT_EVENT 'chat'（⌘J）开关；未读徽标（最后 assistant/error 时间 > localStorage `agentboard.chat.read.<sessionId>` 且浮窗未开）。
- 接线（各一行级改动）：`shortcuts.ts` 加 'chat' 动作 {key:'j',ctrl:true} + **修饰键绑定放开输入框 gate**（palette Ctrl+K 在输入框内也生效，行为变化注明）；`navStore` NavView 加 'chat'；`SideBar` ENTRIES/ENTRY_ICON 加；`App.tsx` chat 视图分支（lazy）+ 挂 FloatingChat。

## 验收

1. supertest 全链路：创建→消息→run 完成→assistant 落库→二次消息续接同 adapter_session_id→409→stop 退款。
2. web 测试：⌘J 开关浮窗/FAB 徽标；live→落库无重复行、fence 闭合升级、follow latch；停止退款回填。
3. 反向验证：注释共享 key → 重复行用例红 → 还原绿。
4. 真实浏览器：⌘J 浮窗、整页、发消息收流式回复、停止退款。

## 边界

- 不碰 systemScope/homeFocus/issueStatusModel、capture/、detail/、home/、server-home-data 域。
- tool/thinking 流式过程不落库不展示（只展示最终文本与错误）；后续卡再补 transcript。
- 每用户×每 CLI 单会话：多会话留待需要时扩展（UNIQUE 解开即可）。
