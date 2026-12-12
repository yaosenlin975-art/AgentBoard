---
id: 313cdf1d-580c-421b-ad86-31581d25df45
slug: desktop-new-issue-capture-interaction
title: "桌面新建任务浮窗与截图交互修复设计"
revision: 1
scope: workspace
workspace_id: e41eb0fb-c367-43cf-a99d-6dc5239a5694
status: active
domain: ui
category: design
landed: proposed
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
content_hash: 10045d5dbb7f7091b872aa215b9752b74ea2c6545d3f5b1f88b26babd956b257
expires_at: null
created_at: 1797043172160
updated_at: 1797043172160
created_by: agentboard-mcp
updated_by: agentboard-mcp
change_note: ""
---

## 用户确认的行为

- 全局新建任务快捷键打开独立的原生小浮窗，复用看板现有表单与工作区选择；不拉起主窗，也不先截图。主窗内的 `＋` 不变。重复按键复用窗口，不并行堆叠、不丢尚未提交的内容。
- 全屏截图建单：`×`（及同阶段的 Esc）结束本次流程，关闭窗口并清理本次截图状态；不携带原图、上传或创建。`✓` 裁图后照旧进入居中小浮窗。其它手动打开的表单不受影响。
- 全屏工具图标可辨识，有悬停名称；画完即选中，之后仍可点选并改颜色、拖动、由手柄改大小、删除。
- 移动和缩放选区以按下时的选区和指针为基准；由显示像素换算至截图像素一次，保持画面、选区和导出同坐标系。在边界可限位，但不在上次渲染结果上重复叠加位移。

## 最小实现边界

共享表单与独立窗口分别复用现有入口。快捷键的原生窗与截图窗分离，不把主看板整页克隆到浮窗，也不增加 REST 或数据库契约。截图取消走既有关闭桥接，成功后使用既有表单收缩命令。工具按钮独立正确的盒尺寸与内边距；选区与标注手柄分别命中，真实指针捕获与清理不依赖偶然的事件目标。

## 验收与回滚

- 独立窗在主窗前台、后台、最小化和托盘隐藏状态分别验证；核查工作区、重复快捷键、成功提交与取消。已建任务同步由卡 `cca73f23` 单独验证。
- `×` 不建立任务、不上传截图，`✓` 仍保留正确裁切和居中表单；验证截图后再开普通新建不会看到上一轮截图。
- 真实 WebView/浏览器检查图标可见尺寸、点选与所有标注操作；覆盖正常和高 DPI，以及同一拖动终点在不同 pointermove 频率下结果一致的属性回归。测不到的 Windows 实机项单独报告。
- 只修改上述交互，不扩展为全局布局/性能改造；两个实现卡独立提交，必要时按卡回退。通过前置回归后再跑既有双产物构建，不覆盖安装当前实例。