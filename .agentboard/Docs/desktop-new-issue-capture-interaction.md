---
id: 313cdf1d-580c-421b-ad86-31581d25df45
slug: desktop-new-issue-capture-interaction
title: "桌面新建任务浮窗与截图交互修复设计"
revision: 2
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: ui
category: design
landed: partial
sources:
  - source_id: native-hotkey-baseline
    source_type: file
    locator: desktop/src-tauri/src/main.rs
    captured_at: 1797043140714
    content_hash: 1e65b30b258b5a1182e46a78d09c08966280542d4543126c1eaa1afa10424c1d
  - source_id: capture-cancel-baseline
    source_type: file
    locator: apps/web/src/components/capture/CaptureWindow.tsx
    captured_at: 1797043140714
    content_hash: 5bc5c2127a4814fb7b1efc74c7eeefcadaa5a10b8f824aeefc446e45dd7420f7
  - source_id: capture-pointer-baseline
    source_type: file
    locator: apps/web/src/components/capture/CaptureEditor.tsx
    captured_at: 1797043140714
    content_hash: 93128ca38e73806febfb6448910f8625016d1a876eadd0309ed8363892565237
evidence:
  - source_id: native-hotkey-baseline
    locator: "desktop/src-tauri/src/main.rs:549-574"
  - source_id: capture-cancel-baseline
    locator: "apps/web/src/components/capture/CaptureWindow.tsx:318-337"
  - source_id: capture-pointer-baseline
    locator: "apps/web/src/components/capture/CaptureEditor.tsx:102-110,182-239,313-350"
content_hash: 2bd9534c231b761b568041efec35f3f2a9f955f24f2467195aad0d0dafbe6573
expires_at: null
created_at: 1797043172160
updated_at: 1797055307487
created_by: agentboard-mcp
updated_by: desktop-exec
change_note: ""
---

## 用户确认的行为

- 全局新建任务快捷键打开独立的原生小浮窗，复用看板现有表单与工作区选择；不拉起主窗，也不先截图。主窗内的 `＋` 不变。重复按键复用窗口，不并行堆叠、不丢尚未提交的内容。
- 全屏截图建单：`×`（及同阶段的 Esc）结束本次流程，关闭窗口并清理本次截图状态；不携带原图、上传或创建。`✓` 裁图后照旧进入居中小浮窗。其它手动打开的表单不受影响。
- 全屏工具图标可辨识，有悬停名称；画完即选中，之后仍可点选并改颜色、拖动、由手柄改大小、删除。
- 移动和缩放选区以按下时的选区和指针为基准；由显示像素换算至截图像素一次，保持画面、选区和导出同坐标系。在边界可限位，但不在上次渲染结果上重复叠加位移。

## 落地实现（卡 6338c169）

- Rust：`dispatch_new_issue` 重写为独立浮窗开/复用。纯函数 `new_issue_steps(phase, quitting)`：Absent→Create；Hidden→Show+Unminimize+SetFocus；Visible→仅 SetFocus；quitting→Abort。窗口已存在绝不重建（保未提交草稿）。建窗走创建锁 + `run_on_main_thread`（WebView2 线程约束，与任务浮窗同模式）；浮窗 label `new-issue`、URL `/new-issue`、居中 560x720、decorations(false) 自绘标题栏、always_on_top、skip_taskbar。`pending_new_issue` 槽与主窗 on_page_load 补发已删除（浮窗不依赖主窗页面就绪）。
- 关闭语义：`close_new_issue_window` 命令销毁 webview（非隐藏驻留）；提交成功 / 取消 / Esc / ✕ 都销毁，下次热键全新表单。
- Web：`/new-issue` 路由 → `NewIssueWindow`（apps/web/src/components/newIssue/），复用共享 `NewIssueDialog`（成功分支刷新语义未动，归卡 cca73f23）；默认工作区 = localStorage 持久化选中且未归档 → 第一个未归档 → 空（表单内必选）。加载/错误（可重试）/全归档空态覆盖。
- 截图取消：`CaptureWindow.handleEditorCancel` 改为置 terminated 空壳 + `invokeCaptureClose()`（壳侧 capture_close 清 LAST_RECT/LAST_SELECTION）；编辑器阶段 window 级 Esc 监听同义终止，`isEditableTarget` 豁免文字标注输入（其 Esc 只退出文字编辑）。表单阶段 Esc 不挂监听。
- ACL 缺口修复（21532a1c 遗留）：`capture_show_form` / `capture_region` / `capture_set_region` 此前无 allow-* 条目，invoke 被 Tauri ACL 默认拒（bridge 吞错故 UI 无感知、窗口不缩）。permissions/capture.toml 补三条最小条目并在 capture-window.json 引用。新增 permissions/new-issue.toml（close/get/set-shortcut）+ capabilities/new-issue-window.json；设置页读写 new-issue 热键权限挂在 capture-shortcut.json（main 窗）。
- `new_issue_set_shortcut` 改先注册新键再注销旧键（注册失败旧键仍生效，与 capture_set_shortcut 同口径）。

## 最小实现边界

共享表单与独立窗口分别复用现有入口。快捷键的原生窗与截图窗分离，不把主看板整页克隆到浮窗，也不增加 REST 或数据库契约。截图取消走既有关闭桥接，成功后使用既有表单收缩命令。工具按钮独立正确的盒尺寸与内边距；选区与标注手柄分别命中，真实指针捕获与清理不依赖偶然的事件目标。

## 验收与回滚

- 独立窗在主窗前台、后台、最小化和托盘隐藏状态分别验证；核查工作区、重复快捷键、成功提交与取消。已建任务同步由卡 `cca73f23` 单独验证。
- `×` 不建立任务、不上传截图，`✓` 仍保留正确裁切和居中表单；验证截图后再开普通新建不会看到上一轮截图。
- 真实 WebView/浏览器检查图标可见尺寸、点选与所有标注操作；覆盖正常和高 DPI，以及同一拖动终点在不同 pointermove 频率下结果一致的属性回归。测不到的 Windows 实机项单独报告。
- 只修改上述交互，不扩展为全局布局/性能改造；两个实现卡独立提交，必要时按卡回退。通过前置回归后再跑既有双产物构建，不覆盖安装当前实例。

## 验证状态（2026-12-12）

- 已过：cargo test 116 项（含 new_issue_steps 全 phase×quitting 穷举属性回归 3 项）；vitest 定向 21 项（newIssueWindow 13 + captureWindow 8，含 ×/Esc 终止、文字输入 Esc 豁免、表单阶段 Esc 不终止）+ 邻域 62 项（appNewIssueShortcut/captureBridge/captureEditor/captureAnnotator/SettingsDialog）；tsc --noEmit 0 错；tauri-build 重新生成 ACL manifests 并解析核对四能力文件权限集。
- 实机未验：真实全局热键在主窗四态下的行为、WebView2 浮窗焦点/置顶/DPI 观感、拖拽标题栏——本环境无 GUI 输入注入权限，标「实机未验」。