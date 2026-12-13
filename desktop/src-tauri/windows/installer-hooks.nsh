!include LogicLib.nsh
!include FileFunc.nsh
!include WinMessages.nsh

!ifndef AGENTBOARD_ENVIRONMENT_KEY
  !define AGENTBOARD_ENVIRONMENT_KEY "Environment"
!endif
!ifndef AGENTBOARD_SYSTEM_ENVIRONMENT_KEY
  !define AGENTBOARD_SYSTEM_ENVIRONMENT_KEY "SYSTEM\CurrentControlSet\Control\Session Manager\Environment"
!endif
!define /ifndef AGENTBOARD_SMTO_ABORTIFHUNG 0x0002

Var AgentBoardOldInstallDir
Var AgentBoardPathHive
Var AgentBoardPathMode
Var AgentBoardPathTarget
Var AgentBoardPathOld
Var AgentBoardPathScript
Var AgentBoardPathScriptReservation
Var AgentBoardPathArgs
Var AgentBoardPathScriptOwned
Var AgentBoardPathReservationOwned
Var AgentBoardPathArgsOwned
Var AgentBoardPathStatus
Var AgentBoardAutostartDialog
Var AgentBoardAutostartCheckbox
Var AgentBoardAutostartSelected

!macro AgentBoard_WriteEnvironmentKeyLine HANDLE
  ${If} $AgentBoardPathHive == "HKLM"
    FileWrite ${HANDLE} "${AGENTBOARD_SYSTEM_ENVIRONMENT_KEY}$\r$\n"
  ${Else}
    FileWrite ${HANDLE} "${AGENTBOARD_ENVIRONMENT_KEY}$\r$\n"
  ${EndIf}
!macroend

!ifndef AGENTBOARD_AUTOSTART_KEY
  !define AGENTBOARD_AUTOSTART_KEY "Software\Microsoft\Windows\CurrentVersion\Run"
!endif

; Tauri includes this file before its page declarations. Extend the directory macro so this page
; lands immediately after Directory without patching the generated installer template.
!ifmacrodef MUI_PAGE_DIRECTORY
  !macro /redef MUI_PAGE_DIRECTORY
    !verbose push
    !verbose ${MUI_VERBOSE}
    !insertmacro MUI_PAGE_INIT
    !insertmacro MUI_PAGEDECLARATION_DIRECTORY
    PageEx custom
      PageCallbacks AgentBoard_AutostartPage AgentBoard_AutostartPageLeave
    PageExEnd
    !verbose pop
  !macroend
  Function AgentBoard_AutostartPage
    ${If} $PassiveMode == 1
      Abort
    ${EndIf}
    ${If} $UpdateMode == 1
      Abort
    ${EndIf}

    !insertmacro MUI_HEADER_TEXT "开机自启" "选择 AgentBoard 是否随 Windows 登录启动"
    nsDialogs::Create 1018
    Pop $AgentBoardAutostartDialog
    ${If} $AgentBoardAutostartDialog == error
      Abort
    ${EndIf}

    ${If} $AgentBoardAutostartSelected == ""
      StrCpy $AgentBoardAutostartSelected "1"
    ${EndIf}
    ${NSD_CreateCheckbox} 0 18u 100% 12u "登录 Windows 后自动启动 AgentBoard"
    Pop $AgentBoardAutostartCheckbox
    ${NSD_SetState} $AgentBoardAutostartCheckbox $AgentBoardAutostartSelected
    nsDialogs::Show
  FunctionEnd

  Function AgentBoard_AutostartPageLeave
    ${NSD_GetState} $AgentBoardAutostartCheckbox $AgentBoardAutostartSelected
  FunctionEnd
!endif

!macro AgentBoard_DefaultAutostartSelection
  ${If} $AgentBoardAutostartSelected == ""
    StrCpy $AgentBoardAutostartSelected "1"
  ${EndIf}
!macroend

!macro AgentBoard_WriteAutostart
  ${If} $UpdateMode != 1
    ${If} $AgentBoardAutostartSelected == "1"
      WriteRegStr SHCTX "${AGENTBOARD_AUTOSTART_KEY}" "AgentBoard" "$\"$INSTDIR\agentboard-desktop.exe$\" --autostart"
    ${EndIf}
  ${EndIf}
!macroend

!macro AgentBoard_RemoveAutostart
  ${If} $UpdateMode != 1
    ClearErrors
    ReadRegStr $0 SHCTX "${AGENTBOARD_AUTOSTART_KEY}" "AgentBoard"
    ${IfNot} ${Errors}
      StrCpy $1 "$\"$INSTDIR\agentboard-desktop.exe$\" --autostart"
      ${If} $0 == $1
        DeleteRegValue SHCTX "${AGENTBOARD_AUTOSTART_KEY}" "AgentBoard"
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

!macro AgentBoard_NotifyEnvironment
  System::Call 'user32::SendMessageTimeoutW(p ${HWND_BROADCAST}, i ${WM_SETTINGCHANGE}, p 0, t "Environment", i ${AGENTBOARD_SMTO_ABORTIFHUNG}, i 5000, *p .r0) p.r1'
!macroend

; AUTO-5：tauri 自带 makensis 编译期 NSIS_MAX_STRLEN=1024，ReadRegStr 读更长的值返回空串，
; 旧钩子因此把用户超长 PATH 整段抹掉（数据丢失级，见 Docs/desktop-build-pitfalls.md 坑6）。
; 修复：PATH 的读-改-写整体交给 PowerShell（.NET Registry API 无字符串长度上限），NSIS 只生成
; 脚本与参数文件，全程不把完整 PATH 装进 NSIS 变量。
; 转义口径（makensis 3.13 探针实测）：脚本正文纯 ASCII、只用单引号（`"` 转义不可靠），`$` 写成
; `$$`，不用 `$_`（NSIS 会按变量解析）；动态值（hive/键/模式/cli/旧目录）走 UTF-8 参数文件——
; FileWrite 实测按 UTF-8 写出，CJK 无损，而命令行参数引号/编码不可控。
; PS 被策略拦截或不存在时退出码非 0、PATH 原样保留——宁可不加 cli 目录，不能丢用户 PATH。
!macro AgentBoard_DefinePathScript PREFIX
Function ${PREFIX}AgentBoard_WritePathScript
  StrCpy $AgentBoardPathStatus ""
  ClearErrors
  FileOpen $9 "$AgentBoardPathScript" w
  ${If} ${Errors}
    StrCpy $AgentBoardPathStatus "cannot open the isolated PowerShell script"
  ${Else}
    ClearErrors
    FileWrite $9 "$$ErrorActionPreference = 'Stop'$\r$\n"
    FileWrite $9 "$$lines = [IO.File]::ReadAllLines($$args[0], [Text.Encoding]::UTF8)$\r$\n"
    FileWrite $9 "if ($$lines[0] -eq 'HKLM') { $$root = [Microsoft.Win32.Registry]::LocalMachine } else { $$root = [Microsoft.Win32.Registry]::CurrentUser }$\r$\n"
    FileWrite $9 "$$key = $$root.OpenSubKey($$lines[1], $$true)$\r$\n"
    FileWrite $9 "if ($$null -eq $$key) { $$key = $$root.CreateSubKey($$lines[1]) }$\r$\n"
    FileWrite $9 "$$raw = $$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)$\r$\n"
    FileWrite $9 "if ($$raw -isnot [string]) { $$raw = '' }$\r$\n"
    FileWrite $9 "$$cli = $$lines[3]$\r$\n"
    FileWrite $9 "$$old = $$lines[4]$\r$\n"
    FileWrite $9 "$$keep = @()$\r$\n"
    FileWrite $9 "foreach ($$token in ($$raw -split ';')) {$\r$\n"
    FileWrite $9 "  if ($$token.Length -gt 0 -and $$token -ine $$cli -and $$token -ine $$old) { $$keep = $$keep + ,$$token }$\r$\n"
    FileWrite $9 "}$\r$\n"
    FileWrite $9 "if ($$lines[2] -eq 'remove') { $$out = $$keep } else { $$out = @($$cli) + $$keep }$\r$\n"
    FileWrite $9 "$$key.SetValue('Path', ($$out -join ';'), [Microsoft.Win32.RegistryValueKind]::ExpandString)$\r$\n"
    FileWrite $9 "exit 0$\r$\n"
    FileClose $9
    ${If} ${Errors}
      StrCpy $AgentBoardPathStatus "writing the isolated PowerShell script failed"
    ${EndIf}
  ${EndIf}
FunctionEnd
!macroend

!insertmacro AgentBoard_DefinePathScript ""
!insertmacro AgentBoard_DefinePathScript "un."

; SHCTX 只在 NSIS 内有语义，PowerShell 需要真实 hive 名。向 SHCTX 写一个哨兵值再从 HKLM 回读，
; 判定当前 SHCTX 指向哪个 hive——与模板安装模式（both/perMachine/currentUser）解耦，测试壳也能跑。
; 无权限写 HKLM 时哨兵读不到 → 按 HKCU 处理，只碰当前用户 PATH，不会误伤系统 PATH。
; SHCTX→hive 映射后按 hive 选择用户或系统 Environment 子键。
!macro AgentBoard_ResolveEnvHive
  StrCpy $AgentBoardPathHive "HKCU"
  WriteRegStr SHCTX "${MANUPRODUCTKEY}" "AgentBoardEnvHiveProbe" "1"
  ReadRegStr $0 HKLM "${MANUPRODUCTKEY}" "AgentBoardEnvHiveProbe"
  ${If} $0 == "1"
    StrCpy $AgentBoardPathHive "HKLM"
  ${EndIf}
  DeleteRegValue SHCTX "${MANUPRODUCTKEY}" "AgentBoardEnvHiveProbe"
!macroend

; 参数文件行序：hive / 键 / 模式(add|remove) / cli 目录 / 旧安装 cli 目录（可空）。
; GetTempFileName 先原子创建本次调用的独占临时文件；脚本占位文件原子改名为 .ps1，参数文件保留 .tmp。
; 只有创建、打开和 FileWrite 错误检查全部成功才执行；owned 标记限制清理范围。使用 $TEMP 绝对路径，
; 因 FileOpen 写 $PLUGINSDIR 的文件在 nsExec 子进程不可见（makensis 3.13 x86-unicode 实测）。
!macro AgentBoard_RunPathOp PREFIX
  !insertmacro AgentBoard_ResolveEnvHive
  StrCpy $AgentBoardPathScript ""
  StrCpy $AgentBoardPathScriptReservation ""
  StrCpy $AgentBoardPathArgs ""
  StrCpy $AgentBoardPathScriptOwned "0"
  StrCpy $AgentBoardPathReservationOwned "0"
  StrCpy $AgentBoardPathArgsOwned "0"
  StrCpy $AgentBoardPathStatus ""

  ClearErrors
  GetTempFileName $AgentBoardPathScriptReservation "$TEMP"
  ${If} ${Errors}
    StrCpy $AgentBoardPathStatus "cannot reserve a unique PowerShell script path"
  ${Else}
    StrCpy $AgentBoardPathReservationOwned "1"
    StrCpy $AgentBoardPathScript $AgentBoardPathScriptReservation -4
    StrCpy $AgentBoardPathScript "$AgentBoardPathScript.ps1"
    ClearErrors
    Rename "$AgentBoardPathScriptReservation" "$AgentBoardPathScript"
    ${If} ${Errors}
      StrCpy $AgentBoardPathStatus "cannot reserve the isolated .ps1 filename"
    ${Else}
      StrCpy $AgentBoardPathReservationOwned "0"
      StrCpy $AgentBoardPathScriptOwned "1"
      ClearErrors
      GetTempFileName $AgentBoardPathArgs "$TEMP"
      ${If} ${Errors}
        StrCpy $AgentBoardPathStatus "cannot reserve a unique PowerShell argument path"
      ${Else}
        StrCpy $AgentBoardPathArgsOwned "1"
        Call ${PREFIX}AgentBoard_WritePathScript
        ${If} $AgentBoardPathStatus == ""
          ClearErrors
          FileOpen $8 "$AgentBoardPathArgs" w
          ${If} ${Errors}
            StrCpy $AgentBoardPathStatus "cannot open the isolated PowerShell argument file"
          ${Else}
            ClearErrors
            FileWrite $8 "$AgentBoardPathHive$\r$\n"
            !insertmacro AgentBoard_WriteEnvironmentKeyLine $8
            FileWrite $8 "$AgentBoardPathMode$\r$\n"
            FileWrite $8 "$AgentBoardPathTarget$\r$\n"
            FileWrite $8 "$AgentBoardPathOld$\r$\n"
            FileClose $8
            ${If} ${Errors}
              StrCpy $AgentBoardPathStatus "writing the isolated PowerShell argument file failed"
            ${EndIf}
          ${EndIf}
        ${EndIf}
        ${If} $AgentBoardPathStatus == ""
          nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$AgentBoardPathScript" "$AgentBoardPathArgs"'
          Pop $0
          Pop $1
          ${If} $0 == 0
            DetailPrint "AgentBoard PATH updated."
          ${Else}
            StrCpy $AgentBoardPathStatus "system PowerShell failed (exit code $0)"
          ${EndIf}
        ${EndIf}
      ${EndIf}
    ${EndIf}
  ${EndIf}

  ${If} $AgentBoardPathStatus != ""
    DetailPrint "AgentBoard PATH was left unchanged: $AgentBoardPathStatus"
    IfSilent +2
    MessageBox MB_ICONEXCLAMATION|MB_OK "AgentBoard PATH was left unchanged: $AgentBoardPathStatus"
  ${EndIf}

  ${If} $AgentBoardPathArgsOwned == "1"
    Delete "$AgentBoardPathArgs"
  ${EndIf}
  ${If} $AgentBoardPathScriptOwned == "1"
    Delete "$AgentBoardPathScript"
  ${EndIf}
  ${If} $AgentBoardPathReservationOwned == "1"
    Delete "$AgentBoardPathScriptReservation"
  ${EndIf}
!macroend

; 运行中实例处理：安装覆盖前，$INSTDIR 里若还有 AgentBoard 在跑（壳 agentboard-desktop.exe
; 与 runtime\node.exe），这些文件会被独占锁住，NSIS 覆盖失败、安装报错退出。
; Tauri 自带的 CheckIfAppIsRunning 只用 Restart Manager 注册主 exe，抓不到 runtime\node.exe，
; 所以它锁住的 apps/server 产物覆盖不了。
; Windows 没有免插件的进程路径枚举 API，用系统 PowerShell + CIM 按 ExecutablePath 前缀匹配安装目录，
; 只终止「从安装目录启动」的进程，不碰机器上其它 node.exe。
; PowerShell 脚本正文保持纯 ASCII（Windows PowerShell 5.1 按 ANSI 读脚本），安装目录这类可能含 CJK 的值
; 走 UTF-8 参数文件读入；nsExec 子进程看不到 $PLUGINSDIR，所以临时文件放 $TEMP。
; 状态：$AgentBoardStopFound = 0 无实例 / 1 发现实例 / 2 已终止 / 3 终止后仍在运行。
Var AgentBoardStopFound
Var AgentBoardStopStatus
Var AgentBoardStopScript
Var AgentBoardStopScriptReservation
Var AgentBoardStopArgs

!macro AgentBoard_StopRunningInstance
  ${If} ${FileExists} "$INSTDIR\agentboard-desktop.exe"
    StrCpy $AgentBoardStopFound "0"
    StrCpy $AgentBoardStopStatus ""
    StrCpy $AgentBoardStopScript ""
    StrCpy $AgentBoardStopScriptReservation ""
    StrCpy $AgentBoardStopArgs ""
    ClearErrors
    GetTempFileName $AgentBoardStopScriptReservation "$TEMP"
    ${If} ${Errors}
      StrCpy $AgentBoardStopStatus "cannot reserve a temporary script path"
    ${Else}
      StrCpy $AgentBoardStopScript $AgentBoardStopScriptReservation -4
      StrCpy $AgentBoardStopScript "$AgentBoardStopScript.ps1"
      ClearErrors
      Rename "$AgentBoardStopScriptReservation" "$AgentBoardStopScript"
      ${If} ${Errors}
        StrCpy $AgentBoardStopStatus "cannot reserve the temporary script name"
      ${Else}
        ClearErrors
        GetTempFileName $AgentBoardStopArgs "$TEMP"
        ${If} ${Errors}
          StrCpy $AgentBoardStopStatus "cannot reserve a temporary argument path"
        ${Else}
          ClearErrors
          FileOpen $9 "$AgentBoardStopScript" w
          ${If} ${Errors}
            StrCpy $AgentBoardStopStatus "cannot open the isolated PowerShell script"
          ${Else}
            FileWrite $9 "$$ErrorActionPreference = 'Stop'$\r$\n"
            FileWrite $9 "$$lines = [IO.File]::ReadAllLines($$args[0], [Text.Encoding]::UTF8)$\r$\n"
            FileWrite $9 "$$dir = $$lines[0].Trim()$\r$\n"
            FileWrite $9 "$$mode = $$lines[1].Trim()$\r$\n"
            FileWrite $9 "$$prefix = $$dir.TrimEnd([char]92) + [char]92$\r$\n"
            FileWrite $9 "$$procs = @(Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object { $$_.ExecutablePath -and $$_.ExecutablePath.StartsWith($$prefix, [StringComparison]::OrdinalIgnoreCase) })$\r$\n"
            FileWrite $9 "if ($$procs.Count -eq 0) { exit 0 }$\r$\n"
            FileWrite $9 "if ($$mode -eq 'detect') { exit 3 }$\r$\n"
            FileWrite $9 "foreach ($$p in $$procs) { Stop-Process -Id $$p.ProcessId -Force -Confirm:$$false -ErrorAction SilentlyContinue }$\r$\n"
            FileWrite $9 "exit 0$\r$\n"
            FileClose $9
            ${If} ${Errors}
              StrCpy $AgentBoardStopStatus "writing the isolated PowerShell script failed"
            ${EndIf}
          ${EndIf}
        ${EndIf}
      ${EndIf}
    ${EndIf}

    ${If} $AgentBoardStopStatus == ""
      ClearErrors
      FileOpen $8 "$AgentBoardStopArgs" w
      ${If} ${Errors}
        StrCpy $AgentBoardStopStatus "cannot open the isolated PowerShell argument file"
      ${Else}
        FileWrite $8 "$INSTDIR$\r$\n"
        FileWrite $8 "detect$\r$\n"
        FileClose $8
        ${If} ${Errors}
          StrCpy $AgentBoardStopStatus "writing the isolated PowerShell argument file failed"
        ${EndIf}
      ${EndIf}
    ${EndIf}

    ${If} $AgentBoardStopStatus == ""
      nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$AgentBoardStopScript" "$AgentBoardStopArgs"'
      Pop $0
      Pop $1
      ${If} $0 == 3
        StrCpy $AgentBoardStopFound "1"
        DetailPrint "AgentBoard: found a running instance under $INSTDIR."
      ${ElseIf} $0 != 0
        StrCpy $AgentBoardStopStatus "the running-instance check failed (exit code $0); continuing without it"
      ${EndIf}
    ${EndIf}

    ${If} $AgentBoardStopFound == "1"
      IfSilent AgentBoard_StopRunningInstance_close
      MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "检测到 AgentBoard 正在运行（$INSTDIR），安装需要先关闭它。$\r$\n$\r$\n确定：自动关闭 AgentBoard 并继续安装（未保存的任务编辑会丢失）。$\r$\n取消：自行关闭 AgentBoard 后重新运行本安装包。" /SD IDOK IDOK AgentBoard_StopRunningInstance_close
      DetailPrint "AgentBoard is still running; the installer stopped before changing $INSTDIR."
      Delete "$AgentBoardStopScript"
      Delete "$AgentBoardStopArgs"
      Abort "AgentBoard is still running. Close it and run this installer again."
      AgentBoard_StopRunningInstance_close:
      ClearErrors
      FileOpen $8 "$AgentBoardStopArgs" w
      ${If} ${Errors}
        StrCpy $AgentBoardStopFound "3"
      ${Else}
        FileWrite $8 "$INSTDIR$\r$\n"
        FileWrite $8 "kill$\r$\n"
        FileClose $8
        ${If} ${Errors}
          StrCpy $AgentBoardStopFound "3"
        ${Else}
          nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$AgentBoardStopScript" "$AgentBoardStopArgs"'
          Pop $0
          Pop $1
          ${If} $0 == 0
            StrCpy $AgentBoardStopFound "2"
            DetailPrint "AgentBoard: closed the running instance."
            Sleep 1500
          ${Else}
            StrCpy $AgentBoardStopFound "3"
            DetailPrint "AgentBoard: could not close the running instance (exit code $0)."
          ${EndIf}
        ${EndIf}
      ${EndIf}
    ${EndIf}

    ${If} $AgentBoardStopFound == "2"
      ClearErrors
      FileOpen $8 "$AgentBoardStopArgs" w
      ${If} ${Errors}
        StrCpy $AgentBoardStopFound "3"
      ${Else}
        FileWrite $8 "$INSTDIR$\r$\n"
        FileWrite $8 "detect$\r$\n"
        FileClose $8
        ${If} ${Errors}
          StrCpy $AgentBoardStopFound "3"
        ${Else}
          nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$AgentBoardStopScript" "$AgentBoardStopArgs"'
          Pop $0
          Pop $1
          ${If} $0 == 3
            StrCpy $AgentBoardStopFound "3"
            DetailPrint "AgentBoard: an instance under $INSTDIR is still running."
          ${EndIf}
        ${EndIf}
      ${EndIf}
    ${EndIf}

    ${If} $AgentBoardStopFound == "3"
      Delete "$AgentBoardStopScript"
      Delete "$AgentBoardStopArgs"
      Abort "AgentBoard is still running under $INSTDIR. Close it and run this installer again."
    ${EndIf}

    ${If} $AgentBoardStopStatus != ""
      DetailPrint "AgentBoard: $AgentBoardStopStatus"
    ${EndIf}

    ${If} $AgentBoardStopScript != ""
      Delete "$AgentBoardStopScript"
    ${EndIf}
    ${If} $AgentBoardStopArgs != ""
      Delete "$AgentBoardStopArgs"
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  ReadRegStr $AgentBoardOldInstallDir SHCTX "${MANUPRODUCTKEY}" ""
  !insertmacro AgentBoard_StopRunningInstance
  ; 30487c1f：覆盖安装不会删除旧版本留在 apps\web\dist 里的 hash 资源，逐版累积。
  ; 解包前清掉整个 web dist，本次安装随后写回完整产物；同级 apps\server、cli 等不动。
  ; 放在强行关闭运行实例之后：因实例未退出而 Abort 时不会留下没有前端的半装状态。
  ${If} $INSTDIR != ""
    RMDir /r "$INSTDIR\apps\web\dist"
  ${EndIf}
  !insertmacro AgentBoard_DefaultAutostartSelection
!macroend

!macro NSIS_HOOK_POSTINSTALL
  StrCpy $AgentBoardPathTarget "$INSTDIR\cli"
  StrCpy $AgentBoardPathOld ""
  ${If} $AgentBoardOldInstallDir != ""
    StrCpy $AgentBoardPathOld "$AgentBoardOldInstallDir\cli"
  ${EndIf}
  StrCpy $AgentBoardPathMode "add"
  !insertmacro AgentBoard_RunPathOp ""
  !insertmacro AgentBoard_WriteAutostart
  !insertmacro AgentBoard_NotifyEnvironment
!macroend

!macro AgentBoard_RemoveCliPath PREFIX
  ${If} $UpdateMode != 1
    StrCpy $AgentBoardPathTarget "$INSTDIR\cli"
    StrCpy $AgentBoardPathOld ""
    StrCpy $AgentBoardPathMode "remove"
    !insertmacro AgentBoard_RunPathOp "${PREFIX}"
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro AgentBoard_RemoveCliPath "un."
  !insertmacro AgentBoard_RemoveAutostart
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  !insertmacro AgentBoard_NotifyEnvironment
!macroend
