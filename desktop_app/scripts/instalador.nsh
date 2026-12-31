; Carpeta de instalación con el nombre del programa (por defecto electron-builder usa el nombre interno en minúsculas)
!macro preInit
  SetRegView 64
  WriteRegExpandStr HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation "$LocalAppData\Programs\STRUCTURAL DESIGN"
  SetRegView 32
  WriteRegExpandStr HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation "$LocalAppData\Programs\STRUCTURAL DESIGN"
!macroend

; La copia del instalador que electron-builder deja en «<nombre>-updater» (AppData\Local) se conserva: con ella la
; actualización automática baja solo los bloques que cambiaron (electron/actualizacion.cjs)

; Al actualizar: además del programa, se cierran los Python de su motor. Hasta la 0.2.2 podían quedar abiertos después de
; cerrar el programa, y con sus archivos en uso no se pueden reemplazar. Solo los de la carpeta de instalación.
!include "getProcessInfo.nsh"
Var pid
!macro customCheckAppRunning
  !insertmacro _CHECK_APP_RUNNING
  nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process | Where-Object { $$_.Name -eq 'python.exe' -and $$_.ExecutablePath -like '$INSTDIR\*' } | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue }"`
  Pop $R0
  Sleep 500
!macroend
