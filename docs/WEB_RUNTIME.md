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

La misma puerta en escritorio y web (`src/features/session/components/AccessGate.tsx`). `PlatformShell` (alrededor de App en `src/main.tsx`) la muestra si `shouldShowAccessGate(syncSettings, accessBootstrap, { qaFixture })` (`src/features/session/accessGate.ts`): sin `currentUser`, o con cuenta pero sin la primera configuración terminada. Nunca en las páginas de QA (`/scripts/qa/fixtures/` o `window.__SOLARSIM_QA_FIXTURE__`), que montan App directamente. Una sesión expirada (`reauth_required`) con la configuración ya hecha NO muestra la puerta: la sigue atendiendo `ReauthDialog` y lo local sigue usable.

- **Inicio de sesión.** Solo cuentas existentes por `loginUser`: misma organización, rol (ADMIN, EDITOR, LECTOR), política y proyectos. Las propuestas y clientes locales no se asignan a la organización. No hay registro público en el cliente: la puerta dice, discreta, «¿No tienes cuenta u olvidaste la contraseña? Pídesela a un administrador de Electsun.» Sin conexión y sin configuración previa queda bloqueada con «Sin conexión: la primera configuración necesita internet».
- **Marcador de configuración** (`accessBootstrap` en el mismo blob persistido): `{ scope, status: 'pending' | 'done', completedAt, completedSteps }`. Al hidratar un estado anterior sin marcador, una cuenta recordada pasa a `done` (quien ya usaba la app no repite nada). Iniciar sesión en el mismo ámbito (servidor + organización) conserva el marcador; en otro, empieza `pending`. Solo pasa a `done` después de que el guardado en disco se confirme (`flushPersistedState`); si falla (cuota llena) la puerta lo dice y no lo marca.
- **Descarga inicial por pasos** (`runAccessBootstrap`, `src/features/session/accessBootstrap.ts`), en orden y con el transporte por inactividad de la descarga completa: cuenta (`/api/auth/me`), funciones de la organización, empresa y marca, propuestas (descarga completa con progreso «Propuestas 41 de 68»), catálogo y tarifas. Cada paso hecho queda en `completedSteps`; «Reintentar» sigue desde el paso fallido. El error de cada paso sale por `networkErrorMessage`. «Cerrar sesión» siempre está disponible. Una respuesta de una sesión anterior (otra cuenta, otro inicio) se descarta por la época de sesión.
- **Pasos diferidos**, ya con la app abierta y con reintento: clientes, cotizaciones y biblioteca, observaciones de precio y estado de la clave de IA.
- **426.** «Actualiza SolarSim» dentro de la puerta; en escritorio con la búsqueda de actualización (`UpdateModal`), en web con «Recargar página».
- **Web.** Solo la pestaña con el cerrojo de escritura descarga; las demás esperan.
- En PC es una tarjeta centrada; en el móvil ocupa `100dvh` con las zonas seguras. Respeta el modo claro u oscuro. Las aclaraciones van en ⓘ; solo los errores reales usan color de error.
- **Cerrar sesión** vuelve a la puerta sin borrar el espacio de la organización (se archiva como antes); volver a entrar con la misma cuenta no repite la descarga.
- La API aún acepta `/api/auth/register` hasta su fase; el cliente ya no lo llama.

## Almacenamiento en el navegador (`src/platform/webStorageGuard.ts`)

- **Cuota llena.** `deferredStorage.ts` captura `QuotaExceededError` (también el de Firefox) y lo convierte en un aviso visible (`StorageQuotaNotice`). Lo no guardado se reintenta en la siguiente escritura; otros errores no se tapan. El límite es del navegador (~5 millones de caracteres por sitio), no del disco: nada que crezca con el uso puede guardar imágenes en línea ni ir sin tope ([registro del asistente](AGENT_TOOLS.md#permisos)).
- **Pestaña única.** En web solo escribe la pestaña con el cerrojo `solarsim-web-writer` (`navigator.locks`, `ifAvailable`). Otra pestaña muestra «SolarSim está abierto en otra pestaña» y no persiste nada. «Usar en esta pestaña» recarga (lee lo último guardado) y toma el cerrojo con `steal`; la pestaña anterior deja de guardar. Sin Web Locks no se bloquea nada.
- **Almacenamiento persistente.** Con sesión se pide `navigator.storage.persist()`, best-effort.

## Pruebas

`testPlatformRuntime`, `testWebStorageSafety`, `testAccessGate`, `testBootstrapPull` y `testUpgradeFrom2171` (`npm test -- Platform WebStorage AccessGate BootstrapPull UpgradeFrom2171`); en Playwright, `e2e/01-…` y `e2e/08-access-gate-bootstrap.spec.ts`.
