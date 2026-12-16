# ADR 0016: permisos por módulo y bloqueo de propuestas

Estado: aceptado; núcleo compartido (P1), aplicación por módulo (P2, migración 019) y bloqueo (P3) en la API, cliente (P4), gestor de cuentas (P5), herramientas del asistente y del MCP local (P6) y MCP remoto (P8) hechos. Falta la interfaz del bloqueo en el cliente (P7).

## Contexto

Los permisos eran todo o nada por rol (ADMIN, EDITOR, LECTOR; `isWriterRole`, `isReaderRole`, `canWrite`…). Se pide una cuenta que solo trabaje el catálogo y las tarifas, que un ADMIN ajuste por cuenta qué módulos ve o edita cada persona, y que un ADMIN pueda bloquear una propuesta para que nadie más cambie lo cotizado. Muchos chequeos solo bloqueaban a LECTOR: un rol nuevo habría pasado por ellos como escritor.

## Decisión

**Un núcleo puro en `shared/`**, que usan igual la API, el cliente, el Worker y el MCP remoto.

- `shared/permissions.ts`: rol `CATALOGO` (además de ADMIN, EDITOR y LECTOR); módulos `proposals`, `quotations`, `clients`, `catalog`, `tariffs` («Propuestas», «Cotizaciones», «Clientes y proveedores», «Catálogo y proveedores», «Tarifas»); niveles `none`, `view`, `edit` («Sin acceso», «Ver», «Editar»).
- Valores por rol (`ROLE_MODULE_DEFAULTS`): ADMIN y EDITOR, todo Editar; LECTOR, todo Ver; CATALOGO, Catálogo y Tarifas Editar y lo demás Sin acceso.
- Excepciones por cuenta (`ModuleOverrides`), dispersas sobre los valores del rol. `validateModuleOverrides(role, value)` las devuelve sin las entradas iguales al rol y rechaza, con mensaje en español: un rol desconocido, un módulo o nivel desconocido, cualquier excepción a un ADMIN y una combinación que rompa la dependencia.
- **Dependencia**: Propuestas o Cotizaciones ≥ Ver exige Catálogo y Tarifas ≥ Ver. `validateModuleOverrides` la rechaza; `effectivePermissions` además recorta hacia abajo (Propuestas y Cotizaciones a Sin acceso) como red de seguridad, nunca concede.
- `effectivePermissions({ role, overrides?, agentScope? })`: ADMIN, todo Editar sin mirar excepciones; rol desconocido, todo Sin acceso; un token de agente `read` pasa todo Editar a Ver (también para ADMIN).
- `can(subject, module, level = 'view')`: `null` es el modo local y puede todo. Un sujeto con `permissions` (las que manda la API) se toma tal cual, saneado; sin ellas, los valores del rol con sus excepciones.
- `authorizeProposal(subject, action, { lock?, isDeleted? })` decide cada acción sobre una propuesta y devuelve `{ ok: true }` o `{ ok: false, code, message }` con `code` de `PERMISSION_ERROR_CODES` (`module_forbidden`, `admin_only`, `proposal_trashed`, `proposal_locked`, en ese orden de comprobación).

| Acción | Requiere | Bloqueada (no ADMIN) | En papelera |
|---|---|---|---|
| `view`, `export` | Propuestas ≥ Ver | Permitida | Solo `view` |
| `edit` (equipos, precios, consumo, tarifa, finanzas, textos, anexos, `status`) | Propuestas = Editar | `proposal_locked` | `proposal_trashed` |
| `commercial`, `organize`, `duplicate`, `share` | Propuestas = Editar | Permitida | `proposal_trashed` |
| `linkClient` | Propuestas = Editar y Clientes ≥ Ver | Permitida | `proposal_trashed` |
| `createQuotation` | Cotizaciones = Editar y Propuestas ≥ Ver | Permitida | `proposal_trashed` |
| `trash`, `restoreHistory` | Propuestas = Editar | `proposal_locked` | `proposal_trashed` |
| `untrash`, `deletePermanently` | Propuestas = Editar | `proposal_locked` | Permitida |
| `lock` (bloquear y desbloquear) | ADMIN y Propuestas = Editar | (igual) | `proposal_trashed` |

**El bloqueo** (`shared/projectLock.ts`): `ProposalLock { lockedAt, lockedById, lockedByName }`. Lo fija solo un ADMIN y vive en columnas de `projects` (migración 019, fase P2), no en el documento: no se copia al duplicar ni al bifurcar, y restaurar el historial no lo toca. `changesLockedContent(before, after)` compara el contenido del historial (`historyContent`) sin los campos exentos (`LOCK_EXEMPT_FIELDS`: `commercial`, `clientId`, `folderId`, `proposalLink`) y conservando `isDeleted`; sellos, versión, autoría, estado de sincronización y el propio `lock` no cuentan. `lock` es un campo técnico del historial; bloquear y desbloquear dejan entradas propias `locked` y `unlocked` («Propuesta bloqueada», «Propuesta desbloqueada»; un cliente anterior las muestra como «Cambios»).

**Herramientas de agentes**: `shared/agentTools/toolPermissions.ts` da a cada herramienta compartida su `{ module, level, proposalIntent? }`, aparte de `definitions.ts` para no tocar el contrato congelado. `agentToolAllowed(subject, name)` dice si se ofrece; quien la ejecuta comprueba además `authorizeProposal` con el `proposalIntent` sobre la propuesta concreta. En el cliente (P6) lo aplica `src/features/agentTools/toolAccess.ts`: filtra lo que se anuncia, vuelve a comprobar al ejecutar, confirmar y deshacer, y decide sobre la propuesta en un solo punto (`proposalDecision`, que lee `lock` si viene); las herramientas propias del asistente de la app tienen su mapa en `appAssistant/toolPermissions.ts`. El panel del MCP remoto solo ofrece el alcance `write` con Editar en algún módulo y muestra qué módulos alcanzará el token ([AGENT_TOOLS.md](../AGENT_TOOLS.md#permisos-por-módulo-de-la-cuenta)).

**Predicados heredados**: `isWriterRole`, `isAdminRole`, `isReaderRole`, `canWrite` y `canAdminister` siguen igual para ADMIN, EDITOR, LECTOR y VIEWER y quedan `@deprecated` hasta que la fase P7 deje sus llamadas en cero. Con CATALOGO no escriben: no es escritor ni administrador, e `isReaderRole('CATALOGO')` es verdadero, así que un chequeo que solo frena a lectores también lo frena. Desde P2 `ACCOUNT_ROLES` (`shared/accounts.ts`) incluye CATALOGO y `AccountRole` es el de `shared/permissions.ts`; la API trata un rol desconocido como LECTOR.

**En la API (P2, migración 019)**: las excepciones viven en `users.module_permissions` y se leen con el rol en cada petición (`resolveMembership` → `permissions`); cada ruta declara `access` (`server/src/http/access.ts`) y la transacción lo vuelve a comprobar; un nivel insuficiente es 403 `module_forbidden`. Cambiar rol o excepciones sube `users.version` pero no `auth_version`: como todo se relee en cada petición, no hace falta cerrar sesiones ni revocar agentes. Un token de agente `read` conserva el rol CATALOGO (como LECTOR sus valores por rol verían propuestas); emitir uno `write` exige Editar en algún módulo. Tabla de rutas: [permisos por módulo](../DATABASE_AND_API_SPECIFICATION.md#permisos-por-módulo-migración-019).

**Gestor de cuentas** (fase P5): el diálogo «Rol y permisos» y «Crear cuenta» presentan la matriz con `permissionMatrix` (opciones inválidas deshabilitadas con el texto de `validateModuleOverrides`) y envían `permissionOverrides` dispersas a `POST /api/users` y `PATCH /api/users/:id` con CAS; detalle en [COMPANY_CENTER.md](../COMPANY_CENTER.md). El servidor sintético de las pruebas (`src/tests/support/syntheticTeamServer.ts`) ya sigue el contrato de P2: `TeamAccount.permissions` y `permissionOverrides`, CATALOGO aceptado, excepciones inválidas 400 `invalid_account_fields`, conservadas sin la clave y reiniciadas al cambiar de rol.

**Cliente** (fase P4): la sesión (`login`, `/me`, `/refresh`, `/password`) trae `permissions`, que el cliente sanea (`src/features/session/sessionUser.ts`) y guarda en `currentUser`; sin ellos (API anterior) `can()` usa los del rol. Un 403 `module_forbidden` hace que el store vuelva a pedir la sesión (`registerModuleForbiddenListener`, como mucho una vez cada 5 s) y que esa pasada de sincronización deje de enviar. Cada paso de la sincronización y del primer acceso tiene su módulo (`src/store/sync/moduleSync.ts`): sin «Ver» no se pide su ruta (el primer acceso lo marca «Sin acceso»), sin «Editar» solo se descarga. Al perder «Ver» en Propuestas, Cotizaciones o Clientes, `applyModulePermissions` (`src/store/sync/permissionScope.ts`) elimina las copias sincronizadas (con diarios de deshacer, conflictos, actividad del agente, la conversación del asistente y el historial local de enlaces) y aparta lo sin enviar en `restrictedArchive[espacio][cuenta]`: oculto, persistido, nunca enviado, con un aviso del número de cambios; vuelve si esa cuenta recupera el acceso. Editar → Ver no toca la caché. La navegación (dock, cajón móvil, accesos del asistente, `viewAllowed` en `App.tsx`) oculta lo que la cuenta no ve, y sin Propuestas Inicio es un aterrizaje con accesos a Catálogo y Tarifas (`ModuleLanding`). El catálogo y las tarifas no se purgan: solo dejan de sincronizarse.

## Consecuencias

- Una sola tabla de verdad para la API (rutas por módulo, bloqueo en `saveProject`), el cliente (navegación, guardas del store, menús) y los agentes; `testPermissions` la fija con la tabla rol × excepciones × módulo × nivel, cada acción con y sin bloqueo y en papelera, los campos exentos y el mapa de herramientas.
- Despliegue: API con la migración 019 primero, luego cliente y MCP remoto, luego `MIN_CLIENT_VERSION`; solo entonces se crean cuentas CATALOGO, excepciones o bloqueos. Un cliente viejo con una cuenta CATALOGO la vería como LECTOR.
- Confirmado por el usuario (2026-12-16): el `status` técnico queda congelado por el bloqueo; publicar enlace y duplicar piden Propuestas = Editar; mover a carpeta o agrupar sigue permitido bloqueada; Propuestas o Cotizaciones ≥ Ver fuerza Catálogo y Tarifas ≥ Ver.
