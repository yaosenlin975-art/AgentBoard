---
id: 90e6e7be-04fa-4477-bca4-dbb46fe060d4
slug: opencode-v2-sse
title: "OpenCode v2 SSE 流式接入"
revision: 2
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: chat
category: design
landed: partial
sources:
  - source_id: "file:opencode-adapter"
    source_type: file
    locator: packages/adapters/src/opencode.ts
    captured_at: 1795572750154
    content_hash: 29b504eccf2bdd38d7fcfe7353aa98dcb545a71788420d58e6ba82183d086064
  - source_id: "agent:opencode-sse-probe"
    source_type: agent
    locator: kb-cli
    captured_at: 1795572750154
    content_hash: 413adbdceb57632e72c9a6469963c69d49c7d400c9468847cdeaf5e5d8f589f9
    snapshot: "OpenCode 2.4.1 本机 loopback 探针：鉴权 SSE 200；创建会话与提交 prompt 均 200；同一会话 5 条 delta、189 字符、执行成功；隔离前台服务退出。"
evidence:
  - source_id: "file:opencode-adapter"
    locator: "packages/adapters/src/opencode.ts:117-180"
  - source_id: "agent:opencode-sse-probe"
    locator: "issue:23c4d31e-a8d0-4650-96ee-252444d9f624"
    snapshot: "OpenCode 2.4.1 本机 loopback 探针：鉴权 SSE 200；创建会话与提交 prompt 均 200；同一会话 5 条 delta、189 字符、执行成功；隔离前台服务退出。"
content_hash: afdec4f483796a24cdab19b73e6130395b05f07e055e5d3f9f7c80d338a9862f
expires_at: null
created_at: 1795572750494
updated_at: 1795575492717
created_by: kb-cli
updated_by: kb-cli
change_note: ""
---

# OpenCode v2 SSE 接入

## 目标
让 AgentBoard 的 OpenCode 文本按实际增量显示。保留模型选择、续聊、工具事件、取消和现有旧版 CLI 路径。文本流使用现有 UnifiedEvent。

## 方案与选择
- 建议以已安装的 OpenCode 2.4.1 为首个验证版本，复用 AgentBoard 当前的子进程、Node fetch 和 TurnRunner。OpenCode 前台 serve 只监听 loopback，由适配器管理。原 run JSON 用于未启用或能力验证不通过的会话。
- @opencode/client 2.4.1（MIT）提供 HTTP 客户端，可替代鉴权、会话和事件请求。还需自行管理 OpenCode 进程、取消与 TurnRunner，项目内导入兼容性未实测。
- @opencode/sdk 2.4.1（MIT）在进程内托管 OpenCode，可发起会话和接收事件。需要验证 Node 与依赖适配，并重新处理工作目录、启动与清理。未实测。
- 原 run JSON 路径无需新增进程和 HTTP，但本机 2.4.1 只发完整文本事件。

## 接口与数据
- 使用 OpenCode 官方 Basic auth。适配器为自己的 loopback 子进程生成运行时密码，不持久化，不返回给前端。
- 启动使用聊天工作目录。先探测 API 与事件类型，再为已知适配器会话 ID 续聊，或创建新会话。按会话 ID 过滤事件，用 assistantMessageID 和 ordinal 校验文本顺序。
- session.text.delta 转换为 UnifiedEvent 文本增量。成功、失败、取消使用 TurnRunner 单次终止，清理 HTTP 订阅和本轮启动的进程。
- 只有提交 prompt 前允许回退 run JSON。提交以后遇到断流，报告本轮状态，禁止重复投递。图片及未验证的能力继续用旧路径；UI 的粒度按本轮实际路径声明。

## 验收
- 同一真实生成至少观察到两条非空增量，拼接后与完整回复相同。CLI 旧版本和图片行为以既有测试为回归基线。
- 验证同一 ID 续聊、模型选择、工具事件、取消和断流无重复提交，检查错误收尾及进程退出。
- 真实桌面或浏览器聊天页面中首段文本早于轮次终止，回退路径继续显示相应粒度说明。

## 上游接口
- https://opencode.ai/docs/cli/web
- https://opencode.ai/docs/api
- https://opencode.ai/docs/build/sdk

## 运行时接线

- Windows 的 npm 原生可执行文件垫片解析为直接启动，不经包装进程。服务绑定 127.0.0.1 的系统分配端口。
- SSE 由连接确认开始，提交状态在发出 POST 前登记。会话按执行成功、失败或中断结束，取消时请求会话中断后关闭本轮服务。
- 文本按消息 ID 和分段序号归并，校验最终文本。工具名称与调用输入按调用 ID 配对。
