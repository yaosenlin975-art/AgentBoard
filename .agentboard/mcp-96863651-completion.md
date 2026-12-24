96863651 完成（待验收）。提交：2810e8b（CN 三件套 + ZCode）、4907cfa（DSH profile 安全写入/移除 + UI）、b48ddaf（MCP dist 缺失时禁用写入及回归）。scope 仅 mcpSetupRoutes.ts、mcpSetup.test.ts、HarnessMcpCards.tsx、harnessMcpCards.test.tsx；未修改/纳入 SettingsDialog、DrawerPanel、guide 或其他成员 WIP。

功能：新增 WorkBuddy ~/.workbuddy/mcp.json、Qoder CN ~/.qoder-cn/settings.json、Trae CN APPDATA/Trae CN/User/mcp.json，ZCode 大小写修正。不为卸载国际版残留建卡、不加入 TRAE SOLO CN。DSH 单独目标写 ~/.dsh/profiles/desktop/cordis.patch.yml：独立 insert op，id agentboard-mcp，name @deepseek-ai/dsh-mcp-client，stdio，command/args/env；只追加/替换/删除本块，绝不替换 servers 映射。每次变更前时间戳备份，临时文件+rename 原子写，失败回滚，回读结构校验，写前再读发现宿主修改则409放弃；重复/非规范同名id冲突422，不重复追加。UI 展示片段原文、「写入 profile」、重启提示、状态及完整备份路径。

真实写入证据：2026-12-13 09:38:49 +08:00 通过生产路由代码执行一次 install（不是桌面按钮操作），HTTP200 changed=true。写前53685bytes sha256=032210d8028a722f432616581907a3e281e9d67766d17e4367e36d08d8462677；写后54004bytes sha256=391bb864394f4dd666752dcac64dcc2cb261b3dee7e4cba86e287da6d0c8099f；备份 C:/Users/31633/.dsh/profiles/desktop/cordis.patch.yml.bak-agentboard-20261213093849 与写前逐字节一致；全部既有原文是写后前缀，全部层级171个id保留并只多1个。第二次install changed=false、字节不变，status configured=true/requiresRestart=true/error=null。entry实际存在：node D:/WorkSpaces/任务看板/apps/mcp/dist/index.js，env AGENTBOARD_BASE_URL=http://127.0.0.1:8787。

校验边界：按团长拍板③，生产运行时不加yaml依赖，仅结构级验证（原文前缀/非本块字节不变、模板逐行一致、既有id计数不变）；不能宣称生产路由做了全量YAML解析。共享树无yaml依赖且原文件含!!js宿主标签，pnpm自动依赖检查存在purge风险，未改锁文件或node_modules。另做独立只读佐证：从本机DSH app.asar抽取yaml@2.9.1到D:/tools/yaml-from-dsh（不进入仓库/依赖树），全文件parse成功，!!js报TAG_RESOLVE_FAILED warning且不执行；顶层24→25 op，前24项deepEqual，既有id全保留，新行command/args/env正确。这不是宿主标签语义执行验证。

团长独立源码核对：本机@deepseek-ai/dsh-mcp-client 0.2.2-rc.5 stdio transport真实使用 env: buildChildEnv(config.env)，extra env合并到清洗过父环境；serverName agentboard符合[A-Za-z0-9_-]{1,32}。MCP入口属于.gitignore构建产物，install现有通用guard在入口不存在时400 MCP_ENTRY_MISSING，DSH专测保证不改profile/不留备份；卡片显示先构建apps/mcp并禁用写入按钮（新增红→绿回归）。重启前若clean删除dist仍需先重建，未把dist入库。

验证：server定向42/42、web定向10/10，包含45组随机JSON属性测试和20组随机profile属性测试（不变量：其他键/行/id不变、重复幂等、备份不覆盖、uninstall字节还原、CN格式正确）。server tsc=0；09:42 web tsc=0，最终09:45 web tsc被其他成员正在修改的src/test/drawerPanel.test.tsx:225 TS1308阻断，已上报团长，未越界修复。

复核命令（绕过pnpm exec依赖状态检查）：
cd apps/server && node node_modules/vitest/vitest.mjs run test/mcpSetup.test.ts --maxWorkers=2 --minWorkers=1
cd apps/server && node node_modules/typescript/bin/tsc -p tsconfig.build.json --noEmit
cd apps/web && node node_modules/vitest/vitest.mjs run src/test/harnessMcpCards.test.tsx --maxWorkers=2 --minWorkers=1
cd apps/web && node node_modules/typescript/bin/tsc --noEmit

未验证：绝未重启DSH；「重启后工具挂载生效」待用户验证。新卡片只完成组件测试，未重新打包/安装桌面做真机UI点击。真实uninstall不执行以保留已授权安装结果，临时目录覆盖uninstall/回滚/冲突/CRLF/并发变化。证据文件保存在.agentboard/dsh-96863651-install-evidence.json、dsh-96863651-yaml-evidence.json及yaml-warnings.log（不提交）；本轮临时执行/解析脚本均清理。
