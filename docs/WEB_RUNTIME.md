# SolarSim Web: plataforma de ejecución

La misma aplicación React corre en el escritorio (Electron) y en el navegador (SolarSim Web). Este documento fija qué cambia en web y qué no. En PC, la web conserva la interfaz de escritorio (dock, árbol, cabecera y asistente acoplado o flotante).

## Runtime (`src/platform/runtime.ts`)

- `isElectron()` / `isWebRuntime()`: Electron es el renderer con el puente del preload (`window.electronAPI`); web es un navegador sin ese puente (incluye `npm run dev` abierto en un navegador). En Node (pruebas, scripts) no es ni lo uno ni lo otro salvo que la compilación sea web.
- `src/` no lee `window.electronAPI` por su cuenta: usa `getElectronBridge()` o los adaptadores `clipboardFileReader()`, `localMcpBridge()` y `desktopUpdater()`. Lo vigila `testPlatformRuntime`. `src/utils/openExternalUrl.ts` recibe el puente por inyección.

## `/runtime-config.json`

Cada despliegue web sirve este archivo (no se versiona; `public/runtime-config.json` está en `.gitignore`). `src/main.tsx` lo lee con `loadWebRuntimeConfig()` antes de importar App (el store hidrata al importarse), con un tiempo de espera corto. En compilación web (`npm run build:web`), un fallo al leer `/runtime-config.json` falla **cerrado** (`source: 'failed'`) y muestra una pantalla de reintento para que un fallo en staging nunca desvíe peticiones hacia producción ni habilite el visor. En desarrollo (`npm run dev`) sin archivo vale lo predeterminado; Electron no lo consulta.

```json
{ "schema": 1, "environment": "staging", "apiOrigin": "same-origin", "shareViewerOrigin": "" }
```

| Campo | Valores | Efecto |
| --- | --- | --- |
| `schema` | `1` (opcional) | Versión del contrato de `/runtime-config.json`. |
| `environment` | `staging`, `production`, `development` | `staging` muestra «Entorno de pruebas» en la puerta de acceso. |
| `apiOrigin` | `same-origin`, `none` o una URL https (http solo en loopback) | `same-origin` usa `window.location.origin`; `none` u omitido usa la API de producción predeterminada. Cuando fija un origen, Ajustes → Sincronización lo muestra en solo lectura, `setSyncSettings` no lo cambia y la hidratación pasa lo guardado de otro servidor al fijado soltando su sesión. `SyncService.cleanUrl('')` y una URL retirada usan el fijado, nunca producción. |
| `shareViewerOrigin` | URL https o `''` | Una URL manda sobre el visor guardado. `''` deshabilita publicar al visor con el motivo a la vista (`SHARE_DISABLED_IN_RUNTIME_TEXT`). |

Lo inválido se ignora campo a campo.

### Servidor fijo en Electron

El escritorio fija el servidor igual que una web con `apiOrigin`: `pinnedApiOrigin()` devuelve `desktopApiOrigin()`, que es siempre la API de producción. Ajustes → Sincronización lo muestra en solo lectura, `setSyncSettings` no lo cambia y, al hidratar, `pinWebApiOrigin` archiva el espacio de cualquier otra URL guardada (sin perder datos: sigue en `organizationWorkspaces`) y suelta su sesión; la misma URL escrita de otra forma equivalente (mayúsculas en el host, `:443`, barra final) no es otro servidor: conserva la sesión y todo lo guardado pasa a la forma canónica, así que una URL antigua nunca deja a nadie detrás de la puerta.

Esa unificación (`unifyEquivalentScopes`) cubre espacio activo, archivos, marcador, cursores, colas y `syncServerUrl`, también cuando el activo ya es canónico o de otro servidor. Si dos espacios resultan ser el mismo (`servidor|organización`), se fusionan antes de renombrarlos (`mergeEquivalentWorkspaces`); el principal es el activo o, sin sesión, el archivo con la descarga más reciente. En cada colección, por `id`:

| Situación | Resultado |
| --- | --- |
| Solo está en un espacio | Se conserva con su cola, conflicto e historial. |
| En los dos, uno con cambios sin sincronizar (pendiente o en conflicto) | Gana ese. |
| En los dos, ambos con cambios distintos sin sincronizar | El del principal conserva el id (salvo que esté en la papelera y el otro no); el otro queda como alta pendiente con id nuevo y la marca «(copia local)». Si el contenido coincide una vez resueltas las referencias de cada espacio queda uno; si era el mismo documento y solo en un espacio su propuesta enlazada sigue viva (en el otro está en la papelera), queda uno con el enlace vivo. |
| En los dos, ninguno con cambios | La versión más alta del servidor. |
| Borrado en uno | Se borra, salvo que el otro tenga cambios sin sincronizar: entonces se conserva la edición y se retira el borrado. |

**Referencias.** Cuando una versión recibe id nuevo, todo lo que la nombraba en SU espacio la sigue: cada documento con cambios sin sincronizar resuelve sus referencias con el mapa de identidades (id original → id final) de su espacio de origen, nunca con el del otro. Da igual qué espacio conserve el id.

- El inventario es `src/store/sync/workspaceReferences.ts`: una tabla por tipo de documento con todos sus campos `…Id`/`…Ids`, clasificados como entidad o como `fija: motivo`. Un campo nuevo sin clasificar no compila; uno clasificado como entidad se traslada solo y `testEquivalentWorkspaceReferences` falla hasta que se siembra en su inventario.
- Fuera de las tablas, `workspaceMerge.ts` traslada lo que lleva el id en la clave o sin sufijo: historial, `proposalPriceLive`, plantillas de documento por empresa, empresa y propuesta activas, actividad del asistente (con la huella que permite deshacer) y grupos de equipos vinculados por su `id` o por el nombre.
- Un borrador sin firma elegida imprime la predeterminada; si tras fusionar ya no es la de su espacio, la suya queda elegida.
- Un registro de precio pendiente sigue al equipo y a la propuesta de su espacio. Si alguna de sus referencias cambia (equipo, propuesta o el registro del que salió) recibe un id nuevo, que sale del original y de las referencias finales: la API compara el registro entero y responde `conflict` al mismo id con otro contenido, así que, si ya lo tenía y solo se perdió el recibo, el precio de la copia se perdía. Lo siguen el registro vivo de la propuesta (`proposalPriceLive`), los derivados, el precio genérico copiado en las propuestas y el deshacer del asistente. El que se reenvía igual conserva su id, y también uno ya anulado en la cola: nadie lo usa y su anulación nombra ese id.
- No se trasladan: documentos sin cambios, copias del servidor dentro de un conflicto y precios genéricos descargados (nombran ids del servidor), ni activos y anexos (los bytes se identifican por su propio id).
- Un enlace que la API rechazaría se suelta: carpeta o cliente borrados en el otro espacio, o una propuesta principal que quedó como copia en la papelera.
- Los enlaces entre propuestas pueden formar un ciclo sin resultado estable: el recorrido se corta al repetirse un estado (o al superar los niveles posibles) y lo que se copie desde ahí se queda copiado.

**Límites conocidos.**

- El sello predeterminado no sigue a su espacio como la firma: los documentos no guardan qué sello usan, así que un borrador con «Sello de la empresa» imprime el predeterminado que quede tras fusionar.
- El membrete local `comp-default-rd` tiene el mismo id en todos los espacios y no se sincroniza. Si los dos lo personalizaron, el del principal conserva el id: los documentos sin cambios que lo nombran pasan a usar ese, y el otro queda como copia.
- El registro de adjuntos de cotización ya subidos (`solarsim-quotation-uploaded-attachments`) no se migra a la URL canónica: se vuelven a subir una vez. El servidor los guarda por contenido, sin duplicados.

**Anexos descargados.** `pinWebApiOrigin` pasa también a la forma canónica el índice de anexos descargados, el registro de anexos manuales y las vistas previas de equipos, antes del barrido de arranque (`sweepForeignAnnexCache`). Solo cambia el servidor: lo de otra organización, otro usuario u otro servidor se sigue purgando.

Los cursores quedan en `null`: la siguiente descarga es completa. Los ajustes de un solo valor no admiten copia: gana el personalizado sobre el de fábrica; con los dos personalizados, el pliego tarifario más reciente y, en los demás, el del principal. El id de la copia sale de su contenido y el guardado es único, así que repetir la migración, o fusionar de nuevo un resultado ya fusionado con el mismo secundario, da el mismo resultado (`testEquivalentWorkspaceRemerge`).

Solo para desarrollo y QA existe un override de compilación: `VITE_SOLARSIM_DESKTOP_API_ORIGIN=http://localhost:8787 npm run electron:dev` (o `vite build --mode qa`). Lo lee Vite al compilar y solo cuenta cuando `qaFixturesAllowedInBuild()` es cierto, que se decide por el modo de Vite (`development` del servidor de Vite o `qa`), no por `DEV`; `npm run build` (Electron empaquetado, modo `production`) y `build:web` (modo `web`) lo ignoran y no lo incluyen en el bundle aunque se compilen con `NODE_ENV=development` (`scripts/qa/tests/buildModeGuards.test.ts`), y el usuario no puede activarlo. Como `apiOrigin`, exige https salvo en loopback.

## Identidad del cliente

`X-SolarSim-Client` es `desktop/<versión>` en Electron y `web/<versión>` en la compilación web o en un navegador sin Electron (`src/services/clientIdentity.ts`). Los scripts de Node siguen siendo `desktop`. `fetchWithSessionRetry` lo envía en toda llamada a la API, también en el mismo origen. La API aplica la misma `MIN_CLIENT_VERSION` a los dos nombres.

## Compilación

- `npm run build:web` (`vite build --mode web`): `base: '/'`, salida en `dist-web/`, sin mapas de código y `VITE_SOLARSIM_CLIENT=web`.
- `npm run build` (Electron) no cambia: `base: './'` y `dist/`.
- `index.html` declara `viewport-fit=cover`, `interactive-widget=resizes-content`, `theme-color` y `public/manifest.webmanifest`.
- Tras un despliegue, un chunk que ya no existe (`vite:preloadError`) recarga la página una vez; si vuelve a fallar en menos de un minuto no recarga de nuevo (`src/platform/preloadRecovery.ts`).

## Diferencias de interfaz

| Escritorio | Web |
| --- | --- |
| Botón de actualizaciones del dock y `UpdateModal` | No se muestran. |
| Aviso 426 «Actualiza SolarSim»: buscar actualización | «Hay una versión más reciente disponible en el servidor. Recarga la página para continuar.» y «Recargar página». |
| Panel del MCP local en Ajustes → Agentes | Oculto (el MCP remoto sigue). |
| Pegar archivos copiados en el gestor de archivos | Solo lo que entrega el navegador. |

## Puerta de acceso (`AccessGate`)

La misma puerta en escritorio y web (`src/features/session/components/AccessGate.tsx`). `PlatformShell` (alrededor de App en `src/main.tsx`) la muestra si `shouldShowAccessGate(syncSettings, accessBootstrap, { qaFixture })` (`src/features/session/accessGate.ts`): sin `currentUser`, o con cuenta pero sin la primera configuración terminada. Nunca en las páginas de QA (`/scripts/qa/fixtures/` o `window.__SOLARSIM_QA_FIXTURE__`), que montan App directamente; esa excepción solo existe en compilaciones de desarrollo/QA (`qaFixturesAllowedInBuild`: servidor de Vite o `vite build --mode qa`). En `build:web` de producción la ruta recibe el SPA por el fallback del servidor y en Electron empaquetado no hay fixtures: ahí la puerta aparece igual. Una sesión expirada (`reauth_required`) con la configuración ya hecha NO muestra la puerta: la sigue atendiendo `ReauthDialog` y lo local sigue usable.

- **Inicio de sesión.** Solo cuentas existentes por `loginUser`: misma organización, rol (ADMIN, EDITOR, LECTOR), política y proyectos. Las propuestas y clientes locales no se asignan a la organización. No hay registro público en el cliente: la puerta dice, discreta, «¿No tienes cuenta u olvidaste la contraseña? Pídesela a un administrador de Electsun.» Sin conexión y sin configuración previa queda bloqueada con «Sin conexión: la primera configuración necesita internet».
- **Marcador de configuración** (`accessBootstrap` en el mismo blob persistido): `{ scope, status: 'pending' | 'done', completedAt, completedSteps, doneScopes? }`. Al hidratar un estado anterior sin marcador, una cuenta recordada pasa a `done` (quien ya usaba la app no repite nada), y los espacios de otras organizaciones que ese estado tenía archivados quedan en `doneScopes`. El marcador vale solo para su ámbito (servidor + organización): la puerta exige que `scope` coincida con el espacio activo, `switchOrganization`, `setSyncSettings` y una cuenta que el servidor movió de organización lo cambian al espacio nuevo, y la hidratación no conserva como completo uno de otro ámbito con usuario recordado. Iniciar sesión en el mismo ámbito conserva el marcador; en otro ya configurado en este equipo (`doneScopes`: volver a otra organización, o cerrar sesión, entrar con otra cuenta y volver) vuelve `done` sin repetir la descarga, también sin conexión; en uno nuevo empieza `pending`. Si el `/me` del paso «Cuenta» trae la cuenta en otra organización, el arranque en curso termina `stale`, suelta su vista y la puerta relanza para el espacio nuevo. Solo pasa a `done` después de que el guardado en disco se confirme (`flushPersistedState`); si falla (cuota llena) la puerta lo dice y no lo marca.
- **Descarga inicial por pasos** (`runAccessBootstrap`, `src/features/session/accessBootstrap.ts`), en orden y con el transporte por inactividad de la descarga completa: cuenta (`/api/auth/me`), funciones de la organización, empresa y marca, carpetas, clientes, propuestas (descarga completa: primero «Descargando propuestas… X MB» por bytes mientras llega el cuerpo, con barra determinada si hay `Content-Length` sin comprimir o indeterminada con el acumulado si no; después «Propuestas 41 de 68»), cotizaciones, plantillas con firmas y sellos, catálogo y tarifas. La validación de sesión tras hidratar no corre mientras el arranque de ese espacio esté pendiente, y dos consultas de funciones a la vez comparten la petición. Cada paso hecho queda en `completedSteps`; «Reintentar» sigue desde el paso fallido. El error de cada paso sale por `networkErrorMessage`. «Cerrar sesión» siempre está disponible; «Cancelar y cerrar sesión» aborta las peticiones en vuelo (`AbortController`), incluidas las imágenes `asset:sha256:` de las propuestas, y no pide ninguna más. Accesibilidad: el foco va al título al cambiar de pantalla, al fallar y tras «Reintentar»; el avance y el final se anuncian en una región `aria-live="polite"`; en el móvil las zonas táctiles miden 44 px (48 px «Entrar»). Una respuesta de una sesión anterior (otra cuenta, otro inicio) se descarta: ver «Vigencia».
- **Vigencia: qué se comprueba antes de escribir.** Cada paso vuelve a comprobar cuenta, espacio (servidor + organización) y cerrojo de pestaña después de su última espera y justo antes de tocar el store, no solo al llegar la respuesta: también tras esperas internas (el hash de la imagen de una firma o sello, la lectura de un adjunto). Vale para carpetas, clientes, propuestas, cotizaciones, plantillas y firmas, catálogo, tarifas, empresa, funciones, cuenta y precios, en la primera configuración y en la sincronización normal (esta, sin la comprobación del cerrojo). Si `/api/auth/me` mueve la cuenta a otra organización sin cerrar la sesión, lo que estaba en vuelo del espacio anterior también se descarta, y la sincronización general que corría queda invalidada con su indicador suelto: la del espacio nuevo puede empezar y la vieja no escribe al terminar. Una petición de funciones o de tarifas que se descarta (cambio de sesión o cerrojo perdido) también suelta su indicador, salvo que otra más reciente ya sea la dueña. El token de una subida (imagen de firma o sello, adjunto de cotización, anexo manual) se lee después de calcular su hash, y la subida no sale si entretanto hubo otro inicio de sesión, aunque sea de la misma cuenta; la renovación normal del token no la detiene. Lo que ya salió por la red no se puede recoger: solo se ignora su respuesta. El estado de la clave de IA vive solo en memoria y se descarta por cuenta y espacio, sin mirar el cerrojo.
- **Todas las colecciones son pasos críticos**, con o sin sincronización automática. Con ella apagada nadie más las descargaría, y un paso diferido no sirve para eso: vive en memoria, se rinde a los tres intentos y se pierde al cerrar la app. Las carpetas van antes que las propuestas para que `hideFromGeneral` valga desde la primera vista. Una API sin cotizaciones o sin biblioteca (404) no bloquea.
- **Solo descarga** (`pullOnly` en `CollectionSyncOptions`, `src/services/syncService.ts`): la primera configuración no sube nada de este equipo (carpetas, clientes, cotizaciones, plantillas, firmas, catálogo ni precios) ni cambia `autoSyncEnabled`. Lo pendiente sigue en su cola y sus conflictos no impiden entrar; se sube o se resuelve en la sincronización normal (automática o con el botón).
- **Editado aquí y borrado en el servidor.** La descarga no descarta cambios sin enviar: carpetas, clientes, cotizaciones, plantillas, firmas, propuestas y equipos quedan en conflicto de borrado, con su contenido, y el id borrado no se vuelve a publicar. Una carpeta queda con `folderChanges[id].serverDeleted` y el dock ofrece «Descartar mi copia» o «Conservar como carpeta nueva» (otro id, pendiente de subir). El borrado confirmado manda sobre una copia del servidor recibida antes (por ejemplo, la de un conflicto de versión de una plantilla o firma): esa copia deja de ofrecerse. Las propuestas que estaban dentro se conservan y quedan sin carpeta: la API ya las sacó al borrarla, y un enlace a una carpeta borrada haría rechazar su envío (`invalid_folder`). No se retienen mientras dura el conflicto ni se mueven solas a la carpeta nueva. Mientras no se resuelve, esa carpeta no es destino para mover propuestas ni cotizaciones, y al resolver se quitan los enlaces que hubieran quedado a su id. Es el mismo código en la sincronización normal.
- **Conflicto de carpeta de otra cuenta del equipo.** Se guarda para su dueño: las demás cuentas no pueden editarla, eliminarla ni resolverla (lo impide el store; en los dos docks y en la lista de carpetas un ⓘ con el motivo sustituye a los controles). **Límite:** la protección es solo de carpetas ya en conflicto. Una edición de carpeta pendiente de otra cuenta todavía sin conflicto, o el conflicto de un cliente o una cotización de otra cuenta, sí se sustituyen si esta cuenta edita o elimina el mismo registro.
- **Cursor de cotizaciones.** No avanza si llegó la copia de una con cambios sin enviar: la siguiente sincronización la vuelve a recibir para reconocer un recibo perdido.
- **Pasos diferidos**, ya con la app abierta, con reintento y también sin subir nada: precios genéricos y estado de la clave de IA. Si se agotan los intentos, los precios vuelven con la siguiente sincronización (con la automática apagada, al pulsar «Sincronizar») y la clave al abrir la app.
- **Imágenes de firmas, sellos y logos de cotización.** Se descargan los registros; la imagen (`asset:sha256:`) se pide la primera vez que se muestra, como siempre, así que esa primera vez necesita conexión.
- **Propuestas sin cuenta.** Si el espacio `local` guardado (activo o archivado en `organizationWorkspaces.local`) tiene propuestas, la tarjeta de inicio de sesión muestra «Tienes N propuestas guardadas en este equipo sin cuenta · Exportar copia (.json)», que descarga esas propuestas y sus clientes locales con el formato de respaldo de siempre (`type: 'projects_backup'`, el que acepta el importador). No se asignan a ninguna organización ni se borran; con sesión siguen en el archivo `local` (`src/features/session/localWorkspaceBackup.ts`).
- **426.** «Actualiza SolarSim» dentro de la puerta; en escritorio con la búsqueda de actualización (`UpdateModal`), en web con «Recargar página».
- **Web.** Solo la pestaña con el cerrojo de escritura descarga; las demás esperan. La propiedad se comprueba entre pasos y antes de cada escritura: si otra pestaña roba el cerrojo, esta aborta lo que tenía en vuelo, no aplica lo que llegue, no corre ningún paso posterior (el catálogo no sube cambios pendientes) y lo dice como «Otra pestaña tiene el control», nunca como «sin espacio».
- **MCP local (Electron).** Al desmontarse App (cerrar sesión vuelve a la puerta), el renderer avisa a main (`mcp:renderer-not-ready`) y las llamadas responden `renderer_not_ready` al instante en vez de agotar el tiempo de espera.
- En PC es una tarjeta centrada; en el móvil ocupa `100dvh` con las zonas seguras. Respeta el modo claro u oscuro. Las aclaraciones van en ⓘ; solo los errores reales usan color de error.
- **Cerrar sesión** vuelve a la puerta sin borrar el espacio de la organización (se archiva como antes); volver a entrar con la misma cuenta no repite la descarga.
- La API aún acepta `/api/auth/register` hasta su fase; el cliente ya no lo llama.

## Almacenamiento en el navegador (`src/platform/webStorageGuard.ts`)

- **Cuota llena.** `deferredStorage.ts` captura `QuotaExceededError` (también el de Firefox) y lo convierte en un aviso visible (`StorageQuotaNotice`). Lo no guardado se reintenta en la siguiente escritura; otros errores no se tapan. El límite es del navegador (~5 millones de caracteres por sitio), no del disco: nada que crezca con el uso puede guardar imágenes en línea ni ir sin tope ([registro del asistente](AGENT_TOOLS.md#permisos)).
- **Pestaña única.** En web solo escribe la pestaña con el cerrojo `solarsim-web-writer` (`navigator.locks`, `ifAvailable`). Otra pestaña muestra «SolarSim está abierto en otra pestaña» y no persiste nada. «Usar en esta pestaña» recarga (lee lo último guardado) y toma el cerrojo con `steal`; la pestaña anterior deja de guardar. Sin Web Locks no se bloquea nada.
- **Almacenamiento persistente.** Con sesión se pide `navigator.storage.persist()`, best-effort.

## Pruebas

`testPlatformRuntime`, `testWebStorageSafety`, `testAccessGate`, `testBootstrapPull` y `testUpgradeFrom2171` (`npm test -- Platform WebStorage AccessGate BootstrapPull UpgradeFrom2171`); en Playwright, `e2e/01-…`, `e2e/08-access-gate-bootstrap.spec.ts` y `e2e/09-folder-conflicts.spec.ts`.
