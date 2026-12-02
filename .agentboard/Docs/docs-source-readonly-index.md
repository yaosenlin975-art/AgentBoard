---
id: 209ee67a-8ac5-405d-b51e-4ceeaf91291b
slug: docs-source-readonly-index
title: "普通项目文档只读索引（Docs/**.md）"
revision: 4
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: knowledge
category: design
landed: landed
sources:
  - source_id: "file:apps/server/src/knowledge/index.ts"
    source_type: file
    locator: apps/server/src/knowledge/index.ts
    captured_at: 1796141017466
    content_hash: 6a6304bb2cdbd08c2dd38faddeb985cc5f739e4ce55f914032ea33ccbbfdc5e6
  - source_id: "file:apps/server/src/knowledge/scanner.ts"
    source_type: file
    locator: apps/server/src/knowledge/scanner.ts
    captured_at: 1796141017466
    content_hash: 3afacc821d2cd852d98f7cf9e08be484bf4244624a7508a47a0bf99f6c883997
  - source_id: "file:apps/server/src/api/knowledgeRoutes.ts"
    source_type: file
    locator: apps/server/src/api/knowledgeRoutes.ts
    captured_at: 1796141017467
    content_hash: 19f38176773994efd0f20a281a5f60e708d94a483f6ff813c05f41384030dbc0
  - source_id: "file:apps/server/src/services/fileOpener.ts"
    source_type: file
    locator: apps/server/src/services/fileOpener.ts
    captured_at: 1796141017467
    content_hash: e7f5882ee2c2dee8f904c8cba0f52fdaa9ff682f8fac0ae695f6d6c1302f6e83
  - source_id: "file:apps/web/src/components/knowledge/KnowledgePanel.tsx"
    source_type: file
    locator: apps/web/src/components/knowledge/KnowledgePanel.tsx
    captured_at: 1796141017467
    content_hash: 7bf018ac2b2c9c22c9c15484948ae1ba098a14a7cec82a6a88f5b2a89c4d738d
  - source_id: "file:apps/web/src/lib/markdown.tsx"
    source_type: file
    locator: apps/web/src/lib/markdown.tsx
    captured_at: 1796141017467
    content_hash: 66391188fa55c6add8a39c0a65211190a276cdd486cffbf9fe1232ee765c75e6
  - source_id: "file:apps/server/src/knowledge/paths.ts"
    source_type: file
    locator: apps/server/src/knowledge/paths.ts
    captured_at: 1796141017467
    content_hash: af90cc0eb0c09f91f44a33319c016ad4a76d2b6196f8078fc214752be93bbf3c
  - source_id: "url:node-fs-readdir"
    source_type: url
    locator: "https://nodejs.org/docs/latest-v20.x/api/fs.html#fspromisesreaddirpath-options"
    captured_at: 1796140000000
    content_hash: c0134fc70bf38765a0837d992a04a9af5e8ab1332e0a3f04515b17cc81f318db
    snapshot: "fsPromises.readdir(path, { withFileTypes: true }) 返回 Dirent[]，可用 isDirectory/isFile/isSymbolicLink 判断类型。"
  - source_id: "url:fast-glob"
    source_type: url
    locator: "https://github.com/mrmlnc/fast-glob"
    captured_at: 1796140000000
    content_hash: b908fb229d7fe4c37d5fda918479f5f8844bacdb26a3de74782f1d358a7e3963
    snapshot: "fast-glob 4.0.0，MIT，package.json engines: node ^22.13.0 || >=24。"
evidence:
  - source_id: "file:apps/server/src/knowledge/index.ts"
    locator: "apps/server/src/knowledge/index.ts:497-560"
  - source_id: "file:apps/server/src/knowledge/index.ts"
    locator: "apps/server/src/knowledge/index.ts:57-140"
  - source_id: "file:apps/server/src/knowledge/scanner.ts"
    locator: "apps/server/src/knowledge/scanner.ts:21-53"
  - source_id: "file:apps/server/src/api/knowledgeRoutes.ts"
    locator: "apps/server/src/api/knowledgeRoutes.ts:185-218"
  - source_id: "file:apps/server/src/services/fileOpener.ts"
    locator: "apps/server/src/services/fileOpener.ts:124-176"
  - source_id: "file:apps/web/src/components/knowledge/KnowledgePanel.tsx"
    locator: "apps/web/src/components/knowledge/KnowledgePanel.tsx:24-98"
  - source_id: "file:apps/web/src/lib/markdown.tsx"
    locator: "apps/web/src/lib/markdown.tsx:8-30"
  - source_id: "file:apps/server/src/knowledge/paths.ts"
    locator: "apps/server/src/knowledge/paths.ts:50-74"
  - source_id: "url:node-fs-readdir"
    locator: "https://nodejs.org/docs/latest-v20.x/api/fs.html#fspromisesreaddirpath-options"
    snapshot: "fsPromises.readdir with withFileTypes 返回 Dirent 列表。"
  - source_id: "url:fast-glob"
    locator: "https://github.com/mrmlnc/fast-glob"
    snapshot: "engines 要求 Node ^22.13.0 || >=24，与项目 engines.node>=20 不兼容。"
content_hash: 75b28a8e7249756413a286752c87730363301095d9b84d1c868709c70987e25b
expires_at: null
created_at: 1796141017473
updated_at: 1796210110939
created_by: lead-goal40a30
updated_by: webdev-settings-82cf
change_note: ""
---

# 普通项目文档只读索引

## 落地情况（2026-12-02）

服务端与前端已落地（提交 173e2ca8、7d970e98）：`apps/server/src/knowledge/sourceIndex.ts` 扫描 Docs/**/*.md，按 mtime+size 差量刷新，id=rel_path sha256 前 16 位；`apps/server/src/knowledge/search.ts` 提取 trigramsOf/bm25Rank 共用；`apps/server/src/api/knowledgeRoutes.ts` 新增 `GET /api/knowledge/sources` 与 `/sources/detail`；`KnowledgePanel.tsx` 增加「项目文档」视图。详情读取前重跑 realpath 校验（sourceIndex.ts:129-146），未知 id 返回 404 `KNOWLEDGE_SOURCE_NOT_FOUND`，symlink 一律拒绝。验证：knowledgeSources.test.ts 5/5 通过，server build tsc exit0，web 测试绿。

原 partial 缺口已关闭（2026-12-02）：`Docs/api.md` §11 已补 `GET /api/knowledge/sources` 与 `/sources/detail` 完整契约（参数/返回/错误码，与 `knowledgeRoutes.ts:220-239` 一致）；symlink 逃逸用例（`knowledgeSources.test.ts` TOCTOU 回归）在本机真实执行通过（不再 skip），并新增 junction 目录逃逸用例（Windows 无需特权创建）覆盖「Docs 子目录被换成指向外部的链接目录」路径。无剩余缺口。

## 结论

`Docs/**/*.md`（仓库内项目资料，105 篇 / 11 个子目录）作为**只读来源索引**接入知识库；`.agentboard/Docs` 继续由既有 managed knowledge 独占，不合并、不互相写。

普通文档不生成 front matter、不生成 slug、不进 managed knowledge 的检索/星图/读写链路，只作为独立可读列表与详情。

## 为什么这样切

| 维度 | 现状 | 方案 |
| --- | --- | --- |
| 事实源 | `.agentboard/Docs/*.md` 有 front matter，是 managed knowledge 唯一事实源 | 不动 |
| 普通 `Docs/` | 105 篇裸 md，无 front matter，无任何索引 | 新增独立只读索引 |
| 重复 | 无 | 普通 `Docs/` 与 `.agentboard/Docs` 路径不相交，天然不重复 |

原卡设想「自动补 front matter → 转正为知识页 → 同权读写」被否：它会把 105 个文件塞进 19 字段 front matter 契约，产生 slug 冲突（同名 basename 有 4 组）、写回污染项目源文件、且 reconcile 的 409 语义无处安放。

## 数据模型

新增 `DocSource`（独立类型，不复用 `KnowledgePage`）：

```
id            string    // sha256(relPath) 前 16 位十六进制，路径移动即变更
workspace_id  string
rel_path      string    // 归一化 POSIX 相对路径，如 designs/spec-2026-11-14-knowledge-file-first.md
title         string    // 首个 H1 标题；无 H1 用文件名去扩展名
bytes         number
mtime_ms      number
content_hash  string    // sha256(文件字节)，用于刷新判定
```

身份 = `workspace_id + rel_path`。不用 slug：文件名会冲突，路径是唯一自然键。

## 服务端

新增 `apps/server/src/knowledge/sourceIndex.ts`：

- `DocSourceIndex(workspacePath)`：递归扫描 `<workspacePath>/Docs`，只收 `*.md`，跳过隐藏目录项、跳过 symlink、跳过非普通文件。
- 扫描用 `node:fs/promises.readdir(path, { withFileTypes: true })` 手工递归，**不引入 glob 依赖**。
- 缓存：首次全量扫描建索引；每次请求前按 `mtime_ms` 差量刷新（新增/修改/删除各自处理），沿用 `DocsIndex.ensureFresh` 的「索引非事实源」口径。
- `title` 提取：正文首个 `# ` 标题行；无则文件名去 `.md`。
- 检索：把 `trigramsOf` / `bm25Rank`（现 `apps/server/src/knowledge/index.ts:497,505`，模块内私有）提取到 `apps/server/src/knowledge/search.ts` 供两边共用，参数口径不变（title 权重 5 / body 1，k1=1.2 b=0.75，score 取负、越小越相关）。普通来源走同一套排序，避免两套相关度定义。

新增端点（`apps/server/src/api/knowledgeRoutes.ts`）：

| 方法 | 路径 | 参数 | 返回 |
| --- | --- | --- | --- |
| GET | `/api/knowledge/sources` | `workspace_id`（必填）、`q`（可选）、`limit`（默认 50，上限 200）、`offset` | `{ items: DocSource[], total, limit, offset }` |
| GET | `/api/knowledge/sources/detail` | `workspace_id`（必填）、`id`（必填） | `{ source: DocSource, body_md }` |

- `workspace_id` 必须对应到真实工作区（复用既有 `getWorkspaceRow`），根路径由服务端从工作区行推导，**不接受客户端传绝对路径或根目录**。
- 详情按 `id` 在索引内查得 `rel_path`，再读文件；读前重跑与 `apps/server/src/services/fileOpener.ts:124-176` 同口径的校验：路径必须在 `<workspacePath>/Docs` 内、无 `..` 段、realpath 不逃逸（含 symlink）、是普通文件、扩展名 `.md`。
- 未知工作区返回 404（不同于既有 `/search` 的空集语义，因为来源目录本身就是工作区资产）；未知 `id` 返回 404；越界路径返回 400 且不回显绝对路径。
- 只读：这套端点没有任何写副作用，不提供 revise / rename / delete。

## 前端

`apps/web/src/components/knowledge/KnowledgePanel.tsx` 增加「项目文档」视图：

- 独立列表：标题 + 相对路径 + 修改时间；支持关键词搜索（走 `/api/knowledge/sources?q=`）。
- 独立详情：只读正文，用 `apps/web/src/lib/markdown.tsx` 的 `MarkdownView`（该模块不启用原始 HTML，渲染失败退回纯文本），加现成 `OpenPathButton`（`apps/web/src/components/knowledge/KnowledgePageDetail.tsx:311`）打开原文件。
- 普通来源详情不出现知识页的编辑、归档、星标、引用管理控件。
- 不把普通来源塞进既有 `/api/knowledge/search` 与 `/api/knowledge/pages` 响应，避免破坏 `KnowledgePage` 契约。

## 边界

- 不改 `.agentboard/Docs` managed knowledge 的任何行为、接口、文件布局。
- 不写任何普通 `Docs/` 文件，不生成 front matter、`.index.json`、锁文件。
- 不新增 npm 依赖（不引入 fast-glob：其 4.0.0 要求 Node `^22.13.0 || >=24`，项目 `engines.node>=20` 不兼容）。
- 不改既有 `/api/knowledge/search`、`/api/knowledge/pages`、`/api/knowledge/graph` 契约。

## 验收

1. 端点契约测试：列表返回 105 篇中当前工作区可见的普通 md，含 `rel_path`、`title`、`content_hash`；`q` 命中标题与正文；`limit`/`offset` 分页正确。
2. 安全测试：`..` 逃逸、绝对路径、symlink 逃逸、非 `.md`、非普通文件一律被拒且不回显绝对路径；未知 `workspace_id` / `id` 返回 404。
3. 只读性测试：整套流程后 `Docs/` 下文件 mtime 与内容哈希不变，无新文件生成。
4. 前端测试：列表渲染、搜索、详情正文渲染、打开原文件按钮请求参数正确；页面无知识页专属写操作控件。
5. 回归：既有 knowledge 相关测试与 web 测试全绿。

## 未决

- 详情接口的 `id` 用内容哈希还是路径哈希：定稿为**路径哈希**（内容变化不应换 id）。
- 搜索是否支持中文分词：沿用现有 trigram 口径，不额外做分词。