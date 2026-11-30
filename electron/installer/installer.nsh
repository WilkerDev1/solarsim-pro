; Script NSIS propio de SolarSim Pro (package.json → build.nsis.include).
; Objetivo: una sola instalación por equipo y usuario, y un solo acceso directo.
; Detalle y procedimiento para equipos afectados: docs/MAINTENANCE_AND_UPDATES.md#windows-instalador-y-accesos-directos
;
; Las variables $hasPerMachineInstallation / $hasPerUserInstallation las fija initMultiUser
; (plantilla de electron-builder) a partir de HKLM/HKCU\Software\<GUID derivado de appId>\InstallLocation.
; Los accesos directos los crea la plantilla: con «--updated» (auto-actualización) no recrea el que el
; usuario borró y renombra el antiguo si cambió el nombre; este script no crea ni borra ninguno.

!macro customInit
  ; Solo en la instancia original: en la elevada (UAC) HKCU es el del administrador, cuyas claves no
  ; describen la instalación de este usuario.
  ${IfNot} ${UAC_IsInnerInstance}
    ; Dos copias («para todos los usuarios» y «solo para mí») = dos accesos directos.
    ; Se actualiza siempre la copia por usuario, también en silencio: sin esto la plantilla elevaría
    ; la actualización silenciosa hacia la copia para todos y la copia por usuario quedaría antigua.
    ; Si la app abierta es la copia para todos, la app avisa antes de descargar (windowsInstaller.ts).
    ${if} $hasPerMachineInstallation == "1"
    ${andIf} $hasPerUserInstallation == "1"
      StrCpy $hasPerMachineInstallation "0"
      ${IfNot} ${Silent}
        MessageBox MB_OK|MB_ICONINFORMATION "SolarSim Pro está instalado dos veces en este equipo: una copia para todos los usuarios y otra solo para tu usuario. Por eso puede haber dos accesos directos en el escritorio.$\r$\n$\r$\nEste instalador actualizará la copia de tu usuario. Para quedarte con una sola, desinstala después la copia «para todos los usuarios» (ver la guía de mantenimiento). Tus propuestas y datos no se borran."
      ${endIf}
    ${endIf}
  ${endIf}
!macroend

!macro customInstallMode
  ; Solo con el asistente visible (instalación manual). Sustituye la página «¿Para quién instalar?»,
  ; que también aparecía al actualizar y permitía crear una segunda instalación en otro ámbito.
  !ifndef BUILD_UNINSTALLER
    ${if} $hasPerMachineInstallation == "1"
    ${andIf} $hasPerUserInstallation == "0"
      ; Instalación previa solo para todos los usuarios: se actualiza ahí (pide permisos de administrador).
      StrCpy $isForceMachineInstall "1"
    ${else}
      ; Sin instalación previa, o la previa es por usuario: siempre por usuario, como todas las versiones publicadas.
      StrCpy $isForceCurrentInstall "1"
    ${endIf}
  !endif
  ; En el desinstalador no se fuerza nada: con dos copias, su página permite elegir cuál quitar.
!macroend
