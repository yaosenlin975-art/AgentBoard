# 项目文档提升为只读知识卡设计

> 状态：已实现，待验收（2026-12-17）。服务端/前端单元测试、构建、图谱来源标记补测与 Magpie 真实联调已通过；验收矩阵仍标待验收，由用户与发布验收确认，本文不宣称人工验收已通过。
>
> 已实现落点：服务端 `apps/server/src/knowledge/projectDocsKnowledge.ts`、`apps/server/src/api/knowledgeRoutes.ts`、`apps/server/test/knowledgeProjectDocs.test.ts`（提交 `4ed56aec`）；服务端星图节点 `source_kind/path` 与边界测试（提交 `508d0166`）；前端 `apps/web/src/components/knowledge/ProjectDocDetail.tsx`、`apps/web/src/components/knowledge/KnowledgePanel.tsx`、`apps/web/src/components/knowledge/KnowledgeGraph.tsx`、`apps/web/src/test/knowledgeProjectDocs.test.tsx`（提交 `e99f228d`）。
>
> Magpie 真实联调：插件既有测试 80 个通过（未修改插件代码）；真实 `createApp` 下插件 `searchKnowledge` 命中项目文档 `id=485a3337c62b8efa`，`score=-11.0098`（`<=0`），`link_info.markdown` 为 `[项目文档：量子蕨类观测协议](knowledge:485a3337c62b8efa)`，`/api/knowledge/resolve?ref=knowledge:485a3337c62b8efa` 返回 200。
>
> 范围：把工作区 `Docs/**/*.md` 原地提升为知识库的一等只读知识卡，并保持 managed 知识卡、来源视图与 Magpie 插件兼容。

## 1. 背景与目标

### 1.1 现状问题

当前存在两套知识入口，数据没有汇合：

- managed 知识卡位于 `.agentboard/Docs`，由 `DocsIndex` 提供列表、搜索、详情、反链、星图、resolve 和写能力。
- 工作区普通文档由 `DocSourceIndex` 扫描，覆盖 `<workspace>/Docs/**/*.md` 与工作区根目录的其他 Markdown。它只通过 `/api/knowledge/sources` 与 `/api/knowledge/sources/detail` 暴露，在界面“项目文档” tab 中查看和编辑。
- 工作区根目录文档（`origin='root'`）与 `Docs/` 文档（`origin='docs'`）目前都只属于来源视图。

结果是：`Docs/` 里的设计文档、接口说明和交接文档明明已经在工作区中，却不会出现在知识列表、搜索、反链、星图和 resolve 结果中。Magpie 插件调用统一搜索时也看不到这些文档，无法把它们作为引用注入。

### 1.2 目标

1. 工作区 `Docs/**/*.md` 原地成为只读知识卡，不搬文件、不复制、不生成 front matter 或索引文件。
2. 统一知识读接口在 `workspace` 与 `both` 范围合并项目文档；`common` 范围不返回项目文档。
3. 列表、搜索、详情、反链、未解析出链、星图、resolve 都包含项目文档，并给出 `source_kind` 与 `path`。
4. 界面明确区分“知识卡”和“项目文档”，项目文档展示 `Docs/...` 路径；原文件编辑继续走 `/sources/detail` GET/PUT 与 mtime CAS，统一详情可直接内联编辑。
5. Magpie 现有插件不改前端代码即可搜索到项目文档，并得到可 resolve 的 `[项目文档：标题](knowledge:<id>)`。
6. managed 知识卡的写路径、reconcile、export、数据库迁移和现有来源视图行为不变。

### 1.3 用户故事与验收视角

| 角色 | 用户故事 | 验收标准 |
| --- | --- | --- |
| 查阅知识的人 | 作为开发者，我要在知识列表和搜索里找到 `Docs/` 下的设计文档，以便不离开知识入口就能读到项目文档。 | 搜索命中带“项目文档”标记与 `Docs/...` 路径；点开可读正文；同一文档不在主列表搜索中重复出现。 |
| 维护文档的人 | 作为文档维护者，我要在统一详情或“项目文档”里编辑原文件，以便沿用现有的保存与冲突保护。 | 编辑走 `/sources/detail` GET/PUT 与 mtime CAS；mtime 变化时返回 409 且不覆盖；保存后统一搜索、星图和引用能刷新。 |
| 使用 Magpie 的人 | 作为 Agent 使用者，我要让 Magpie 检索到项目文档并注入可解析引用，以便继续按引用读取原文。 | 搜索返回有限且不大于 0 的 `score`；`link_info.markdown` 为 `[项目文档：标题](knowledge:<id>)`；`resolve` 能解析 16 位十六进制 ID。 |
| managed 知识卡用户 | 作为知识卡维护者，我要现有知识卡的创建、编辑、归档、导出和搜索行为不被项目文档改变。 | managed 回归测试通过；统一写端点拒绝项目文档 ID；项目文档不会进入 managed 导出。 |

## 2. 范围与非目标

### 2.1 纳入范围

- `<workspace>/Docs/**/*.md`，递归包含子目录。
- 只收普通文件，跳过隐藏项（名称以 `.` 开头）、symlink 和非普通文件；扩展名按现有实现大小写不敏感地接受 `.md`。
- 统一读接口：`/api/knowledge/pages`、`/search`、`/pages/:id`、`/pages/:id/backlinks`、`/pages/:id/unresolved`、`/graph`、`/resolve`。
- 统一读接口中的来源字段、引用解析、反链、未解析出链、星图节点与边。
- 来源标记 UI、深链、星图点击、项目文档详情（复用 `ProjectDocDetail` 内联编辑）与来源编辑器。
- Magpie 兼容性验证与契约测试，不修改 Magpie 插件代码。

### 2.2 不纳入范围

- 工作区根目录的 Markdown（`origin='root'`）不提升为知识卡，仍只在“项目文档”来源视图出现。
- `.agentboard/Docs` 的 managed 知识卡模型、写路径、reconcile、export 和数据库迁移不改变。
- 不搬移、复制、重命名项目文件，不强制 front matter，不解析 front matter 作为知识元数据。
- 不生成 `.index.json`、锁文件或持久化检索索引。
- 不新增运行时依赖，不新增数据库表或迁移。
- 不改变来源视图对 root 与 docs 的现有查看、编辑行为。
- 不在本轮修改 Magpie 插件历史页的标题或来源徽标；该能力列为后续独立插件任务。

### 2.3 边界原则

“只读知识卡”指统一知识 API 不赋予项目文档 managed 写能力，不等于禁止编辑原文件。项目文档的读取与编辑分流为两条通道：

- 统一知识 API：只读读取、搜索、引用、反链、星图、resolve。
- `/api/knowledge/sources/detail`：读取原文件，PUT 使用 `expected_mtime_ms` 做 CAS 写回。

项目文档的 `revision: 1` 只是兼容 managed 读取模型的字段，不是编辑版本号，也不能当作并发锁。

## 3. 现状与已核实代码事实

以下事实用于界定改造起点，均来自当前实现。

| 事实 | 代码位置 | 对设计的影响 |
| --- | --- | --- |
| `DocSource` 有 `id/workspace_id/origin/rel_path/title/bytes/mtime_ms/content_hash`；`origin` 为 `docs` 或 `root`。 | `apps/server/src/knowledge/sourceIndex.ts:19-34` | 项目文档字段从来源索引派生，不另建扫描器。 |
| 来源 ID 为 `sha256(origin + "\n" + rel_path)` 前 16 位；标题取首个 H1，否则取文件名去 `.md`；扫描跳过隐藏项、symlink 和非普通文件。 | `apps/server/src/knowledge/sourceIndex.ts:53-63`、`:76-121` | 统一知识卡 ID 直接复用来源 ID；标题、路径与跳过规则保持一致。 |
| 来源索引搜索调用共享 BM25，但 `search()` 最终只返回 `DocSource[]`，丢弃 `score`。 | `apps/server/src/knowledge/sourceIndex.ts:146-155` | 统一搜索不能直接套用现有来源搜索结果，必须保留真实评分与搜索字段。 |
| 来源详情读取真实文件；写回前做路径、普通 `.md` 与 mtime 校验，冲突返回 409。 | `apps/server/src/knowledge/sourceIndex.ts:157-198` | 保留 `/sources/detail` 作为唯一原文件写通道，mtime CAS 不被 `revision` 替代。 |
| 统一读接口通过 `viewFor` 取 managed 视图，写接口通过 `targetFor` 取 managed 仓储。 | `apps/server/src/api/knowledgeRoutes.ts:131-144` | 在读门面合并项目文档，写路径继续只指向 managed 仓储。 |
| `/search` 默认 limit 5、上限 20；`scope=both` 带 `X-Knowledge-Truncated`。 | `apps/server/src/api/knowledgeRoutes.ts:197-217` | 合并项目文档后，分页、截断和响应头必须在全量合并后计算。 |
| `/sources` 默认 limit 50、上限 200、支持 `q/offset`；`/sources/detail` GET 与 PUT 已存在。 | `apps/server/src/api/knowledgeRoutes.ts:220-258` | 保留现有接口；可为列表搜索增加可选 `origin` 过滤，避免 Docs 命中被重复计入。 |
| 当前文件事实源 resolve 处理 UUID、≥8 位前缀与 slug；尚未覆盖 16 位十六进制项目文档 ID。 | `apps/server/src/api/knowledgeRoutes.ts:874-947` | 必须扩展 ID 识别与解析顺序，保证 `knowledge:<projectDocId>` 可解析。 |
| `scope=both` 的 managed 搜索当前按 `(updated_at desc, id asc)` 合并，分数跨目录不保证可比。 | `apps/server/src/knowledge/store.ts:178-184` | 项目文档加入后改为统一候选池计算 BM25，再按分数排序，避免截断漏掉相关文档。 |
| 共享 BM25 使用 title 权重 5、body 权重 1、`k1=1.2`、`b=0.75`，分数取负、越小越相关；1 至 2 字符查询标题命中记 `-1`、仅正文命中记 `0`。 | `apps/server/src/knowledge/search.ts:20`、`apps/server/src/knowledge/index.ts:354-405` | 项目文档沿用同一评分规则，必须返回有限且不大于 0 的分数，零分也必须保留。 |
| `knowledgeLinkFields` 当前把 Markdown 固定写成“知识卡”。 | `apps/server/src/services/knowledgeResolve.ts:19-31` | 需要按 `source_kind` 生成来源前缀，字段名与响应外壳保持不变。 |
| 图节点与图输入行当前没有 `source_kind/path` 传播。 | `apps/server/src/services/knowledgeGraph.ts:40-48`、`:224` | 图节点必须显式携带来源与路径，不能只加节点不传播字段。 |
| 主列表搜索目前额外请求 `/sources` 并展示 Docs 与 root 命中；项目文档 tab 与编辑器已存在。 | `apps/web/src/components/knowledge/KnowledgePanel.tsx:201-221`、`:300-310`、`:373-375`、`:431-440` | 项目文档进入统一搜索后要移除 Docs 重复命中，保留 root 命中与项目文档 tab。 |
| Magpie 按 `score <= scoreThreshold` 过滤并升序排序，默认阈值为 0；优先使用 `link_info.markdown`，缺失时才回退硬编码“知识卡”。 | `D:\WorkSpaces\Magpie Plugins\magpie-plugin-agentboard-kb\hooks.mjs:151-156`、`:234`、`:245-247` | 项目文档必须提供有限非正分数和正确的 `link_info.markdown`，否则会被过滤或标错来源。 |
| Magpie 查询已知工作区时使用 `scope=both&workspace_id=...`，未知工作区只查 `common`。 | `D:\WorkSpaces\Magpie Plugins\magpie-plugin-agentboard-kb\api.mjs:62-70` | 未知工作区不会返回项目文档，符合范围隔离；插件本身不需要改查询。 |
| Magpie 历史页仍硬编码“知识卡”标题，引用行使用 `link_info.markdown`。 | `D:\WorkSpaces\Magpie Plugins\magpie-plugin-agentboard-kb\page\app.js:54-57` | 注入引用可正确区分来源；历史页的徽标与标题统一属于后续独立插件任务。 |

## 4. 身份、字段与数据映射

### 4.1 标识规则

项目文档复用现有来源 ID：

```
id = sha256("docs\n" + rel_path).hex.slice(0, 16)
```

其中 `rel_path` 是相对 `<workspace>/Docs` 的 POSIX 路径，例如 `design/foo.md`。该 ID 与 `DocSource.id` 完全相同，内容修改不改变 ID，重命名或移动文件会改变 ID。

补充约束：

- 同一工作区的项目文档 ID 在统一读模型中作为 `id` 与 `page_id` 使用。
- 同一相对路径在不同工作区会得到相同 ID，但项目文档只在所属工作区范围内解析；跨工作区不共享可见性，也不据此返回其他工作区的标题。
- 若同一响应范围内出现同 ID 不同来源的条目，不得静默覆盖；应返回明确冲突错误并记录日志。正常 managed UUID 与 16 位十六进制项目文档 ID 不会同形。
- `slug` 为 `rel_path` 去掉末尾 `.md` 后的 POSIX 相对路径，保留目录层级与大小写。`path` 为 `Docs/<rel_path>`。

### 4.2 统一读模型字段映射

统一列表、搜索、详情、反链、星图和 resolve 的条目均新增以下来源字段：

| 字段 | 类型 | 项目文档取值 | managed 取值 |
| --- | --- | --- | --- |
| `source_kind` | `'managed' \| 'project_doc'` | `'project_doc'` | `'managed'` |
| `path` | `string \| null` | `Docs/<rel_path>` | `null` |

其余字段映射如下：

| 字段 | 项目文档取值 | 说明 |
| --- | --- | --- |
| `id` / `page_id` | 16 位十六进制来源 ID | 搜索行同时保留 `page_id` 与 `id`，两者一致。 |
| `scope` | `'workspace'` | 项目文档没有 common 形态。 |
| `workspace_id` | 当前工作区 ID | 必须与请求范围一致。 |
| `slug` | Docs 相对路径去 `.md` | 不是工作区根相对路径。 |
| `title` | 首个 H1 文本；没有 H1 时取文件名去 `.md` | 不读取 front matter 的 title。 |
| `body_md` | 原文件 UTF-8 正文 | 仅在详情读取时从磁盘读取；列表和搜索不返回全文。 |
| `status` | `'active'` | 文件被删除或移出 `Docs/` 后条目消失，不产生 archived 或 deleted 行。 |
| `revision` | `1` | 兼容字段，不代表编辑版本或并发锁。 |
| `expires_at` | `null` | 不读 front matter，不过期。 |
| `created_at` / `updated_at` | 文件 `mtime_ms` | 两个字段都取 mtime；项目文档没有独立创建时间。 |
| `created_by` / `updated_by` | `'filesystem'` | 机器来源哨兵，不宣称人类或 Agent 作者；界面不把它渲染成作者名。 |
| `sources` / `evidence` | `[]` | 不从 managed 来源/证据表派生。 |
| `category` / `landed` / `domain` | 省略，不赋值 | 不伪造分类、落地状态或主题域；界面不得显示 managed 的分类徽标。 |
| `snippet` | 与 managed 同规则的正文摘要 | 仅搜索命中返回；沿用现有摘要长度与起点规则。 |
| `score` | 有限数值且 `<= 0` | 仅搜索命中返回；越小越相关。 |
| `origin` / `rel_path` / `bytes` / `mtime_ms` / `content_hash` | 保持来源 API 原字段 | 仍由 `/sources` 与 `/sources/detail` 返回，不要求全部塞进统一模型。 |

### 4.3 不写入文件的派生规则

- 标题、slug、path、ID、时间都从文件路径、正文与文件状态派生。
- 不创建 front matter，不解析 front matter，不生成 `.agentboard/Docs` 下的副本。
- 不因为读、搜索、反链、星图或 resolve 修改文件 mtime、字节数或文件集合。
- 文件正文只作为项目文档的事实源；统一模型中的 `revision: 1` 与 `sources: []` 不是持久化数据。

## 5. 统一读 API 的合并契约

### 5.1 通用规则

1. 读门面按 `scope` 选择语料：
   - `common`：只读 managed common，绝不返回项目文档。
   - `workspace`：managed workspace 加当前工作区的项目文档。
   - `both`：managed workspace、managed common 加当前工作区的项目文档。
2. 所有读操作在选取项目文档前执行现有差量刷新，确保外部新增、删除、改名、改内容能被看到。
3. 过滤、排序、分页、limit、截断都在合并后的结果上计算；禁止先截断 managed 再追加项目文档。
4. 保留现有 managed 接口字段与响应外壳，只做加法字段 `source_kind/path`。项目文档缺失的 managed 专属字段按第 4 节处理，不凭空构造。
5. 现有 `workspace_id` 必填、未知工作区、scope 隔离和错误码语义保持；项目文档不改变 managed 的 403、404、409、410 语义。
6. 项目文档在统一读接口中不可写。任何写端点都不能因为 ID 命中项目文档而落到原文件。

### 5.2 `GET /api/knowledge/pages`

- `workspace` 与 `both` 的列表包含项目文档；`common` 不包含。
- 合并排序沿用现有列表规则 `(updated_at desc, id asc)`。项目文档的 `updated_at` 为 mtime，因此与 managed 页在同一时间轴上排序。
- `offset` 与 `limit` 在合并排序后应用，`next_offset` 必须反映合并结果；跨 managed 与项目文档边界时不能跳页或重复。
- `status` 过滤：默认 `active` 与 `all` 包含项目文档；`archived`、`deleted` 不包含项目文档。
- `include_expired` 类过滤不影响项目文档，因为其 `expires_at` 为 `null`。
- `invalid_only` 只返回 managed 的校验失败项，不把项目文档视为 invalid。
- 列表项返回第 4 节字段，至少包含 `id`、`scope`、`workspace_id`、`slug`、`title`、`status`、`revision`、`updated_at`、`source_kind`、`path`；不返回项目文档正文。

### 5.3 `GET /api/knowledge/search`

- `workspace` 与 `both` 搜索包含项目文档；`common` 不包含。未知工作区的现有空结果行为保持，不返回项目文档。
- 查询匹配与摘要规则沿用 managed：
  - 3 个及以上字符：使用共享 BM25，title 权重 5、body 权重 1、`k1=1.2`、`b=0.75`，先按现有 trigram 与子串条件筛选候选。
  - 1 至 2 个字符：标题命中记 `-1`，仅正文命中记 `0`，标题命中优先。
  - `snippet` 沿用现有长度与首命中前起点规则，不另造摘要算法。
- 评分必须满足 Magpie 硬契约：每个命中的 `score` 是有限数值且 `score <= 0`，不得出现正数、`NaN`、`Infinity`、`null` 或缺失。
- 同一请求内，选中语料的候选合并后统一计算一次 BM25 统计与分数，再排序。禁止各语料分别算分后直接拼接，否则分数不可比且截断会偏向某个语料。
- 排序统一为 `score asc, updated_at desc, id asc`。`score` 相同才用时间和 ID 稳定排序。
- `limit` 默认 5、上限 20；先对全部选中语料排序，再截取 `limit`。`scope=both` 的 `X-Knowledge-Truncated` 在合并结果超过 limit 时为 `true`。
- 搜索响应保留现有字段：`page_id`、`id`、`updated_at`、`scope`、`workspace_id`、`revision`、`title`、`slug`、`status`、`snippet`、`sources`、`evidence`、`score`、`link`、`link_info`。新增 `source_kind` 与 `path`，并让 `link_info` 按来源生成 Markdown。
- 行为变更说明：现有 `scope=both` managed 搜索按 `(updated_at desc, id asc)` 合并，本设计改为全局相关性排序。这是为了让项目文档与 managed 卡在同一相关性序列中竞争，并让 Magpie 的 limit 截断不丢掉更相关命中；需要更新依赖旧顺序的测试与调用方。
- 语料扩大后，同一查询的 BM25 数值可能因语料统计变化而变化。契约只承诺分数方向、有限非正和阈值行为，不承诺与改造前数值逐位相同。

### 5.4 `GET /api/knowledge/pages/:id`

- 在请求 scope 内先查 managed，再查当前工作区项目文档；命中项目文档时从磁盘读取 `body_md`，返回第 4 节完整字段。
- 返回体保留现有详情结构、`link`、`link_info` 与统计字段；项目文档的 managed 专属统计按空值/零值处理，不伪造历史版本或来源证据。
- 项目文档在 scope 内不存在或文件已删除时返回 404；managed 的跨工作区错误语义不变。
- 项目文档不存在 archived/deleted 状态；文件移出 `Docs/` 后旧 ID 不再可见，不能继续返回缓存正文。

### 5.5 反链与未解析出链

- `GET /api/knowledge/pages/:id/backlinks`：
  - 目标可以是 managed 页或项目文档。
  - 来源可以是 managed 页或项目文档，只要在请求 scope 内并能解析到目标。
  - 项目文档作为来源时返回其 `id/slug/title/source_kind/path`；作为目标时同样接受 16 位 ID。
  - 反链结果在合并后按现有稳定排序规则输出，分页或总数包含项目文档来源。
- `GET /api/knowledge/pages/:id/unresolved`：
  - 项目文档的出链参与解析，未命中的 wikilink、embed、附件或显式引用进入未解析清单。
  - 目标查找范围包含 managed 与项目文档；原先在 managed 视角下未解析、现在命中项目文档的出链应消失并形成有效边。
  - 项目文档自身不存在 archived/deleted 语义，文件删除后旧 ID 返回 404。

### 5.6 `GET /api/knowledge/graph`

- `workspace` 与 `both` 的图页集合包含项目文档；`common` 不包含。
- 项目文档作为 `node_type: 'page'` 的普通页面节点参与图，`source_kind` 与 `path` 必须出现在节点上。`source_kind` 与 `node_type` 是两个独立维度，不把项目文档改造成新的 node_type。
- 项目文档参与 link、embed、tag、attachment、unresolved 与 keyword 相关节点/边；由于 `sources` 与 `evidence` 为空，它不产生 managed 来源共现边。
- 项目文档正文里的 tag 与 attachment 生成合成节点与边，规则与 managed 一致；附件目标受第 7.4 节路径约束。
- `limit_nodes`、`limit_edges`、`include_isolated` 与 `edge_kinds` 继续生效。节点截断按现有 degree 排序与 id 决胜规则处理，项目文档与 managed 页一起排序；边只在两端节点都保留时输出，不产生悬空边。
- `page_total`、`pages_loaded`、`pages_truncated`、`node_total`、`edge_total` 与 `truncated_reason` 必须把项目文档计入。项目文档与 managed 合计超过 `GRAPH_MAX_PAGES` 时不得静默丢弃项目文档。
- 图节点与边的新增字段不改变现有边类型枚举与权重规则。

### 5.7 `GET /api/knowledge/resolve`

- 输入先去除首尾空白与大小写不敏感的 `knowledge:` 前缀，再按以下顺序解析：
  1. 精确 ID：managed UUID 或项目文档 16 位十六进制 ID。
  2. 唯一前缀：沿用现有至少 8 位前缀规则，同时检查 managed 与项目文档；多命中返回 ambiguous，不猜第一条。
  3. slug 或现有标题别名：只在没有精确 ID/前缀命中时使用。
- 精确 ID 优先于 slug。若一个 16 位项目文档 ID 同时被某个 managed slug 使用，按 ID 命中项目文档。
- `scope=common` 不解析项目文档；`scope=workspace` 只解析当前工作区项目文档与 managed workspace；`scope=both` 再加入 managed common。
- 项目文档解析成功返回 `state: 'resolved'`、`scope: 'workspace'`、当前 `workspace_id`、`status: 'active'`、`revision: 1`、`source_kind: 'project_doc'`、`path`，并带 `link` 与 `link_info`。
- 项目文档 ID 不是全局唯一标识：同一相对路径在不同工作区可能得到相同 ID。解析只查请求工作区的项目文档，不在该工作区时返回 not_found；不声称对其他工作区拥有权，也不泄露其他工作区标题。
- 文件删除或移出 `Docs/` 后，先刷新再解析，旧 ID 返回 not_found，不得从缓存返回已消失文档。
- 现有 managed 的 resolved、not_found、ambiguous、deleted、invalid 状态与 HTTP 语义保持。

### 5.8 错误与范围隔离汇总

| 场景 | 期望行为 |
| --- | --- |
| `scope=common` 请求项目文档 ID | 不返回项目文档，按 managed 不存在处理。 |
| `scope=workspace/both` 未提供 `workspace_id` | 保持现有 400 校验错误。 |
| 未知工作区搜索 | 保持现有空结果行为，不返回项目文档。 |
| 项目文档 ID 在请求工作区不存在 | 404。 |
| 同一工作区同一 ID 出现不同来源冲突 | 明确错误，不静默覆盖。 |
| 项目文档路径命中隐藏项、symlink 或非普通文件 | 扫描阶段跳过，不进入任何读结果。 |
| 统一写端点收到项目文档 ID | 409 只读错误，文件不变。 |
| 来源编辑 mtime 不匹配 | 409，文件不变，客户端重新读取。 |

## 6. 来源标记与 UI

### 6.1 标记与路径

- 统一列表、搜索、详情、星图节点、深链和 resolve 结果都必须能区分来源。
- 来源标签固定为“知识卡”（`source_kind='managed'`）与“项目文档”（`source_kind='project_doc'`）。
- 项目文档展示 `path`，例如 `Docs/design/foo.md`；managed 不展示路径。
- 项目文档详情不显示 managed 的分类、落地状态、过期时间、修订历史、归档、删除、恢复等控件；不显示伪造的作者信息。
- 按分类分组时，项目文档不混入 `design/solved/pinned/open/legacy` 分类，作为独立“项目文档”分组或未分类展示，且不回写任何分类字段。

### 6.2 列表与搜索去重

- 主知识列表搜索现在由 `/api/knowledge/search` 返回项目文档命中，因此移除额外 `/sources` 查询中的 `origin='docs'` 命中，避免同一 Docs 文件出现两次。
- `/sources` 保留现有默认行为；增加可选 `origin` 过滤（`docs`、`root`，缺省两者都返回）。主列表搜索的补充来源查询使用 `origin=root`，只保留工作区根目录 Markdown 命中，避免分页前混入 Docs 导致 root 命中被截断。
- 项目文档命中点击后打开统一详情（复用 `ProjectDocDetail`，可直接内联编辑）；root 命中仍保持现有行为，切到“项目文档”tab 并选中来源详情。
- “项目文档”tab 保留，继续展示 docs 与 root 来源，继续提供原文件编辑，并复用同一个 `ProjectDocDetail` 组件与缓存。主列表搜索去重不影响该 tab 的独立搜索与列表。
- 同一来源在同一界面内只出现一次；managed 与项目文档即使标题相同也按 ID 区分，不按标题合并。

### 6.3 详情与编辑

- 统一详情中的项目文档复用 `ProjectDocDetail` 直接展示正文、来源标签与 `path`，并允许内联编辑保存；不是只读阅读态。
- 读取与保存只经 `/api/knowledge/sources/detail` GET/PUT，携带 `expected_mtime_ms` 做 mtime CAS；不新增统一写接口，也不走 managed 写路径。
- “项目文档”tab 复用同一个 `ProjectDocDetail` 组件与同一份缓存，行为与统一详情一致。
- 编辑保存流程：
  1. 读取 `/sources/detail?workspace_id=...&id=...` 获得 `source.mtime_ms` 与正文。
  2. PUT 同一 ID，携带 `body_md` 与 `expected_mtime_ms`。
  3. 成功返回更新后的 `DocSource`，广播知识变更，失效缓存并刷新统一视图（列表、搜索、星图与引用）。
  4. 409 时展示“文档已更新，请重新读取”，重新加载正文与 mtime，不自动覆盖。
- 统一详情不提供项目文档的归档、删除、恢复、分类修改、修订历史写入等 managed 操作，也不显示 managed 写控件。

### 6.4 星图与深链

- 星图节点按 `source_kind` 显示不同标记，项目文档节点提示中展示 `path`；点击项目文档节点打开统一详情（复用 `ProjectDocDetail`），不进入 managed 编辑流程。
- 深链 `knowledge:<projectDocId>` 先经 resolve 获取来源与范围，再打开对应详情。resolve 失败时展示现有错误，不猜测目标。
- 深链打开项目文档时展示“项目文档”标签与 `path`；打开 managed 时保持现有行为。
- 项目文档被删除或移出 `Docs/` 后，深链按 not_found 处理，不展示旧缓存正文。

## 7. 引用、反链与星图

### 7.1 解析输入

项目文档正文复用现有 managed 解析器的语法与规范化规则，至少覆盖：

- wikilink：`[[目标]]`、带别名/标题锚点的形式。
- embed：`![[目标]]` 与正文嵌入引用。
- tag：正文中的标签语法，进入标签节点与关键词统计。
- attachment：正文中的附件引用，进入附件节点与边。
- 显式知识引用：`knowledge:<id>`，以及解析器现有支持的引用形式。

不为项目文档另写一套引用语法；若现有解析器只处理 managed 文本，应把项目文档正文送入同一解析入口，并补充来源归属信息。

### 7.2 目标解析顺序与歧义

1. 显式 `knowledge:<id>` 或完整 ID：精确匹配 managed UUID 或项目文档 16 位 ID。
2. 唯一 ID 前缀：沿用至少 8 位规则，跨 managed 与项目文档检查，多命中即未解析/歧义。
3. slug 或标题别名：只在该 scope 的候选页中匹配。

范围规则：

- 项目文档只存在于所属工作区，不解析到其他工作区的项目文档。
- `workspace` 范围内，managed workspace 与项目文档同属工作区层；同一 slug/title 同时命中两者时不得静默取第一条，应标记歧义或未解析。
- `both` 范围内，工作区层优先于 managed common；工作区层无命中时才查 common。
- 现有 managed 页之间的解析优先级保持不变；新增项目文档不得让原本唯一的 managed 目标变成任意猜测。

### 7.3 跨来源反链与未解析出链

必须覆盖以下方向：

- managed 页引用项目文档：形成有效链接、反链和星图边；原先未解析的引用现在应解析。
- 项目文档引用 managed 页：形成有效链接、反链和星图边。
- 项目文档引用项目文档：形成有效链接、反链和星图边。
- 目标不存在：进入来源页的未解析出链；附件越界也按未解析处理。
- 目标文件删除、改名或移出 `Docs/`：刷新后旧边消失，引用回到未解析或指向新 ID，不能保留悬空有效边。

反链查询以目标 ID 为准，项目文档与 managed 目标使用同一套查询语义。反链项需要带来源的 `source_kind/path`，以便界面正确跳转。

### 7.4 附件路径边界

- 项目文档中的附件引用按文档所在目录或 `Docs/` 根解析，具体规则与现有附件语法一致。
- 解析结果必须位于 `<workspace>/Docs` 内，且是普通文件；禁止通过 `..`、绝对路径、symlink、隐藏路径或盘符跳转逃逸到工作区其他位置。
- 越界、隐藏、symlink、非普通文件或不存在时，不读取内容、不复制、不写入，按未解析处理。
- 项目文档附件不复制到 managed 附件存储，不改变 managed 附件 ID 与附件写路径。

### 7.5 图与引用缓存刷新

- 项目文档正文、标题、路径或 mtime 变化后，按内容哈希与 mtime 使引用解析、反链、未解析出链和图缓存失效。
- 仅按 ID 缓存不安全，因为内容修改不换 ID；缓存键必须包含 `content_hash` 或等价的版本信息。
- 文件改名或移动后 ID 改变，旧条目从索引移除，新条目加入，旧边不能残留。
- 来源 PUT 成功、外部文件变化被差量刷新发现时，都要使统一读缓存与派生图缓存失效。

## 8. Magpie 插件兼容

### 8.1 现有消费路径

Magpie 插件通过 `api.mjs:62-70` 调用：

```
GET /api/knowledge/search?q=<query>&limit=<limit>&scope=both&workspace_id=<workspaceId>
```

只有在能匹配到工作区时使用 `scope=both`；未知工作区使用 `scope=common`，因此不会看到项目文档。这是范围隔离的预期结果，不在本轮修改插件查询策略。

插件在 `hooks.mjs:151-156` 对结果执行：

- 只保留 `Number.isFinite(score) && score <= scoreThreshold` 的命中。
- 默认 `scoreThreshold: 0`（`hooks.mjs:234`）。
- 按 `score` 升序排序，默认最多取 5 条。
- 优先使用 `link_info.markdown` 注入；缺失时才回退为 `[知识卡：标题](knowledge:id)`（`hooks.mjs:245-247`）。

### 8.2 搜索分数硬契约

| 项目 | 契约 |
| --- | --- |
| 数值类型 | `score` 必须是 JavaScript number，且有限。 |
| 方向 | 越小越相关；禁止把相关度改成通常的正向分数。 |
| 上限 | `score <= 0`；不得返回正数。 |
| 零分 | 1 至 2 字符查询的仅正文命中返回 `0`，必须保留，因为默认阈值包含 0。 |
| 排序 | 服务端按 `score asc, updated_at desc, id asc` 排序；插件仍会自行按分数排序，两边方向必须一致。 |
| 截断 | 先合并语料并排序，再应用 limit；不能因旧的时间顺序截断使相关项目文档消失。 |
| 字段名 | 不重命名、不删除现有字段；只新增 `source_kind` 与 `path`。 |

注意：BM25 分数是负向值，不能把 `0` 当作“无命中”丢弃；只有未命中的候选才不进入结果数组。

### 8.3 注入 Markdown 与 resolve

- managed 知识卡：`link_info.markdown` 保持 `[知识卡：<title>](knowledge:<uuid>)`。
- 项目文档：`link_info.markdown` 必须为 `[项目文档：<title>](knowledge:<id>)`，其中 `<id>` 是 16 位十六进制项目文档 ID。
- `link` 字段与 `link_info.ref` 仍为 `knowledge:<id>`；不把 ID 换成 slug 或路径。
- `link_info` 必须始终存在，且包含 `id/scope/workspace_id/slug/ref/markdown/text`，可附加 `source_kind/path`。插件不应走到硬编码“知识卡”的回退分支。
- `link_info.text` 与 `markdown` 一样按 `source_kind` 使用“知识卡”或“项目文档”前缀；`revision: 1` 保留供现有消费者读取，但不代表编辑版本。
- `resolve` 必须接受 `knowledge:<16hex>` 与裸 16 位 ID，并在同一工作区 `workspace/both` 范围返回 resolved。若下游把注入的 Markdown 链接解析成 `knowledge:<id>` 再调用 resolve，必须能取回同一项目文档。
- 插件不调用额外的新端点，也不要求插件知道 `source_kind` 才能完成搜索和注入；来源区分由服务端返回的 `link_info.markdown` 完成。

### 8.4 兼容矩阵

| 场景 | 搜索结果 | 插件行为 | 结论 |
| --- | --- | --- | --- |
| 已知工作区，managed 命中 | 保持原有字段与“知识卡”Markdown | 正常过滤、排序、注入 | 不变。 |
| 已知工作区，项目文档命中 | 新增 `source_kind/path`，分数有限且 `<=0`，Markdown 为“项目文档” | 正常过滤、排序、注入“项目文档”引用 | 无需改插件。 |
| 已知工作区，1 至 2 字符仅正文命中项目文档 | `score=0` | `0 <= 0`，保留并排序 | 不得丢零分。 |
| 未知工作区 | 只查 `common`，不返回项目文档 | 维持原有行为 | 符合范围隔离。 |
| 插件历史页展示项目文档注入记录 | 记录内保留 `link_info.markdown` | 历史页标题仍可能显示“知识卡”，引用行使用 Markdown | 已知展示限制，后续独立插件任务处理。 |
| 插件注入的 `rev` 展示 | 项目文档 `revision: 1` | 可能显示 `rev:1` | 兼容字段展示，不是编辑版本。 |

### 8.5 后续独立插件任务

以下事项不在本轮范围，另立插件任务处理：

- 插件历史页的标题与徽标按 `source_kind` 显示“项目文档”。
- 插件配置或提示词中如需展示 `path`，另行设计。
- 插件不需要为当前搜索、过滤、排序、注入和 resolve 兼容做代码修改。

## 9. 写入边界与安全

### 9.1 通道边界

| 通道 | 项目文档 | managed 知识卡 |
| --- | --- | --- |
| `/api/knowledge/pages` 等统一读接口 | 只读合并，返回正文与来源字段 | 现有只读行为 |
| `/api/knowledge/sources`、`/sources/detail` GET | 可读，返回 `DocSource` 与原文件正文 | 不涉及 |
| `/api/knowledge/sources/detail` PUT | 唯一原文件写通道，mtime CAS | 不涉及 |
| 统一知识创建、更新、归档、删除、恢复、修订、附件上传等写端点 | 必须拒绝，不能写项目文件 | 保持现有行为 |
| reconcile / export / 数据库迁移 | 不参与 | 保持不变 |

### 9.2 原文件编辑的 CAS 流程

- PUT 请求继续要求 `workspace_id`、`id`、`body_md`、`expected_mtime_ms`；沿用现有非空正文等参数校验。
- 路由层先比较当前来源的 `mtime_ms` 与 `expected_mtime_ms`，不一致立即返回 409 `KNOWLEDGE_SOURCE_CONFLICT`，不进入写文件。
- 写入前再次做真实路径、普通 `.md` 与 mtime 校验；路径逃逸、symlink、隐藏项或非普通文件拒绝写入。
- 写入成功后更新来源条目的 `bytes`、`mtime_ms`、`content_hash` 与内存索引，并广播知识变更事件，使统一搜索、详情、反链、星图缓存刷新。
- 写失败不得改变文件内容、mtime 或索引；客户端收到冲突后必须重新读取再决定是否保存。
- `revision: 1` 不参与 CAS，也不因编辑递增。项目文档没有 managed 修订历史。

### 9.3 managed 写端点隔离

- managed 写端点继续只通过 managed 仓储定位目标，不得因为项目文档 ID 出现在统一读模型就把它当作 managed 页。
- 当写请求的 ID 命中当前工作区项目文档时，返回 409 并带明确错误码，建议 `KNOWLEDGE_PROJECT_DOC_READ_ONLY`；不得创建、覆盖、归档、删除、移动项目文件，也不得写入 managed 存储。
- managed 的创建、更新、归档、恢复、删除、导入、导出、reconcile 逻辑不因本设计修改。
- 项目文档不进入 managed 导出、不进入 `.agentboard/Docs`、不产生数据库行。

### 9.4 安全与范围

- 统一读接口只提升 `Docs/`，root 文档不因 ID 猜测或路径参数进入结果。
- 项目文档读取使用来源索引的真实路径校验，拒绝 `..`、绝对路径、盘符和 symlink 逃逸。
- 隐藏项、symlink、非普通文件在扫描阶段跳过，不能通过 resolve 或 graph 绕过。
- 附件解析限制在 `Docs/` 内，越界不读取、不复制。
- 项目文档只在所属工作区可见；跨工作区请求不返回其他工作区标题或正文。
- 统一读操作不得创建文件、目录、锁、`.index.json` 或 front matter，不得改变 mtime。

## 10. 性能、缓存与可观测性

### 10.1 索引与请求路径

- 复用现有 `DocSourceIndex` 的 Docs 条目与内存正文缓存，不新建第二套文件扫描器。统一读接口只取 `origin='docs'` 的条目，不为读取知识卡额外扫描工作区根目录。
- 列表、搜索、反链、星图依赖内存索引与派生缓存；只有详情与 `/sources/detail` 读取磁盘正文。搜索不得逐文件 `readFile`。
- 差量刷新沿用 mtime 与字节数比较；扫描仍可能随文件数线性增长，需通过基准测试确认可接受。
- 合并排序与截断在内存中完成；列表与搜索先得到候选再切片，避免为了分页反复读文件。

### 10.2 派生缓存

- 引用解析、反链、未解析出链与图聚合按工作区缓存，缓存键至少包含来源 ID、`content_hash` 与必要范围信息。
- 项目文档内容变化不换 ID，禁止只用 ID 作为缓存键。
- 来源 PUT、外部编辑被差量刷新发现、文件新增/删除/改名时，使相关缓存失效。
- 缓存失效是正确性要求，不以加大缓存或延时刷新掩盖陈旧数据。

### 10.3 复杂度与上限

- 搜索的候选匹配与 BM25 统计随选中语料文档数线性增长；大文档正文增加内存与摘要开销。现有实现已按 trigram 过滤候选，项目文档沿用该路径。
- 图聚合受 `GRAPH_MAX_PAGES`、`limit_nodes`、`limit_edges` 约束；项目文档计入总页数与截断标记。
- 列表与搜索的 limit 上限保持现有值；不能通过无限增大 limit 规避合并问题。
- 不引入持久化索引文件或新依赖来绕过现有内存索引。

### 10.4 指标与发布判定

本功能是本地应用，不新增遥测上报；以下指标通过自动化测试、基准脚本与本地日志观测，均为待实测目标。

| 指标 | 类型 | 目标 | 观测方法 |
| --- | --- | --- | --- |
| 项目文档在统一读入口的可发现率 | 北极星关联 | 验收夹具中的 Docs 文档在列表、搜索、resolve 中均可被找到，无遗漏 | 固定夹具端到端测试。 |
| 读操作副作用次数 | 反指标 | 0：mtime、字节数、文件集合、`.index.json`/front matter/锁文件均不因读改变 | 读取前后快照对比测试。 |
| 范围泄漏次数 | 反指标 | 0：root 文档与 common 项目文档不出现在不允许的接口或范围 | 范围隔离矩阵测试。 |
| Docs 重复命中数 | 反指标 | 0：主列表搜索同一 Docs 文件只出现一次 | UI 与搜索接口联合测试。 |
| managed 回归失败数 | 反指标 | 0：现有 managed 列表、搜索、引用、星图、写路径与导出测试通过 | 回归测试集。 |
| 搜索与列表延迟回归 | 反指标 | 在代表性夹具上 p95 相对改造前基线不恶化超过 20%，且不超过 300 ms；基线需先测量 | 基准脚本，多次运行取 p50/p95。 |
| 图截断正确性 | 反指标 | 项目文档计入 page_total；不产生悬空边；截断标记准确 | 图接口测试。 |
| 409 冲突保护 | 反指标 | mtime 不匹配时写入次数为 0，文件字节不变 | 并发编辑测试。 |

发布判定：第 12.2 节验收矩阵全部通过，反指标无违反，managed 回归通过，Magpie 契约测试通过。若出现读副作用、范围泄漏、managed 写路径回归或 Magpie 分数/链接契约失败，立即停止发布并回滚读合并入口；回滚不涉及数据迁移，原文件未被修改，项目文档仍在来源视图。

## 11. 风险与待定问题

### 11.1 风险

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| ID 由相对路径生成，改名或移动会换 ID。 | 旧引用失效、旧边消失。 | 文档明确语义；改名后按新 ID 重新解析；刷新移除旧条目。 |
| 同一相对路径在不同工作区得到相同 ID。 | 误以为 ID 全局唯一。 | 解析按工作区范围；不据此返回其他工作区内容；测试范围隔离。 |
| 内容变化不换 ID，缓存可能陈旧。 | 搜索、反链、星图显示旧正文。 | 缓存键包含 content_hash/mtime；写后与刷新后失效。 |
| 跨语料 BM25 分数原本不可比。 | `scope=both` 排序错误，limit 截断丢掉相关文档。 | 同一请求合并候选后统一计算 BM25；全局排序后再截断。 |
| `scope=both` 搜索排序行为改变。 | 依赖旧时间排序的测试或客户端可能变化。 | 明确列为行为变更；更新回归断言；保留稳定 tie-break。 |
| 来源视图额外命中导致 Docs 重复展示。 | 同一文档出现两次。 | 主列表 `/sources` 只取 `origin=root`；Docs 统一由 `/search` 提供；UI 测试。 |
| 项目文档详情误用 managed 写控件。 | 产生错误写入或错误提示。 | 详情复用 `ProjectDocDetail` 并只经 `/sources/detail` CAS 编辑；不显示 managed 写控件；统一写端点拒绝项目文档 ID。 |
| mtime 粒度粗或并发外部写入。 | 同 mtime 修改可能漏检，CAS 可能误判。 | 明确 CAS 基于 mtime 的现有边界；测试覆盖典型冲突；未来如需更强保护再评估内容哈希前置条件。 |
| 附件相对路径逃逸。 | 读取或暴露工作区外文件。 | 限制在 `Docs/` 内，真实路径校验，隐藏/symlink 跳过。 |
| 图节点与边截断分配不均。 | 项目文档被排除或边悬空。 | 合并后统一计数与排序；截断标记准确；测试。 |
| Magpie 回退分支硬编码“知识卡”。 | 缺少 `link_info` 时项目文档被标错。 | 服务端始终返回正确 `link_info.markdown`；契约测试断言不走回退。 |
| 插件历史页仍显示“知识卡”。 | 展示不一致，但不影响注入与引用。 | 明确为后续独立插件任务，不在本轮改插件。 |
| 文件数多导致扫描、搜索、图变慢。 | 知识入口卡顿。 | 复用内存缓存；设置基准；不新增持久化索引；必要时后续优化。 |

### 11.2 待定问题

以下问题按推荐默认推进；若用户选择不同口径，需要同步修改契约与测试。

| 编号 | 问题 | 推荐默认 | 影响 |
| --- | --- | --- | --- |
| U1 | `scope=both` 搜索是否改为全局相关性排序？ | 是，按 `score asc, updated_at desc, id asc`。 | 若保留旧的时间排序，Magpie 虽会自行排序，但服务端 limit 截断可能漏掉相关项目文档；需要另定按语料配额方案。 |
| U2 | 统一详情是否提供内联编辑？ | 是；统一详情复用 `ProjectDocDetail` 提供内联编辑，但仅经 `/sources/detail` GET/PUT 与 mtime CAS，不新增统一写接口，不走 managed 写路径。 | 与“项目文档”tab 复用同一组件与缓存；若后续需要独立阅读态，再评估。 |
| U3 | 项目文档附件是否允许引用 `Docs/` 之外的工作区文件？ | 不允许；只解析 `Docs/` 内附件。 | 若允许，需要扩大路径沙箱、处理 root 文档可见性与安全审查，当前不纳入。 |

## 12. 测试与验收矩阵

### 12.1 状态说明

以下矩阵状态仍标“待验收”。已执行的自测与联调证据如下（实测）；其余人工与发布验收尚未执行，包括星图描边环像素级验证、代表性夹具 p95 性能基准，以及下表未列入自动化用例的边界项。

- 服务端 knowledge 相关 6 个测试文件 48 例通过，含 `apps/server/test/knowledgeProjectDocs.test.ts` 13 例与真实 `createApp()` 路径。
- Web knowledge 相关 20 个测试文件 159 例通过；graph 相关 9 个测试文件 87 例通过。
- 服务端构建与 Web 构建通过。
- Magpie 插件既有测试 80 例通过（未修改插件代码），真实联调通过：`searchKnowledge` 命中项目文档，`resolve` 返回 200。

现有来源与 UI 测试可作为扩展基础：

- `apps/server/test/knowledgeSources.test.ts`：来源端点、隐藏/symlink、读取无副作用、路径逃逸、root/docs 同名不同 ID。
- `apps/web/src/test/knowledgeListDocHits.test.tsx`：主列表来源命中的现有断言，需要按新去重规则更新。
- `apps/web/src/test/knowledgeDocsSources.test.tsx`：来源徽标与 root 路径回归，需要保留并扩展来源标记。

### 12.2 验收矩阵

| 编号 | 维度 | 验证动作 | 通过标准 | 状态 |
| --- | --- | --- | --- | --- |
| A1 | 范围 | 在工作区 `Docs/` 根与子目录放 Markdown，在根目录放 `README.md`，再放隐藏文件与 symlink。 | 统一读接口只返回 Docs 普通 Markdown；root 不进入统一接口；隐藏项与 symlink 不返回。 | 待验收 |
| A2 | 范围 | 分别请求 `scope=common`、`workspace`、`both`。 | `common` 无项目文档；`workspace/both` 包含当前工作区项目文档；未知工作区搜索保持空结果。 | 待验收 |
| A3 | 身份 | 修改项目文档正文但不改名；再重命名/移动到子目录。 | 内容修改后 ID 不变；重命名后 ID 改变，旧 ID 不再返回，新 ID 可查；`path` 与 `slug` 同步变化。 | 待验收 |
| A4 | 身份 | 构造有 H1、无 H1、带 front matter 的 Docs 文件。 | 标题取首个 H1，否则取文件名去 `.md`；不解析 front matter；`status=active`、`revision=1`、`expires_at=null`、`sources/evidence=[]`，不生成 category/landed/domain。 | 待验收 |
| A5 | 列表 | 混合 managed 与项目文档，使用不同 `offset/limit` 跨边界翻页。 | 排序为 `updated_at desc, id asc`；项目文档计入排序与分页；无重复、无跳项；`next_offset` 正确；状态过滤不返回 archived/deleted 项目文档。 | 待验收 |
| A6 | 搜索评分 | 查询 3 个及以上字符命中项目文档标题与正文；再查询 1 至 2 个字符分别命中标题、仅正文。 | 所有 score 有限且 `<=0`；1 至 2 字符标题命中 `-1`、仅正文 `0`；结果按分数升序；零分保留。 | 待验收 |
| A7 | 搜索合并 | `scope=both` 同时命中 managed 与项目文档，使用小 limit 并构造截断。 | 合并候选统一计算分数后排序，再应用 limit；`X-Knowledge-Truncated` 准确；不存在先截断 managed 再追加项目文档。 | 待验收 |
| A8 | 搜索契约 | 检查搜索命中 JSON 字段。 | 现有字段名与响应外壳不变；新增 `source_kind/path`；项目文档 `page_id=id`、`sources/evidence` 为空、`link_info.markdown` 为项目文档格式。 | 待验收 |
| A9 | 详情 | 通过 `/pages/:id` 读取项目文档、删除文件后再次读取、换 scope 读取。 | 正文与磁盘一致；删除或移出 Docs 后返回 404；不返回旧缓存；managed 详情行为不变。 | 待验收 |
| A10 | resolve | 用 `knowledge:<16hex>`、裸 16hex、至少 8 位唯一前缀、歧义前缀、slug、managed UUID 分别解析。 | 16hex 精确解析成功；前缀唯一才成功，多命中 409；ID 优先于 slug；managed 状态语义不变；项目文档返回 `source_kind/path` 与正确 link_info。 | 待验收 |
| A11 | resolve 范围 | 在另一工作区用相同相对路径生成相同 ID，再请求原工作区不存在的项目文档 ID。 | 只解析请求工作区内文档；不存在返回 not_found；不泄露其他工作区标题或正文。 | 待验收 |
| A12 | 引用 | 构造 managed 引用项目文档、项目文档引用 managed、项目文档互引、缺失目标。 | 有效引用出现在反链与星图；缺失目标进入未解析出链；文件删除后边消失并回到未解析或失效状态。 | 待验收 |
| A13 | 星图 | 项目文档带 wikilink、embed、tag、Docs 内附件，混合 managed 页并设置节点/边上限。 | 项目文档作为 page 节点，带 `source_kind/path`；tag/attachment 合成节点与边正确；`page_total/pages_truncated` 计入项目文档；无悬空边。 | 待验收 |
| A14 | 附件安全 | 项目文档引用 `Docs/` 内附件、`../` 越界路径、隐藏文件、symlink、不存在文件。 | 仅 Docs 内普通文件解析成功；越界、隐藏、symlink、缺失按未解析处理；不读取、不复制、不写文件。 | 待验收 |
| A15 | UI 标记 | 在列表、搜索、详情、星图、深链中打开 managed 与项目文档。 | 分别显示“知识卡”与“项目文档”；项目文档展示 `path`；详情不显示 managed 写控件（归档/删除/分类/修订等），项目文档可经 `/sources/detail` 内联编辑；星图点击打开正确详情。 | 待验收 |
| A16 | UI 去重 | 在主列表搜索一个同时存在于 Docs 与工作区根的文档名。 | 主列表只出现一次 Docs 项目文档；root 命中仍作为补充来源展示；点击项目文档进统一详情（可直接内联编辑），点击 root 切到项目文档 tab。 | 待验收 |
| A17 | 编辑 | 在统一详情与“项目文档”tab 分别保存正文；模拟保存前外部改文件使 mtime 变化。 | 两处均经 `/sources/detail` PUT 保存成功并失效缓存刷新统一视图；mtime 冲突返回 409，正文不被覆盖，UI 提示重新读取。 | 待验收 |
| A18 | 写边界 | 对项目文档 ID 调用 managed 创建、更新、归档、删除、恢复、修订、附件上传等写端点。 | 全部返回只读错误，不创建/覆盖/移动/删除原文件，不写 managed 存储；managed 写路径回归通过。 | 待验收 |
| A19 | 无副作用 | 对项目文档执行列表、搜索、详情、反链、未解析、星图、resolve，并对比执行前后。 | 文件字节、mtime、文件集合不变；不生成 `.index.json`、front matter、锁文件或 managed 副本。 | 待验收 |
| A20 | Magpie 搜索 | 用插件相同的 `scope=both&workspace_id` 查询项目文档，并模拟 `rankHits` 过滤与排序。 | 分数有限且 `<=0`；`score=0` 不被过滤；按分数升序；limit 截断不丢更相关项目文档。 | 待验收 |
| A21 | Magpie 注入 | 检查项目文档命中的 `link_info.markdown` 与 `link`，再提取 `knowledge:<id>` 调用 resolve。 | Markdown 精确为 `[项目文档：<title>](knowledge:<id>)`；`link_info` 存在；resolve 返回同一项目文档；managed 仍为“知识卡”格式。 | 待验收 |
| A22 | Magpie 范围 | 用未知工作区或仅 common 场景查询。 | 不返回项目文档；已知工作区 `both` 才返回；插件查询参数无需修改。 | 待验收 |
| A23 | 缓存刷新 | 修改项目文档内容但保持 ID，再重命名/删除；检查搜索、反链、星图。 | 内容变化后搜索摘要与引用边刷新；改名后旧 ID 与旧边消失；删除后详情 404 且图不再包含旧节点。 | 待验收 |
| A24 | 回归与性能 | 运行现有 managed 回归、来源测试、UI 测试与代表性夹具基准。 | managed 写路径、reconcile/export、数据库迁移无变化；来源测试通过；p95 延迟满足第 10.4 节目标；无新增运行时依赖。 | 待验收 |

### 12.3 发布门槛

必须同时满足：

1. 第 12.2 节验收矩阵全部通过，无未关闭的 P0/P1 缺陷。
2. 读操作零副作用、范围零泄漏、主列表 Docs 零重复、managed 写路径零回归。
3. Magpie 真实调用路径验证通过：搜索分数、排序、Markdown、resolve 四项均满足契约。
4. 代表性夹具上的列表、搜索、星图延迟达到第 10.4 节目标，且没有通过放宽超时或增大 limit 掩盖问题。
5. 回滚路径确认：关闭统一读合并后，原来源视图与 managed 知识卡仍可用，原文件未发生迁移或改写。

### 12.4 已执行验证记录

以下为已执行的自测记录（实测，2026-12-17）：

| 项目 | 结果 |
| --- | --- |
| 服务端 knowledge 相关测试（6 文件） | 48 例通过，含 `knowledgeProjectDocs.test.ts` 13 例与真实 `createApp()`。 |
| Web knowledge 相关测试（20 文件） | 159 例通过。 |
| Web graph 相关测试（9 文件） | 87 例通过。 |
| 服务端构建 | 通过。 |
| Web 构建 | 通过。 |
| Magpie 插件测试 | 80 例通过，未修改插件代码。 |
| Magpie 真实联调 | 真实 `createApp` 下 `searchKnowledge` 命中项目文档 `id=485a3337c62b8efa`，`score=-11.0098`（`<=0`），`link_info.markdown` 为 `[项目文档：量子蕨类观测协议](knowledge:485a3337c62b8efa)`，`/api/knowledge/resolve?ref=knowledge:485a3337c62b8efa` 返回 200。 |

未覆盖项（因此验收矩阵仍为待验收）：

- 星图描边环像素级验证。
- 代表性夹具 p95 性能基准。

## 13. 决策摘要

1. 项目文档身份直接复用 16 位来源 ID，不生成新 ID，不搬文件。
2. 只在读门面合并；managed 写路径、reconcile、export、数据库迁移不动。
3. 项目文档在统一知识 API 中只读；原文件编辑唯一通道是 `/sources/detail` GET/PUT 的 mtime CAS，统一详情与“项目文档”tab 复用 `ProjectDocDetail` 内联编辑。
4. 统一搜索按合并语料统一计算负向 BM25，分数有限且不大于 0，先全局排序再截断。
5. 来源由 `source_kind` 区分，路径由 `path` 展示；Magpie 通过 `link_info.markdown` 获得正确来源标签，无需修改插件代码。
6. root Markdown 不提升；Docs 进入统一搜索后，主列表移除 Docs 重复来源命中，保留 root 补充命中与项目文档 tab。
