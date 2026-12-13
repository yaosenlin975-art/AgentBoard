; 30487c1f: NSIS upgrade must not accumulate stale web dist assets.
; Compiled by scripts/desktop/nsis-web-dist.test.mjs. It includes the real
; desktop/src-tauri/windows/installer-hooks.nsh and follows the Tauri template order:
;   NSIS_HOOK_PREINSTALL -> extract web dist (test payload replaces bundle-stage)
; The test then asserts: stale hashed assets are gone, the current dist set is complete,
; and sibling trees (apps\server, cli) are untouched.
Unicode true

!ifndef NSIS_WEB_DIST_TEST_NSIS_ROOT
  !error "NSIS_WEB_DIST_TEST_NSIS_ROOT is required"
!endif
!ifndef NSIS_WEB_DIST_TEST_WORKSPACE_ROOT
  !error "NSIS_WEB_DIST_TEST_WORKSPACE_ROOT is required"
!endif
!ifndef NSIS_WEB_DIST_TEST_PAYLOAD
  !error "NSIS_WEB_DIST_TEST_PAYLOAD is required"
!endif
!ifndef NSIS_WEB_DIST_TEST_INSTALL_DIR
  !error "NSIS_WEB_DIST_TEST_INSTALL_DIR is required"
!endif
!ifndef NSIS_WEB_DIST_TEST_OUTFILE
  !error "NSIS_WEB_DIST_TEST_OUTFILE is required"
!endif
!ifndef NSIS_WEB_DIST_TEST_PRODUCT_KEY
  !error "NSIS_WEB_DIST_TEST_PRODUCT_KEY is required"
!endif

!addincludedir "${NSIS_WEB_DIST_TEST_NSIS_ROOT}\Include"
!addplugindir "${NSIS_WEB_DIST_TEST_NSIS_ROOT}\Plugins\x86-unicode"
!include LogicLib.nsh
!include FileFunc.nsh
!include WinMessages.nsh

!define MANUPRODUCTKEY "${NSIS_WEB_DIST_TEST_PRODUCT_KEY}"
!include "${NSIS_WEB_DIST_TEST_WORKSPACE_ROOT}\desktop\src-tauri\windows\installer-hooks.nsh"

Var UpdateMode

Name "AgentBoard NSIS web dist test"
OutFile "${NSIS_WEB_DIST_TEST_OUTFILE}"
RequestExecutionLevel user
InstallDir "${NSIS_WEB_DIST_TEST_INSTALL_DIR}"
Page InstFiles

Function .onInit
  SetShellVarContext current
  SetRegView 64
FunctionEnd

Section "Install"
  !insertmacro NSIS_HOOK_PREINSTALL
  SetOutPath "$INSTDIR\apps\web\dist\assets"
  File "${NSIS_WEB_DIST_TEST_PAYLOAD}\assets\*.*"
  SetOutPath "$INSTDIR\apps\web\dist"
  File "${NSIS_WEB_DIST_TEST_PAYLOAD}\index.html"
  File "${NSIS_WEB_DIST_TEST_PAYLOAD}\agentboard.ico"
  File "${NSIS_WEB_DIST_TEST_PAYLOAD}\agentboard.png"
SectionEnd
