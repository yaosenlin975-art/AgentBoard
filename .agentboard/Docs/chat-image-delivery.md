---
id: 9c64d64d-2e13-4bcf-8418-cf28dc920ba5
slug: chat-image-delivery
title: "聊天图片完整投递（78654cab）"
revision: 2
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: chat
category: design
landed: landed
sources:
  - source_id: "file:chatRoutes"
    source_type: file
    locator: apps/server/src/api/routes/chatRoutes.ts
    captured_at: 1797296272141
    content_hash: 016de32936b5e6c033e82c53074f35c84f3f3cf3daeb2723f4fb329c12381fd1
  - source_id: "file:chatRunner"
    source_type: file
    locator: apps/server/src/services/chatRunner.ts
    captured_at: 1797296272142
    content_hash: 1b18ebb3c96c650af0e078b26060dc7ae8c35a23bf2163196d3ebcc294968e57
  - source_id: "file:composer"
    source_type: file
    locator: apps/web/src/components/chat/Composer.tsx
    captured_at: 1797296272142
    content_hash: 0c049b347a0b7d3f314ae6d46ff775945578729bc5aec639e0b61555dc6fb5df
  - source_id: "file:adapters-types"
    source_type: file
    locator: packages/adapters/src/types.ts
    captured_at: 1797296272142
    content_hash: e72138b08f4c5d6d5c5ce485b2705924c7d6f5de33d8315f3a634c9d9836dec3
evidence:
  - source_id: "file:chatRoutes"
    locator: "apps/server/src/api/routes/chatRoutes.ts:190-207"
  - source_id: "file:chatRunner"
    locator: "apps/server/src/services/chatRunner.ts:37-56"
  - source_id: "file:composer"
    locator: "apps/web/src/components/chat/Composer.tsx:206-246"
  - source_id: "file:adapters-types"
    locator: "packages/adapters/src/types.ts:55-62"
content_hash: 755f0654d36e1f883d273966aa0e227ec17d6e90ca71e42b464c0f0604966879
expires_at: null
created_at: 1797296272151
updated_at: 1797296665229
created_by: swing-w1
updated_by: swing-w1
change_note: ""
---

# 聊天图片完整投递（卡 78654cab）

## 目标
聊天窗口支持直接粘贴图片；输入框在光标处插入 markdown 图片 tag，文字与图片按插入顺序保持；发送后图片字节经附件通道交给适配器，agent 能看到图片内容。

## 数据流
1. 上传：Composer 捕获 textarea paste，命中 image/png|jpeg|webp 时 preventDefault 并逐张 `POST /api/workspaces/:ws/attachments`（既有接口，10 MiB、签名校验、staged 24h）。
2. 插入 tag：上传成功后在光标处插入 `![文件名](download_url)`，多张按上传顺序以换行连接，光标落在 tag 末尾；失败显示 `chat-upload-error`，文本不变，上传中禁止发送。
3. 发送：`POST /api/chat/sessions/:id/messages` body 增 `attachment_ids?: string[]`（≤5）；content 保持 markdown tag 原文，渲染端按既有 markdown 图片规则按序显示（workspace 附件读接口 staged/attached 均可读）。
4. 服务端校验：逐 id `getWorkspaceAttachment(rdb, ws, id)`（404/410 原样），MIME 必须是三图片 MIME，否则 400。
5. 绑定：runner.start 事务内按 session 解析后 `bindAttachmentsToSession`（staged→attached，session_attachment.position 保序），staged 清理不再回收已发图片。
6. 投递：launch 把 `{path, mimeType}` 传给 `adapter.runTurn({ attachments })`（TurnInput.attachments 既有字段，png/jpeg/webp）；适配器不支持图片时按其既有断言报错，错误消息照常落库。

## 边界
- 粘贴纯文本不走上传分支，默认粘贴行为不变；chip 附件（非粘贴）维持「文件名并入正文」现状。
- attachment_ids 空省略时不传字段；非图片、跨工作区、过期、重复绑定分别 400/404/410/409。

## 验收
1. web 测试：粘贴图片 → 调上传接口 → 输入框出现 markdown tag 且位置=光标；发送 POST 含 attachment_ids 与含 tag 的 content。
2. server 测试：上传图片后带 attachment_ids 发消息 → FakeAdapter.runTurn 收到 attachments（path+mimeType）；session_attachment 绑定且 position 保序；非图片附件 400。
3. 不粘贴图片的既有行为回归不变（composer/chatRoutes 既有用例全绿）。

## 范围
apps/server/src/api/routes/chatRoutes.ts、apps/server/src/services/chatRunner.ts、apps/server/src/api/routes.ts、apps/web/src/api/chat.ts、apps/web/src/components/chat/Composer.tsx、Docs/api.md。
