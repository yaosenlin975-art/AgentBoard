# SC1 广度扫描：跨项目/跨工作区任务总览面板候选

检索方式：websearch ×6、webfetch ×4（Linear 官方文档全文抓取；GitHub/Shortcut 文档直取 404 后改走搜索）。以下只做发现记录，不含任何评价。

### 候选清单

| # | 名称 | 出自哪个产品 | 一句话事实描述 | 来源 URL | 交叉验证 |
|---|------|------------|--------------|--------|---------|
| 1 | Jira Dashboards & Gadgets | Atlassian Jira | 仪表盘由 gadget 组成，每个 gadget 绑定一个 saved filter，filter 用 JQL 可覆盖多个项目，从而跨项目聚合 issue 数据（按状态/经办人/版本等维度统计，如 Two Dimensional Statistics、饼图）；页面加载时刷新，可点入 issue 列表操作；官方文档描述聚合口径，社区论坛讨论多项目合并 filter 的做法 | https://confluence.atlassian.com/spaces/JIRASOFTWARESERVER0916/pages/1402673827/Gadgets+for+Jira+applications ; https://community.atlassian.com/forums/discussion/734579/how-to-configure-dashboard-combining-multiple-projects | 是 |
| 2 | Linear Dashboards | Linear | 把多个 Insight（图表/指标块/表格）组合到单页，跨 team 和 project 跟踪指标；支持 dashboard 级全局过滤器 + insight 级独立过滤器；点击图表切片可直接下钻到过滤后的 issue 视图（有操作入口）；数据通过右键「Refresh data」手动刷新；仅 Enterprise 计划可用；workspace 级 dashboard 默认不含 private team 数据 | https://linear.app/docs/dashboards ; https://www.openhands.dev/blog/linear-for-project-management | 是 |
| 3 | GitHub Projects（组织级 board） | GitHub | 组织级 Projects v2 board 可把多个 repo 的 issue/PR 汇入同一 board，按 repo/状态/字段过滤并批量编辑；官方社区讨论确认 org 级 board 自动拉取同步多 repo 工作项；第三方指南区分了原生能力与插件补充能力 | https://github.com/orgs/community/discussions/176057 ; https://gitsu.app/guides/multi-repo-github-project-board | 是 |
| 4 | Asana Portfolios + Portfolio Dashboards | Asana | Portfolio 汇总一组项目，行级显示每个项目的状态、进度（按任务/里程碑完成百分比）、到期日、负责人，可按状态/负责人/自定义字段排序并保存默认视图；全局自定义字段（如 rollup 工时字段）跨项目求和；Portfolio Dashboard 自动生成图表跨项目可视化；Workload 标签页跨 portfolio 内所有项目显示按人容量并可拖拽重新分配任务；实时健康度监控 + 下钻 | https://help.asana.com/s/article/portfolio-management ; https://asana.com/resources/tips-for-portfolios ; https://cirface.com/blog/asana-dashboards-and-reporting | 是 |
| 5 | Monday.com Portfolio「All Projects Dashboard」 | Monday work management | 从 portfolio 三点菜单创建的 dashboard 自动连接并拉取 portfolio 内全部项目数据（标准上限 200 个 board，portfolio at scale 上限 5000 项目/5M items）；portfolio 增删项目自动反映到 dashboard；内置 rollup 列（Project Status、Project Timeline）把项目数据聚合到 portfolio 行级；可按维度切片跨项目比较；官方文档列出 at-scale 模式下 All Projects Dashboard 暂不支持 Gantt/Workload/Calendar/Timeline | https://support.monday.com/hc/en-us/articles/23921675672466-Portfolio-management-All-Projects-Dashboard ; https://support.monday.com/hc/en-us/articles/37031730483474-Portfolio-at-scale | 否（两来源均为官方支持站，未找到独立第二来源） |
| 6 | Notion 主面板（linked databases + rollup） | Notion | 无独立 dashboard 产品：做法是建 master task/Projects 数据库，用 relation 把任务关联到项目，rollup 属性对关联页面做 count/sum/average 聚合，table view 一屏对比所有项目，filtered view/calendar 等视图组合成总览页；社区通行做法是「master task database + relation 到 projects」；聚合与刷新为数据库实时计算，视图上可直接编辑任务 | https://www.notion.com/blog/managing-multiple-projects ; https://2sync.com/blog/notion-for-project-management ; https://www.reddit.com/r/Notion/comments/1jnzizq/can_i_use_notion_to_create_a_main_dashboard_to/ | 是 |
| 7 | Vikunja Overview 仪表盘 | Vikunja（开源，AGPLv3） | 首页 Overview dashboard 展示最近查看的项目 + 当前到期任务（按 due date/label 聚合跨项目任务）；同一数据可在 List/Kanban/Gantt/Table 四种视图间切换；有 saved filters 可跨任务保存过滤条件；自托管单 Go 二进制，全部功能有 REST API（OpenAPI 文档）；Reddit 用户确认其能把多项目任务合并到单一视图 | https://vikunja.io/ ; https://vikunja.io/features/ ; https://www.reddit.com/r/selfhosted/comments/1gjmsbn/ | 是 |
| 8 | Planka 项目/看板层级 | Planka（source-available 社区版 + 商业 Pro） | 层级为 Organization → Project → Board，项目页列出该项目全部 board；社区版有 Kanban/List/Grid 三种 board 视图，Timeline/Calendar 视图与 SSO 在 2.2.0 后归 Pro；无原生跨项目汇总 dashboard，数据经 REST API 可得；官方 GitHub 讨论中存在公开 board/跨项目汇总的功能诉求 | https://github.com/plankanban/planka/discussions/424 ; https://openalternative.co/planka ; https://vikunja.io/compare/planka/ | 是 |
| 9 | Kanboard 看板与查询 | Kanboard（开源，MIT） | 以项目为单位呈现 Kanban board，官方特性强调「任务当前状态的可视化总览」；内置简单查询语言可按经办人/描述/类别/到期日跨条件过滤任务，支持动态自定义过滤器；可一键在 project 间移动/复制任务；无原生跨项目聚合面板，官方站点称功能有意保持精简 | https://kanboard.org/ ; https://ones.com/blog/ones-solutions/best-open-source-kanban-tools-top-picks-for-2026/ | 是 |
| 10 | Taskcafé 多项目 board | Taskcafé（开源，JordanKnott/taskcafe） | 开源项目管理工具，board 视图可在多个 project 的看板间组织任务（TechRepublic 安装指南列出 Kanban board、due date/label/checklist、个人项目、任务评论与活动流、指派等特性）；Reddit selfhosted 两次发布版本帖；GitHub 仓库为主要事实来源，注意项目维护状态需后续核实 | https://github.com/JordanKnott/taskcafe ; https://www.techrepublic.com/article/how-to-install-open-source-taskcafe-project-management-system/ | 是 |

### 检索中提到但未成条的方向

- **Shortcut**：帮助中心当前导航含 Views / Roadmap / Status Page / Reports（Velocity、Cumulative Flow 等图表），Hub 相关页面直取 404，未找到「跨项目总控面板」的官方现状描述，故未成条。来源：https://help.shortcut.com/ 、https://thedigitalprojectmanager.com/tools/shortcut-project-review/
- **WeKan**：官方站点描述为纯 board 级 Kanban（boards/lists/cards），未见跨 board 聚合面板的官方说明。来源：https://wekan.fi/
- **Wrike**：官方博客详述多项目 dashboard 组件（headline 统计、逾期告警、容量、按 assignee 分解完成/进行中/新建/取消任务），属同类候选但不在指定方向内，仅记录：https://www.wrike.com/blog/multiple-project-dashboard/

### 缺口

- Monday 条目两个来源均落在官方支持站，缺独立第三方交叉验证。
- Shortcut Hub 是否仍在维护、其跨项目实时总控形态未证实（文档页 404）。
- 各候选的「刷新机制」（实时推送 vs 手动刷新 vs 页面加载）仅 Linear 官方文档明确（手动 Refresh data），其余产品文档未写清，属后续解剖阶段要补的事实。
- 开源侧（Vikunja/Planka/Kanboard/Taskcafé）跨工作区聚合能力大多靠对比页和社区帖侧面证实，缺第一方功能文档细读。
