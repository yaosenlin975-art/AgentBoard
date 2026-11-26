Unicode true

!ifndef NSIS_PATH_TEST_NSIS_ROOT
  !error "NSIS_PATH_TEST_NSIS_ROOT is required"
!endif
!ifndef NSIS_PATH_TEST_WORKSPACE_ROOT
  !error "NSIS_PATH_TEST_WORKSPACE_ROOT is required"
!endif
!ifndef NSIS_PATH_TEST_ENV_KEY
  !error "NSIS_PATH_TEST_ENV_KEY is required"
!endif
!ifndef NSIS_PATH_TEST_PRODUCT_KEY
  !error "NSIS_PATH_TEST_PRODUCT_KEY is required"
!endif
!ifndef NSIS_PATH_TEST_INSTALL_DIR
  !error "NSIS_PATH_TEST_INSTALL_DIR is required"
!endif
!ifndef NSIS_PATH_TEST_OUTFILE
  !error "NSIS_PATH_TEST_OUTFILE is required"
!endif

!addincludedir "${NSIS_PATH_TEST_NSIS_ROOT}\Include"
!addplugindir "${NSIS_PATH_TEST_NSIS_ROOT}\Plugins\x86-unicode"
!include LogicLib.nsh
!include FileFunc.nsh
!include WinMessages.nsh

!define AGENTBOARD_ENVIRONMENT_KEY "${NSIS_PATH_TEST_ENV_KEY}"
!define MANUPRODUCTKEY "${NSIS_PATH_TEST_PRODUCT_KEY}"
!include "${NSIS_PATH_TEST_WORKSPACE_ROOT}\desktop\src-tauri\windows\installer-hooks.nsh"

Var UpdateMode
Var AgentBoardPathTestRemove

Name "AgentBoard NSIS PATH test"
OutFile "${NSIS_PATH_TEST_OUTFILE}"
RequestExecutionLevel user
InstallDir "${NSIS_PATH_TEST_INSTALL_DIR}"
Page InstFiles

Function .onInit
  SetShellVarContext current
  SetRegView 64
  StrCpy $INSTDIR "${NSIS_PATH_TEST_INSTALL_DIR}"
  ClearErrors
  ${GetOptions} $CMDLINE "/UPDATE" $UpdateMode
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${EndIf}
  ClearErrors
  ${GetOptions} $CMDLINE "/REMOVE" $AgentBoardPathTestRemove
  ${IfNot} ${Errors}
    StrCpy $AgentBoardPathTestRemove 1
  ${EndIf}
FunctionEnd

Section "Install"
  ${If} $AgentBoardPathTestRemove == 1
    !insertmacro AgentBoard_RemoveCliPath ""
    !insertmacro AgentBoard_NotifyEnvironment
  ${Else}
    !insertmacro NSIS_HOOK_PREINSTALL
    WriteRegStr SHCTX "${MANUPRODUCTKEY}" "" "$INSTDIR"
    !insertmacro NSIS_HOOK_POSTINSTALL
  ${EndIf}
SectionEnd
