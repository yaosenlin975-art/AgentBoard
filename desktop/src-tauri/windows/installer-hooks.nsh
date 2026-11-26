!include LogicLib.nsh
!include FileFunc.nsh
!include WinMessages.nsh

!ifndef AGENTBOARD_ENVIRONMENT_KEY
  !define AGENTBOARD_ENVIRONMENT_KEY "Environment"
!endif
!define /ifndef AGENTBOARD_SMTO_ABORTIFHUNG 0x0002

Var AgentBoardOldInstallDir
Var AgentBoardPathInput
Var AgentBoardPathResult
Var AgentBoardPathTarget
Var AgentBoardPathOld
Var AgentBoardPathPrefix
Var AgentBoardPathToken
Var AgentBoardPathLength
Var AgentBoardPathIndex
Var AgentBoardPathChar

!macro AgentBoard_NotifyEnvironment
  System::Call 'user32::SendMessageTimeoutW(p ${HWND_BROADCAST}, i ${WM_SETTINGCHANGE}, p 0, t "Environment", i ${AGENTBOARD_SMTO_ABORTIFHUNG}, i 5000, *p .r0) p.r1'
!macroend

!macro AgentBoard_DefinePathFilter PREFIX
Function ${PREFIX}AgentBoard_FilterPath
  StrCpy $AgentBoardPathResult "$AgentBoardPathPrefix"
  StrCpy $AgentBoardPathInput "$AgentBoardPathInput;"
  StrCpy $AgentBoardPathToken ""
  StrCpy $AgentBoardPathIndex 0
  StrLen $AgentBoardPathLength "$AgentBoardPathInput"

agentboard_path_loop:
  IntCmp $AgentBoardPathIndex $AgentBoardPathLength agentboard_path_done agentboard_path_read agentboard_path_done
agentboard_path_read:
  StrCpy $AgentBoardPathChar "$AgentBoardPathInput" 1 $AgentBoardPathIndex
  StrCmp $AgentBoardPathChar ";" agentboard_path_token
  StrCpy $AgentBoardPathToken "$AgentBoardPathToken$AgentBoardPathChar"
  IntOp $AgentBoardPathIndex $AgentBoardPathIndex + 1
  Goto agentboard_path_loop

agentboard_path_token:
  StrCmp $AgentBoardPathToken "" agentboard_path_next
  StrCmp $AgentBoardPathToken $AgentBoardPathTarget agentboard_path_next
  StrCmp $AgentBoardPathOld "" agentboard_path_append
  StrCmp $AgentBoardPathToken $AgentBoardPathOld agentboard_path_next

agentboard_path_append:
  StrCmp $AgentBoardPathResult "" agentboard_path_append_first
  StrCpy $AgentBoardPathResult "$AgentBoardPathResult;$AgentBoardPathToken"
  Goto agentboard_path_next

agentboard_path_append_first:
  StrCpy $AgentBoardPathResult "$AgentBoardPathToken"

agentboard_path_next:
  StrCpy $AgentBoardPathToken ""
  IntOp $AgentBoardPathIndex $AgentBoardPathIndex + 1
  Goto agentboard_path_loop

agentboard_path_done:
FunctionEnd
!macroend

!insertmacro AgentBoard_DefinePathFilter ""
!insertmacro AgentBoard_DefinePathFilter "un."

!macro NSIS_HOOK_PREINSTALL
  ReadRegStr $AgentBoardOldInstallDir SHCTX "${MANUPRODUCTKEY}" ""
!macroend

!macro NSIS_HOOK_POSTINSTALL
  StrCpy $AgentBoardPathTarget "$INSTDIR\cli"
  StrCpy $AgentBoardPathPrefix "$AgentBoardPathTarget"
  StrCpy $AgentBoardPathOld ""
  StrCmp $AgentBoardOldInstallDir "" agentboard_no_old_install
  StrCpy $AgentBoardPathOld "$AgentBoardOldInstallDir\cli"
agentboard_no_old_install:
  ReadRegStr $AgentBoardPathInput SHCTX "${AGENTBOARD_ENVIRONMENT_KEY}" "Path"
  Call AgentBoard_FilterPath
  WriteRegExpandStr SHCTX "${AGENTBOARD_ENVIRONMENT_KEY}" "Path" "$AgentBoardPathResult"
  !insertmacro AgentBoard_NotifyEnvironment
!macroend

!macro AgentBoard_RemoveCliPath PREFIX
  ${If} $UpdateMode != 1
    StrCpy $AgentBoardPathTarget "$INSTDIR\cli"
    StrCpy $AgentBoardPathPrefix ""
    StrCpy $AgentBoardPathOld ""
    ReadRegStr $AgentBoardPathInput SHCTX "${AGENTBOARD_ENVIRONMENT_KEY}" "Path"
    Call ${PREFIX}AgentBoard_FilterPath
    WriteRegExpandStr SHCTX "${AGENTBOARD_ENVIRONMENT_KEY}" "Path" "$AgentBoardPathResult"
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro AgentBoard_RemoveCliPath "un."
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  !insertmacro AgentBoard_NotifyEnvironment
!macroend
