# API y base de datos

Contrato de esta rama; requiere cliente y backend coordinados antes de producción. La composición real está en `server/src/app.ts` y las migraciones en `server/src/database/`. No copiar DDL parcial de documentación al servidor.

## Autenticación

JWT de acceso de siete días. Cada solicitud verifica firma y consulta usuario activo, organización y rol actuales. `/api/auth/me` renueva una sesión aún válida mediante X-Renewed-Token; `/api/auth/refresh` admite recuperación solo dentro de `REFRESH_WINDOW_DAYS` días desde iat (30 por defecto; un entero de 1 a 365, otro valor impide arrancar). El cliente reintenta una sola vez ante 401; 403 no provoca renovación. Cuando `/me` o `/refresh` rechazan una sesión dicen por qué con `code`: 403 `account_disabled` (cuenta suspendida) o 401 `credentials_changed` (un cambio o restablecimiento de contraseña, o una suspensión, invalidó el token); sin `code`, token inválido, caducado o de una organización retirada. Una cuenta con contraseña temporal recibe en `/me` y `/refresh` 200 con `user.mustChangePassword: true` y `code: "password_change_required"`, y 403 con ese `code` en todo lo demás ([gestor de cuentas](#gestor-de-cuentas)). VIEWER se normaliza como LECTOR en backend. SolarSim trabaja con [una sola organización](#organización-única): el registro público está cerrado y las cuentas las crea un ADMIN.

### Inicio de sesión

`POST /api/auth/login` (`server/src/modules/auth.ts`) compara primero la contraseña (contra un hash ficticio del mismo costo si el correo no existe), así que una contraseña incorrecta responde siempre igual: 401 `{error: "Credenciales inválidas", code: "invalid_credentials"}`, exista la cuenta, esté activa o suspendida. Solo la contraseña correcta de una cuenta suspendida recibe 403 `code: "account_disabled"`. La contraseña correcta de una cuenta de una organización retirada (no principal) recibe 403 `code: "organization_retired"`; sin organización principal marcada, 503 `server_not_configured` antes de los límites. Los clientes muestran `error` tal cual (también la 2.17.1).

- **Límite de intentos** (`LOGIN_RATE_LIMITS`, `shared/fixedWindowLimiter.ts`, en memoria y por proceso): 30 intentos fallidos por IP cada 10 min y 8 por correo cada 15 min; 429 `code: "rate_limited"` con `Retry-After`. Primero se comprueban ambos límites sin contar nada (un correo bloqueado no gasta cupo de la IP) y después, sin espera intermedia, se reserva un lugar en cada uno antes de bcrypt (también en ráfagas concurrentes). Solo un fallo (401 o 403) conserva la reserva: un éxito o un error del servidor la devuelve, y el éxito además borra el contador del correo. El cuerpo admite 16 KiB (413) y un correo de más de 254 caracteres es un 400 antes de reservar. La IP sale de `shared/clientIp.ts`: detrás de Caddy o del túnel, sin `TRUSTED_PROXIES` y `CLIENT_IP_HEADER` ([IP del cliente](MCP_REMOTE.md#ip-del-cliente)), todos comparten la IP del proxy y el límite por IP es global.
- **`last_login_at`** (migración 016) se escribe en cada inicio correcto; nunca cambia `users.version` ni `updated_at`.
- **`last_seen_at`** lo escriben `/api/auth/me`, `/api/auth/refresh` y `POST /api/sync/pull` (sesiones, no agentes) como mucho cada 5 minutos (`LAST_SEEN_THROTTLE_MS`); tampoco cambia `version` ni `updated_at`.

JWT_SECRET y DB_PASSWORD son obligatorios, privados y sin fallback conocido. PATCH y DELETE de miembros comparten bloqueo por organización, revalidan al actor después de esperar y preservan un administrador activo.

## Contratos

| Ruta | Permisos y contrato |
| --- | --- |
| GET /api/health | Consulta BD y devuelve 503 si no está disponible. Abierta: no exige versión de cliente. |
| POST /api/auth/login, refresh | Credenciales o token según ruta; sin log de secretos. Inicio de sesión: [reglas](#inicio-de-sesión). Refresh: códigos de reconexión como `/me`. |
| POST /api/auth/password | Cambio de la propia contraseña, también con la temporal. `{currentPassword, newPassword}`: [reglas](#gestor-de-cuentas). |
| POST /api/auth/register | Cerrado: 403 `{error, code:"registration_disabled"}` (`REGISTRATION_DISABLED_BODY`, `shared/accounts.ts`; mismo cuerpo que Caddy) sin leer el cuerpo ni tocar la base. |
| GET /api/auth/me | Usuario actual (con `mustChangePassword`); estado/rol desde BD. Rechazos con `code` de reconexión ([autenticación](#autenticación)). |
| GET/PATCH /api/me/profile | La propia cuenta («Mi cuenta»): `{success, profile}` con `version`, nombre, correo, rol, `phone`, `jobTitle`, `mustChangePassword`, `passwordChangedAt`, `lastLoginAt`. PATCH `{baseVersion, name?, phone?, jobTitle?}` con CAS sobre `users.version` (409 `version_conflict` con `current`); correo y rol solo los cambia un ADMIN. Cualquier rol; nunca tokens de agente. `no-store`. |
| GET /api/bootstrap | Primera descarga de una instalación: `{user, organization:{id,name}, profile:{version,…}, featurePolicy, aiKeys:{status}, minClientVersion, apiVersion, serverTime}` (`BootstrapResponse`, `shared/accounts.ts`). Cualquier rol con sesión; no es ruta de agente. `no-store`. |
| GET/PATCH /api/organization/features | GET autenticado; PATCH ADMIN con `{settings,baseVersion}`. Política `{organizationId,version,settings}` con `settings = {selfConsumptionProjection, netMeteringRegimeSelector, quotations}` (booleanos). Cada versión de cliente gestiona solo sus claves (`featureKeysForClient`, según `X-SolarSim-Client`): `selfConsumptionProjection` antes de `FEATURE_POLICY_V2_CLIENT_VERSION` (o sin encabezado válido); también `netMeteringRegimeSelector` desde esa versión y antes de `FEATURE_POLICY_V3_CLIENT_VERSION` (prerreleases de esta incluidas); las tres desde esta. GET, la respuesta del PATCH y `featurePolicy` de las autorizaciones de publicación devuelven solo esas claves, completadas con su defecto si faltan en la fila. PATCH (rol ADMIN actual en base de datos) exige exactamente las claves de esa versión (`isFeatureSettingsForClient`; 400 con otras, de más o desconocidas, y siempre para clientes anteriores a V2) y las fusiona con la fila guardada (`feature_settings || $1`): las claves que esa versión no conoce se conservan. 409 si cambió. |
| GET /api/organization/ai-key | Siempre la clave de Gemini. Cualquier miembro activo: `{organizationId, configured, version}`; solo a un ADMIN, además, `last4` y `needsReentry`. `no-store`. [Clave de IA](#clave-de-ia-de-la-organización-migración-014). |
| PUT/DELETE /api/organization/ai-key | ADMIN (rol actual en la base, `lockOrganizationAdmin`). PUT `{apiKey, baseVersion}`; DELETE `?baseVersion=`. 409 con `current` si la versión cambió. Devuelve el estado, nunca la clave. |
| GET /api/organization/ai-key/reveal | Solo ADMIN: `{organizationId, apiKey, version}`, `no-store`. 404 sin clave guardada. |
| GET /api/organization/ai-keys | Cualquier miembro activo: `{organizationId, providers: {gemini, anthropic}}`, cada uno con el estado que da `GET /api/organization/ai-key` más `provider`. `no-store`. [Claves por proveedor](#claves-por-proveedor-migración-015). |
| GET/PUT/DELETE /api/organization/ai-keys/:provider y GET …/:provider/reveal | `gemini` o `anthropic`; otro, 404. Mismos permisos, CAS y respuestas que `/api/organization/ai-key`, con `provider` en cada una. |
| /api/ai/gemini/v1beta/models… | Cualquier miembro activo, con sesión (nunca tokens de agente). Proxy de Gemini: `GET models`, `GET models/:id`, `POST models/:id:generateContent` y `:streamGenerateContent`; cualquier otra ruta, 404. Cuerpo hasta 32 MiB. |
| /api/ai/anthropic/v1/… | Mismos permisos y límite de cuerpo. Proxy de Anthropic: `POST messages`, `GET models` (solo `limit`, `after_id` y `before_id`) y `GET models/:model`; cualquier otra ruta, 404. |
| POST /api/auth/share-authorization | Introspección JWT para publicación, rol escritor y política actual. |
| GET /api/organizations | Solo la organización principal, con el rol del actor. |
| POST /api/organizations | 410 `{error, code:"organizations_retired"}`: ya no se crean organizaciones. |
| POST /api/auth/switch-organization | Solo acepta la organización principal (403 con cualquier otra). |
| GET/PATCH /api/organization/profile | Perfil compartido de empresa; PATCH con `baseVersion` CAS (ADMIN). |
| GET/POST/DELETE /api/organization/invitations, POST /api/auth/accept-invitation | 410 `{error, code:"invitations_retired"}`. Las filas de `organization_invitations` se conservan. |
| GET/POST/PATCH/DELETE /api/users, POST /api/users/:id/reset-password | Solo ADMIN. Cuentas de la organización principal (`users.organization_id`); ya no lee ni escribe membresías secundarias. CAS sobre `users.version`; DELETE desactiva. [Gestor de cuentas](#gestor-de-cuentas). |
| POST /api/sync/pull | `{lastSyncTimestamp?}`; devuelve los proyectos con `updated_at` desde el cursor (todos sin cursor), `deletedIds` siempre completos y watermark SQL textual (`serverTimestamp`). No convertir cursor a Date ni truncar microsegundos. El escritorio guarda el último `serverTimestamp` aplicado junto a la caché de proyectos de cada alcance (servidor + organización, `projectSyncCursor`) y descarga solo lo cambiado; un proyecto ausente de una descarga parcial sigue igual, no está borrado. Sin cursor, con otro alcance o con «Sincronizar ahora» en Ajustes la descarga es completa. Se corta tras 30 s sin recibir datos (tope 10 min), no a los 12 s del resto de solicitudes; si falla, los cambios locales se envían igual (CAS) y el error se informa aparte. Toda escritura de proyectos (incluidas migraciones) debe actualizar `updated_at` o los clientes no la verán. |
| POST /api/sync/push | `{projects}` con baseVersion. Nuevo=0; existente=última versión confirmada. `system_capacity_kwp` se calcula con `equipmentTotals(readEquipment(specs))` (grupos `specs.panels`; las propuestas heredadas derivan el grupo del espejo). `createdAt` solo se acepta al crear: un ISO válido desde 2000 se conserva (tope: reloj del servidor, para propuestas redactadas sin conexión); si falta o es inválido se usa el reloj del servidor, y las actualizaciones nunca lo cambian. |
| GET /api/document-assets/:sha256 | Contenido de una imagen del documento de la organización (`{success, sha256, content}`), cualquier rol; 404 si es de otra organización. Inmutable (`Cache-Control: immutable`). |
| POST /api/document-assets | Escritores; `{content: "data:<tipo>;base64,…"}` de un archivo suelto (logo, firma, sello o adjunto de cotización). Solo PDF, PNG, JPEG o WebP cuyo contenido real (firma de bytes) coincide con el tipo declarado, hasta 8 MiB decodificados: 415 `unsupported_asset_type`, 413 `asset_too_large`. Idempotente: `{success, sha256, ref, mimeType, sizeBytes}`, con `ref = asset:sha256:<sha256 del texto>`. [Activos sueltos](#plantillas-y-firmas-de-cotización-migración-012). |
| GET /api/document-assets/:sha256/file | Cualquier rol de la organización (404 si es de otra): los bytes como descarga (`Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Cache-Control: private, no-store`); `?name=` se sanea. Un activo guardado que no sea de la lista blanca (p. ej. un SVG antiguo de una propuesta) responde 415. |
| GET /api/projects/:id/attachments | Cualquier rol de la organización (404 si la propuesta no existe o es de otra; nunca tokens de agente). `{success, projectId, attachments}`: los vínculos de anexos manuales de la propuesta y, para cada `customization.attachedPdfs[].id` sin vínculo propio, el más antiguo de ese mismo `attachment_id` en otra propuesta de la misma organización (`inherited: true`, `sourceProjectId`). [Anexos manuales](#anexos-manuales-entre-dispositivos-migración-013). |
| PUT /api/projects/:id/attachments/:attachmentId | Escritores (LECTOR 403; tokens de agente 403 `agent_route_forbidden`). `{sha256, baseVersion: 0, fileName, sizeBytes, pageCount?}`: vincula una vez un anexo de la propuesta con un PDF ya subido (`POST /api/document-assets`). 201 `linked`, 200 `unchanged` (mismo sha256), 409 `attachment_conflict` con el vínculo actual, 409 `project_deleted`, 409 `attachment_not_in_project`, 400 `unknown_document_asset`, 415 `unsupported_media_type`. No cambia `version` ni `updated_at` de la propuesta. |
| DELETE /api/projects/:id | `?baseVersion=N`, eliminación suave CAS. |
| POST /api/projects/:id/restore | `?baseVersion=N`, restauración de papelera CAS. |
| DELETE /api/projects/:id?permanent=true | baseVersion obligatorio; solo un proyecto en papelera. Tombstone durable. |
| GET /api/projects/:id/history | Historial del tenant. |
| POST /api/projects/:id/history/:versionId/restore | baseVersion obligatorio; restaura contenido con nueva versión, no identidad/versiones antiguas. |
| GET /api/equipment | Catálogo accesible y deletedIds de ese ámbito. VIEWER puede descargar. |
| POST /api/equipment/batch | Solo escritores; baseVersion por equipo, no transferencia de propietario. |
| DELETE /api/equipment/:id | Equipo propio exige baseVersion; catálogo compartido se oculta para la organización, sin borrar su origen. |
| POST /api/equipment-prices/batch | Escritores (LECTOR 403; nunca tokens de agente). `{observations, voids:[{id}]}`, máximo 200 + 200. Registros primero y anulaciones después, en una transacción con `lockCurrentMembership` (sin bloqueo de proyectos). Estado por registro: `created`, `duplicate` (mismo id y contenido), `conflict` (mismo id, contenido distinto) o `rejected` (`reason: invalid \| foreign_equipment`); por anulación: `voided`, `already_voided`, `not_found` (el cliente reintenta) o `rejected` (id malformado). El equipo puede no existir; uno privado de otra organización se rechaza, los de referencia se aceptan. [Registros de precio](#registros-de-precio-migración-010). |
| GET /api/equipment-prices | `?equipmentId=&limit=` (1–500, por defecto 100) `&before=<seq>`: historial de un equipo de la organización, más recientes primero, con anulados (`voidedAt`), autor (`createdByName`) y, si la propuesta aún existe en la organización (papelera incluida), `projectName`/`projectCode`; si se purgó, `null`. `nextBefore` pagina por `seq`. Filtros opcionales (aditivos; sin ellos, la consulta de siempre), con la semántica de `shared/priceHistoryFilter.ts`: `from`/`to` (ISO, inclusivos, no antes de 2020), `type` (`generic`, `supplier` = precio visto con proveedor y fuera de propuesta, `other`; separados por coma), `supplier` (repetible, hasta 50; nombres comparados normalizados: NFKC, espacios y mayúsculas; solo acota los registros `supplier`) y `currency` (`USD`, que incluye los registros sin moneda original, o `DOP`); un filtro inválido es 400. La primera página (sin `before`) añade `suppliers`: los proveedores de todo el historial con registros vivos, uno por nombre normalizado con su escritura más reciente. También lectores y tokens de agente `read`. |
| GET /api/equipment-prices/generic | `{prices: {[equipmentId]: {priceUSD, observedAt, observationId}}}`: precio genérico vigente por equipo, sin los equipos ocultos por la organización. También lectores y tokens de agente `read`. |
| GET /api/clients | Clientes activos de la organización y `deletedIds`; también lectores. |
| PUT /api/clients/:id | Escritores; `{...cliente, baseVersion}` CAS (0 = crear). 409 con `client` actual o `null` si está borrado. |
| DELETE /api/clients/:id | `?baseVersion=N`; borrado lógico que quita `clientId` de las propuestas y sube su versión. |
| GET /api/quotations | `?since=<ISO>` opcional; también lectores. `{quotations, deletedIds, serverTimestamp, localOnlyFieldsStored}` (`localOnlyFieldsStored`: los campos que versiones anteriores descartaban y esta API guarda, `['alsoSeparate', 'dismissedSourceDocuments']`; el cliente deja de conservar sus copias locales; ausente en una API anterior): sin `since`, todas las vivas y todos los ids borrados; con `since`, solo las filas con `updated_at` en `[since, serverTimestamp]` (mismo corte que `/api/sync/pull`). `since` acepta un instante ISO con fecha real desde 1970 (con `Z` o desfase), que la API pasa a UTC conservando los microsegundos; lo que no se puede interpretar → 400. [Cotizaciones](#cotizaciones-migración-011). |
| PUT /api/quotations/:id | Escritores; `{baseVersion, content}` CAS (0 = crear; la API asigna `number`). 400 `{error}` si el contenido no valida, `inline_image_not_allowed`, `invalid_transition` o `quotation_locked`; 409 `{error, quotation}` (`null` si está borrada; un id borrado no se revive) o `{error, code:'invalid_client' \| 'invalid_folder', reason: <igual que code>, quotation}`. |
| DELETE /api/quotations/:id | Escritores; `?baseVersion=N`, borrado lógico CAS (409 con el registro actual o `null`; repetir con la versión borrada es idempotente; 404 si no existe). |
| GET /api/quotation-templates, GET /api/quotation-signatures | `?since=` como las cotizaciones; también lectores. `{templates \| signatures, deletedIds, serverTimestamp}`. [Plantillas y firmas](#plantillas-y-firmas-de-cotización-migración-012). |
| PUT /api/quotation-templates/:id, PUT /api/quotation-signatures/:id | Escritores; `{baseVersion, content}` CAS (0 = crear). 400 si no valida (`validateQuotationTemplate`/`validateQuotationSignature`), `inline_image_not_allowed` (firma con imagen en línea) o `unknown_document_asset` (referencia que la organización no tiene); 409 `{error, template \| signature}` (`null` si está borrada; un id borrado no revive). Marcar `isDefault` desmarca las demás (firmas: del mismo `kind`) en la misma transacción, subiendo su versión. |
| DELETE /api/quotation-templates/:id, DELETE /api/quotation-signatures/:id | Escritores; `?baseVersion=N`, borrado lógico CAS (409 con el registro o `null`; 404 si no existe). |
| GET /api/projects | `?query=&clientId=&limit=` (máx. 50): resumen de propuestas fuera de la papelera, sin el documento completo. También lectores. |
| GET /api/projects/:id | Propuesta canónica del tenant; con sesión de escritorio incluye la papelera (`isDeleted`), con token de agente una propuesta en papelera responde 404. 404 si es ajena. El escritorio la usa para leer una sola propuesta (abrir un conflicto, borrados en cola tras una descarga parcial). |
| PUT /api/projects/:id/client-link | Escritores; `{clientId: string \| null, baseVersion}` CAS. Solo cambia el enlace; el cliente debe existir y no estar borrado (404); 409 si la versión cambió o la propuesta está en la papelera. |
| GET /api/agent-access/status | Sesión de escritorio: `{enabled, oauthEnabled, mcpUrl?}` del [MCP remoto](MCP_REMOTE.md). |
| GET/POST/DELETE /api/agent-access/grants | Sesión de escritorio: accesos propios; POST `{name, scope:'read'\|'write', expiresInDays:30\|90\|365}` devuelve el token una sola vez (LECTOR solo `read`; 20 activos máx.). Revalida membresía, rol y `auth_version` dentro de la transacción (`lockCurrentMembership`). DELETE revoca (propio o, siendo ADMIN, de su organización); terminal e idempotente, sin baseVersion. 404 `agent_access_disabled` si está apagado. |
| GET /api/agent-access/activity | Actividad de los propios agentes; ADMIN con `?scope=organization` ve la de toda la organización (200 últimas, retención 180 días). |
| GET /api/agent-access/whoami | Solo tokens de agente: `{scope, role, userName, organizationName}`. |
| /.well-known/oauth-authorization-server, POST /oauth/register, GET/POST /oauth/authorize, POST /oauth/token, POST /oauth/revoke | Servidor de autorización OAuth 2.1 del MCP remoto, solo con `MCP_OAUTH_ENABLED`. Fuera de `/api`: no exigen versión de cliente. |

Push devuelve una confirmación por entrada. Proyectos: `{id,originalId?,status:'created'|'updated'|'forked',version,project}` o `{id,status:'conflict',reason,serverVersion,serverProject?}`; `reason:'invalid_client'` indica un `clientId` malformado, ajeno o borrado (los ids desconocidos se aceptan). Equipos: `{id,status:'created'|'updated',version,item}` o `{id,status:'conflict',reason,serverVersion?,serverItem?}`. Un HTTP200 con conflicto no marca datos como sincronizados. Cliente rechaza confirmaciones incompletas, repetidas o sin documento/versiones.

## Integridad

Actualizaciones, historial, versiones y metadatos se guardan transaccionalmente bajo bloqueo por organización. Tombstones impiden que una copia desconectada resucite un borrado físico. Las colas locales son durables, delimitadas por servidor/organización y contienen comandos concretos, nunca un DELETE /trash masivo reintentado posteriormente. Deshacer/restaurar conserva la base confirmada y crea trabajo pendiente nuevo.

Catálogo conserva ofertas como parte del documento versionado; una revisión stale produce conflicto y mantiene copia local. No se promete fusionar silenciosamente precios concurrentes del mismo equipo. Resolver exige aceptar servidor, rebasar explícitamente sobre su versión o crear copia. Datos compartidos de otra organización se consultan sin permiso de escritura.

## Imágenes del documento (migración 009)

Los logos de la propuesta (`customization.coverLogoBase64`, `headerLogoBase64`, `webHeaderLogoBase64`, `watermarkLogoBase64`) y las miniaturas de anexos (`customization.attachedPdfs[].thumbnailDataUrl`) se guardan una vez por organización en `document_assets` (clave: sha256 del texto exacto; inmutables, sin recolección) y la propuesta guarda la referencia `asset:sha256:<hex>` (`shared/documentAssets.ts`). Toda escritura de proyectos pasa por `saveProject`, que mueve las imágenes en línea a activos y rechaza con 400 `unknown_document_asset` (lote revertido) una referencia que la organización no tiene. Un logo distinto en una propuesta es su propio activo; cambiar el logo de la empresa crea otro y no altera propuestas existentes (instantánea de `companyDocumentSnapshot`).

- **Lectura según capacidad.** Pull, push (`project`, `serverProject`), `GET /api/projects/:id`, papelera, restauración, enlace de cliente e historial devuelven referencias solo a quien pide `?assetRefs=1` (parámetro, no cabecera: una cabecera nueva cambiaría la comprobación CORS y una API anterior bloquearía al escritorio); a cualquier otro (escritorios anteriores, agentes MCP) el contenido en línea. No hace falta subir `MIN_CLIENT_VERSION`.
- **Escritorio 2.8.2.** Pide `?assetRefs=1` en pull, push y lectura puntual; convierte cada referencia en su contenido antes de guardar (descarga cada imagen una vez por sesión y verifica su sha256), así que el store, el PDF, la publicación web y el visor solo ven imágenes. En el push envía como referencia solo las imágenes que ese servidor ya confirmó; las nuevas viajan una vez en línea. Ante `unknown_document_asset` reintenta una vez con las imágenes.
- **Migración 009.** Crea la tabla y mueve las imágenes de todos los proyectos (también papelera) sin cambiar `version` ni `updated_at`, como la 006. El historial (`project_version_history`) no se reescribe; se sirve en línea igual que el resto.

## Registros de precio (migración 010)

`equipment_price_observations` guarda los registros de precio de equipos por organización, solo de inserción ([ADR 0006](adr/0006-precio-generico-e-historial.md), funciones puras en `shared/equipmentPrices.ts`). No vive en `equipment_catalog`: no sube la versión del equipo, no choca con quien lo edita y funciona con los equipos de referencia sin filtrarse entre organizaciones.

| Columna | Contrato |
| --- | --- |
| `organization_id`, `id` | Clave primaria compuesta; `id` lo genera el cliente (`^po-[0-9a-f-]{36}$`). Borrado en cascada con la organización. |
| `seq` | `bigserial` único: orden de inserción en el servidor. |
| `equipment_id` | Sin FK (el equipo puede subir después o haberse borrado). |
| `kind` | `observation` o `generic` (`price_usd > 0`). |
| `price_usd`, `original_currency`, `original_price` | Precio en USD (≥ 0) y monto y moneda cotizados (`USD`/`DOP`). |
| `source` | `supplier_offer`, `ai_scan`, `proposal`, `manual`, `agent`. |
| `supplier_name`, `supplier_offer_id` | Copia del proveedor al momento. |
| `project_id` | Solo con `source = 'proposal'`; sin nombre de propuesta ni de cliente (se resuelve al leer). |
| `derived_from_id` | Solo en `generic`. |
| `observed_at` | El servidor guarda `LEAST(valor, clock_timestamp())`; antes de 2020 se rechaza. |
| `created_by_id`, `created_at`, `voided_at`, `voided_by_id` | Los pone el servidor; anular no borra la fila. |

Índices `(organization_id, equipment_id, seq DESC)` y `(organization_id, kind, equipment_id, seq DESC)`. El **precio genérico** de un equipo es el `generic` no anulado con mayor `seq`; anular el vigente devuelve el anterior. Las lecturas no toman bloqueos. Cambio aditivo: no sube `MIN_CLIENT_VERSION`; la migración no crea registros a partir de las ofertas existentes. Restaurar la base a un punto anterior a la 010 pierde registros ya confirmados.

## Migraciones y pruebas

Las migraciones aditivas 1/2 registran progreso y añaden tablas/columnas/índices sin vaciar proyectos, usuarios ni equipos. `npm --prefix server test` crea un contenedor PostgreSQL16 efímero, con puerto aleatorio de loopback y credenciales sintéticas, ejecuta API inyectada y destruye solo su contenedor en finally. No usa la BD empresarial.


## Recursos compartidos de esta rama

La migración aditiva 004 incorpora `project_folders` y `equipment_assets`. Las carpetas distinguen visibilidad pública de la organización y privada del creador, con CAS y tombstones. Los adjuntos guardan bytes y se deduplican por organización/tipo/SHA-256; la API valida pertenencia y referencias al guardar el equipo. El Worker consulta la API para autorizar lectura del registro organizacional; conserva su índice de metadatos separado del contenido temporal. Véase [contrato de recursos compartidos](SHARED_RESOURCES.md) para endpoints, permisos, paginación y límites de recuperación. Esta descripción del código no certifica su despliegue en producción.

## Clientes

La migración aditiva 005 incorpora `clients` (PK `(organization_id, id)`, versión, autoría y `deleted_at`) y los índices `clients(id)`, `clients(organization_id, tax_id)` y `projects(organization_id, data_json->>'clientId')`. El enlace vive en `data_json.clientId` de la propuesta. Es independiente de los datos impresos y la restauración de historial lo conserva. Contrato completo: [directorio de clientes](CLIENTS.md).

## Cotizaciones (migración 011)

La migración aditiva 011 crea `quotations` y `quotation_counters` ([ADR 0007](adr/0007-cotizaciones-entidad-propia.md); reglas del documento en `shared/quotations/`, que la API importa sin reimplementar). Rutas en `server/src/modules/quotations.ts`; no están en `AGENT_ROUTES` (un token `ssm_…` recibe 403 `agent_route_forbidden`) y exigen `X-SolarSim-Client`.

| Tabla / columna | Contrato |
| --- | --- |
| `quotations` | PK `(organization_id, id)`, `UNIQUE (organization_id, number)`; borrado en cascada con la organización. |
| `number` | `COT-AAAA-NNNN` (`formatQuotationNumber`), asignado al crear y nunca cambiado (aunque cambie `issueDate`) ni reutilizado tras un borrado. |
| `status` | `draft`, `issued`, `accepted`, `rejected`, `void` (copia de `data_json.status`). |
| `client_id`, `source_project_id`, `folder_id` | Copias indexables de los enlaces del contenido (nulas si no hay enlace). |
| `data_json` | `QuotationContent` normalizado por `validateQuotationContent`. |
| `created_by_id`, `created_by_name`, `version`, `created_at`, `updated_at`, `deleted_at` | Autoría, CAS, marcas de `clock_timestamp()` y borrado lógico. |
| `quotation_counters` | PK `(organization_id, year)`, `last_number`: último número emitido por organización y año de emisión. |

Índices `(organization_id, updated_at)`, `(organization_id, client_id)` y `(organization_id, folder_id)` (parciales, sin nulos).

- **Numeración.** Al crear, el año es `quotationNumberYear(content.issueDate)` y la secuencia sale de `INSERT … ON CONFLICT DO UPDATE SET last_number = last_number + 1` en la misma transacción que inserta la cotización: dos creaciones concurrentes nunca comparten número, un fallo revierte también el contador y un borrado no devuelve el número.
- **Escritura.** El rol escritor se revalida con `lockCurrentMembership`. `content` pasa por `validateQuotationContent` (400; rechaza también el carácter nulo y los sustitutos UTF-16 sueltos en cualquier texto, que `jsonb` no admite). Una cotización nueva solo se crea como `draft` o `issued` (otro estado → 400 `invalid_transition`, sin consumir número). La API no guarda imágenes en línea: `issuer.logo`, `attachments[].thumbnailDataUrl` y las copias fijas `design.signature.image` y `design.stampImage` deben ser `''` o `asset:sha256:<hex>` (400 `inline_image_not_allowed`). Cada referencia `asset:sha256:` que gestiona (esas imágenes y el `assetId` de un adjunto cuando es una referencia así) debe existir en `document_assets` de la organización: 400 `unknown_document_asset` con `missing` (el escritorio la vuelve a subir y reintenta). Otras claves de `assetId` (un id de `equipment_assets`, lo que traiga un anexo de propuesta) no se comprueban. Un id con caracteres de control (p. ej. `%00`) → 400. Al actualizar, un cambio de estado debe cumplir `canTransitionQuotation` (400 `invalid_transition`) y, si el estado guardado bloquea el contenido (`isQuotationContentLocked`: todo menos `draft`), el resto del contenido debe ser idéntico al guardado, ambos normalizados con el validador actual (400 `quotation_locked`), con una excepción: si lo único que falta respecto a lo guardado son `dismissedSourceDocuments` y/o `alsoSeparate` de algún adjunto (emparejados por id; `withoutLocalOnlyMissingIn` en `shared/quotations/localOnlyFields.ts`), es el cambio de estado de un cliente anterior que no los conoce: se guarda el contenido guardado con solo el estado nuevo, sin perder esos campos, y se responde como un PUT normal (el registro los lleva); enviar uno que lo guardado no tiene, o cualquier otra diferencia, sigue siendo 400 `quotation_locked`: desde borrador se edita y emite en el mismo PUT; una emitida se reabre (`issued → draft`) y se edita en un PUT posterior.
- **Enlaces.** `clientId` sigue la regla del push de propuestas: malformado, de otra organización o borrado → 409 `invalid_client`; un id desconocido se acepta (cliente creado sin conexión). `folderId` también sigue la regla del push: un id desconocido se acepta (carpeta creada sin conexión); una carpeta borrada, de otra organización o privada de otro usuario → 409 `invalid_folder` (comprobado después de `invalid_client`), salvo que la cotización ya estuviera en esa carpeta privada. `sourceProjectId` se acepta si está bien formado.
- **Bloqueo y corte.** Escrituras, borrados y desenlaces toman el bloqueo transaccional `solarsim-quotations:<organización>` (exclusivo) antes del de membresía y, cuando también hace falta, después del de proyectos; la lectura lo toma compartido y calcula el cursor dentro de él, así una descarga parcial no pierde escrituras concurrentes.
- **Desenlace en cascada.** Borrar un cliente o una carpeta quita en la misma transacción `clientId`/`client_id` o `folderId`/`folder_id` de las cotizaciones vivas de la organización y sube su `version` y `updated_at`; los datos impresos (`client`) no cambian.
- Pruebas: `server/tests/quotations.test.ts` (PostgreSQL efímero).

## Plantillas y firmas de cotización (migración 012)

La migración aditiva 012 crea `quotation_templates` y `quotation_signatures` con la misma forma que `quotations` sin número: PK `(organization_id, id)`, `data_json` normalizado por el validador compartido (`shared/quotations/library.ts`), `created_by_id`, `created_by_name`, `version`, `created_at`, `updated_at`, `deleted_at` (borrado lógico) e índice `(organization_id, updated_at)`. Rutas en `server/src/modules/quotationLibrary.ts`, con los mismos códigos, roles (`isWriterRole` + `lockCurrentMembership`), corte de lectura (bloqueo compartido `solarsim-<tabla>:<organización>`) y formato de `since` que las cotizaciones; como ellas, no están en `AGENT_ROUTES` y no comprueban la función `quotations` en la API (la función oculta la interfaz, no la sincronización).

- **Predeterminada.** Una plantilla por organización y una firma y un sello: guardar uno con `isDefault: true` pone `isDefault: false` en los demás vivos de su ámbito (sube su `version` y `updated_at`, así llegan con el delta; una escritura obsoleta del anterior recibe 409).
- **Imágenes.** La imagen de una firma o un sello es siempre `asset:sha256:` de un activo de la organización (en línea → 400 `inline_image_not_allowed`; desconocida o de otra organización → 400 `unknown_document_asset`) que además sea una imagen PNG/JPEG/WebP de hasta 512 KB (un PDF subido como adjunto o un SVG antiguo → 400 `invalid_signature_image`).
- **Respuesta del PUT.** `{success, template | signature, cleared}`: `cleared` lista `{id, version}` de las filas que esa escritura desmarcó como predeterminadas, para que el cliente rebase sus copias. Dos escrituras simultáneas que marcan predeterminada se serializan con el bloqueo: queda una.
- **Activos sueltos.** `POST /api/document-assets` amplía la 009 sin tabla nueva: el contenido (el data URL) se guarda en `document_assets` con la clave sha256 del texto exacto, la misma regla de las imágenes de propuestas, así `asset:sha256:` significa lo mismo en propuestas, cotizaciones, firmas y adjuntos. La API decodifica el base64 entero, comprueba que mide lo declarado y que su firma de bytes es la del tipo (lista blanca PDF/PNG/JPEG/WebP; nunca SVG ni HTML) y limita a 8 MiB (`QUOTATION_LIBRARY_LIMITS.attachmentBytes`), con un límite de cuerpo propio de 11,5 MiB (413 `asset_too_large` antes de leerlo). Sin cuota por organización ni limpieza de huérfanos ([pendiente](QUOTATIONS.md#pendiente-cuota-y-limpieza-de-activos)). `GET …/file` vuelve a comprobar el tipo antes de servir.
- Pruebas: `server/tests/quotationLibrary.test.ts` (CAS, 409, delta, borrado lógico, predeterminada, aislamiento entre organizaciones de tablas y activos, tipos disfrazados, tamaño y cabeceras de descarga).

## Anexos manuales entre dispositivos (migración 013)

Los PDF que el usuario adjunta a mano a una propuesta (`customization.attachedPdfs[]`, `origin: 'manual'`) viajan aparte del documento: la propuesta solo guarda los metadatos (id, nombre, páginas, miniatura `asset:sha256:`) y los bytes se suben una vez a `document_assets` con `POST /api/document-assets` (firma `%PDF-`, 8 MiB) y se descargan con `GET /api/document-assets/:sha256/file` (`nosniff`, CSP sandbox, `no-store`), siempre dentro de la organización. Nada se publica ni se inlinea en `/api/sync/pull`.

La migración aditiva 013 crea `project_attachment_files`, que dice qué archivo es cada anexo:

| Columna | Regla |
|---|---|
| `organization_id`, `project_id`, `attachment_id` | PK. `attachment_id` es el `id` de `attachedPdfs[]`. Sin FK a `projects` (una propuesta borrada para siempre deja la fila, inofensiva). |
| `sha256` | FK `(organization_id, sha256)` → `document_assets`: solo archivos de la misma organización. |
| `file_name`, `size_bytes`, `page_count` | Los envía el cliente (1–255 caracteres, enteros positivos; `page_count` opcional). |
| `created_by_id`, `created_at` | Los pone el servidor. |

Índice `(organization_id, attachment_id)`. Rutas en `server/src/modules/projectAttachments.ts`.

- **Escritura única e inmutable.** `PUT …/attachments/:attachmentId` es CAS contra la ausencia (`baseVersion: 0` obligatorio): el primer vínculo gana; repetirlo con el mismo sha256 es idempotente (200 `unchanged`) y con otro es 409 `attachment_conflict` con la fila actual. Nunca se actualiza ni se borra, como la 009: las versiones restauradas del historial y las copias de clientes antiguos siguen resolviendo sus anexos. Cambiar el archivo de un anexo es quitarlo y adjuntarlo de nuevo (otro `id`).
- **Comprobaciones del PUT**, en una transacción con `lockCurrentMembership` (escritura) y bloqueo compartido de la fila de la propuesta: propuesta de la organización (404), fuera de la papelera (409 `project_deleted`), `attachmentId` presente en `attachedPdfs[]` de la versión guardada (409 `attachment_not_in_project`: el cliente sincroniza la propuesta antes), activo existente en la organización (400 `unknown_document_asset`) y que sea un PDF (`data:application/pdf;base64,JVBERi0…`; otro tipo → 415 `unsupported_media_type`).
- **Fuera del documento.** Vincular no toca `projects.version`, `updated_at` ni `data_json`: ningún cliente ve un cambio ni un conflicto CAS falso, y un cliente que no conoce estas rutas descarga exactamente lo mismo que antes.
- **Copias.** Una propuesta duplicada por un cliente anterior conserva los mismos `attachment.id` sin vínculo propio; el GET resuelve el vínculo más antiguo (`created_at ASC`, luego `project_id`) de otra propuesta de la **misma** organización y lo marca `inherited: true` con su `sourceProjectId`. Un vínculo propio siempre tiene prioridad.
- **Respuesta.** Cada vínculo es `{projectId, attachmentId, sha256, ref, fileName, sizeBytes, pageCount, createdById, createdAt, inherited, sourceProjectId}` (`ref = asset:sha256:<sha256>`).
- Cambio aditivo: no sube `MIN_CLIENT_VERSION`; la migración no crea vínculos a partir de propuestas existentes. Ensayo de respaldo (`server/tests/backupRehearsal.ts`) y `scripts/ops/failover/reconcile-*.sql` cubren la tabla.
- Pruebas: `server/tests/projectAttachments.test.ts` (roles y tokens de agente, aislamiento entre organizaciones, idempotencia, conflicto, papelera, anexo ausente, activo no PDF, respaldo de copias, `version`/`updated_at` y pull intactos, migración repetida).

**Cliente** (escritorio y web):

- **Subida** (`src/store/sync/manualAnnexSync.ts`): tras cada sincronización con descarga correcta sale, en segundo plano, una pasada de como mucho 4 anexos. Solo propuestas propias de la organización activa, confirmadas (`syncStatus: 'synced'` con `version`) y fuera de la papelera; solo anexos sin `origin: 'catalog'` ni activo de catálogo. Una consulta por propuesta; los bytes de IndexedDB se suben con `POST /api/document-assets` y se vinculan con el PUT. Pasa a `synced` solo si el servidor devuelve el mismo sha256; nunca borra bytes locales. Red, 5xx, 401, 408 y 429 quedan `pending`; 409 `attachment_conflict` → `conflict`; 415 → `rejected`; > 8 MiB → `too_large` (solo en este equipo); sin bytes ni vínculo → `missing_local`; LECTOR nunca escribe (`reader` o `synced`). Un 404 sin JSON (API anterior a la 013, rollback) deja todo `pending` y espera 15 min antes de volver a consultar.
- **Estado local** (`src/store/sync/manualAnnexRegistry.ts`): clave propia de localStorage `solarsim-manual-annex-sync-v1`, por `serverUrl|orgId|projectId|attachmentId`. La base de IndexedDB `solarsim_pdf_attachments` sigue en la versión 1 (un instalador anterior la abre sin `VersionError`).
- **Descarga bajo demanda** (`proposalAttachmentResolver`): al abrir o exportar, un anexo sin bytes locales se busca en el catálogo y luego por su vínculo (GET con caché de un minuto por sesión y propuesta), se verifica contra su sha256 y se guarda en IndexedDB. Nunca durante la sincronización. El enlace público (Worker) sigue sin anexos.
- **UI**: cada anexo manual muestra su estado con ⓘ; «Volver a adjuntar» (falta o no es PDF) guarda el archivo nuevo bajo el mismo `attachment.id`, con su orden, título y `enabled`; «Reintentar» para pendiente o conflicto. Pruebas: `src/tests/testManualAnnexSync.ts`.

## Clave de IA de la organización (migración 014)

Decisión y motivos en el [ADR 0014](adr/0014-clave-de-ia-de-la-organizacion.md). Contrato común en `shared/organizationAi.ts`; rutas en `server/src/modules/organizationAiKey.ts` y `geminiProxy.ts` (sobre el núcleo común `aiProxy.ts`); cifrado en `server/src/aiKeyVault.ts`.

| Columna de `organization_ai_keys` | Regla |
|---|---|
| `organization_id` | PK y FK a `organizations` (borrado en cascada). |
| `ciphertext` | `v1.iv.tag.datos` (AES-256-GCM, organización como dato autenticado). NULL = quitada. |
| `version` | Base de CAS; sube con cada cambio, también al quitarla (la fila se conserva). Sin fila = 0. |
| `updated_by_id`, `updated_at` | Los pone el servidor. |

- **Secreto de cifrado.** `AI_KEY_ENCRYPTION_SECRET` (opcional, 32 caracteres o más; uno más corto impide arrancar) o, si falta, una clave derivada de `JWT_SECRET`. Con la variable puesta se siguen leyendo los valores cifrados antes con la derivada.
- **Errores del proxy**, con la forma de Google y el motivo en `error.details[].reason`: 424 `ORGANIZATION_KEY_REJECTED` (Google no acepta la clave), 409 `ORGANIZATION_KEY_MISSING`, 429 `ORGANIZATION_PROXY_BUSY` (90 por minuto o 6 a la vez por persona) y 504 (sin respuesta en 90 s sin streaming). Los demás errores de Google conservan su código, con el mensaje recortado y sin la clave. El 401 solo habla de la sesión.
- **Registro.** Ni los cuerpos ni la clave se registran o se devuelven; el texto de error de Google se limpia antes de reenviarlo.
- Cambio aditivo: no sube `MIN_CLIENT_VERSION`. Un cliente anterior no llama a estas rutas y sigue con la clave del dispositivo.
- Pruebas: `server/tests/organizationAi.test.ts` (roles, token de agente, otra organización, ADMIN degradado con JWT antiguo, CAS, cifrado alterado, lista de rutas, streaming, cancelación y errores), `src/tests/testOrganizationAiAccess.ts` y `e2e/05-organization-ai-key.spec.ts`.

### Claves por proveedor (migración 015)

Decisión y motivos en el [ADR 0015](adr/0015-proveedor-anthropic-claude.md). La migración aditiva 015 (`server/src/database/015_organization_ai_keys_provider.ts`) crea `organization_provider_ai_keys` para los proveedores distintos de Gemini, que sigue en `organization_ai_keys` también cuando se usa `/api/organization/ai-keys/gemini`.

| Columna de `organization_provider_ai_keys` | Regla |
|---|---|
| `organization_id`, `provider` | PK compuesta; `organization_id` es FK a `organizations` (borrado en cascada). Hoy la API solo escribe `anthropic`. |
| `ciphertext` | Como en la 014, con `${organizationId}:${provider}` como dato autenticado: copiado a otra organización o proveedor no se descifra. NULL = quitada. |
| `version`, `updated_by_id`, `updated_at` | Como en la 014; la versión de cada proveedor es independiente. |

- **Formato.** `normalizeProviderAiKey`: la de Anthropic exige el prefijo `sk-ant-`. Una clave con otro formato es un 400.
- **Proxy de Anthropic** (`server/src/modules/anthropicProxy.ts`). Envía la clave en `Authorization: Bearer` a `https://api.anthropic.com`. Del cliente solo reenvía el cuerpo, la paginación, `anthropic-version` (`AAAA-MM-DD`; si no, `2026-10-21`) y `anthropic-beta` (hasta 256 caracteres de identificadores válidos; si no, se omite). El CORS de la API admite esas dos cabeceras.
- **Streaming.** Lo decide `stream: true` en el cuerpo. Sin respuesta a los 20 s abre el flujo; tras 15 s de silencio manda un comentario SSE entre eventos. Un error posterior al 200 viaja como `event: error`. Plazo total de 300 s; sin streaming, 90 s y 504.
- **Errores**, con la forma de Anthropic (`{type: 'error', error: {type, message, details}}`) y el motivo en `error.details[].reason`: 424 `ORGANIZATION_KEY_REJECTED` (401, 402, `authentication_error`, `billing_error`, organización suspendida o sin saldo), 409 `ORGANIZATION_KEY_MISSING` y 429 `ORGANIZATION_PROXY_BUSY` (mismos límites que en Gemini, contados aparte). Los demás conservan su código, con el mensaje recortado y sin claves.
- Cambio aditivo: no sube `MIN_CLIENT_VERSION`. Un cliente 2.16.0 sigue con `/api/organization/ai-key` y `/api/ai/gemini`. Un cliente nuevo con una API anterior a la 015 recibe 404 en `/api/organization/ai-keys` y usa la clave del dispositivo, también para Gemini.
- Pruebas: `server/tests/anthropicAi.test.ts`, `src/tests/testAnthropicAdapterContract.ts`, `src/tests/testAiProviders.ts` y `src/tests/testOrganizationAiAccess.ts`.

## Ciclo de vida de cuentas (migración 016)

La migración aditiva 016 (`server/src/database/016_account_lifecycle.ts`) prepara las cuentas de una sola empresa; la API 2.17.1 sigue funcionando sobre una base en la 016. Las columnas las usa el [gestor de cuentas](#gestor-de-cuentas), sin migración propia.

| Columna | Regla |
|---|---|
| `users.version` | `INT NOT NULL DEFAULT 1`; CAS de las ediciones de la cuenta. Iniciar sesión no la cambia. |
| `users.must_change_password` | `BOOLEAN NOT NULL DEFAULT FALSE`; contraseña temporal pendiente de cambio. |
| `users.password_changed_at`, `last_login_at`, `last_seen_at` | `TIMESTAMPTZ`, NULL al migrar. `last_login_at` lo escribe el inicio de sesión. |
| `users.phone`, `users.job_title` | `VARCHAR(64)` y `VARCHAR(255)`, NULL al migrar. |
| `organizations.is_primary` | `BOOLEAN NOT NULL DEFAULT FALSE`; índice único parcial `organizations_single_primary`: como mucho una principal. La migración no elige ninguna. Como el índice no es diferible, mover la marca exige quitarla y ponerla en la misma transacción. |

- **Plegado de membresías.** Quien tiene una fila INACTIVA de `organization_memberships` en su organización principal (`users.organization_id`) ya no tenía acceso allí; la migración pone `users.is_active = FALSE` para que el código que deje de leer membresías nunca lo reactive. Solo cambia `is_active` (ni `updated_at`, ni `auth_version`, ni las membresías). Pierde también el acceso a otras organizaciones por membresía secundaria. Volver a una API anterior no lo deshace: solo un ADMIN de la organización principal puede reactivar la cuenta. Desde esta versión, suspender (`PATCH isActive:false`) o retirar (`DELETE`) a alguien en su organización principal pone siempre `users.is_active = FALSE`, también si tiene membresías secundarias, así que ese estado no vuelve a aparecer.
- Idempotente. Pruebas: `server/tests/migration016Rehearsal.test.ts` (base en estado 015, plegado, valores por defecto, una sola principal, escrituras de la API anterior, repetición) y `server/tests/authLogin.test.ts`.

## Organización única

Una sola organización da acceso: la marcada con `organizations.is_primary` (migración 016). `resolveMembership` (`server/src/membership.ts`), la compuerta de sesiones, tokens de agente, OAuth y bloqueos de ADMIN, solo acepta la organización propia del usuario (`users.organization_id`) si es la principal y la cuenta está activa. Las membresías secundarias ya no dan acceso y no se borran; tampoco las invitaciones ni las organizaciones retiradas.

- **Sin principal marcada**: login, `/api/auth/me` y `/api/auth/refresh` responden 503 `{error, code:"server_not_configured"}`.
- **Organización retirada**: sus cuentas reciben 401 con el token que tengan (también tokens de agente) y 403 `organization_retired` al iniciar sesión con la contraseña correcta. Sus datos siguen en la base, invisibles.
- **Tokens anteriores**: un JWT de la 2.17.1 de una cuenta de la principal sigue valiendo; no cambia `auth_version`.
- **`PRIMARY_ORGANIZATION_ID`** (opcional): solo una aserción. Si está definida y no coincide con la fila marcada (o no hay ninguna), la API no arranca. Un valor con caracteres fuera de `[A-Za-z0-9._:-]` también falla el arranque.
- **Marcar la principal**: `node dist/server/src/cli/primaryOrganization.js --org <id> [--dry-run] [--adopt]` (en desarrollo, `npx tsx server/src/cli/primaryOrganization.ts`). Usa las variables `DB_*`. `--dry-run` imprime en JSON el inventario: organizaciones (cuentas, activas y propuestas de cada una), cuentas por organización, membresías hacia la destino, invitaciones pendientes y accesos de agente. Sin `--dry-run`, en una transacción con la tabla `organizations` bloqueada, quita la marca anterior y pone la nueva. Rechaza `org-electsun-default` (catálogo de referencia) y un id desconocido. Si hay cuentas activas cuyo único vínculo con la destino es una membresía secundaria activa, se niega salvo con `--adopt`, que les mueve `users.organization_id` y el rol de esa membresía (sin cambiar `auth_version`).
- **Instalación nueva**: `node dist/server/src/cli/bootstrap.js --org-name <nombre> [--org-id <id>] --admin-name <nombre> --admin-email <correo> [--admin-password-stdin]` migra la base, crea la organización principal y su primer ADMIN. Sin `--admin-password-stdin` genera una contraseña temporal (16 caracteres sin ambigüedades, `server/src/passwords.ts`) que imprime una sola vez y marca `must_change_password`; con la bandera la lee de la entrada estándar (12 caracteres o más) y no la imprime. Se niega si ya hay principal o si el correo existe.
- Pruebas: `server/tests/singleOrganization.test.ts`. Las demás suites usan `primaryFollowsRequest` (`server/tests/helpers/primaryOrganization.ts`), que marca como principal la organización de cada solicitud para seguir probando el aislamiento entre organizaciones.

## Gestor de cuentas

Las cuentas de la organización principal las administra un ADMIN (`server/src/modules/users.ts`); cada persona edita su perfil y cambia su contraseña (`server/src/modules/account.ts`, `auth.ts`). Tipos y códigos en `shared/accounts.ts` (`ACCOUNT_ERROR_CODES`, `TeamAccount`, `AccountProfile`, `BootstrapResponse`, `validateAccountFields`). Toda respuesta de error lleva un `error` legible; los clientes ramifican solo por `code`.

- **Mutaciones de un ADMIN**: en una transacción con `lockOrganizationAdmin` (rol ADMIN actual en la base, `canAdminister`), la fila de la cuenta `FOR UPDATE` y CAS sobre `users.version`: 409 `version_conflict` con `current` (la cuenta como la lista `GET /api/users`). Cada cambio sube `version` y `updated_at`. Una cuenta de otra organización responde 404.
- **`GET /api/users`**: cada cuenta con `version`, `mustChangePassword`, `lastLoginAt`, `lastSeenAt`, `phone` y `jobTitle`, además de los campos de siempre (`is_active` y `created_at` siguen para la 2.17.1).
- **`POST /api/users {name, email, role, phone?, jobTitle?}`**: el servidor genera la contraseña temporal (`generateTemporaryPassword`: CSPRNG, cuatro grupos de cuatro caracteres sin ambigüedades), marca `must_change_password` y la devuelve **una sola vez** en `temporaryPassword` con `Cache-Control: no-store`; nunca se registra ni se vuelve a mostrar. Correo de otra cuenta del equipo: 409 `email_taken`; de una cuenta de una organización retirada: 409 `email_in_retired_organization` (sus datos se conservan y el correo no se reutiliza). Rol por defecto EDITOR; `VIEWER` se guarda como LECTOR.
- **`PATCH /api/users/:id {baseVersion, name?, role?, isActive?, email?, phone?, jobTitle?}`**: suspender (`isActive: false`) sube `auth_version` y revoca los accesos de agente (`revokeUserGrants`, `tokens.ts`); reactivar no devuelve las sesiones anteriores. Nadie se suspende a sí mismo (400 `self_suspend_forbidden`); un ADMIN puede quitarse el rol solo si queda otro ADMIN activo, y ningún cambio deja la organización sin ADMIN activo (409 `last_admin`). Cambiar rol, correo o datos no cierra sesiones: los permisos se leen de la base en cada petición.
- **`POST /api/users/:id/reset-password {baseVersion}`**: nueva contraseña temporal (una vez, `no-store`), `must_change_password`, `auth_version + 1` y accesos de agente revocados. Sobre uno mismo, 400 `self_reset_forbidden`.
- **`DELETE /api/users/:id?baseVersion=N`**: retira el acceso desactivando la cuenta (identidad y atribución se conservan), sube `auth_version` y revoca sus agentes; 400 `self_suspend_forbidden` sobre uno mismo y 409 `last_admin`.
- **`POST /api/auth/password {currentPassword, newPassword}`**: cambio propio, también con contraseña temporal. Mismo limitador que el inicio de sesión (`LOGIN_RATE_LIMITS`, por correo de la cuenta e IP): una contraseña actual incorrecta es 400 `wrong_current_password` y cuenta como intento fallido; 429 `rate_limited` con `Retry-After`. La nueva debe tener de 8 (`PASSWORD_MIN_LENGTH`) a 256 caracteres (400 `password_too_short`) y ser distinta de la actual (400 `password_unchanged`). Con la fila bloqueada y la sesión revalidada (401 `credentials_changed` si cambió mientras tanto): guarda el hash, limpia `must_change_password`, fija `password_changed_at`, sube `auth_version` y `version`, revoca los accesos de agente y devuelve `{token, user}` nuevos (`no-store`, `X-Renewed-Token`).
- **Contraseña temporal pendiente**: `authenticate` responde 403 `{error, code:"password_change_required"}` en toda ruta salvo `/api/auth/me`, `/api/auth/refresh` y `/api/auth/password` (`PASSWORD_CHANGE_ALLOWED_PATHS`). Los tokens `ssm_…` de la cuenta reciben el mismo 403 y el consentimiento OAuth se niega.
- **Clientes 2.17.1**: `POST /api/users` con `password`, `PATCH` sin `baseVersion` (o con `password`) y `DELETE` sin `?baseVersion=` responden 400 `{error:"Actualiza SolarSim para administrar cuentas.", code:"client_update_required"}` (`CLIENT_UPDATE_REQUIRED_BODY`). El release que despliega esta API **sube `MIN_CLIENT_VERSION`** a la versión del cliente con las páginas de cuentas ([procedimiento](INFRASTRUCTURE_ARCHITECTURE.md#gestor-de-cuentas-contraseñas-temporales)); el valor por defecto del código no cambia.
- Pruebas: `server/tests/accountManager.test.ts` (contraseña temporal y registros, rechazos de la 2.17.1, cambio forzado también para agentes, limitador, CAS y concurrencia, suspensión, último ADMIN, restablecimiento, retiro, perfil propio, `last_seen_at`, arranque y `REFRESH_WINDOW_DAYS`); el último ADMIN y las carreras de bloqueo siguen en `api.integration.test.ts`. Las suites crean cuentas como la aplicación con `provisionAccount` (`server/tests/helpers/accounts.ts`).

## Tokens de agente (MCP remoto)

Un `Authorization: Bearer ssm_…` no es un JWT: lo resuelve una compuerta previa a las rutas (`server/src/modules/agentAccess/routes.ts`) contra `agent_grants`/`agent_tokens` (migración aditiva 008, con `oauth_clients`, `oauth_codes` y `agent_activity`). Solo pasa por las rutas de `AGENT_ROUTES` (`shared/agentAccess.ts`), con el alcance del acceso (`read` actúa como LECTOR) y los permisos actuales de la cuenta; cada petición queda en `agent_activity`. Las rutas `/api/auth/*` nunca aceptan estos tokens. Con `MCP_REMOTE_ENABLED` ausente cualquier `ssm_` recibe 401 y las rutas de gestión 404. Detalle en [MCP_REMOTE.md](MCP_REMOTE.md).

## Versión mínima de cliente

Cada cliente se identifica con `X-SolarSim-Client: <nombre>/<versión>` (por ejemplo `desktop/2.7.2`, `share-viewer/2.7.2`); la versión sale de `package.json` en la compilación. El servidor MCP local no llama a la API: sus herramientas pasan por el renderer, que se presenta como `desktop`. El servicio MCP remoto se presenta como `mcp-remote/<versión>` y pasa por la misma compuerta: si la API sube el mínimo por encima de su versión, sus herramientas responden `service_outdated` hasta desplegar la versión nueva del servicio (las rutas `/oauth/*` y `/.well-known/*` están fuera de `/api` y no la exigen). Un middleware (`server/src/clientVersionGate.ts`, registrado después de CORS) rechaza **toda ruta `/api/*` de datos** cuando el encabezado falta, está malformado (solo se acepta `nombre/semver`) o su versión es menor que `MIN_CLIENT_VERSION`:

```json
HTTP 426 Upgrade Required
{ "error": "client_outdated", "minVersion": "2.7.1", "message": "Actualiza SolarSim a la versión 2.7.1 o superior para seguir sincronizando." }
```

- **Rutas abiertas**: `GET /api/health`, `POST /api/auth/login`, `POST /api/auth/refresh`, `GET /api/auth/me` y cualquier `OPTIONS` (preflight CORS). `/api/auth/me` queda abierta porque solo devuelve la identidad de la sesión y porque la renovación de token (`X-Renewed-Token`) no debe cortarse: un cliente rechazado conserva su sesión, la ve válida y puede mostrar el aviso de actualización en vez de parecer desconectado. Registro (cerrado), invitaciones (retiradas), autorización del visor y todo lo demás sí exigen versión.
- **Comparación semver** (SemVer 2.0.0, `shared/clientVersion.ts`): numérica, no de texto (`2.10.0 > 2.7.1`); un prelanzamiento es anterior a su versión final (`2.7.1-beta.1 < 2.7.1`); los metadatos `+build` no cuentan. Cualquier encabezado malformado cuenta como obsoleto.
- **Configuración**: variable de entorno `MIN_CLIENT_VERSION` (por defecto `2.7.1`). Debe ser `major.minor.patch` estable (sin prelanzamiento ni `+build`); un valor inválido hace fallar el arranque, nunca las solicitudes. Está declarada en `infra/services/solarsim-api/docker-compose.yml`. `createApp({ minClientVersion })` la inyecta en las pruebas.
- **CORS**: `X-SolarSim-Client` está en `allowHeaders` (API y Worker); el 426 lleva cabeceras CORS para que el renderer lo lea.
- **Cliente 2.7.1+**: ante un 426 `client_outdated` deja de reintentar rutas de datos de ese servidor (devuelve un 426 local sin tocar la red hasta reiniciar), conserva el trabajo local pendiente y muestra el aviso fijo «Actualiza SolarSim para seguir sincronizando» con la versión mínima y un botón que abre el actualizador. Salud, inicio de sesión, renovación e identidad siguen funcionando. Las llamadas al Worker no llevan el encabezado ni se bloquean.
- **Worker**: envía `share-viewer/<versión>` en cada autorización. Si la API lo rechaza (visor atrasado), la publicación responde 503 y el Worker registra el 426.

Procedimiento para subir el mínimo: [Mantenimiento y releases](MAINTENANCE_AND_UPDATES.md#versión-mínima-de-cliente). El [gestor de cuentas](#gestor-de-cuentas) exige subirlo en el release que lo despliega: un escritorio 2.17.1 no puede administrar cuentas contra esta API.

## Migración 006: equipos sin espejo

`server/src/database/006_equipment_groups.ts` ejecuta `migrateLegacySpecs` ([ADR 0001](adr/0001-equipment-model-sin-espejo.md)) sobre `data_json.specs` de **todos** los proyectos (también los de la papelera y los de otras organizaciones): los que solo tenían el espejo reciben sus grupos y a todos se les borran `panelBrandModel`, `panelPowerW`, `panelCount`… y `selectedSupplierInfo` de nivel superior. Es invariante (no cambia costo, precio, kWp, energía, finanzas ni textos; un banco de baterías de capacidad total 0 conserva en su primer grupo la capacidad, el DOD y la eficiencia del espejo que el motor anterior usaba como respaldo), idempotente y transaccional (la transacción única de `migrateDatabase` con el bloqueo de migraciones; filas bloqueadas con `FOR UPDATE` por lotes de 200).

- **No sube `version` ni `updated_at`** y no recalcula `system_capacity_kwp`. El documento es equivalente y todo lector pasa por `readEquipment`; subir la versión crearía falsos conflictos de CAS para quien tenga la propuesta abierta y, como el pull incremental se basa en `updated_at`, obligaría a todos los clientes a descargar de nuevo cada propuesta. La capacidad guardada la usa solo el historial; se corrige en el siguiente guardado de cada propuesta.
- **`project_version_history` no se toca**: es el registro inmutable de versiones, sus instantáneas se leen con `readEquipment` y restaurar una pasa por `saveProject`, que recalcula la capacidad con los grupos.
- **Capacidad al guardar**: `saveProject` usa `equipmentTotals(readEquipment(specs)).capacityKWp`. Antes leía `specs.panelGroups`, que ningún cliente guarda, y para propuestas multigrupo solo contaba el espejo (el primer grupo).
- **Pruebas**: `server/tests/equipmentModel.test.ts` (solo heredado, mixto, multigrupo, sin batería, batería apagada con datos, ya limpio, `specs` nulo, 450 filas que cruzan lotes; totales iguales antes y después, sin espejo, versión/fechas intactas, historial y catálogo intactos, reaplicar no cambia nada) y los ensayos de restauración (`backupRehearsal.ts` y `migration003Rehearsal.test.ts`, migraciones 1 a 6).
- **Después de 006** una API sigue aceptando documentos con espejo (restaurar una instantánea antigua o empujar una caché atrasada): son equivalentes y se leen igual. Los clientes 2.6.0 y 2.7.0 ya no pueden sincronizar por la versión mínima.
