---
id: 5a981ea1-4fb4-479b-a873-9590dec5fe24
slug: workspace-rename-archive
title: "工作区重命名与归档"
revision: 7
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: board
category: design
landed: partial
sources:
  - source_id: "file:workspace-routes"
    source_type: file
    locator: apps/server/src/api/routes/workspaceRoutes.ts
    captured_at: 1795955198819
    content_hash: 31993e750532829a4e67f2543b94d06a54f518f56ca9fd0353bb33c84c2de700
evidence:
  - source_id: "file:workspace-routes"
    locator: "apps/server/src/api/routes/workspaceRoutes.ts:145-188"
content_hash: 215731099dd17f2f9b56ff7545c3676ab64d943206b98d4eaa84e0812a890121
expires_at: null
created_at: 1795955198825
updated_at: 1796079825301
created_by: kb-cli
updated_by: codex-tasks-ses_ddd46a824ffeFRFyOPT1SryiN5
change_note: ""
---

## 目标

工作区卡片「⋮」提供「重命名…」「归档…」。工作区抽屉提供可展开的「已归档」分组，每项可以打开并恢复。

## 重命名（建议）

预填现名，去掉首尾空白，拒绝空值。UUID、目录路径、置顶排序和关联记录沿用原值；保存后刷新界面名称。沿用现有同名兼容和 CLI 歧义报错，使用 UUID 消歧。按旧名称绑定的脚本改用新名或 UUID。

## 归档与恢复

- 中心注册表记录可空的 archived_at，保留 UUID、原位置和排序。任务、评论、知识、附件、日志及本地库原地保留。现有「移除」继续走独立流程。
- 归档前回显名称和影响。归档后退出默认工作区列表、跨区任务池及桌面浮窗的日常汇总。通过「已归档」或历史链接访问，页面标出归档状态。归档当前工作区后回到工作区选择，全部归档时保留「查看已归档」入口。恢复后回原顺序。
- 保留按目录和 UUID 定位归档工作区。CLI 命中归档目录时按所请求的操作处理，禁止回退到其他工作区。修改归档状态与重排并发时核对活跃集合并刷新重试。
- 暂停新建和领取，包括自动派工及等价写入口。允许原持有者提交或释放，保留已有任务的评论、验收、关闭和待决策处理。归档状态、操作检查和重排以服务端为准。

## 工作区列表接口

- `GET /api/workspaces` 默认返回活跃工作区。显式传 `include_archived=true` 返回活跃与已归档工作区，并以 `archived_at` 区分。保留现有数组与分页响应形状；先筛选，再排序和分页。
- `kb list-spaces` 的默认文本与 JSON 输出只包含活跃工作区。`kb list-spaces --include-archived` 显示全部并标记归档状态。
- `kb list-spaces --current` 默认只回显活跃目录对应的工作区。目录命中已归档工作区时提示其归档状态和查询参数；增加 `--include-archived` 后可回显该工作区。按目录或 UUID 显式访问历史与收尾命令时，使用包含归档的工作区解析范围；无目录命中时的单工作区回退候选仅限活跃工作区。

## 归档保护与强制原因

- 默认归档前检查工作区 `db_mode=localizing`，以及未完成任务（状态 kind 为 `open/started/review/blocked`）。任一命中返回 `409 WORKSPACE_ARCHIVE_BLOCKED`，响应 details 带 `db_mode`、`unfinished`、`in_progress`。
- 归档请求提供非空 `reason` 时视为强制归档，绕过上述保护并写入 `archived_reason`；恢复时清除归档状态与原因。
- CLI 增加 `archive-space` / `restore-space`；MCP 增加 `archive_workspace` / `restore_workspace`；Web 归档弹窗展示服务端保护错误并保留输入，用户可补填原因后重试。归档和恢复继续使用同一 PATCH 接口。
- 归档清单、历史定位与现有恢复 UI 继续复用；不删除任务、知识、附件或本地库。

## 验收

- 对照默认列表和显式包含归档的列表，验证 API 普通与分页响应、CLI 文本与 JSON、归档目录中的 `--current` 及恢复后可见性。

- 改名后使用原 UUID 和目录，仍命中原任务、知识和附件，刷新后显示新名称。
- 验证默认列表、全部归档、恢复原序、跨区看板与浮窗、历史直达链接；覆盖中心库与本地库。
- 通过真实 REST、界面和 kb/MCP 验证选定行为，覆盖归档与领取并发、归档目录不误写其他工作区。
- 恢复后核对相同 UUID、目录和关联数据。旧的移除备份可继续查看。

## 落地边界

- 已接通：REST 生命周期与归档筛选、派工守卫、CLI 历史定位与清单、MCP 清单与 next_tasks、Web 改名/归档/恢复与浮窗刷新。
- 已验证：CLI、MCP、Web 定向测试与构建；隔离真实 REST、CLI、MCP 探针；真实 Edge Chromium 下改名、全部归档、历史直达和恢复。
- 未验证：Tauri 原生壳置顶、打包安装后的登录自启和系统级视觉验收；整体保持 `landed=partial`。
## 开源参考

- Gitea v1.27.2（MIT）：已核对改名和归档接口源码。借鉴状态变更与调度处理。Go 仓库领域模型与现有 TypeScript/SQLite 不直接兼容，直接移植成本高。https://github.com/go-gitea/gitea/blob/v1.27.2/routers/api/v1/repo/repo.go
- Plane v1.5.1（AGPL）：已核对项目归档/恢复发布记录及许可证。借鉴按对象授权。Django、React 与现有 Express、SQLite 的数据边界不同，直接移植成本高。https://github.com/makeplane/plane/releases/tag/v1.5.1
- 复用现有 React 菜单、Express 路由与 SQLite 注册表。

