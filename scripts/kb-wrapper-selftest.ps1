# kb-wrapper-selftest.ps1 —— P3/P4/P8 验收自检（易用性卡 396ba93f）
#
# 只读 + sandbox stub，不写业务库、不建测试卡：
#   T1（P3 机制）   参数数组经 scripts/kb-agent.ps1 原样到达「CLI 入口」，`|` `;` 与空格路径不拆散
#                   （AGENTBOARD_HOME 指向 sandbox stub node，argv dump 成 JSON 断言逐字相等）
#   T2（P3+P4）    真实 CLI 只读冒烟：kb-agent.ps1 list-tasks --status 待规划 --limit 1
#                   （判定=真实子进程退出码 exit=0 + stdout 出 TASKS 表头 + stderr 无 ERROR）
#   T3（P4 机制）  PS 管道中文进 stdin：设 $OutputEncoding=无 BOM UTF-8 后，剥掉管道自带尾换行，
#                   字节与 UTF-8(探针) 逐字节相等、U+FFFD=0（stub 读 stdin 落盘）；
#                   同会话先跑一次默认编码对照（只记录：本机宿主默认可能是 ASCII/GBK，中文即损坏）
#   T4（P4 编码事实） PS 5.1 的 -Encoding utf8NoBOM 不支持（PS7 支持）；Set-Content UTF8 带 BOM；
#                   .NET WriteAllText 无 BOM。kb CLI 的 --file/--stdin 均剥 BOM（packages/cli/src/io.ts）
#   T5（P8 可观测） KB_METRICS=1 下真实子进程退出码 exit=0，stderr 出现 [kb] cmd=… out=<字节>B lines=<行数>
#   T6（负向对照）  同一 .NET Process 通道跑 node exit 7 必须读到 exit=7（证明退出码读取非恒真）；
#                   真实 CLI 传无效 --status 必须读到非零退出码（ERROR INVALID_ARGUMENT → exit 1）
#
# 子进程一律走 System.Diagnostics.Process（UseShellExecute=$false + 重定向流）：
# PS 5.1 的 Start-Process -RedirectStandardOutput 下 .ExitCode 恒为空（实测），
# .NET Process 的 WaitForExit 后 .ExitCode 可靠可读；30s 看门狗，超时 Kill。
#
# 用法：powershell -NoProfile -File .\scripts\kb-wrapper-selftest.ps1
# 整脚本预期 < 1 分钟。退出码：0 全过；1 任一失败（失败点已打印）。

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo

$installHome = if ($env:AGENTBOARD_HOME) { $env:AGENTBOARD_HOME } else { 'D:\Program Files\AgentBoard' }
$realNode = Join-Path $installHome 'runtime\node.exe'
if (-not (Test-Path -LiteralPath $realNode)) { Write-Output "FATAL 找不到 node：$realNode（设 AGENTBOARD_HOME）"; exit 1 }

# 临时树优先落 PI 会话 scratch（项目约定：PI_SCRATCH_DIR 可用时不写系统 Temp）；脱离 PI 环境才回退系统 Temp
$tmpRoot = if ($env:PI_SCRATCH_DIR -and (Test-Path -LiteralPath $env:PI_SCRATCH_DIR -PathType Container)) { $env:PI_SCRATCH_DIR } else { [System.IO.Path]::GetTempPath() }
$tmp = Join-Path $tmpRoot ('kb-selftest-' + [guid]::NewGuid().ToString('N'))

# sandbox stub：AGENTBOARD_HOME 指向 stub，T1 argv dump / T3 stdin dump
$stub = Join-Path $tmp 'stub'
New-Item -ItemType Directory -Path (Join-Path $stub 'runtime') | Out-Null
New-Item -ItemType Directory -Path (Join-Path $stub 'cli') | Out-Null
Copy-Item -LiteralPath $realNode -Destination (Join-Path $stub 'runtime\node.exe')
$stubCli = Join-Path $stub 'cli\index.js'
$stubJs = @'
const fs = require('fs');
if (process.env.KBSTUB_OUT) fs.writeFileSync(process.env.KBSTUB_OUT, JSON.stringify(process.argv.slice(2)));
if (process.env.KBSTUB_STDIN_FILE) fs.writeFileSync(process.env.KBSTUB_STDIN_FILE, fs.readFileSync(0));
'@
[System.IO.File]::WriteAllText($stubCli, $stubJs, (New-Object System.Text.UTF8Encoding($false)))

$psExe = (Get-Process -Id $PID).Path  # 当前 powershell.exe 本体（5.1 场景）
$stubNode = Join-Path $stub 'runtime\node.exe'
$wrapper = Join-Path $repo 'scripts\kb-agent.ps1'
$defaultOutEnc = $OutputEncoding      # 会话默认管道编码，T3 对照用
$failed = 0

function Check([string]$name, [bool]$ok, [string]$detail) {
  if ($ok) { Write-Output ("PASS  " + $name + ' ' + $detail) }
  else { Write-Output ("FAIL  " + $name + ' ' + $detail); $script:failed = 1 }
}

# 命令行参数引用：含空白/元字符才加引号，嵌入引号翻倍转义（.NET Framework 无 ArgumentList，手工拼命令行）
function Quote-Arg([string]$a) {
  if ($a -match '[\s"&|;<>()%]') { return '"' + ($a -replace '"', '""') + '"' }
  return $a
}

# .NET Process 子进程：真实退出码通道。
# PS 5.1 的 Start-Process -RedirectStandardOutput 下 .ExitCode 恒为空（实测 early/late 均空），
# 故不用 Start-Process；.NET Process 的 WaitForExit 后 .ExitCode 可靠。
# 返回 @{ Code=退出码或 'timeout'; Out=stdout; Err=stderr }
function Invoke-Kid([string]$exe, [string[]]$kidArgs, [string]$work, [int]$ms = 30000) {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $exe
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.WorkingDirectory = $work
  $psi.Arguments = ((@($kidArgs) | ForEach-Object { Quote-Arg $_ }) -join ' ')
  $p = New-Object System.Diagnostics.Process
  $p.StartInfo = $psi
  $p.Start() | Out-Null
  # 异步读流再等退出：同步 ReadToEnd 先读 stdout 时，若子进程写满 stderr 管道缓冲会互锁死锁
  $outTask = $p.StandardOutput.ReadToEndAsync()
  $errTask = $p.StandardError.ReadToEndAsync()
  if (-not $p.WaitForExit($ms)) {
    $p.Kill()
    $p.WaitForExit()
    return @{ Code = 'timeout'; Out = ''; Err = '' }
  }
  $p.WaitForExit()
  return @{ Code = $p.ExitCode; Out = $outTask.Result; Err = $errTask.Result }
}

# ---- T1：P3 机制（sandbox argv 完整性）----
$env:AGENTBOARD_HOME = $stub
$stubOut = Join-Path $tmp 'argv.json'
$env:KBSTUB_OUT = $stubOut
& (Join-Path $repo 'scripts\kb-agent.ps1') demo 'A|B' 'C;D' 'D:\Program Files\空格路径'
$argc = $LASTEXITCODE
$env:KBSTUB_OUT = $null
Remove-Item Env:AGENTBOARD_HOME
$got = $null
if (Test-Path -LiteralPath $stubOut) { $got = (Get-Content -LiteralPath $stubOut -Raw | ConvertFrom-Json) }
$joinGot = '<none>'
if ($got) { $joinGot = ($got -join ' / ') }
$t1 = ($argc -eq 0) -and ($null -ne $got) -and ($got.Count -eq 4) `
  -and ($got[0] -eq 'demo') -and ($got[1] -eq 'A|B') -and ($got[2] -eq 'C;D') -and
  ($got[3] -eq 'D:\Program Files\空格路径')
Check 'T1 P3 sandbox argv' $t1 ("argc=$argc argv=[$joinGot]")

# ---- T2：P3+P4 真实 CLI 只读冒烟（真实退出码）----
$r2 = Invoke-Kid $psExe @('-NoProfile', '-File', $wrapper, 'list-tasks', '--status', '待规划', '--limit', '1') $repo
$soShort = $r2.Out.Trim()
if ($soShort.Length -gt 60) { $soShort = $soShort.Substring(0, 60) + '…' }
$seShort = $r2.Err.Trim()
if ($seShort.Length -gt 60) { $seShort = $seShort.Substring(0, 60) + '…' }
$t2 = ($r2.Code -eq 0) -and ($r2.Out -match 'TASKS') -and ($r2.Err -notmatch 'ERROR')
Check 'T2 P3+P4 真实只读冒烟' $t2 ("exit=" + $r2.Code + " stdout=[" + $soShort + "] stderr=[" + $seShort + "]")

# ---- T3：P4 机制（stdin 字节通道，sandbox）----
$probe = '中文管道 A|B 与 C;D'
$expect = [System.Text.Encoding]::UTF8.GetBytes($probe)

function Trim-TrailNewline([byte[]]$y) {
  while ($y.Count -gt 0 -and $y[$y.Count - 1] -eq 0x0A) { $y = $y[0..($y.Count - 2)] }
  while ($y.Count -gt 0 -and $y[$y.Count - 1] -eq 0x0D) { $y = $y[0..($y.Count - 2)] }
  return $y
}

# 对照：会话默认编码（未设 $OutputEncoding），仅记录
$inCtl = Join-Path $tmp 'stdin-control.bin'
$env:KBSTUB_STDIN_FILE = $inCtl
$probe | & $stubNode $stubCli comment --stdin
$ctrlBytes = Trim-TrailNewline ([System.IO.File]::ReadAllBytes($inCtl))
$ctrlEqual = ($ctrlBytes.Count -eq $expect.Count) -and (-not (Compare-Object $ctrlBytes $expect))
if ($ctrlEqual) { $ctrlNote = '默认编码下也逐字节相等（宿主默认已 UTF-8，$OutputEncoding 行可省）' }
else { $ctrlNote = ("默认编码下中文损坏（" + $ctrlBytes.Count + " 字节 vs 期望 " + $expect.Count + "）→ 必须设 `$OutputEncoding 为无 BOM UTF-8") }

# 判定：设无 BOM UTF-8 后管道字节（剥尾换行）与 UTF-8(探针) 逐字节相等且无 U+FFFD
$inTst = Join-Path $tmp 'stdin-test.bin'
$env:KBSTUB_STDIN_FILE = $inTst
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$probe | & $stubNode $stubCli comment --stdin
$env:KBSTUB_STDIN_FILE = $null
$OutputEncoding = $defaultOutEnc  # 还原会话
$t3Bytes = Trim-TrailNewline ([System.IO.File]::ReadAllBytes($inTst))
$t3Equal = ($t3Bytes.Count -eq $expect.Count) -and (-not (Compare-Object $t3Bytes $expect))
$fffd = 0
for ($i = 0; $i -le ($t3Bytes.Count - 3); $i++) {
  if (($t3Bytes[$i] -eq 0xEF) -and ($t3Bytes[$i + 1] -eq 0xBF) -and ($t3Bytes[$i + 2] -eq 0xBD)) { $fffd = 1; break }
}
Check 'T3 P4 stdin 字节通道' (($t3Equal -and ($fffd -eq 0))) ($ctrlNote + "；设码后实际 " + $t3Bytes.Count + " 字节 相等=" + $t3Equal + ' U+FFFD=' + $fffd)

# ---- T4：P4 编码事实 ----
$bomFile = Join-Path $tmp 'bom.txt'
Set-Content -LiteralPath $bomFile -Value '中文测试 ABC' -Encoding UTF8
$b = [System.IO.File]::ReadAllBytes($bomFile)
$hasBom = ($b.Count -ge 3) -and ($b[0] -eq 0xEF) -and ($b[1] -eq 0xBB) -and ($b[2] -eq 0xBF)
$noBomFile = Join-Path $tmp 'nobom.txt'
[System.IO.File]::WriteAllText($noBomFile, '中文测试 ABC', (New-Object System.Text.UTF8Encoding($false)))
$n = [System.IO.File]::ReadAllBytes($noBomFile)
$noBomOk = ($n.Count -lt 3) -or (-not (($n[0] -eq 0xEF) -and ($n[1] -eq 0xBB) -and ($n[2] -eq 0xBF)))
$utf8NoBomSupported = $false
try {
  Set-Content -LiteralPath (Join-Path $tmp 'utf8nobom-probe.txt') -Value 'x' -Encoding utf8NoBOM
  $utf8NoBomSupported = $true
} catch { $utf8NoBomSupported = $false }
$psMajor = $PSVersionTable.PSVersion.Major
$expectSupported = ($psMajor -ge 7)
$t4 = $hasBom -and $noBomOk -and ($utf8NoBomSupported -eq $expectSupported)
Check 'T4 PS 编码事实' $t4 ("PS major=$psMajor：Set-Content UTF8 带 BOM=" + $hasBom + '，.NET 无 BOM=' + $noBomOk + '，utf8NoBOM 支持=' + $utf8NoBomSupported + '（本版本预期 ' + $expectSupported + '）')

# ---- T5：P8 KB_METRICS（真实退出码 + stderr 指标行）----
$env:KB_METRICS = '1'
$r5 = Invoke-Kid $psExe @('-NoProfile', '-File', $wrapper, 'list-tasks', '--status', '待规划', '--limit', '1') $repo
Remove-Item Env:KB_METRICS
$t5 = ($r5.Code -eq 0) -and [bool]($r5.Err -match '\[kb\] cmd=list-tasks out=\d+B lines=\d+')
$hit = ''
if ($r5.Err -match '\[kb\][^\r\n]*') { $hit = '；命中 ' + $Matches[0] }
Check 'T5 P8 KB_METRICS' $t5 ("exit=" + $r5.Code + $hit)

# ---- T6：负向对照（证明退出码通道非恒真）----
# 6a harness 对照：node 主动 exit 7，同一通道必须读到 exit=7
$r6a = Invoke-Kid $realNode @('-e', 'process.exit(7)') $repo
# 6b 真实 CLI 负向：无效 --status → ERROR INVALID_ARGUMENT → 非零退出码
$r6b = Invoke-Kid $psExe @('-NoProfile', '-File', $wrapper, 'list-tasks', '--status', '不存在状态XYZ', '--limit', '1') $repo
$negHit = [bool]($r6b.Err -match 'ERROR INVALID_ARGUMENT')
$t6 = ($r6a.Code -eq 7) -and ($r6b.Code -ne 0) -and $negHit
Check 'T6 负向对照' $t6 ("harness exit=" + $r6a.Code + "（须 7）；CLI 负向 exit=" + $r6b.Code + "（须非 0）stderr 命中=" + $negHit)

# ---- 清理与汇总 ----
Remove-Item -Recurse -Force -LiteralPath $tmp
if ($failed -eq 0) { Write-Output 'SELFTEST OK：T1–T6 全部通过'; exit 0 }
Write-Output 'SELFTEST FAILED：存在 FAIL 项（见上）'
exit 1
