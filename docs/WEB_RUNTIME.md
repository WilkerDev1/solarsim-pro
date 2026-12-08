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
| `environment` | `staging`, `production`, `development` | `staging` muestra «Entorno de pruebas» en la puerta y no ofrece registro público. |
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

## Puerta de acceso (`WebAccessGate`)

`PlatformShell` (alrededor de App en `src/main.tsx`) la muestra solo si `shouldShowWebAccessGate`: web y sin `currentUser`. Nunca en Electron ni en las páginas de QA (`/scripts/qa/fixtures/` o `window.__SOLARSIM_QA_FIXTURE__`), que montan App directamente. Una sesión expirada (usuario sin token) la sigue atendiendo `ReauthDialog`.

- Entra con una cuenta existente por `loginUser`: misma organización, rol (ADMIN, EDITOR, LECTOR), política y proyectos sincronizados. Las propuestas y clientes locales no se asignan a la organización (lo fija `testWebAccessGate`).
- El enlace secundario crea una organización nueva (`registerUser`) con el texto «Crea una organización nueva independiente; para unirte a una existente pide acceso a su administrador». En staging no se ofrece.
- Los errores llegan ya traducidos por `networkErrorMessage`. En PC es una tarjeta centrada de unos 420 px; en el móvil ocupa `100dvh` con las zonas seguras. Respeta el modo claro u oscuro.

## Almacenamiento en el navegador (`src/platform/webStorageGuard.ts`)

- **Cuota llena.** `deferredStorage.ts` captura `QuotaExceededError` (también el de Firefox) y lo convierte en un aviso visible (`StorageQuotaNotice`). Lo no guardado se reintenta en la siguiente escritura; otros errores no se tapan. El límite es del navegador (~5 millones de caracteres por sitio), no del disco: nada que crezca con el uso puede guardar imágenes en línea ni ir sin tope ([registro del asistente](AGENT_TOOLS.md#permisos)).
- **Pestaña única.** En web solo escribe la pestaña con el cerrojo `solarsim-web-writer` (`navigator.locks`, `ifAvailable`). Otra pestaña muestra «SolarSim está abierto en otra pestaña» y no persiste nada. «Usar en esta pestaña» recarga (lee lo último guardado) y toma el cerrojo con `steal`; la pestaña anterior deja de guardar. Sin Web Locks no se bloquea nada.
- **Almacenamiento persistente.** Con sesión se pide `navigator.storage.persist()`, best-effort.

## Pruebas

`testPlatformRuntime`, `testWebStorageSafety` y `testWebAccessGate` (`npm test -- Platform WebStorage WebAccess`).
