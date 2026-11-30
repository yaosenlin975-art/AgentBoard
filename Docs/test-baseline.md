# Web 与 Server 测试基线

运行 `corepack pnpm --config.verify-deps-before-run=false test:ci`。命令串行运行 Web 和 Server，每包最多四个 Vitest worker。测试入口保留 Vitest 的非零退出码。

`regression` 标记未登记的失败，以及收集错误和未处理异常。`baseline-fail` 标记基线中登记的用例，显示负责人和原因。当前基线为空，所有失败均阻断。新增基线条目须使用报告中的完整仓库相对路径和用例名，并填写负责人、根因和跟踪卡。修复后移除条目。
