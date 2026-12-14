# Mantenimiento y releases

Procedimiento vigente para ramas, verificación, publicación de escritorio y actualizaciones firmadas. El historial de cada versión vive en GitHub Releases, en `release/release-notes-vX.Y.Z.md` y en el historial de Git. El despliegue de API y base de datos está en [INFRASTRUCTURE_ARCHITECTURE.md](INFRASTRUCTURE_ARCHITECTURE.md); la release de escritorio no despliega API, Worker ni modifica la base de producción.

## Ramas

`beta` es la rama de desarrollo; las funcionalidades se trabajan en ramas desde `beta` (por ejemplo `codex/...`). `main` recibe solo publicaciones aprobadas (merge de `beta` y hotfixes). Commits con Conventional Commits. Las betas se prueban con `npm run dev` y los gates; no se generan instaladores beta.

## Gates

Node 24 y Docker. Mismos pasos que `.github/workflows/verify.yml`:

```bash
npm ci
npm --prefix server ci
npm --prefix workers/share-viewer ci
node scripts/qa/validatePackager.mjs
node scripts/qa/devSmoke.mjs
npm run lint
npm test
node scripts/qa/testPrepareSecrets.mjs
npm run build
npm run build:electron
npm --prefix server test
npm --prefix server run format:check
npm --prefix server run build
docker build -f server/Dockerfile -t solarsim-api:qa-modular .
npx tsx server/tests/containerSmoke.ts
npm --prefix workers/share-viewer test
npm --prefix workers/share-viewer run build
```

Si cambia la estructura del repositorio, regenerar el snapshot con `npm run context:pack` (se mantiene fuera de Git). Las pruebas de cliente bloquean `fetch` real; ninguna prueba escribe en `solarsim.electsun.net` ni en `app-server`. Detalle en [QA.md](QA.md).

`verify.yml` se ejecuta en PRs y en pushes a `beta`/`main`; no empaqueta sistemas operativos. Reparte estos pasos en trabajos paralelos (cliente, pruebas de cliente en tres partes con `npm test -- --shard=i/3`, API con Docker y visor) y los agrega en el check `gates`; detalle en [QA.md](QA.md#integración-continua). `audit.yml` ejecuta `npm audit` cada semana como aviso, no como garantía.

## Publicar una versión de escritorio

1. En `beta`: `npm run release:bump -- X.Y.Z` (sincroniza versión en `package.json`, servicios y lockfiles) y escribir `release/release-notes-vX.Y.Z.md`. Integrar en `main` tras aprobar los gates.
2. Crear y empujar el tag `vX.Y.Z`; debe coincidir con `package.json`. `release.yml` ejecuta los contratos de `verify.yml`, empaqueta en runners nativos (Windows: instalador NSIS y portable; Linux: AppImage, `.deb`, `.pacman`, `.tar.gz`, todos x64), prueba instalación/arranque y crea una release **borrador** con hashes verificados (`verifyReleaseFiles.ts`). No publica nada sin firma. Los artefactos temporales de Actions expiran a los 7 días; los assets de una release permanecen.
3. En el equipo del firmante (la clave privada GPG no sale de él): descargar los assets del borrador en `release/`, ejecutar `npm run release:sign` y `npx tsx scripts/qa/verifyCandidate.ts`. Ningún binario se compila en este paso.
4. Subir paquetes y sus `.sig`, `latest.json`/`latest.json.sig`, `update.json`/`update.json.sig`, la metadata YAML y blockmaps que requiere electron-updater y la clave pública. Comprobar que los assets remotos coinciden en tamaño y SHA256 con los locales y que ningún artefacto anunciado en `release/*.json` falta. Después publicar el borrador: un tag solo no es una release disponible.

**Versión y política de funciones.** El cliente se identifica ante la API con la versión de `package.json`, y la API reparte la política de funciones según esa versión ([Funciones](APPLICATION_FEATURES.md#cotizaciones)). Por eso `release:bump` y `release:manifests` fallan si la versión es anterior a `FEATURE_POLICY_V3_CLIENT_VERSION` (`shared/clientVersion.ts`), prerreleases de esa versión incluidas (`scripts/qa/releaseVersionGuard.ts`, prueba en `scripts/qa/tests/releaseVersionGuard.test.ts`): una release así recibiría la política de dos claves y no podría gestionar las cotizaciones. Si la release sale con otro número, ajustar la constante a ese número antes de construir (nunca a uno menor que la versión ya publicada). El CI normal de `beta` no ejecuta esta guarda, así que las compilaciones de desarrollo con 2.9.4 siguen pasando; mientras se identifiquen como 2.9.4 reciben dos claves y, con sesión, muestran «Cotizaciones» deshabilitada en Ajustes.

No reutilizar un tag ni sustituir silenciosamente binarios de una release existente: corregir con una versión nueva. No regenerar manifiestos después de firmarlos. Windows no dispone de Authenticode; macOS y ARM no son formatos mantenidos.

### Recuperar un runner de release

Si una dependencia del runner se bloquea, cancelar esa ejecución y lanzar `gh workflow run release.yml --ref main -f tag=vX.Y.Z`. El modo manual obtiene explícitamente `refs/tags/vX.Y.Z` y exige coincidencia con `package.json`; Linux usa el mirror oficial de Ubuntu por HTTPS con tiempos APT limitados. No reescribir el tag ni subir paquetes de otra revisión. El resultado sigue siendo un borrador que debe firmarse y verificarse.

## Versión mínima de cliente

La API puede exigir una versión mínima de cliente para que un equipo desactualizado no escriba datos que ya no entiende (por ejemplo, propuestas sin el espejo de equipos de [ADR 0001](adr/0001-equipment-model-sin-espejo.md)).

- **Encabezado.** Cada cliente envía `X-SolarSim-Client: <nombre>/<versión>`: `desktop/<versión>` (aplicación, versión de `package.json` en la compilación) y `share-viewer/<versión>` (Worker, en cada autorización contra la API); por ejemplo `desktop/2.7.2`. El servidor MCP local no llama a la API.
- **Rechazo.** Sin encabezado, malformado o con versión menor que `MIN_CLIENT_VERSION`, toda ruta de datos responde **426 Upgrade Required** con `{ "error": "client_outdated", "minVersion", "message" }`. Quedan abiertas `/api/health`, inicio de sesión, renovación de token, `/api/auth/me` y los `OPTIONS` de CORS. Contrato completo en [API y base de datos](DATABASE_AND_API_SPECIFICATION.md#versión-mínima-de-cliente).
- **Qué ve el usuario.** El cliente 2.7.1+ deja de reintentar la sincronización, sigue guardando su trabajo en el equipo y muestra «Actualiza SolarSim para seguir sincronizando» con la versión mínima y un botón que abre el actualizador. Un cliente anterior (sin el encabezado) solo ve errores de sincronización: por eso se avisa al equipo antes.
- **Cómo subir el mínimo**, siempre en este orden:
  1. Publicar y firmar la release de escritorio con la versión nueva (ver arriba) y desplegar el Worker y el [MCP remoto](INFRASTRUCTURE_ARCHITECTURE.md#servidor-mcp-remoto-ct-dedicado) con esa versión: los dos pasan por la misma compuerta (atrasados, publicar responde 503 y las herramientas del MCP, `service_outdated`).
  2. Avisar al equipo (con la fecha) y confirmar que quienes sincronizan ya actualizaron; las propuestas pendientes de un equipo atrasado se sincronizan al actualizar.
  3. Subir `MIN_CLIENT_VERSION` (por ejemplo `2.8.0`) en el `.env` de `~/servicios/solarsim-api/` del CT y recrear solo la API (`docker compose up -d --no-deps --no-build api`). Debe ser `major.minor.patch`; un valor inválido impide arrancar. La variable por defecto en la composición y en `shared/clientVersion.ts` es `2.7.1` (la primera versión sin espejo heredado); un mantenimiento sin cambio de contrato, como la 2.7.2, no la sube.
  4. Comprobar con `curl -s -o /dev/null -w '%{http_code}' -X POST https://solarsim.electsun.net/api/sync/pull` (426 sin encabezado) y con un cliente actualizado (sincroniza). Para volver atrás basta bajar la variable y recrear la API; los clientes bloqueados recuperan la sincronización al reiniciar la aplicación.
- Subirla antes de publicar el cliente, o sin avisar, deja a todo el equipo sin sincronizar. Un prelanzamiento (`2.7.1-beta.1`) es menor que su versión final.

## Actualizaciones firmadas

`.pacman` y `.deb` se instalan solo tras verificar `latest.json.sig`, versión superior a la instalada, descriptor de formato/archivo/origen, firma del paquete, SHA256 y tamaño. La clave pública fijada está en `electron/updater/trustedReleaseKey.ts`; sin GPG/GPGV o con firmas inválidas se bloquea la instalación. Las descargas usan HTTPS con hosts permitidos, límites, timeout y temporales privados que se eliminan al terminar o fallar; `pkexec` recibe argumentos por `execFile`, sin cadena de shell.

AppImage no se actualiza automáticamente: se sustituye a mano desde la release tras verificar su `.sig`. Windows usa electron-updater; la garantía GPG corresponde a los paquetes Linux. Un hash por sí solo no autentica al autor.

`npm run release:manifests` genera manifiestos sin firmar solo para inspección; no habilita la instalación en Linux. `npm run release:sign` genera los manifiestos y firma paquetes Linux, `latest.json` y `update.json` con la clave privada correspondiente a la huella fijada.

Canales: las versiones estables no reciben betas; el canal beta admite beta/rc/final y excluye alpha.

## Cambios sin guardar al instalar

Instalar cierra la app sin vuelta atrás: en Windows el instalador ya lanzado espera un momento y termina el proceso, y en Linux el reinicio ya está registrado. Por eso la pregunta va antes, en la interfaz: todo botón que instala pasa por `leaveToInstall` (`src/features/shell/viewLeaveGuard.ts`), que pregunta con la guarda de la página abierta y solo entonces llama a `quitAndInstall` o `installLinuxPackage`. Si la instalación falla o se cancela, la app sigue abierta y el borrador, protegido.

La guarda no se suelta al aceptar. En Linux `installLinuxPackage` dura lo que la descarga, la verificación y la contraseña de Polkit, que no tiene límite de tiempo, con la app en uso: cambiar de vista, cerrar la sesión o cerrar la ventana siguen preguntando, tanto por el borrador que había como por uno creado después de aceptar. Solo el cierre final para instalar no pregunta: el proceso principal lo deja pasar (`closeForUpdateWithoutAsking`, activado en `before-quit-for-update` en Windows y, en Linux, con el paquete ya instalado y justo antes del reinicio). Por eso, **lo que siga sin guardar cuando el paquete termina de instalarse se pierde al reiniciar**, también lo escrito después de aceptar: guárdalo antes de escribir la contraseña. Lo vigilan `testViewLeaveGuard` y `testElectronQuitLifecycle`.

## Windows: instalador y accesos directos

**Decisión.** Se mantiene NSIS + electron-updater (actualización diferencial con `.blockmap`, misma ruta que todas las versiones publicadas). Migrar a Squirrel.Windows o Inno Setup obligaría a cada cliente a desinstalar a mano o a un puente de migración, y durante la transición convivirían dos instalaciones: justo el problema a evitar. NSIS bien configurado lo resuelve.

**Invariantes** (comprobados por `electron/updater/tests/windowsInstaller.test.ts`): `appId` `com.solarsim.pro` (el GUID de NSIS se deriva de él), `productName` y `shortcutName` «SolarSim Pro» fijos, `perMachine: false` (por usuario, en `%LOCALAPPDATA%\Programs\SolarSim Pro`), sin `guid` explícito y sin borrar datos al desinstalar. Cambiar cualquiera crea una segunda instalación o un segundo acceso directo.

**Icono.** `electron/installer/icon.ico` (16 a 256 px; `build.win.icon`, `nsis.installerIcon` y `nsis.uninstallerIcon`) y `electron/installer/icon.png` (512 px, `build.linux.icon` y, como recurso, el icono de la ventana) salen de `src/assets/electsun-emblem-transparent.png`, con la transparencia recalculada: ese PNG trae restos de compresión casi blancos alrededor del dibujo, que un simple escalado conserva y se notan sobre un lanzador gris. La prueba exige un contorno limpio. Sin ellos electron-builder incrusta el icono de Electron, que es el que muestra el acceso directo. No van en `build/` (está en `.gitignore`).

**Cómo se instala una actualización.**
- La app descargada con NSIS llama a `quitAndInstall(true, true)` (`electron/updater/windowsInstaller.ts`): instalador silencioso (`--updated /S`), sin asistente; conserva carpeta y ámbito registrados y reabre la app. Si se cierra la app con la actualización descargada, también se instala en silencio.
- Con `--updated` la plantilla de electron-builder no recrea el acceso directo que el usuario borró y renombra el antiguo si cambió el nombre. Una instalación manual (sin `--updated`, con asistente) sí recrea `SolarSim Pro.lnk` en el mismo sitio: lo sobrescribe, no lo duplica.
- `electron/installer/installer.nsh` (`build.nsis.include`) sustituye la página «¿Para quién instalar?»: sin instalación previa o con una por usuario, siempre por usuario; con una previa solo para todos los usuarios, se actualiza esa. Si detecta las dos, actualiza la de usuario y avisa (solo con asistente) de que hay una copia duplicada; la decisión se toma en la instancia original, nunca en la elevada por UAC (allí HKCU es el del administrador). Si la app abierta es la copia de Program Files y existe la de usuario, la app no descarga: explica cómo quitar la copia para todos (si no, el instalador actualizaría la otra y el acceso directo público volvería a ofrecer la actualización cada vez). El desinstalador no se toca: con dos copias deja elegir cuál quitar.
- Con una instalación previa solo para todos los usuarios (anterior a este cambio o elegida a mano), cada actualización pide UAC; si se cancela, el instalador termina sin instalar y la app no se reabre (comportamiento de la plantilla). Para pasar a por usuario: desinstalar esa copia y ejecutar el instalador.
- La versión portátil no ejecuta el instalador NSIS (crearía una instalación y un acceso directo más): consulta la release y ofrece abrir la descarga oficial.
- La prueba de instalación de `release.yml` (`scripts/qa/installWindows.ps1`) comprueba un único `SolarSim Pro.lnk` por usuario, sin instalación en HKLM, y que `--updated` no recrea un acceso directo borrado.

**Causa del acceso directo duplicado (noviembre de 2026).** La configuración NSIS no cambió desde la 2.x inicial (`ad000681`): ni `appId`, ni `productName`, ni `shortcutName`. Hasta la 2.11.1, «Reiniciar e instalar» llamaba a `quitAndInstall()` sin argumentos, que abre el asistente completo; con `oneClick: false` el asistente muestra en cada actualización la página «¿Para quién instalar?» (la plantilla no la omite al actualizar). Elegir «Para todos los usuarios» instala en `C:\Program Files\SolarSim Pro` con acceso directo en el escritorio público. Si se eleva con la misma cuenta, la plantilla desinstala antes la copia por usuario (`uninstallOldVersion` sobre HKCU) y no queda duplicado. Si la elevación es con **otra** cuenta (usuario estándar que escribe credenciales de administrador, habitual en equipos de empresa) o esa desinstalación falla, la copia por usuario sigue con su acceso directo: dos iconos, a veces de versiones distintas. Quien cerraba la app tras descargar recibía la instalación silenciosa y no veía el problema. Causas menores con el mismo síntoma: un acceso directo a la versión portátil más la instalación NSIS, o un acceso directo renombrado a mano más una reinstalación manual.

**Limpiar un equipo afectado** (los datos están en el perfil del usuario en `%APPDATA%` y no se borran al desinstalar):
1. Cerrar SolarSim Pro. Si existe `C:\Program Files\SolarSim Pro`, hay copia para todos los usuarios.
2. Desinstalarla como administrador: `"C:\Program Files\SolarSim Pro\Uninstall SolarSim Pro.exe" /allusers` (o en *Configuración → Aplicaciones* la entrada «SolarSim Pro» que pide permisos de administrador). Se quita también el acceso directo del escritorio público.
3. Comprobar que queda un solo acceso directo y que abre la versión actual (la que muestra la ventana de actualizaciones). Para ver a dónde apunta cada uno, en PowerShell:
   ```powershell
   $s = New-Object -ComObject WScript.Shell
   @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('CommonDesktopDirectory')) |
     ForEach-Object { Get-ChildItem $_ -Filter *.lnk } |
     ForEach-Object { "$($_.FullName) -> $($s.CreateShortcut($_.FullName).TargetPath)" } | Select-String SolarSim
   ```
4. Borrar a mano los accesos directos que apunten a un `.exe` inexistente o a la portátil que ya no se use. Si no queda ninguno, ejecutar el instalador `SolarSim-Pro-Setup-<versión>.exe` de la release (se instala por usuario y lo crea).

Instalación interactiva, UAC y SmartScreen solo se verifican en un Windows real: el build cruzado desde Linux compila el instalador (y `makensis` reconoce la macro `customInstallMode`), pero el instalador no se ejecuta bajo wine.

## Dependencias y límites

Hono, backend y Worker se actualizan con sus pruebas aisladas. No afirmar que el proyecto está libre de vulnerabilidades sin un `npm audit` actual (raíz, `server/` y `workers/share-viewer/`). Instalación interactiva, SmartScreen y autorización `pkexec` en un equipo real son comprobaciones manuales distintas de CI.

Los documentos financieros describen el contrato del software, no una validación jurídica de normativa futura. Revisar cambios legales con fuentes regulatorias antes de modificar fórmulas.
