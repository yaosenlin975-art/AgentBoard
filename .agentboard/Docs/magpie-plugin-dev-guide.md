---
id: 7b59781e-3bad-46e3-b4ad-8631af867ad4
slug: magpie-plugin-dev-guide
title: "Magpie 插件开发六形态与落地要点（hooks/tool/provider + manifest + 安装验证）"
revision: 1
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: knowledge
category: open
landed: null
sources:
  - source_id: "file:magpie-plugin-agentboard-kb"
    source_type: file
    locator: "D:/WorkSpaces/Magpie Plugins/magpie-plugin-agentboard-kb"
    captured_at: 1796606356
    content_hash: bbc0c72f4c4e48cd7a5db5af8679a78352fb5e2469cb78d7437110e5dd79dd94
  - source_id: "file:openviking-magpie-plugin"
    source_type: file
    locator: "C:/Users/31633/.config/magpie/plugins/node_modules/@openviking/magpie-plugin"
    captured_at: 1796606356
    content_hash: 8a1ad28556219b1af4f8136879aa7a87cea7321c9b22f1253e0cee7f9f6c480d
evidence:
  - source_id: "file:magpie-plugin-agentboard-kb"
    locator: "hooks.mjs:17"
  - source_id: "file:openviking-magpie-plugin"
    locator: "hooks.mjs:7-20"
content_hash: 3b53a8c75b8d0c710f5994a1e3bb65a231186cac5516a84a61b5526330654199
expires_at: null
created_at: 1796606555392
updated_at: 1796606555392
created_by: magpie-kb-plugin
updated_by: magpie-kb-plugin
change_note: "初始版本：六形态+manifest+三个陷阱+验证清单"
---

# Magpie 插件开发六形态与落地要点

2026-12-07 实证整理。目标读者：要写「能被 Magpie 宿主真实加载」的插件的人。全部字段与行为都在本机已装插件里核验过，非转述文档。

## 插件即 npm 包

一个插件 = 一个 npm 包：`package.json` + ESM 入口 + 兄弟模块。插件目录是 bun workspace：`C:\Users\31633\.config\magpie\plugins\package.json`（name: magpie-plugins）。运行时是 `magpie-bun`（`C:\Users\31633\.cache\magpie\bun\1.4.5\magpie-bun.exe`），ESM 优先，Node 22+，无构建步骤（宿主直接 import 源码）。

## manifest：package.json 的 magpie 字段

- `name`（展示名）、`summary`（{zh,en} 双语一句话）、`icon`（URL 或 data:base64 URI）、`maxConcurrency`（可选）。
- `middleware`：同步热路径文件，导出 onRequest(body, ctx)，改写 LLM 请求体。
- `hooks`：异步网关钩子文件（如 `./hooks.mjs`），导出 onRequest(body, ctx)。处理重活，默认超时约 1500-3000ms。
- `options`：配置默认值（宿主不自动应用，代码里 `??` 兜底）。声明了 options 的插件在 Plugins 页有配置 UI。
- `provider` 型走入口导出 async (input, options) => ({config, auth, provider})。

## 六形态

provider（配 LLM 网关）/ middleware（同步改写请求体）/ hooks（异步网关钩子）/ tool（给模型加工具）/ agent（宿主 agent 集成）/ page（自带 UI 的 HTML 页 + deep link `magpie://plugins/<name>/<page>`）。

## hooks ctx 契约（实证）

onRequest(body, ctx) 可用：ctx.options / ctx.protocol（responses|chat|anthropic|gemini）/ ctx.session / ctx.cwd / ctx.agent / ctx.query / ctx.signal / ctx.state / ctx.report(category, count)。

协议消息位置：responses→body.input，chat/anthropic→body.messages，gemini→body.contents。

## 三个致命陷阱（都真踩过）

### 陷阱一：入口导出多个函数

宿主把入口文件导出的每个函数都当插件入口调用。入口只留 export default（hooks/tool 型留空对象返回即可）；helper 一律拆兄弟模块。索引页多一个「供应商」标签的根因就是 `export { onRequest } from "./hooks.mjs"` 这行 re-export。

### 陷阱二：wand 扫描用 undefined ctx 探测

宿主 wand 扫描会用 undefined ctx 调 onRequest 探测能力。函数头必须先守卫：`if (!body || typeof body !== "object" || !ctx || ctx.signal?.aborted) return body;` 否则 ctx.options 直接抛 TypeError，插件加载失败（日志报 didn't load）。

### 陷阱三：bun install 与手工放置

file: 自指路径依赖（file:node_modules/<pkg>）会让 bun 删目录且失败。正确安装：`magpie.exe plugin add "<绝对路径>"`（注册为绝对路径 spec，从源码目录加载，可热改）。裸包名会去 npm registry 找（404）。改完 .mjs 存盘即生效（宿主每次请求重新 import），plugin off/on 可强制重扫。

## 安装与验证清单

1. node --check 每个 .mjs
2. node --test（注意：路径有空格时用引号包文件路径，别传目录）
3. magpie plugin add "<绝对路径>" → plugin on
4. 查日志：C:\Users\31633\AppData\Local\magpie\logs\app.log grep "didn't load"（空=好）
5. 查注册：C:\Users\31633\.config\magpie\plugin-loaded.json
6. 热路径必须 fail-safe：任何异常 catch 后原样放行 body

## 参考实现

- hooks 型：@openviking/magpie-plugin（hooks.mjs + conversation.mjs 注入四协议）
- middleware+hooks 型：magpie-squeeze（图像压缩，gatewayTimeoutMs 3000）
- 本机自研：magpie-plugin-agentboard-kb（D:\WorkSpaces\Magpie Plugins\magpie-plugin-agentboard-kb，检索 AgentBoard 知识库并注入卡引用）