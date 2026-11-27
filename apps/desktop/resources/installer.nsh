!include "StrFunc.nsh"
!ifdef BUILD_UNINSTALLER
  ${UnStrRep}
  !define T3StrRep '${UnStrRep}'
!else
  ${StrRep}
  !define T3StrRep '${StrRep}'
  Var t3AppWasRunning
  !ifndef ONE_CLICK
    !ifndef INSTALL_MODE_PER_ALL_USERS
      !define MUI_PAGE_CUSTOMFUNCTION_LEAVE qingzhouAfterInstallModeLeave
    !endif
  !endif
!endif

!macro qingzhouApplyDefaultInstallDir
  !ifndef BUILD_UNINSTALLER
    !ifndef ONE_CLICK
      !ifndef INSTALL_MODE_PER_ALL_USERS
        ${If} $installMode == "CurrentUser"
        ${AndIf} $hasPerUserInstallation == "0"
        ${AndIf} $hasPerMachineInstallation == "0"
          Push $R0
          !insertmacro GetDParameter $R0
          ${If} $R0 == ""
            Push $0
            # DRIVE_FIXED (3): default to D:\Apps\Qingzhou only when a fixed D: drive exists.
            System::Call 'kernel32::GetDriveType(t "D:\")i.r0'
            ${If} $0 == 3
              StrCpy $INSTDIR "D:\Apps\Qingzhou"
            ${EndIf}
            Pop $0
          ${EndIf}
          Pop $R0
        ${EndIf}
      !endif
    !endif
  !endif
!macroend

!macro customHeader
  !ifndef BUILD_UNINSTALLER
    !ifndef ONE_CLICK
      !ifndef INSTALL_MODE_PER_ALL_USERS
        Function qingzhouAfterInstallModeLeave
          !insertmacro qingzhouApplyDefaultInstallDir
        FunctionEnd
      !endif
    !endif
  !endif
!macroend

!macro customInit
  !insertmacro qingzhouApplyDefaultInstallDir
!macroend

!macro customAppRunningMessages
  !ifndef BUILD_UNINSTALLER
    StrCpy $t3AppWasRunning 1
  !endif
  Push $0
  Push $1
  ${If} $IsPowerShellAvailable == 0
    System::Call 'kernel32::SetEnvironmentVariable(t "T3CODE_INSTALL_DIR", t "$INSTDIR")'
    nsExec::ExecToStack `"$PowerShellPath" -NoProfile -NonInteractive -C "Get-CimInstance -ClassName Win32_Process | Where-Object { $$_.ExecutablePath -and [IO.Path]::GetDirectoryName($$_.ExecutablePath) -eq $$env:T3CODE_INSTALL_DIR } | ForEach-Object { [IO.Path]::GetFileNameWithoutExtension($$_.ExecutablePath) } | Where-Object { $$_ -in 'Qingzhou' } | Select-Object -First 1 | ForEach-Object { [Console]::Write($$_) }"`
    Pop $0
    Pop $1
    System::Call 'kernel32::SetEnvironmentVariable(t "T3CODE_INSTALL_DIR", p 0)'
    ${If} $0 == 0
      ${If} $1 == "Qingzhou"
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
