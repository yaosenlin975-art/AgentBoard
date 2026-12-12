---
id: 1f0ffcc4-11b5-4982-b7a8-e766e58111f7
slug: env-board-credential-vault-design
title: "env-board 设计：凭据仓库 + 显式注入工具"
revision: 4
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: infra
category: design
landed: landed
sources:
  - source_id: "file:tools.js"
    source_type: file
    locator: "D:/WorkSpaces/dsh-plugins/dsh-env-board/src/host/tools.js"
    captured_at: 1796940000000
    content_hash: c58f62214430f3283c31283b1dd91ffade8f8fc8602df3c457c15085734e6694
  - source_id: "file:store.js"
    source_type: file
    locator: "D:/WorkSpaces/dsh-plugins/dsh-env-board/src/host/store.js"
    captured_at: 1796940000000
    content_hash: 8946bf809e2f9d871194c1bbaa70878ce318a841b445ec7e406d8788a373a0ca
  - source_id: "file:index.js"
    source_type: file
    locator: "D:/WorkSpaces/dsh-plugins/dsh-env-board/src/host/index.js"
    captured_at: 1796940000000
    content_hash: 62014447db75a12e3ba58e457147eacb6010682ebb6f375c36be06f71a106ea3
  - source_id: "file:client.js"
    source_type: file
    locator: "D:/WorkSpaces/dsh-plugins/dsh-env-board/src/client.js"
    captured_at: 1796940000000
    content_hash: 056ffbdd92c64dbf3666d79b5189651c2f80b6adec9dcbac3bd4be705d887f54
  - source_id: "file:README.md"
    source_type: file
    locator: "D:/WorkSpaces/dsh-plugins/dsh-env-board/README.md"
    captured_at: 1796940000000
    content_hash: 748cebb1aefd5b2e79b28dae694affad9028f5b1450b507780f28d201f630639
evidence:
  - source_id: "file:tools.js"
    locator: "D:/WorkSpaces/dsh-plugins/dsh-env-board/src/host/tools.js:86-105"
  - source_id: "file:tools.js"
    locator: "D:/WorkSpaces/dsh-plugins/dsh-env-board/src/host/tools.js:146-169"
  - source_id: "file:store.js"
    locator: "D:/WorkSpaces/dsh-plugins/dsh-env-board/src/host/store.js:78-85"
  - source_id: "file:README.md"
    locator: "D:/WorkSpaces/dsh-plugins/dsh-env-board/README.md:23"
content_hash: 7d201141ea036d9b5df2be6e6c578e504c3eadb42f0f508c3fcb24b5a089769d
expires_at: null
created_at: 1796995404619
updated_at: 1797033087427
created_by: agentboard-mcp
updated_by: agentboard-mcp
change_note: "导出开关落地并真机验收：默认不导出、开关即时生效；补数据模型与边界"
---

# env-board 设计：凭据仓库 + 显式注入工具

> 状态：landed（真机验收通过）。最后更新：每键「导出到宿主进程」开关落地。

## 一句话

env-board 是凭据仓库：用户在 GUI 里维护值，agent 通过 `env_board_exec` 把值带进一次性命令的环境；工具输出永不返回明文。值默认不进入宿主 `process.env`。

## 为什么以前"读不到"

1. 工具从未注册：`src/host/index.js` 只 `inject = ['profileContext']` 却手动 `tools.apply(ctx)`；`tools.js` 的 `inject = ['tools','envBoard']` 因不是独立 Cordis 条目而失效，`ctx.tools` 取不到被 `typeof` 判空静默跳过。
2. `ctx.shell.run(...)` 在 0.2.2-rc.5 不存在：只有 `resolve(request)` + `execute(spec)` + `await handle.result()`。
3. Cordis 未 inject 访问 `ctx.<service>` 会抛 `cannot get property "x" without inject`；`ctx.get(name)` 才是无 inject 读法。
4. 宿主 `ctx.logger.warn` 无文件 sink，日志里查不到那条 warn 属正常。

## 数据模型

`<dsh-home>/env-board/env-board.json`（AES-256-GCM，全 profile 共享）解密后是 JSON 对象：变量名 → 值；保留键 `__notes__`（备注）、`__exported__`（导出名单，字符串数组，空时省略）。

- 默认**不导出**：值只存库，不进宿主 `process.env`。
- `exported=true` 的键才写入 `process.env`，普通子进程按继承规则可见。
- `env_board_exec` 始终看到全部键，与导出开关无关。
- `applyStartup` 只注入导出键；板上未导出且宿主环境里值与板上相同的残留会被清掉，值不同的（用户真实环境变量）保留。

## 工具面

| 工具 | 说明 |
|---|---|
| `env_board` | `list`（键名/hasValue/len/exported/备注，无明文）/ `get`（明文，逐次批准，会进上下文）/ `set`（第 4 参 `exported`）/ `export`（只切开关）/ `delete` |
| `env_board_exec` | 唯一能在一条命令里拿到完整面板（含敏感命名键）的通道 |

## 真机验证

| 项 | 结果 |
|---|---|
| 工具注册 | 新会话工具表出现 env_board / env_board_exec |
| 默认关 | `CCR_EXPORT_OFF` 在普通 bash 长度 0，在 exec 内 16 |
| 显式导出 | `CCR_EXPORT_ON` 普通 bash 长度 16 |
| 开关即时性 | `export=true` 后普通 bash 立刻 16，`export=false` 后立刻 0，无需重启 |
| 写/删 | 临时键建→list→delete→注入通道内归零，无残留 |
| 单测 | `node --test --test-isolation=none test/*.test.mjs` 41/41 |

## 已知边界

- 导出开关只管"进不进宿主进程环境"，不管宿主自身的敏感名过滤（TOKEN/SECRET/PASSWORD 类键在普通 bash 仍为空）。
- 旧的 7 个键在本次改造前已被写进 `process.env`，重启前仍在宿主环境里；重启后按默认不导出被清理。需要启动期读 env 的 MCP/插件，必须在面板里为对应键打开导出。
- 人设工具名单能否控制 `env_board_exec` 可见性未逐人设验证（工具名稳定，机制上可配）。

## 验收

1. agent 用面板凭据在 exec 子进程里取到值 ✓
2. 工具输出/上下文无明文 ✓
3. agent 可新增/修改/删除键、切换导出 ✓
4. 默认不导出、开关即时生效 ✓
