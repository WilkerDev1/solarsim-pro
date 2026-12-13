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
- Tras un despliegue, un chunk que ya no existe (`vite:preloadError`) recarga la página una vez; si vuelve a fallar en menos de un minuto no recarga de nuevo. El mismo aviso salta sin red, y recargar entonces perdería la página y lo escrito: solo se recarga si el chunk lo pidió alguien (no la precarga de fondo), no hay cambios sin guardar y el servidor acaba de responder con la aplicación (`src/platform/preloadRecovery.ts`; `testPreloadRecovery` y `e2e/12-offline-preload.spec.ts`).

## Diferencias de interfaz

| Escritorio | Web |
| --- | --- |
| Botón de actualizaciones del dock y `UpdateModal` | No se muestran. |
| Aviso 426 «Actualiza SolarSim»: buscar actualización | «Hay una versión más reciente disponible en el servidor. Recarga la página para continuar.» y «Recargar página». |
| Panel del MCP local en Ajustes → Agentes | Oculto (el MCP remoto sigue). |
| Pegar archivos copiados en el gestor de archivos | Solo lo que entrega el navegador. |

## Puerta de acceso (`AccessGate`)

La misma puerta en escritorio y web (`src/features/session/components/AccessGate.tsx`). `PlatformShell` (alrededor de App en `src/main.tsx`) la muestra si `shouldShowAccessGate(syncSettings, accessBootstrap, { qaFixture })` (`src/features/session/accessGate.ts`): sin `currentUser`, con cuenta pero sin la primera configuración terminada, o con una contraseña temporal sin cambiar (haya token o no). Las pantallas (`accessGateStage`) son inicio de sesión, cuenta suspendida, cambio de contraseña, volver a entrar con la temporal pendiente y descarga. Nunca en las páginas de QA (`/scripts/qa/fixtures/` o `window.__SOLARSIM_QA_FIXTURE__`), que montan App directamente; esa excepción solo existe en compilaciones de desarrollo/QA (`qaFixturesAllowedInBuild`: servidor de Vite o `vite build --mode qa`). En `build:web` de producción la ruta recibe el SPA por el fallback del servidor y en Electron empaquetado no hay fixtures: ahí la puerta aparece igual. Una sesión expirada (`reauth_required`) con la configuración ya hecha y sin cambio de contraseña pendiente NO muestra la puerta: la sigue atendiendo `ReauthDialog` y lo local sigue usable.

- **Inicio de sesión.** Solo cuentas existentes por `loginUser`: misma organización, rol (ADMIN, EDITOR, LECTOR), política y proyectos. Entrar no asigna nada local a la organización ([importación](#propuestas-de-este-equipo-sin-cuenta)). No hay registro público en el cliente: la puerta dice, discreta, «¿No tienes cuenta u olvidaste la contraseña? Pídesela a un administrador de Electsun.» Sin conexión y sin configuración previa queda bloqueada con «Sin conexión: la primera configuración necesita internet».
- **Marcador de configuración** (`accessBootstrap` en el mismo blob persistido): `{ scope, status: 'pending' | 'done', completedAt, completedSteps, doneScopes? }`. Al hidratar un estado anterior sin marcador, una cuenta recordada pasa a `done` (quien ya usaba la app no repite nada), y los espacios de otras organizaciones que ese estado tenía archivados quedan en `doneScopes`. El marcador vale solo para su ámbito (servidor + organización): la puerta exige que `scope` coincida con el espacio activo, `setSyncSettings` y una cuenta que el servidor movió de organización lo cambian al espacio nuevo, y la hidratación no conserva como completo uno de otro ámbito con usuario recordado. Iniciar sesión en el mismo ámbito conserva el marcador; en otro ya configurado en este equipo (`doneScopes`: volver a otra organización, o cerrar sesión, entrar con otra cuenta y volver) vuelve `done` sin repetir la descarga, también sin conexión; en uno nuevo empieza `pending`. Si el `/me` del paso «Cuenta» trae la cuenta en otra organización, el arranque en curso termina `stale`, suelta su vista y la puerta relanza para el espacio nuevo. Solo pasa a `done` después de que el guardado en disco se confirme (`flushPersistedState`); si falla (cuota llena) la puerta lo dice y no lo marca.
- **Descarga inicial por pasos** (`runAccessBootstrap`, `src/features/session/accessBootstrap.ts`), en orden y con el transporte por inactividad de la descarga completa: cuenta (`/api/auth/me` y `/api/bootstrap`, que trae de una vez la ficha, las funciones y la empresa; si la API no la tiene, cada paso usa su ruta), funciones de la organización, empresa y marca, carpetas, clientes, propuestas (descarga completa: primero «Descargando propuestas… X MB» por bytes mientras llega el cuerpo, con barra determinada si hay `Content-Length` sin comprimir o indeterminada con el acumulado si no; después «Propuestas 41 de 68»), cotizaciones, plantillas con firmas y sellos, catálogo y tarifas. La validación de sesión tras hidratar no corre mientras el arranque de ese espacio esté pendiente, y dos consultas de funciones a la vez comparten la petición. Cada paso hecho queda en `completedSteps`; «Reintentar» sigue desde el paso fallido. El error de cada paso sale por `networkErrorMessage`. «Cerrar sesión» siempre está disponible; «Cancelar y cerrar sesión» aborta las peticiones en vuelo (`AbortController`), incluidas las imágenes `asset:sha256:` de las propuestas, y no pide ninguna más. Accesibilidad: el foco va al título al cambiar de pantalla, al fallar y tras «Reintentar»; el avance y el final se anuncian en una región `aria-live="polite"`; en el móvil las zonas táctiles miden 44 px (48 px «Entrar»). Una respuesta de una sesión anterior (otra cuenta, otro inicio) se descarta: ver «Vigencia».
- **Vigencia: qué se comprueba antes de escribir.** Cada paso vuelve a comprobar cuenta, espacio (servidor + organización) y cerrojo de pestaña después de su última espera y justo antes de tocar el store, no solo al llegar la respuesta: también tras esperas internas (el hash de la imagen de una firma o sello, la lectura de un adjunto). Vale para carpetas, clientes, propuestas, cotizaciones, plantillas y firmas, catálogo, tarifas, empresa, funciones, cuenta y precios, en la primera configuración y en la sincronización normal (esta, sin la comprobación del cerrojo). Si `/api/auth/me` mueve la cuenta a otra organización sin cerrar la sesión, lo que estaba en vuelo del espacio anterior también se descarta, y la sincronización general que corría queda invalidada con su indicador suelto: la del espacio nuevo puede empezar y la vieja no escribe al terminar. Una petición de funciones o de tarifas que se descarta (cambio de sesión o cerrojo perdido) también suelta su indicador, salvo que otra más reciente ya sea la dueña. El token de una subida (imagen de firma o sello, adjunto de cotización, anexo manual) se lee después de calcular su hash, y la subida no sale si entretanto hubo otro inicio de sesión, aunque sea de la misma cuenta; la renovación normal del token no la detiene. Lo que ya salió por la red no se puede recoger: solo se ignora su respuesta. El estado de la clave de IA vive solo en memoria y se descarta por cuenta y espacio, sin mirar el cerrojo.
- **Todas las colecciones son pasos críticos**, con o sin sincronización automática. Con ella apagada nadie más las descargaría, y un paso diferido no sirve para eso: vive en memoria, se rinde a los tres intentos y se pierde al cerrar la app. Las carpetas van antes que las propuestas para que `hideFromGeneral` valga desde la primera vista. Una API sin cotizaciones o sin biblioteca (404) no bloquea.
- **Solo descarga** (`pullOnly` en `CollectionSyncOptions`, `src/services/syncService.ts`): la primera configuración no sube nada de este equipo (carpetas, clientes, cotizaciones, plantillas, firmas, catálogo ni precios) ni cambia `autoSyncEnabled`. Lo pendiente sigue en su cola y sus conflictos no impiden entrar; se sube o se resuelve en la sincronización normal (automática o con el botón).
- **Editado aquí y borrado en el servidor.** La descarga no descarta cambios sin enviar: carpetas, clientes, cotizaciones, plantillas, firmas, propuestas y equipos quedan en conflicto de borrado, con su contenido, y el id borrado no se vuelve a publicar. Una carpeta queda con `folderChanges[id].serverDeleted` y el dock ofrece «Descartar mi copia» o «Conservar como carpeta nueva» (otro id, pendiente de subir). El borrado confirmado manda sobre una copia del servidor recibida antes (por ejemplo, la de un conflicto de versión de una plantilla o firma): esa copia deja de ofrecerse. Las propuestas que estaban dentro se conservan y quedan sin carpeta: la API ya las sacó al borrarla, y un enlace a una carpeta borrada haría rechazar su envío (`invalid_folder`). No se retienen mientras dura el conflicto ni se mueven solas a la carpeta nueva. Mientras no se resuelve, esa carpeta no es destino para mover propuestas ni cotizaciones, y al resolver se quitan los enlaces que hubieran quedado a su id. Es el mismo código en la sincronización normal.
- **Conflicto de carpeta de otra cuenta del equipo.** Al cambiar de cuenta se aparta con el resto de sus pendientes ([otra cuenta en el mismo equipo](#otra-cuenta-en-el-mismo-equipo)) y las demás no lo ven. Lo que sigue vale para el que una versión anterior dejó en el espacio común. Se guarda para su dueño: las demás cuentas no pueden editarla, eliminarla ni resolverla (lo impide el store; en los dos docks y en la lista de carpetas un ⓘ con el motivo sustituye a los controles). Si esa cuenta no vuelve (suspendida o borrada), un ADMIN tiene junto al ⓘ «Descartar los cambios de otra cuenta» (`resolveFolderConflict(id, 'discard_foreign')`), con una confirmación que nombra la carpeta: se pierde la edición pendiente de la otra cuenta y queda lo del servidor (su versión, o ninguna carpeta si allí se borró); las propuestas se conservan. **Límite:** la protección es solo de carpetas ya en conflicto. Una edición de carpeta pendiente de otra cuenta todavía sin conflicto, o el conflicto de un cliente o una cotización de otra cuenta, sí se sustituyen si esta cuenta edita o elimina el mismo registro.
- **Propuestas retenidas por su carpeta** (`folderHold`, `src/utils/folderConflicts.ts`). Una propuesta espera solo si el servidor aún no tiene su carpeta (alta sin subir) o si hay un borrado de esa carpeta en cola; una edición o un conflicto de versión de la carpeta, propio o de otra cuenta, no la retiene. Si el alta de otra cuenta ya llegó al servidor y se perdió su recibo, la descarga lo reconoce. Con alguna retenida, `syncProjectsWithServer` devuelve `success: false` y dice cuántas se quedaron sin subir y por qué, y la salida: entrar con esa cuenta o mover la propuesta a otra carpeta. Lo retenido por otra cuenta no relanza la sincronización automática (nada de esta sesión puede soltarlo); se vuelve a mirar en el siguiente latido. Tampoco la relanza una cuenta de solo lectura. Como la sincronización automática no enseña su mensaje, lo retenido por otra cuenta se dice también encima de las carpetas, en los dos docks.
- **Una variante espera a su original** (`uploadHolds`, `src/store/sync/proposalHold.ts`; `testProposalUploadOrder`). La API rechaza un enlace a una propuesta que no tiene (`invalid_proposal_link`), y ese rechazo no abre ningún diálogo. Por eso una variante no se envía mientras su original siga sin llegar al servidor: si lo retiene su carpeta, espera por el mismo motivo y cuenta en el mismo aviso; si está en conflicto sin copia del servidor, queda pendiente («su propuesta original no se ha podido subir») y no relanza la sincronización automática; si cambió de id en un lote anterior, va en la pasada de reenvío. Un original que el servidor ya tiene, fuera de la papelera, no retiene nada. Si una pasada no sube nada, ni lo que espera a su original ni lo que ella misma devolvió a la cola relanza la sincronización automática.
- **Variante nueva con el original en la papelera.** La API solo admite ese enlace en una variante que ya lo tenía guardado, así que una nueva (o una variante nueva de otra ya subida que cuelga de él) no se envía: queda pendiente, la sincronización lo dice («su propuesta original está en la papelera») y no relanza la automática. Sale en la primera sincronización tras restaurar el original, aquí o en otro equipo, también si ya había quedado en conflicto. Si el original se borró en el servidor y aquí tiene cambios sin enviar, espera a que se resuelva ese conflicto.
- **Enlaces que ninguna espera arregla** (`releaseBrokenLinks`, antes de formar los lotes). Solo en altas que el servidor nunca confirmó; la propuesta sube como independiente, con su contenido y su color de grupo. (1) Un ciclo (A variante de B y B de A, más largo o consigo misma), que la API rechaza siempre: se suelta solo el enlace de la más antigua, que queda como original. (2) Un original eliminado definitivamente, propio o de la variante ya subida de la que cuelga: se suelta cuando el borrado está confirmado (con la descarga al día, no está aquí ni en la cola de borrados). Es el mismo criterio que al restaurar un archivo o importar: un enlace sin destino se quita, el documento no se pierde.
- **Lo que una sincronización devuelve a la cola** (`settleLocalImport`: otro id, un enlace suelto) se reenvía en ella, una sola vez. Si después aún queda algo, no se da por completada. Puede pasar con más de 100 propuestas de otra organización y una variante en un lote posterior al de su original: termina en la siguiente.
- **Altas en conflicto sin diálogo.** Una propuesta nunca confirmada y rechazada sin copia del servidor se vuelve a enviar una vez por ejecución de la app, y otra cada vez que cambia su original (al restaurarlo, por ejemplo): así salen las variantes y las restauradas que dejó atascadas una versión anterior. **Límite:** si la API la rechaza otra vez (un cliente o un seguimiento inválidos), sigue en conflicto.
- **Plantillas y firmas: copia del servidor y borrados.** Con un conflicto abierto, la copia que ofrece «Usar la del servidor» se pone al día con cada versión mayor que llega, y al aceptarla la siguiente descarga es completa. Un borrado rechazado sale de la cola cuando el registro desaparece del servidor por otra vía. Cada registro pendiente cuenta una sola vez en el mensaje.
- **Cursor de cotizaciones.** No avanza si llegó la copia de una con cambios sin enviar: la siguiente sincronización la vuelve a recibir para reconocer un recibo perdido.
- **Pasos diferidos**, ya con la app abierta, con reintento y también sin subir nada: precios genéricos y estado de la clave de IA. Si se agotan los intentos, los precios vuelven con la siguiente sincronización (con la automática apagada, al pulsar «Sincronizar») y la clave al abrir la app.
- **Imágenes de firmas, sellos y logos de cotización.** Se descargan los registros; la imagen (`asset:sha256:`) se pide la primera vez que se muestra, como siempre, así que esa primera vez necesita conexión.
- **Propuestas sin cuenta.** Si el espacio `local` guardado (activo o archivado en `organizationWorkspaces.local`) tiene propuestas, la tarjeta de inicio de sesión muestra «Tienes N propuestas guardadas en este equipo sin cuenta · Exportar copia (.json)», que descarga esas propuestas y sus clientes locales con el formato de respaldo de siempre (`type: 'projects_backup'`, el que acepta el importador). Incluye también las cotizaciones. Con sesión siguen en el archivo `local` y se ofrece [importarlas](#propuestas-de-este-equipo-sin-cuenta) (`src/features/session/localWorkspaceBackup.ts`).
- **426.** «Actualiza SolarSim» dentro de la puerta; en escritorio con la búsqueda de actualización (`UpdateModal`), en web con «Recargar página».
- **Web.** Solo la pestaña con el cerrojo de escritura descarga; las demás esperan. La propiedad se comprueba entre pasos y antes de cada escritura: si otra pestaña roba el cerrojo, esta aborta lo que tenía en vuelo, no aplica lo que llegue, no corre ningún paso posterior (el catálogo no sube cambios pendientes) y lo dice como «Otra pestaña tiene el control», nunca como «sin espacio».
- **MCP local (Electron).** Al desmontarse App (cerrar sesión vuelve a la puerta), el renderer avisa a main (`mcp:renderer-not-ready`) y las llamadas responden `renderer_not_ready` al instante en vez de agotar el tiempo de espera. Lo mismo con el [cambio obligatorio de contraseña](#cambio-obligatorio-de-contraseña), aunque ahí App siga montada; al cambiarla se vuelve a anunciar.
- En PC es una tarjeta centrada; en el móvil ocupa `100dvh` con las zonas seguras. Respeta el modo claro u oscuro. Las aclaraciones van en ⓘ; solo los errores reales usan color de error.
- **Cerrar sesión** vuelve a la puerta sin borrar el espacio de la organización (se archiva); volver a entrar con la misma cuenta no repite la descarga. Con cambios sin sincronizar, primero [pregunta](#cerrar-sesión-con-cambios-sin-sincronizar).
- La API tiene cerrado `/api/auth/register` (403 `registration_disabled`); el cliente no lo llama.

### Cambio obligatorio de contraseña

Una cuenta con contraseña temporal (`currentUser.mustChangePassword`) ve «Crea tu nueva contraseña» antes de descargar nada (`PasswordChangeCard`). `changePassword` llama a `POST /api/auth/password`, sustituye el token por el devuelto y la descarga sigue.

- **La temporal no se guarda.** Vive en una variable del slice, nunca en el estado ni en disco, y se olvida al cambiarla, al cerrar sesión, al cambiar de sesión o si el servidor la rechaza. Recién tecleada no se vuelve a pedir; tras recargar, o si el aviso llega con la app abierta, la tarjeta pide «Contraseña temporal».
- **Con la app abierta.** Un 403 `password_change_required` de cualquier ruta muestra el mismo paso encima (`PasswordOverlay`, diálogo nativo que no se cierra con Escape). App sigue montada y la época de sesión no cambia: los borradores siguen donde estaban y los cambios locales, en su cola.
- **Mientras tanto nada actúa por la persona.** `accessHold` (`src/features/session/accessGate.ts`; también con la cuenta suspendida) lo comprueban el puente MCP, todas las entradas de las herramientas de agentes (leer, escribir, confirmar, deshacer y las que ya estaban en marcha), el asistente (corta el turno, devuelve la cola al compositor y no envía) y el acceso a la IA, también con la clave del dispositivo. El transporte retiene además toda petición con ese token que no sea `/api/auth/*`, a la API o al visor (`credentialOnHold`: responde el mismo 403 sin salir a la red). Los atajos de App no reciben el teclado.
- **Respuestas tardías.** Cambiar la contraseña sube la generación de la credencial (`credentialsGeneration` en `syncAuthSlice.ts`), no la época: una respuesta de `/me`, de la ficha o de un cambio de organización que salió con la anterior se descarta, sea correcta o un rechazo. Un rechazo que llega mientras el cambio espera respuesta se aplaza y solo cierra la sesión si el cambio no se confirma.
- **Credencial rechazada antes de cambiarla.** La restricción depende solo de `mustChangePassword` (`passwordChangePending`), no del token. Si la API lo rechaza a medias (`credentials_changed`, caducidad), la puerta pide «Vuelve a iniciar sesión» (`TemporarySignInCard`) con esa misma cuenta, `accessHold` sigue puesto y `ReauthDialog`, que deja continuar sin conexión, no se abre. Vale igual tras reiniciar sin red y en otra pestaña: la marca se escribe en disco en cuanto se conoce. Se sale entrando de nuevo y cambiándola (o entrando con la propia, si ya se cambió en otro equipo). «Cerrar sesión» lleva a la puerta normal, donde otra cuenta entra como siempre. Como en cualquier rechazo de sesión, cambia la época: lo guardado y lo pendiente se conservan, pero lo escrito a medias en una ventana o en el compositor del asistente se descarta.
- **Restablecida por un ADMIN.** El servidor invalida antes el token (`credentials_changed`), así que el camino habitual es `ReauthDialog` → entrar con la temporal → este paso.
- **Reglas y errores.** Las de la API: entre 8 y 256 caracteres y distinta de la temporal. Los errores se muestran en español por `code`, en su campo y con el foco. El 429 pide esperar (en otro origen `Retry-After` no es legible y se dice «unos minutos»). Sin conexión no se puede cambiar: se dice y queda «Cerrar sesión».

## Última cuenta conocida

`knownAccount` guarda en el espacio la ficha de la cuenta (`account` de `/api/bootstrap`, o `/api/me/profile` después: nombre, rol, teléfono, cargo, versión). Sin red da la identidad, el rol de la interfaz (un LECTOR sigue en solo lectura aunque no haya token) y los datos del consultor. Solo vale si su `id` es el de `currentUser`, y una `version` menor nunca pisa una mayor. Una API sin esas rutas sigue funcionando con los datos del inicio de sesión.

Qué pasa según lo que responda el servidor:

| Respuesta | Estado | Datos de la organización |
| --- | --- | --- |
| Sin red, tiempo agotado, 5xx, 429, o un 403 de una ruta de datos | Nada cambia | Abiertos |
| `/me` o `/refresh` con 401 (`session_expired`, `credentials_changed` o sin `code`) o con un 403 sin uno de los códigos de la fila siguiente (proxy, portal cautivo) | Sesión caducada (`reauth_required`) | Con la contraseña temporal sin cambiar, [cerrados](#cambio-obligatorio-de-contraseña). Si no, abiertos: se trabaja en local, los pendientes se conservan y `ReauthDialog` pide volver a entrar (si se descartó sin red, otra vez al reconectar) |
| 403 `account_disabled` u `organization_retired` en `/me`, `/refresh` o al iniciar sesión con el correo de la cuenta recordada | Cuenta suspendida (`accessBlock`) | Cerrados: el espacio se archiva entero y la puerta muestra «Tu cuenta está suspendida» |

**Suspendida** exige esa respuesta explícita: estar sin conexión nunca bloquea. No se borra nada del espacio (solo la caché de anexos descargados) y `accessBlock` se escribe en disco en el momento, así que reiniciar o quedarse sin red no lo salta. Lo quita cualquier inicio de sesión correcto; si es la misma cuenta, recupera el espacio y sube sus pendientes. Es un bloqueo de la interfaz: los datos archivados siguen en el disco sin cifrar.

## Cerrar sesión con cambios sin sincronizar

`requestSignOut` cuenta lo que el servidor no confirmó (`pendingChanges`: propuestas, clientes, cotizaciones, plantillas y firmas, carpetas, equipos, precios y anexos; un conflicto cuenta, una propuesta `local_only` no). Con cero cierra directo; si no, `SignOutDialog` dice cuántos hay y ofrece:

- **Sincronizar y salir** (solo si se puede salir a la nube y la cuenta puede escribir; si no, se dice por qué). Cierra únicamente cuando no queda ninguno; si falla, explica cuántos quedan y sigue dentro.
- **Salir y conservarlos en este equipo.** Escribe en disco antes de cerrar; si no se puede guardar, no cierra. Se suben al volver a entrar con la misma cuenta.
- **Cancelar.**

Siempre se vuelve a la puerta, y la siguiente entrada empieza en el panel.

### Otra cuenta en el mismo equipo

Lo sincronizado de la organización se comparte; lo pendiente es de quien lo hizo, porque el servidor registra como autor a quien lo sube. Al cambiar de cuenta dentro de la misma organización (`changeSession`, `src/store/sync/accountHandover.ts`):

1. Los pendientes de la cuenta anterior se apartan en `accountPending["servidor|organización|cuenta"]`, con sus conflictos e historial. Con ellos van sus precios en cola (`pricePending`) y los de propuesta aún sin enviar (`proposalPriceLive`). La otra cuenta no los ve, no los cuenta y no los sube.
2. Los cursores de descarga se reinician para que la cuenta nueva reciba la versión del servidor de esos registros.
3. Cuando la dueña vuelve a entrar, recupera sus pendientes y se suben.

**Anexos PDF sin subir.** Su propuesta puede estar ya sincronizada, así que no se apartan: se ven con ella y se exportan. Lo que se guarda es de quién son (`ownerId` en el registro de anexos, `manualAnnexRegistry.ts`):

- Lo anota cada pasada de la cola y, al cambiar de cuenta, el relevo: todo anexo manual de ese espacio que espere subir y no tenga dueño pasa a ser de la cuenta que sale, también si nunca se llegó a intentar.
- La otra cuenta no lo sube, no lo cuenta al salir y no puede reintentarlo; lo ve como «Pendiente de otra cuenta». Cada 10 minutos consulta si el servidor ya lo tiene (subido desde otro equipo), y lo suyo va siempre delante. Al volver la dueña, se sube a su nombre.
- Si los bytes no están en este equipo, es un «Falta en este equipo» normal, y quien lo vuelve a adjuntar pasa a ser su dueño.
- **Instalaciones que actualizan.** Un registro sin dueño es de la cuenta que trabajaba en el espacio. Si el espacio lo archivó una versión anterior y tampoco lo dice, lo sube quien entre primero, igual que el resto de sus pendientes. El PDF no se borra en ningún caso.
- **Límite.** El dueño es del anexo en esa propuesta. Si otra cuenta la duplica, el PDF de la copia se sube a nombre de quien duplicó.
- Lo vigila `testManualAnnexHandover`.

Un espacio archivado por una versión anterior no dice de quién son sus pendientes: se queda como estaba y los recibe quien entre primero.

Al unir espacios del [mismo servidor escrito de otra forma](#runtime-srcplatformruntimets) (`unifyEquivalentScopes`, `src/store/persistence/equivalentServerScopes.ts`) se conserva esa propiedad: si los espacios son de cuentas distintas, lo pendiente de cada una se aparta antes de fusionar; dos parcelas de la misma cuenta se unen con las reglas de `workspaceMerge.ts` (lo distinto con el mismo id queda como «(copia local)»), y lo de la cuenta de la sesión vuelve a su espacio en ese arranque, igual que lo de la dueña de cada espacio archivado. Los precios en cola siguen a su documento: si el equipo o la propuesta de la parcela queda como copia, su precio pasa a apuntar a la copia con el id derivado de siempre, y repetir la unión no cambia nada. Si uno de los espacios no dice de quién es y trae pendientes, el resultado queda sin dueño: esos los recibe quien entre primero y los de las cuentas conocidas quedan apartados.

## Propuestas de este equipo sin cuenta

Hasta 2.18 se podía trabajar sin sesión. Ese trabajo queda en `organizationWorkspaces.local` y, al terminar la primera configuración, `LocalImportDialog` ofrece **una vez por instalación y destino** «Importar N propuestas locales a Electsun». Igual en escritorio y en web; en web «este equipo» es el almacenamiento de ese navegador y solo importa la pestaña con el cerrojo de escritura.

- **Aceptar** copia al espacio de Electsun lo que falte, pendiente de sincronizar, a nombre de quien importa. **No importar** (o Escape) lo deja archivado. En los dos casos el original no se toca y no se vuelve a preguntar, tampoco a otra cuenta: en Ajustes → Respaldo y exportación, «Guardado en este equipo sin cuenta» permite importarlo después y exportarlo siempre. La decisión vive en `localImport` (`undecided`, `accepted`, `declined`), fuera de los espacios.
- **Solo a un destino confirmado.** Hace falta que la API haya confirmado la cuenta en la organización principal (la ficha de `/api/bootstrap` o `/api/me/profile`, `knownAccount`, que se guarda con el espacio y vale después sin conexión). Una sesión recordada de una organización retirada nunca la tiene: no se ofrece ni se gasta nada. La decisión y los ids importados llevan su destino (`scope`, `servidor|organización`); tomados para otro espacio no cuentan, y se vuelve a ofrecer.
- **LECTOR** no puede importar: se le explica una vez por cuenta, no gasta la oferta y los datos siguen para una cuenta que pueda editar.
- **Ajustes dice dónde está cada cosa** (`localArchiveStatus`): «ya en Electsun» solo si el servidor lo confirmó; si no, «pendiente de subir», «pendiente de subir con la cuenta de X» o «falta verificar tu cuenta con Electsun». Lo que otra cuenta importó y dejó sin subir (`accountPending`) lo puede importar cualquier cuenta con escritura; al volver la primera, su copia intacta cede.

Reglas de la copia (`importLocalWorkspace`, `src/store/sync/localImport.ts`, puro; las vigilan `testLocalImport`, `testLocalImportRecovery` (contra un servidor sintético con las comprobaciones de la API) y `e2e/11-local-import.spec.ts`):

- **Cada registro conserva su id.** Por eso repetirla no duplica: lo que ya está en Electsun, en su papelera o en la cola de borrados no se copia. Si el servidor ya lo tenía y aquí no se sabía, la copia intacta cede (`settleLocalImport`) sea cual sea el motivo del rechazo: queda la versión del servidor, y lo borrado definitivamente no vuelve. Si alguien editó la copia antes de saberlo, es un conflicto normal.
- **Un id que ya es de otra organización** (`organization_mismatch`) no se puede comparar con nada: la propuesta o el equipo recibe un id nuevo, calculado del destino y del anterior, y todo lo que lo nombra lo sigue (`localImportForeign.ts`). Repetir la importación, aquí o en otro equipo, da el mismo. Las propuestas restauradas de un `.json` siguen la misma regla; la que el servidor ya confirmó nunca cambia de id.
- **Seguimiento comercial.** El responsable pasa a ser quien importa. La API no guarda nombres sueltos, así que el responsable y quien registró cada reporte se escriben en su nota antes de subir (`localImportCommercial.ts`).
- **Propuestas antiguas.** Las anteriores a 2.7.1 se pasan a grupos de equipos al leer el archivo y al importar, para que sus equipos se enlacen o se copien.
- **Copias y decisión en una sola escritura a disco.** Un cierre a mitad deja las dos o ninguna. Sin sitio, se deshace y se dice.
- **Ninguna referencia sin destino.** Se copian solo las carpetas y equipos en uso; con una carpeta compartida del mismo nombre, o un cliente del mismo RNC, se usa el de Electsun. El enlace a algo que no existe en el destino se suelta.
- **Equipos que chocan.** El de Electsun gana y los precios escritos en la propuesta no cambian. Es el mismo si coinciden id y tipo, y además nombre o tamaño; o nombre y tamaño. Un id igual de otro equipo recibe uno nuevo, siempre el mismo; un homónimo de otro tamaño entra como «(copia local)»; uno quitado del catálogo no vuelve y la propuesta conserva su modelo escrito.
- **Emisor.** «Mi empresa» sin configurar pasa a seguir a Electsun. Los nombres y contactos propios ya impresos en una propuesta se conservan.
- **Cotizaciones** entran como borrador sin número (lo asigna la API), con sus plantillas y firmas, que no desplazan a las predeterminadas. Cada una conserva la firma que imprimía aquí (la fijada al emitirla vuelve a la biblioteca si ya no estaba) o queda sin firma: nunca estrena la predeterminada de otra persona. Con un emisor propio tampoco sale con el sello de Electsun: si el suyo no es el mismo, queda sin sello. Las anuladas y la papelera no se copian.
- **Cantidades.** Las propuestas se envían por lotes de 100 (u 8 millones de caracteres), originales antes que variantes (`projectPushBatches.ts`). Sin conexión quedan pendientes.
- **No se copian** los registros de precio genérico ni los equipos sin usar. Los números `SP-…` impresos se conservan y pueden coincidir con otros de la organización.

### Copia exportada (`.json`)

«Exportar copia (.json)» (la puerta, la oferta y Ajustes) descarga lo guardado sin cuenta; «Importar Copia de Seguridad» lo restaura (`testLocalBackupRestore`).

| Lleva | No lleva |
| --- | --- |
| Propuestas, con su contenido completo y los equipos y precios escritos en ellas | Las de la papelera y el historial de versiones |
| Enlace de cada variante con su original, si las dos van | Catálogo de equipos, ofertas y registros de precio |
| Clientes y cotizaciones | Biblioteca de firmas y plantillas |
| Carpetas que usan esas propuestas y cotizaciones | Archivos PDF adjuntos: hay que volver a adjuntarlos en otro equipo |

Al restaurar:

- Los clientes y las carpetas entran aunque no haya cotizaciones, con las reglas de la importación: el mismo RNC o una carpeta compartida del mismo nombre es la de Electsun. Una propuesta suelta el cliente o la carpeta que no existe ni en el archivo ni en el destino; vale para cualquier `.json` que se importe.
- Un archivo exportado desde otra organización (una retirada, por ejemplo) también sube: sus propuestas cambian de id al enviarlas y conservan los enlaces entre variantes y los del cliente y la carpeta que existan aquí.
- Las propuestas entran como copias: el estado comercial y los seguimientos empiezan de nuevo, como al duplicar, y el número `SP-…` se conserva.
- Las cotizaciones entran como borrador sin número y siguen a su propuesta aunque entre con otro id. La firma fijada en una emitida vuelve a la biblioteca; la de un borrador se vuelve a elegir.
- Si hay que resolver un choque, todo espera a la respuesta y cancelar no importa nada. El aviso dice cuántos clientes y cotizaciones entraron, cuántos ya estaban y cuántos no se pudieron leer.
- LECTOR restaura solo las propuestas, en este equipo, y se le dice.

## Almacenamiento en el navegador (`src/platform/webStorageGuard.ts`)

- **Cuota llena.** `deferredStorage.ts` captura `QuotaExceededError` (también el de Firefox) y lo convierte en un aviso visible (`StorageQuotaNotice`). Lo no guardado se reintenta en la siguiente escritura; otros errores no se tapan. El límite es del navegador (~5 millones de caracteres por sitio), no del disco: nada que crezca con el uso puede guardar imágenes en línea ni ir sin tope ([registro del asistente](AGENT_TOOLS.md#permisos)).
- **Pestaña única.** En web solo escribe la pestaña con el cerrojo `solarsim-web-writer` (`navigator.locks`, `ifAvailable`). Otra pestaña muestra «SolarSim está abierto en otra pestaña» y no persiste nada. «Usar en esta pestaña» recarga (lee lo último guardado) y toma el cerrojo con `steal`; la pestaña anterior deja de guardar. Sin Web Locks no se bloquea nada.
- **Almacenamiento persistente.** Con sesión se pide `navigator.storage.persist()`, best-effort.

## Pruebas

Sesión: `testPasswordChangeGate`, `testPasswordGateAgents` (la puerta para agentes, asistente y red), `testPasswordGateTokenLost` (credencial rechazada antes de cambiar la temporal, arranque en frío y relevo), `testPasswordGateQuotationSync` (cotizaciones y plantillas a medio subir), `testPasswordChangeStaleResponses`, `testAccountHandover` y `testEquivalentAccountPending`. Plataforma: `testPlatformRuntime`, `testWebStorageSafety`, `testAccessGate`, `testBootstrapPull` y `testUpgradeFrom2171` (`npm test -- Platform WebStorage AccessGate BootstrapPull UpgradeFrom2171`); en Playwright, `e2e/01-…`, `e2e/08-access-gate-bootstrap.spec.ts`, `e2e/09-folder-conflicts.spec.ts` y `e2e/10-password-and-sign-out.spec.ts`.
