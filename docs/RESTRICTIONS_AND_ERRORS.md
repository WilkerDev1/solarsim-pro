# Restricciones y errores visibles

Qué hace la app cuando una acción no puede salir a la nube, y qué ve el usuario. La regla: decir la causa y lo que la resuelve, nunca un error genérico. El trabajo local se conserva siempre.

## Módulo

`src/features/session/cloudAccess.ts` (puro) decide y redacta:

- `sessionStatus(syncSettings)`: `active`, `signed_out` o `reauth_required`. El último se deriva de lo persistido: la cuenta se recuerda (`currentUser`) y el token no existe porque el servidor lo rechazó (refresco 401/403 en `fetchWithSessionRetry` o `validateSession` al arrancar). Sobrevive a reinicios sin campos nuevos.
- `cloudAccess(syncSettings, { outdated, online, write })`: `{ ok: true, token… }` o `{ ok: false, reason, message }`. Prioridad de motivos: sesión (`signed_out`, `reauth_required`), `password_change_required` (contraseña temporal sin cambiar), `client_outdated` (426), `offline` (`navigator.onLine`), `read_only` (LECTOR en una escritura).
- `accessHold(estado)` (`accessGate.ts`): la puerta tiene parada la app entera (contraseña temporal sin cambiar, con o sin token, o cuenta suspendida). Agentes, asistente e IA no actúan y el transporte retiene las peticiones de datos ([detalle](WEB_RUNTIME.md#cambio-obligatorio-de-contraseña)).
- `restrictionText(reason, acción?)`: título, detalle, mensaje de la acción bloqueada y la acción que lo resuelve (`sign_in`, `update`, `retry`, `ask_admin`).
- `networkErrorMessage(error, respaldo)`: «Failed to fetch», `TimeoutError` y `AbortError` pasan a español; un mensaje propio de la API se conserva.
- `readOnlyMessage(syncSettings)`: el asistente ya no dice «Tu cuenta solo puede consultar» cuando lo que pasa es que la sesión expiró.

En la interfaz: `useCloudAccess` (misma decisión con la versión mínima y la conexión en vivo) y `CloudRestrictionHint`, una pista gris de una línea con el enlace que resuelve el motivo.

## Sesión expirada (reautenticación)

- Store (`syncAuthSlice`): `reauthPrompt { open, dismissedKey }` (no se persiste), `ensureReauthPrompt`, `dismissReauthPrompt`, `requestSignIn`. La invalidación y el arranque llaman a `ensureReauthPrompt`, que abre el diálogo una sola vez por sesión expirada (`reauthKey` = servidor, organización y usuario). Tras «Continuar sin conexión» solo el usuario lo reabre, salvo que lo descartara sin red: al volver la conexión se pide una vez más (`ensureReauthPrompt({ reconnected: true })`). Iniciar o cerrar sesión limpia el estado; una expiración nueva tras reanudar vuelve a avisar. Con una contraseña temporal sin cambiar nada de esto aplica: ni `ensureReauthPrompt` ni `requestSignIn` abren el diálogo, porque la puerta ya pide entrar y no deja seguir sin conexión.
- `ReauthDialog` (montado en `App`): «Tu sesión expiró por seguridad», qué queda limitado y que lo local se conserva; contraseña de la cuenta recordada, «Iniciar sesión», «Continuar sin conexión» y «Usar otra cuenta» (cierra sesión con `requestSignOut`, que avisa si hay cambios sin sincronizar). El texto depende del `code` del rechazo (`reauthText`): con `credentials_changed` pide la contraseña nueva o la temporal.
- Caducada no es suspendida: [regla exacta](WEB_RUNTIME.md#última-cuenta-conocida).
- `SessionStatusIndicator` en la barra lateral: llave ámbar mientras dure el estado; reabre el diálogo.
- `syncProjectsWithServer` devuelve `reason` sin tocar la red cuando no puede salir.

Para verlo a mano en `npm run dev`: `solarsimSessionQA.expire()` en la consola (servidor ficticio `*.invalid` con transporte sintético; la contraseña «qa» reanuda). Lo fija `src/tests/testCloudAccess.ts` (motivos, textos, diálogo sin bucle, sincronización tipada); el bucle de invalidación sigue en `testAuthInvalidationLoop.ts`.

## Primera configuración (puerta de acceso)

Sin cuenta, o con cuenta sin la primera descarga terminada, la app muestra la puerta de acceso ([detalle](WEB_RUNTIME.md#puerta-de-acceso-accessgate)) en escritorio y web:

- Sin conexión en el primer uso: «Sin conexión: la primera configuración necesita internet». Al volver la conexión sigue sola. En un equipo ya configurado (tras cerrar sesión): «Sin conexión: para iniciar sesión necesitas internet.»
- Fallo de un paso: «No se pudo descargar: <paso>», la causa en español y «Lo descargado se conserva; al reintentar sigue desde <paso>».
- Solo descarga, también con la sincronización automática apagada: carpetas, clientes, propuestas, cotizaciones, plantillas, firmas y sellos, catálogo y tarifas. Lo pendiente de este equipo no se sube ni bloquea la entrada.
- Carpeta con cambios sin enviar que se borró en el servidor (aquí o en cualquier sincronización): aviso en el dock, «La carpeta «X» se eliminó en el servidor y aquí tiene cambios sin enviar. Sus propuestas se conservan, sin carpeta.», con «Descartar mi copia» y «Conservar como carpeta nueva». Los clientes, cotizaciones, plantillas, firmas, propuestas y equipos en el mismo caso quedan en su propio conflicto de borrado, con su contenido. Esa carpeta no se ofrece como destino al mover.
- Carpeta con un conflicto sin resolver de otra cuenta del equipo: sin editar ni eliminar; un ⓘ dice «Otra cuenta tiene cambios sin resolver en esta carpeta. Solo esa cuenta puede editarla, eliminarla o resolver el conflicto.» A un ADMIN le añade «Como administrador puedes descartar sus cambios.» y, al lado, «Descartar los cambios de otra cuenta», con confirmación: se pierde la edición pendiente de la otra cuenta en esa carpeta y queda lo del servidor. No cubre clientes, cotizaciones ni carpetas sin conflicto ([límite](WEB_RUNTIME.md#puerta-de-acceso-accessgate)).
- Propuestas que no suben por su carpeta: «N propuesta(s) sin subir: su carpeta tiene cambios sin enviar de otra cuenta de este equipo y aún no está en el servidor. Entra con esa cuenta o mueve la propuesta a otra carpeta para subirla.», o que otra cuenta eliminó la carpeta y ese borrado aún no se ha enviado. Sale encima de las carpetas, en los dos docks, y al sincronizar desde Configuración › IA e integraciones, que no la da por completada. Las variantes de una propuesta retenida esperan con ella y cuentan en N. Si la original está en conflicto: «su propuesta original no se ha podido subir. Revisa primero la original.» Si una variante nueva tiene la original en la papelera: «su propuesta original está en la papelera. Restáurala para subirlas, o quítales la propuesta principal.»; si la original se elimina definitivamente, la variante sube sin ese enlace. Un conflicto de versión de la carpeta no detiene sus propuestas ([detalle](WEB_RUNTIME.md#puerta-de-acceso-accessgate)).
- Cambio de cuenta u organización con algo en vuelo: lo que llega o termina después no se instala en el espacio nuevo, y lo que aún no había salido no se sube con la sesión nueva; la sincronización interrumpida no deja bloqueada la siguiente ([vigencia](WEB_RUNTIME.md#puerta-de-acceso-accessgate)).
- Cuota llena al guardar: «No se pudo guardar en este equipo» y la configuración no se marca como hecha.
- Otra pestaña tomó el cerrojo (web): «Otra pestaña tiene el control» y «SolarSim se abrió en otra pestaña y esa tiene el control. Esta dejó de descargar para no pisar sus datos.» Sin «Reintentar» (se usa «Usar en esta pestaña»); nunca se presenta como falta de espacio.
- 426: «Actualiza SolarSim» dentro de la puerta, con la salida del runtime (buscar actualización o recargar).
- Configuración hecha para otra organización o servidor: no cuenta; la puerta vuelve a descargar el espacio activo.
- Servidor guardado distinto de producción en Electron: se archiva su espacio, se suelta su sesión y la puerta pide entrar en producción.
- Propuestas guardadas sin cuenta: «Tienes N propuestas guardadas en este equipo sin cuenta · Exportar copia (.json)». Tras la primera configuración, «Importar N propuestas locales a Electsun», una vez por instalación ([detalle](WEB_RUNTIME.md#propuestas-de-este-equipo-sin-cuenta)); después, en Ajustes → Respaldo y exportación.
  - LECTOR: «La tuya es de solo lectura y no puede importarlo a Electsun: sigue archivado aquí hasta que entre en este equipo una cuenta que pueda editar.»
  - Sin conexión: se importa y «Pendiente de subir a Electsun cuando vuelva la conexión.»
  - Sin sitio en el disco o en el navegador: se dice, no se copia nada y se puede repetir.
  - Otra pestaña con el control (web): «SolarSim está abierto en otra pestaña: importa desde allí.»
- Contraseña temporal: «Crea tu nueva contraseña», antes de la descarga o encima de la app si el aviso llega después ([detalle](WEB_RUNTIME.md#cambio-obligatorio-de-contraseña)).
- Contraseña temporal rechazada antes de cambiarla: «Vuelve a iniciar sesión», con la cuenta fija, sin «Continuar sin conexión» y con «Cerrar sesión» para que entre otra. Sin red: «Sin conexión: para iniciar sesión necesitas internet.» ([detalle](WEB_RUNTIME.md#cambio-obligatorio-de-contraseña)).
- Cuenta suspendida u organización retirada: «Tu cuenta está suspendida»; los datos se conservan archivados y no se pueden abrir.
- Cerrar sesión con pendientes: «Tienes N cambios sin sincronizar» y sus [tres salidas](WEB_RUNTIME.md#cerrar-sesión-con-cambios-sin-sincronizar).
- Sesión expirada con la configuración hecha y sin cambio de contraseña pendiente: no hay puerta; sigue el flujo de reautenticación de arriba.

## Auditoría

Estado de cada caso. «Resuelto» = explica la causa y ofrece la salida.

| Caso | Dónde | Antes | Ahora |
| --- | --- | --- | --- |
| Sesión invalidada (cualquier vista) | `syncAuthSlice`, `App` | Solo un aviso en Ajustes › Perfil; la sincronización automática se paraba en silencio | Diálogo una vez + indicador persistente |
| Sincronizar ahora | `IntegrationsSection` | Fallo en caja verde con ícono de éxito, 4 s | Motivo con «Iniciar sesión»; otros fallos en ámbar hasta el siguiente intento |
| Compartir web | `ShareProposalModal`, `ProjectHubView` | «Inicia sesión en tu organización…» al publicar; botón del hub deshabilitado sin motivo | Motivo antes de publicar (sesión, versión, conexión, rol) y botón con título |
| Menú de propuesta (LECTOR) | `ProjectActionsMenu` | Compartir, duplicar y papelera deshabilitados sin texto | Título «Tu rol es Lector…» |
| Catálogo: sincronizar | `EquipmentManagerSettingsTab` | Botón deshabilitado sin motivo | Título y pista con «Iniciar sesión» |
| Historial de precios | `PriceHistory` | «Sin conexión con el servidor» con la sesión expirada | La causa real |
| Empresa compartida | `companyProfileSlice` | «Solo ADMIN puede editar…» a un ADMIN con la sesión expirada | Motivo de sesión |
| Asistente y agentes | `nativeTools`, `registry`, `assistant/tools` | «Tu cuenta solo puede consultar.» con la sesión expirada | Motivo de sesión |
| Clientes y cotizaciones | `ClientsHubView`, `QuotationsHub` | Botón «Sincronizar» oculto sin aviso | Pista con «Iniciar sesión» (Cotizaciones ya no tiene el botón: se sincroniza sola al abrirse y con cada cambio) |
| Errores de red | `syncService`, `shareProposalService`, `tariffSlice`, sincronización | «Failed to fetch», «signal timed out» en inglés | Español: sin conexión o el servidor tardó |
| Cliente desactualizado (426) | `ClientOutdatedNotice`, `syncProjectsWithServer` | Ya tenía aviso propio | Además motivo tipado `client_outdated` |
| Clave de Gemini, cuota | `services/llm/errors.ts`, escáneres, asistente | Ya distingue causa (`invalid_key`, `rate_limited`…) | Sin cambios |
| IA de la organización | `services/llm/organizationProxy.ts`, `assistantErrorGuide` | No existía | `session_expired` abre «Iniciar sesión»; `organization_key` pide avisar a un administrador o, a un ADMIN, lo lleva a Ajustes → IA |
| Propuesta incompleta | `proposalCompleteness` | Ya bloquea PDF, compartir y cotización con su motivo | Sin cambios |

### Seguimiento (impacto menor)

- Sincronización automática fallida por red o servidor caído: `syncFeedbackMessage` no lo lee ninguna vista; falta un estado «sin conexión» en el indicador de la barra.
- Fallos de red aún sin `networkErrorMessage`: `featurePolicyService`, `equipmentAssetService`, `agentAccessService`, `clientSyncService`/`quotationSyncService` (vía `clientSlice`), `equipmentSlice` y adjuntos de `PDFAttachmentsSection`.
- 426 que pierde el texto en español: `featurePolicyService` («HTTP 426») y `fetchEquipmentAsset`.
- Botones deshabilitados u ocultos sin motivo: «Aplicar & Sincronizar en la Nube» (`AITariffResolutionModal`), aplicar lote del escáner de precios (LECTOR), interruptores de `ApplicationFeaturesSection`, «Nuevo cliente», «Nueva cotización» y «Crear cotización» (LECTOR), alcance «write» del MCP remoto.
- Captura de precios activa con la sesión expirada (`priceFeatureActive` solo mira `currentUser`): se acumula en la cola y se envía al reanudar, sin aviso.
- Editor de cotizaciones: «Guardado en este equipo» con la sesión expirada (pendiente de publicar).
- Mensajes de solo retorno con «Inicia sesión…» (carpetas, versiones, pliegos tarifarios): no distinguen sesión expirada de sesión cerrada.
- Compartir usa `fetch` directo al Worker: sin la puerta 426 ni el refresco 401 de la API.
