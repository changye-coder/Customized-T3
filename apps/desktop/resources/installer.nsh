!include "StrFunc.nsh"
!ifdef BUILD_UNINSTALLER
  ${UnStrRep}
  !define T3StrRep '${UnStrRep}'
!else
  ${StrRep}
  !define T3StrRep '${StrRep}'
  Var t3AppWasRunning
!endif

!ifndef BUILD_UNINSTALLER
  !ifdef allowToChangeInstallationDirectory
    # Replace electron-builder's default APP_FILENAME suffix check with a dedicated \J3code
    # subfolder safeguard (while preserving existing \t3code upgrades), so NSIS uninstaller
    # RMDir /r $INSTDIR can never wipe sibling apps in a shared directory.
    !undef allowToChangeInstallationDirectory
    !macro customPageAfterChangeDir
      !insertmacro skipPageIfUpdated
      !insertmacro MUI_PAGE_DIRECTORY
      !define MUI_PAGE_CUSTOMFUNCTION_PRE j3SanitizeInstallDir
      !define allowToChangeInstallationDirectory
    !macroend

    Function j3SanitizeInstallDir
      Push $0
      loopStripSlash:
        StrCpy $0 $INSTDIR 1 -1
        StrCmp $0 "\" 0 doneStripSlash
        StrCpy $INSTDIR $INSTDIR -1
        Goto loopStripSlash
      doneStripSlash:

      # NSIS StrCmp is case-insensitive; keep existing \J3code or \t3code folders untouched.
      StrCpy $0 $INSTDIR "" -7
      StrCmp $0 "\J3code" doneSanitize
      StrCmp $0 "\t3code" doneSanitize

      StrCpy $INSTDIR "$INSTDIR\J3code"

      doneSanitize:
      Pop $0
    FunctionEnd
  !endif
!endif

!macro customAppRunningMessages
  !ifndef BUILD_UNINSTALLER
    StrCpy $t3AppWasRunning 1
  !endif
  Push $0
  Push $1
  ${If} $IsPowerShellAvailable == 0
    System::Call 'kernel32::SetEnvironmentVariable(t "T3CODE_INSTALL_DIR", t "$INSTDIR")'
    nsExec::ExecToStack /TIMEOUT=${POWERSHELL_TIMEOUT_MS} `"$PowerShellPath" -NoProfile -NonInteractive -C "Get-CimInstance -ClassName Win32_Process | Where-Object { $$_.ExecutablePath -and [IO.Path]::GetDirectoryName($$_.ExecutablePath) -eq $$env:T3CODE_INSTALL_DIR } | ForEach-Object { [IO.Path]::GetFileNameWithoutExtension($$_.ExecutablePath) } | Where-Object { $$_ -in 'T3 Code (Alpha)', 'T3 Code (Beta)', 'T3 Code (Nightly)', 'J3 Code (Beta)', 'J3 Code (Nightly)' } | Select-Object -First 1 | ForEach-Object { [Console]::Write($$_) }"`
    Pop $0
    Pop $1
    System::Call 'kernel32::SetEnvironmentVariable(t "T3CODE_INSTALL_DIR", p 0)'
    ${If} $0 == 0
      ${If} $1 == "T3 Code (Alpha)"
      ${OrIf} $1 == "T3 Code (Beta)"
      ${OrIf} $1 == "T3 Code (Nightly)"
      ${OrIf} $1 == "J3 Code (Beta)"
      ${OrIf} $1 == "J3 Code (Nightly)"
        ${T3StrRep} $appRunningMessage $appRunningMessage "${PRODUCT_NAME}" $1
        ${T3StrRep} $appClosingMessage $appClosingMessage "${PRODUCT_NAME}" $1
        ${T3StrRep} $appCannotBeClosedMessage $appCannotBeClosedMessage "${PRODUCT_NAME}" $1
      ${EndIf}
    ${EndIf}
  ${EndIf}
  Pop $1
  Pop $0
!macroend

!macro customInstall
  !ifndef DO_NOT_CREATE_START_MENU_SHORTCUT
    ${IfNot} ${FileExists} "$newStartMenuLink"
      !insertmacro createMenuDirectory
      CreateShortCut "$newStartMenuLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
      ClearErrors
      WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
    ${EndIf}
  !endif

  # The template relaunches after a silent install only with --force-run, which WinGet does not pass.
  ${If} ${Silent}
  ${AndIfNot} ${isForceRun}
  ${AndIf} $t3AppWasRunning == 1
    HideWindow
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" ""
  ${EndIf}
!macroend
