# Directorio de clientes

Registro de clientes por organización (o por equipo, en modo local) al que se enlazan las propuestas. **El cliente enlazado es independiente de los datos impresos en la propuesta** (`ProjectSimulation.client`): enlazar, cambiar o borrar un cliente nunca reescribe el nombre, el teléfono ni la dirección del documento.

## Modelo

| Pieza | Ubicación | Contrato |
| --- | --- | --- |
| Validación y normalización | `shared/clients.ts` | `validateClientInput` acepta solo `kind` `persona`/`empresa`. El nombre es obligatorio (máx. 255); el resto de campos son opcionales y se guardan como `''`. `normalizeTaxId` quita espacios, puntos, guiones y barras y pasa a mayúsculas (`1-31-12345-6` → `131123456`). |
| Duplicados | `shared/clients.ts` | `findDuplicateClients` avisa si coincide el RNC/cédula o el nombre normalizado (`clientNameKey`: sin mayúsculas, acentos, puntuación ni sufijo legal SRL/SAS/EIRL/SA). Es un aviso y nunca bloquea. |
| Enlace | `ProjectSimulation.clientId?` | Opcional. Una propuesta puede no tener cliente. |
| Tabla | `clients` (migración 005) | PK `(organization_id, id)`, `version`, `created_by_*`, marcas de tiempo y `deleted_at` (borrado lógico). |

## API

`GET /api/clients` devuelve `{clients, deletedIds}` de la organización activa; los lectores también pueden consultarlo.

`PUT /api/clients/:id` crea o edita con CAS: `baseVersion` 0 crea y la última versión confirmada edita.
- En conflicto responde 409 con el registro actual, o `client: null` si está borrado.
- Un id borrado nunca se revive.
- Requiere rol escritor (`isWriterRole`); `lockCurrentMembership` revalida el permiso en la base de datos.

`DELETE /api/clients/:id?baseVersion=N` hace un borrado lógico.
- En la misma transacción quita `clientId` de las propuestas enlazadas y sube su versión.
- También desenlaza sus cotizaciones (quita `clientId` y sube su versión; los datos impresos no cambian): ver [cotizaciones](DATABASE_AND_API_SPECIFICATION.md#cotizaciones-migración-011).
- Toma el bloqueo de proyectos (`lockOrganization`) antes del de membresía, igual que carpetas.

En el push de propuestas, un `clientId` malformado, de otra organización o borrado produce el conflicto `invalid_client`. Los ids desconocidos se aceptan: son clientes creados sin conexión que aún no se han publicado.

Restaurar una versión del historial conserva el `clientId` actual, igual que el seguimiento comercial: el historial no revive enlaces borrados.

## Store y sincronización

`src/store/slices/clientSlice.ts` ofrece una API pura, llamable fuera de React, que usarán las herramientas de agentes:

- `createClientRecord(input)` y `updateClientRecord(id, updates)` → `{ok:true, client}` o `{ok:false, error}`;
- `deleteClientRecord(id)` → `boolean`;
- `linkProposalToClient(projectId, clientId | null)` → `{ok}`; rechaza propuestas en papelera, de otro espacio de trabajo o clientes inexistentes;
- `resolveClientConflict(id, 'accept_server' | 'keep_local')` y `syncClientsWithServer()`.

Las escrituras van a `clientChanges` (revisión + `baseVersion`) y los borrados a `clientDeletionQueue`. Reglas de la sincronización:
- Un recibo perdido solo se da por bueno si el contenido del servidor es idéntico.
- Un borrado obsoleto (409) devuelve el registro del servidor para revisarlo.
- Los borradores nunca publicados se eliminan sin petición.
- Con sesión, borrar un cliente publicado no desenlaza sus propuestas hasta que el servidor confirma el borrado (llega en `deletedIds`); un 409 conserva los enlaces. En modo local, o si el cliente nunca se publicó, el desenlace es inmediato.
- Cuando `deletedIds` trae un cliente, las propuestas locales pierden solo el enlace: nunca se adelanta su `baseVersion` por inferencia; la revisión autoritativa llega con la descarga de proyectos y el trabajo sin sincronizar conserva su base para que el CAS arbitre.
- Un cliente editado sin conexión y borrado por otro miembro no se descarta: queda como conflicto de borrado (`serverDeleted`) y el usuario elige descartar su copia o conservarla como cliente nuevo (el id borrado nunca se revive).
- La búsqueda por teléfono compara solo dígitos: `8095551234` y `5551234` encuentran `809-555-1234`.
- El propietario de un conflicto puede aceptar la versión del servidor aunque haya perdido el permiso de escritura; conservar la local exige ese permiso.

`syncProjectsWithServer` sincroniza los clientes justo después de las carpetas. Como el push acepta ids desconocidos, un fallo de clientes no bloquea las propuestas: el mensaje final indica «clientes pendientes». Los `deletedIds` del servidor desenlazan también las copias locales.

El transporte HTTP (`src/services/clientSyncService.ts`) es inyectable (`ClientSyncService.setTransportFactory`). Las pruebas no tocan la red.

Los clientes forman parte del espacio de trabajo (`organizationWorkspace`). Los creados sin cuenta (versiones anteriores) permanecen en el espacio local y **nunca se asignan automáticamente** a la organización: solo se copian con la [importación explícita](WEB_RUNTIME.md#propuestas-de-este-equipo-sin-cuenta), donde el mismo RNC o cédula es el cliente que Electsun ya tiene.

## Interfaz

- **Dock → Clientes** (`clients-hub`, `src/components/clients/ClientsHubView.tsx`):
  - búsqueda por nombre, RNC, teléfono o correo y filtro por tipo;
  - `ClientDetailPanel` con datos opcionales, propuestas enlazadas (estado documental Borrador/Final/Archivada y decisión comercial) y resumen: conteos y monto aprobado según `salesPerformance`, sin pruebas ni papelera (`src/utils/clientSummary.ts`).
- **Propuestas**:
  - insignia «Cliente: …» en la tarjeta;
  - «Enlazar/Cambiar cliente» en el menú de acciones;
  - sección Cliente en el resumen de la propuesta, con «Usar datos en el documento», que copia explícitamente los datos del cliente a los datos impresos tras confirmar.
- **Nueva simulación**: selector opcional que solo pre-llena los datos impresos (editables después) y, si se marca la casilla, enlaza la propuesta.
- Lectores: consulta sin acciones de escritura.

## Pruebas

- `server/tests/clients.test.ts`: PostgreSQL efímero.
- `src/tests/testClientsStore.ts`, `testOfflineClientSync.ts` y `testClientSummary.ts`.
- Fixture visual: `scripts/qa/fixtures/clientsHub.html`, con las variantes `?theme=dark`, `?role=lector`, `?empty=1&feedback=1`, `?view=cards`, `?view=proposal` y `?client=<id>`.
