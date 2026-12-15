# kb-agent.ps1 —— 绕开 kb.cmd 的 cmd 拆参转发 kb CLI
#
# 为什么：kb.cmd 是 `node index.js %*`，经过 cmd 一次解析后，参数里的 `|` `&` `;`
# 会被 cmd 当管道/连接符拆散，含空格路径（D:\Program Files\...）也会被截断，
# 表现为 `'D:\Program' is not recognized`、exit 255 或外层 exit 0 但落库为空的「假成功」。
# 这个包装把参数原样交给 node，中文走 UTF-8，不经过 cmd。
#
# 用法：
#   .\scripts\kb-agent.ps1 list-tasks --status 待规划 --full
#   .\scripts\kb-agent.ps1 comment <issue-id> 'A|B 与 C;D 原样落库'
#   .\scripts\kb-agent.ps1 create-issue --workspace <id> '中文标题' -d '中文描述'
#
# 安装目录可用 AGENTBOARD_HOME 覆盖（默认 D:\Program Files\AgentBoard）。

[CmdletBinding()]
param(
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]] $KbArgs
)

$installHome = if ($env:AGENTBOARD_HOME) { $env:AGENTBOARD_HOME } else { 'D:\Program Files\AgentBoard' }
$nodeExe = Join-Path $installHome 'runtime\node.exe'
$cliJs = Join-Path $installHome 'cli\index.js'

if (-not (Test-Path -LiteralPath $nodeExe)) {
  Write-Error "找不到 node：$nodeExe（用 AGENTBOARD_HOME 指向 AgentBoard 安装目录）"
  exit 2
}
if (-not (Test-Path -LiteralPath $cliJs)) {
  Write-Error "找不到 kb CLI：$cliJs"
  exit 2
}
if (-not $KbArgs -or $KbArgs.Count -eq 0) {
  Write-Error '用法：kb-agent.ps1 <kb 子命令与参数...>'
  exit 2
}

$utf8 = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = $utf8
[Console]::OutputEncoding = $utf8
[Console]::InputEncoding = $utf8

& $nodeExe $cliJs @KbArgs
exit $LASTEXITCODE
