# Estudio: integración de SolarSim con Odoo

Estado: **estudio, sin decisión**. Analiza tres formas de integrar SolarSim con Odoo (API, visor web embebido y base de datos) a partir del código de `beta` (2.17.1, 2026-12-09). Si se elige una, la decisión va en un ADR nuevo.

## 0. Lo que condiciona todo: el Odoo de destino

| Pregunta | Por qué importa |
| --- | --- |
| **Alojamiento**: Odoo Online (SaaS), Odoo.sh o instalación propia | Odoo Online no instala módulos Python propios, solo apps de la tienda y Studio. El iframe dentro del backend y las vistas SQL exigen Odoo.sh o instalación propia. |
| **Plan** | Según la documentación de Odoo, la API externa solo está disponible en los planes *Custom*. Con el plan *Standard* de Odoo Online no hay integración por API. |
| **Versión** | Odoo 19 introdujo la API externa **JSON-2** (`POST /json/2/<modelo>/<método>`, `Authorization: bearer <API key>`) y marcó XML-RPC/JSON-RPC como obsoletos. Su retirada, prevista primero para Odoo 20, se ha aplazado a 21.1/22 según cambios posteriores de la documentación. Un conector nuevo debe usar JSON-2 (≥ 19); para 17/18 haría falta además un adaptador JSON-RPC. |
| **Edición** (Community o Enterprise) | Studio (campos `x_` sin código) y algunas automatizaciones solo existen en Enterprise. |

## 1. Correspondencia de datos

Es común a las tres opciones.

| SolarSim (tabla / contrato) | Odoo (modelo) | Notas |
| --- | --- | --- |
| `clients` (`shared/clients.ts`): `kind` persona/empresa, nombre, RNC/cédula, teléfono, correo, dirección | `res.partner` (`is_company`, `vat`, `phone`, `email`, `street`…) | `normalizeTaxId` sirve para emparejar por RNC. La duplicidad por nombre es solo un aviso en SolarSim; en Odoo tampoco hay unicidad, así que el emparejamiento inicial necesita revisión humana. |
| `equipment_catalog` (tipo, marca, modelo, potencias, `supplier_prices` JSONB) | `product.template` / `product.product` + `product.category` | Las ofertas de proveedor (`supplier_prices`) se corresponden con `product.supplierinfo`. El **precio genérico** (`equipment_price_observations`, kind `generic`) se corresponde con `standard_price` o con una lista de precios. Los equipos de referencia compartidos entre organizaciones no tienen dueño en Odoo. |
| `projects` (propuesta: `data_json` con `specs`, `rates`, `financials`, `commercial`) | `crm.lead` (oportunidad) y, si se aprueba, `sale.order` | `commercial.status` (`pending`/`approved`/`rejected`/`test`) se corresponde con la etapa del CRM. `test` nunca se exporta. Las líneas del pedido salen de la matriz de costos (`calculateCostMatrixSummary`). |
| `quotations` (`shared/quotations`: líneas en centavos, ITBIS, `DOP`/`USD`, tasa, número `COT-AAAA-NNNN`) | `sale.order` + `sale.order.line` | Estados: `draft`→`draft`, `issued`→`sent`, `accepted`→`sale`, `rejected`/`void`→`cancel`. El ITBIS se corresponde con un `account.tax` del 18 %. La moneda se corresponde con `res.currency`, pero la tasa fija de la cotización no es la de Odoo: hay que enviarla o fijar los importes. |
| `users`, organizaciones | `res.users`, `res.company` | Solo hace falta para el inicio de sesión único (§3) o para atribuir autoría. |
| Archivos (`document_assets`, PDF de propuesta) | `ir.attachment` | Se puede adjuntar el PDF final a la oportunidad o al pedido. |

**Quién manda en cada dato** (hay que decidirlo antes de escribir código):

- **Clientes**: en ambos sentidos con CAS (SolarSim ya tiene `baseVersion`; en Odoo se compara `write_date`).
- **Catálogo y precios**: SolarSim por defecto, porque el historial por proveedor y el escaneo con IA viven ahí. Si Odoo gestiona compras y stock, solo bajan de Odoo el costo y la disponibilidad.
- **Propuestas**: solo de SolarSim a Odoo. **Pedidos y facturas**: Odoo, y el estado vuelve a `commercial.status`.

## 2. Opción A: integración por API

### Piezas que ya existen

- **Tokens de agente** `ssm_…` (migración 008, `shared/agentAccess.ts`): accesos por persona y organización, alcance `read`/`write`, revalidación del rol en cada petición, registro en `agent_activity`. Hoy `AGENT_ROUTES` solo permite leer propuestas, clientes, catálogo, tarifas y precios, crear o editar clientes y enlazar una propuesta con un cliente. **No permite** cotizaciones, `POST /api/sync/pull` ni escribir en el catálogo.
- **Cursores incrementales**: `POST /api/sync/pull` (`serverTimestamp`) para propuestas y `?since=` para cotizaciones, plantillas y firmas. Los clientes no tienen delta (`GET /api/clients` lo devuelve todo, más `deletedIds`).
- **CAS** en todas las escrituras (`baseVersion`) y tombstones: un conector nunca sobrescribe a ciegas.
- **Motor puro** (`src/engine/financeEngine.ts`, `calculateProjectFinancialSummary`): no depende del DOM y ya lo importa código de servidor (el Worker importa sus tipos). Hoy `get_project` **no** ejecuta el motor, así que para enviar a Odoo kWp, inversión, ahorro o retorno el conector tiene que ejecutarlo.
- **Cifrado de secretos por organización** (`server/src/aiKeyVault.ts`, AES-256-GCM, migraciones 014/015): el mismo patrón sirve para guardar la API key de Odoo.
- **Precedente de servicio aparte**: `mcp-remote` habla con la API sin credenciales de PostgreSQL ni `JWT_SECRET` (ver MCP_REMOTE.md, «Por qué un servicio aparte»).

### Arquitectura propuesta

```
Odoo (JSON-2, API key)  ◀──▶  odoo-connector (servicio propio, CT de MCP o naski)  ◀──▶  API Hono (token de integración)  ──▶  PostgreSQL
        │ automatización «Enviar webhook» (opcional)                                       ▲
        └──────────────────────────────────────────────────────────────────▶ POST /api/integrations/odoo/webhook
```

1. **Servicio `odoo-connector`**, igual que `mcp-remote`: sin estado propio salvo cursores, sin acceso a PostgreSQL y desplegable y reversible sin tocar la API. Con una sola organización también podría vivir dentro de la API como módulo `modules/odoo/`, pero un fallo de Odoo no debe ralentizar la sincronización de los escritorios.
2. **Alcance nuevo de token: `integration`** (o una lista `INTEGRATION_ROUTES` aparte de `AGENT_ROUTES`). Añade el delta de propuestas, la lectura de cotizaciones, la escritura de clientes y el cambio de `commercial.status`. Nunca `/api/auth/*`, usuarios, papelera ni borrados físicos. Cada llamada queda en `agent_activity` con `X-SolarSim-Agent-Client: odoo-connector`.
3. **Migración aditiva 016: `integration_links`**

   | Columna | Uso |
   | --- | --- |
   | `organization_id`, `provider` (`odoo`), `entity` (`client`, `equipment`, `project`, `quotation`), `solarsim_id` | Clave |
   | `remote_model`, `remote_id` | `res.partner` 42, etc. |
   | `solarsim_version`, `remote_write_date` | Última versión sincronizada en cada lado: detecta cambios de los dos lados y conflictos |
   | `status`, `last_error`, `updated_at` | Panel de estado en Ajustes |

   Alternativa en Odoo: un campo `x_solarsim_id` (con Studio en Online o con el módulo en Odoo.sh). Conviene tener las dos cosas: la tabla manda y el campo sirve para buscar desde Odoo.
4. **Configuración por organización**: `organization_integrations` (URL de Odoo, base de datos, API key cifrada con el patrón de `aiKeyVault`, compañía, impuesto ITBIS, diario y equipo de ventas por defecto, `version` para el CAS). Solo la gestiona un ADMIN, con la misma interfaz de «clave guardada, mostrar los últimos 4 caracteres» que la clave de IA.
5. **Detección de cambios**
   - SolarSim → Odoo: sondeo cada 1–5 min con los cursores existentes. Más adelante, una tabla *outbox* escrita en la misma transacción que `saveProject` (ya existe `notify` en `projectRepository.ts`) evitaría sondear.
   - Odoo → SolarSim: sondeo de `search_read` con `write_date > cursor`, o una automatización de Odoo («Enviar notificación webhook», disponible desde Odoo 17, también en Online) hacia una ruta nueva de SolarSim firmada con HMAC. El webhook solo avisa; el conector vuelve a leer siempre el registro desde la API de Odoo.
6. **Conflictos**: si los dos lados cambiaron desde el último enlace, no se fusiona nada en silencio. Queda `status: conflict` visible en la app, coherente con la regla de la API de no fusionar precios concurrentes.

### Fases

| Fase | Alcance | Riesgo |
| --- | --- | --- |
| A1 | Clientes ↔ `res.partner` y emparejamiento inicial por RNC con revisión manual | Bajo: rutas y CAS ya existen |
| A2 | Propuesta → `crm.lead` (kWp, inversión, ahorro anual, retorno, enlace del visor, PDF adjunto) y etapa ↔ `commercial.status` | Medio: ejecutar el motor en el servidor con la misma política de funciones (`calculationMode`) que la app |
| A3 | Cotización emitida o aceptada → `sale.order` con sus líneas; el estado vuelve a SolarSim | Medio: productos sin pareja, moneda y tasa, ITBIS exonerado por línea |
| A4 | Catálogo ↔ productos y precios de proveedor | Alto: dos fuentes de verdad de precios; solo si Odoo lleva compras |

### Pruebas

Siguen las reglas de AGENTS.md: transporte de Odoo inyectable (nunca `fetch` real en `npm test`), un Odoo simulado para los contratos JSON-2 y las pruebas del servidor con el PostgreSQL efímero. Hay que probar como mínimo: idempotencia (reintentar no duplica `res.partner`), conflicto de los dos lados, borrado lógico en SolarSim (archivar en Odoo, nunca `unlink`), aislamiento entre organizaciones y token revocado.

## 3. Opción B: visor web embebido

### B1. SolarSim Web completa dentro de Odoo

Odoo carga la aplicación web en un iframe: una *client action* en el menú o una pestaña en la ficha del cliente o de la oportunidad.

**Bloqueos que hoy lo impiden** (son decisiones de seguridad deliberadas):

| Dónde | Qué hay | Cambio necesario |
| --- | --- | --- |
| `infra/services/solarsim-web/Caddyfile` | `X-Frame-Options "DENY"` | Quitarlo cuando haya lista de orígenes permitidos (XFO no admite listas) |
| `snippets/env-production.caddy` y `env-staging.caddy` | `frame-ancestors 'none'` | `frame-ancestors https://<odoo-exacto>` desde una variable por entorno (`SOLARSIM_FRAME_ANCESTORS`); nunca `*` |
| `infra/tests/webStagingSmoke.mjs` | Exige `'none'` y `DENY` | Exigir exactamente la lista configurada |
| `server/src/modules/agentAccess/oauth.ts` | `frame-ancestors 'none'` en la página de inicio de sesión OAuth | **No tocar**: el inicio de sesión nunca debe poder embeberse |

**Problemas de la aplicación dentro de un iframe de otro sitio:**

- **Almacenamiento particionado.** Chrome, Firefox y Safari separan `localStorage`, IndexedDB y Web Locks por sitio de nivel superior. La aplicación funciona, pero con una caché y una sesión distintas de las de `solarsim…` abierto directamente, y Safari puede borrarlas antes. Como el estado local es una caché de la API, no se pierde nada confirmado. Sí se pierde el trabajo pendiente si el navegador borra la partición antes de sincronizar.
- **Inicio de sesión.** Sin cambios, el usuario inicia sesión dentro del iframe. Para no pedirlo dos veces hace falta un **lanzamiento firmado**: el módulo de Odoo firma `{email, organización, exp ≤ 60 s, nonce}` con un secreto compartido de la integración, y una ruta nueva (`POST /api/auth/integration-launch`) lo canjea por la sesión normal si el correo es un miembro activo de esa organización. Nonce de un solo uso, nunca en la URL de forma persistente (`postMessage` o fragmento que se borra al leerlo).
- **Enlaces profundos.** La aplicación no tiene rutas por URL (no hay `pushState` ni lectura de parámetros). Para abrir «la propuesta de este cliente» hace falta un protocolo pequeño: `?open=project:<id>` o `client:<id>` leído una vez al arrancar, y `postMessage` con origen verificado en los dos sentidos (Odoo → abrir; SolarSim → «propuesta guardada o aprobada» para refrescar la ficha).
- **Tamaño.** Por debajo de 1024 px la web cambia al shell móvil. Dentro de Odoo, con su barra lateral, es fácil quedar por debajo, así que el iframe debe ocupar la acción completa.
- **Permisos.** El dictado del asistente necesita `allow="microphone"` en el iframe y `microphone=(self "https://<odoo>")` en `Permissions-Policy`. Descargar el PDF desde el iframe necesita `sandbox` con `allow-downloads` si se usa sandbox.
- **Requisito de Odoo.** El iframe en el backend exige un módulo propio (OWL), así que solo funciona en Odoo.sh o con instalación propia. En Odoo Online lo máximo es un botón con la URL que abre SolarSim en otra pestaña.

### B2. Solo el visor de propuestas publicado

El Worker `share-viewer` ya sirve la propuesta publicada en `/p/:id`, de solo lectura, sin sesión y sin datos internos.

- **Enlace** (sin cambios en SolarSim): la fase A2 guarda la URL del visor en la oportunidad y Odoo la muestra como un botón. Funciona también en Odoo Online.
- **Embebido**: hoy el Worker responde `X-Frame-Options: DENY` en todas las rutas. Habría que permitir `frame-ancestors <odoo>` solo en `/p/:id`, y nunca en `/api/share*`.

**Conclusión de B.** B2 con enlace cuesta casi nada y aporta la mayor parte del valor para ventas. B1 es útil si quieren trabajar *dentro* de Odoo, pero cambia la postura de seguridad del borde web y exige el lanzamiento firmado. No debería hacerse sin la integración de datos (A1/A2): sin ella, el iframe es una ventana, no una integración.

## 4. Opción C: integración por base de datos

> **Integrar las bases sí se puede: con un adaptador que habla con las dos API.** El `odoo-connector` de la opción A es justamente ese adaptador. Lee de SolarSim por su API y escribe en la base de Odoo a través de la API de Odoo (JSON-2), que pasa por el ORM. El resultado son registros nativos en la base de Odoo (`res.partner`, `crm.lead`, `sale.order`), mantenidos en sincronía con la base de SolarSim mediante `integration_links`. Lo que se descarta a continuación es saltarse las API y escribir o leer por SQL en cualquiera de las dos bases.

### C1. Base compartida o escritura directa en PostgreSQL: **descartada**

- Las tablas de SolarSim tienen invariantes que solo cumple la API:
  - CAS por `version`;
  - toda escritura de proyectos debe subir `updated_at` o los escritorios no la ven;
  - tombstones;
  - bloqueos por organización (`lockOrganization`, `solarsim-quotations:<org>`);
  - activos `asset:sha256:` validados;
  - `system_capacity_kwp` recalculado con `readEquipment`;
  - historial de versiones.

  Escribir por debajo de la API corrompe la sincronización de todos los clientes.
- El documento de una propuesta es `data_json` JSONB, cuya forma cambia con las migraciones (por ejemplo, la 006 eliminó el espejo de equipos). Odoo quedaría atado a ese esquema interno.
- Odoo, por su parte, exige que su ORM sea el único que escribe en su base (reglas de acceso, `write_date`, campos calculados, contabilidad).

### C2. Réplica de solo lectura para informes: **posible, con límites**

Sirve para que Odoo muestre o informe sobre datos de SolarSim sin conector.

- **Mecanismo**: un rol PostgreSQL de solo lectura sobre una réplica (replicación lógica o `postgres_fdw`) y, en Odoo, modelos `_auto = False` cuyo `init()` crea vistas SQL sobre esas tablas, filtradas por `organization_id`.
- **Requisitos**: Odoo con instalación propia (Odoo.sh no permite conectar su base con un servidor externo de esa forma) y red privada entre el servidor de Odoo y el CT de la base. Hoy la base no está expuesta y no debe estarlo a Internet.
- **Riesgos**:
  - acoplamiento al esquema interno: cada migración de SolarSim puede romper las vistas, sin la compuerta de versión mínima que protege a los clientes de la API;
  - las cifras de ahorro y retorno no están en la base (el motor no corre en el servidor), solo los datos de entrada;
  - sin los filtros por organización se filtran datos entre organizaciones.
- **Si se hace**: exponer **vistas de contrato estables** (`integration.v1_clients`, `integration.v1_projects` con columnas planas extraídas de `data_json`) mantenidas como parte de las migraciones y con prueba propia, nunca las tablas crudas.

### C3. Mover la persistencia de SolarSim a Odoo: **descartada**

Es la reescritura que ya rechazó el [ADR 0007](adr/0007-cotizaciones-entidad-propia.md) para las cotizaciones: otro stack, otros permisos, y el catálogo, el PDF y la sincronización sin conexión quedarían fuera.

## 5. Comparación

| | A. API | B1. App embebida | B2. Enlace o visor | C2. Réplica de lectura |
| --- | --- | --- | --- | --- |
| Odoo Online (plan Custom) | Sí | No | Sí (enlace) | No |
| Odoo.sh / instalación propia | Sí | Sí | Sí | Solo instalación propia |
| Datos en Odoo (CRM, ventas) | Sí, como registros nativos | No | Solo un enlace | Solo lectura, sin cifras del motor |
| Cambios en SolarSim | Alcance de token, migración 016, servicio nuevo | Cabeceras, lanzamiento firmado, enlaces profundos | Ninguno (enlace) / una cabecera (iframe) | Vistas de contrato y rol de lectura |
| Esfuerzo estimado | A1: 1–2 semanas; A2–A3: 3–5 semanas | 2–3 semanas sobre A1 | Días (dentro de A2) | 1–2 semanas + mantenimiento continuo |
| Riesgo principal | Fuente de verdad de precios (A4) | Debilitar la protección contra clickjacking; almacenamiento particionado | Ninguno relevante | Acoplamiento al esquema; exposición de la base |

## 6. Recomendación

1. **A1 + B2 (enlace)** primero: clientes sincronizados y botón al visor de la propuesta. Es lo más barato, funciona en cualquier alojamiento con API y no toca la postura de seguridad.
2. **A2 → A3** cuando el flujo comercial lo pida: oportunidad con cifras del motor y pedido de venta desde la cotización aceptada, con el estado de vuelta en SolarSim.
3. **B1** solo con Odoo.sh o instalación propia, después de A1, y con `frame-ancestors` limitado al origen exacto de Odoo más el lanzamiento firmado.
4. **Ninguna integración por base de datos** salvo necesidad de informes que la API no cubra, y entonces solo C2 con vistas de contrato versionadas.

## 7. Preguntas abiertas

- Alojamiento, plan, versión y edición del Odoo (§0).
- ¿Odoo lleva inventario y compras? Eso decide si el catálogo sigue mandando en SolarSim (A4).
- ¿Se factura en Odoo? Si sí, la cotización aceptada debe acabar en `sale.order` con impuestos y diario correctos (A3) y el ITBIS exonerado necesita su propio `account.tax`.
- ¿Una organización de SolarSim corresponde a una compañía de Odoo, o a varias?
- ¿Los usuarios de Odoo y de SolarSim comparten correo? Es la llave del lanzamiento firmado (B1) y de la autoría.

## Fuentes externas

- [External JSON-2 API, Odoo 19](https://www.odoo.com/documentation/19.0/pt_BR/developer/reference/external_api.html)
- [Aplazamiento de la retirada de XML-RPC/JSON-RPC (documentación de Odoo)](https://mergebot.odoo.com/odoo/documentation/pull/16765)
- [Migrar integraciones XML-RPC/JSON-RPC a JSON-2 (Cybrosys)](https://www.cybrosys.com/blog/how-to-migrate-xml-rpc-and-json-rpc-integrations-to-json-2-in-odoo-20)
