---
name: agentboard-lease-keeper
description: 使用 AgentBoard 任务看板（kb CLI）领取任务、保持占用心跳与正确收尾。当用户要求在看板建卡、领取任务、续租占用、释放占用或收尾任务时使用。
---

# AgentBoard 租约保活

本插件只做两件事：会话开始时拉起 `kb heartbeat --all --watch`，会话结束时写停止文件让它优雅退出并释放自己续租过的占用。心跳、fence、释放逻辑全部在 `kb` CLI 里，插件不重复实现。

## 占用与租约（必须知道的口径）

- 领取占用写 15 分钟租约；**只有心跳能续租**。本会话的保活进程会每 7.5 分钟给本机 `.agentboard/claims` 下当前身份的全部占用续租。
- 服务端有周期扫描：**带租约的占用**在「租约到期 + 固定 15 分钟宽限期」后自动释放——退回「待规划」、`claim_fence+1`、只写一条 system 评论、保留 git 基线；宽限期内与心跳正常的占用不会被释放。
- 所以：领取后尽快干活并收尾；长任务不要手动停掉保活进程；收尾用 `kb done` / `kb finish` / `kb fail` / `kb release`。

## 常用命令

```powershell
kb next                       # 找可派卡
kb claim <id>                 # 领取（写本地 fence）
kb heartbeat <id>             # 单次续租
kb heartbeat --all --watch    # 常驻续租（插件已自动拉起，一般不用手动跑）
kb work <id>                  # 取工作包
kb done <id> --scope <path>   # 收尾（待验收）
kb release <id>               # 主动释放（退回待规划）
```

## 退出释放的安全边界

- 退出释放**只动本进程成功续租过的占用**，且带 fence + workspace_id；占用已被别人接走时服务端 409 拒绝，不会误释放。
- 缺 workspace_id 的占用宁可不释放，交给服务端租约过期扫描兜底。
- 进程被强杀（任务管理器 / SIGKILL）时捕获不到退出 —— 同样由租约过期扫描兜底。
