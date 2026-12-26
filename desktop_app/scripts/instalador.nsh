; Carpeta de instalación con el nombre del programa (por defecto electron-builder usa el nombre interno en minúsculas)
!macro preInit
  SetRegView 64
  WriteRegExpandStr HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation "$LocalAppData\Programs\STRUCTURAL DESIGN"
  SetRegView 32
  WriteRegExpandStr HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation "$LocalAppData\Programs\STRUCTURAL DESIGN"
!macroend

; La copia del instalador que electron-builder deja en «<nombre>-updater» (AppData\Local) se conserva: con ella la
; actualización automática baja solo los bloques que cambiaron (electron/actualizacion.cjs)
