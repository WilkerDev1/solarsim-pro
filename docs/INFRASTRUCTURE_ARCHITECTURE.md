# Infraestructura y despliegue protegido

Runbook único para operar la API y su base de datos. Las composiciones de `infra/services/` son configuración de referencia: requieren secretos privados y conservar los volúmenes existentes. No desplegar ni tocar producción sin una solicitud explícita.

## Topología

Host Proxmox `pve01`; CT100 `app-server` con Docker: `solarsim-api`, `solarsim-db` (PostgreSQL 16), `caddy-proxy`, `cloudflared-tunnel` y la web corporativa, todos en la red Docker externa `solarsim_net`. No confundir este CT con `electsun-core`. El acceso autorizado pasa por `pve01`; si el host no responde, comprobar su estado desde el nodo en lugar de insistir con SSH. El visor de propuestas es un Worker de Cloudflare independiente (ver [workers/share-viewer/README.md](../workers/share-viewer/README.md)).

Antes de operar, comprobar conectividad, CT activo, salud de contenedores y espacio libre: cualquier estado registrado antes es una fotografía, no una garantía.

### Acceso y dominios

Las direcciones, usuarios y comandos SSH exactos no se publican en este repositorio: están en `docs/private/ACCESO_PRODUCCION.md`, un archivo local no versionado (`.gitignore`). Pídelo al responsable de la infraestructura.

| Destino | Cómo se llega |
|---|---|
| `app-server` desde la oficina | SSH por la LAN (alias `app-server`). |
| `app-server` desde fuera | Por Tailscale, saltando por el nodo Proxmox (comando exacto en el archivo privado). |
| Estado del CT | `pct status 100` en el nodo Proxmox. |
| API pública | `https://solarsim.electsun.net` (Cloudflare → `cloudflared-tunnel` → `caddy-proxy` → `solarsim-api:3000`). Solo HTTP: no sirve para desplegar. |
| Servidor MCP remoto (opcional) | CT dedicado a servidores MCP en `pve01`, con su propio túnel de Cloudflare; ver [Servidor MCP remoto](#servidor-mcp-remoto-ct-dedicado). |
| Web de SolarSim (staging y corte) | CT propio en `pve01` (p. ej. CT150 `solarsim-web-stg`) con su túnel; nada en el CT100. Ver [el runbook de la web](SOLARSIM_WEB_STAGING_AND_CUTOVER.md). |
| Visor de propuestas | `https://propuesta.electsun.net/p/<id>` (Worker `solarsim-share-viewer`, KV `PROPOSALS_KV`). Se despliega con `wrangler` desde cualquier lugar con la cuenta de Cloudflare. |

En el CT (con el usuario de servicio indicado en el archivo privado):

- `~/servicios/solarsim-api/` contiene `docker-compose.yml` (la imagen en ejecución), `.env` (0600, no imprimir) y las candidatas `docker-compose.<versión>-<sha>.candidate.yml`.
- `~/servicios/solarsim-build-<versión>-<sha>/` es el contexto de build: solo `server/` y `shared/` de la revisión aprobada (`git archive <sha> server shared`). No es un checkout git.
- `~/backups/solarsim-<versión>-<sha>-<UTC>/` (0700) guarda el checkpoint de cada despliegue.
- La base corre en `solarsim-db`: `docker exec solarsim-db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" …'`. Las migraciones aplicadas están en `schema_migrations`.

`/api/health` informa la versión de `server/package.json`, no la revisión: la revisión desplegada se lee en la etiqueta de la imagen (`docker inspect solarsim-api --format '{{.Config.Image}}'`).

## Reglas

- Nunca ejecutar `docker compose down -v`, borrar directorios de datos, sustituir PGDATA, restaurar un dump sobre la base viva como prueba ni subir dumps, imágenes o `.env` a GitHub o a artefactos de CI.
- PostgreSQL no publica puerto al host. No imprimir `.env` ni secretos. Archivos de secretos y respaldos con permisos 0600 en directorios privados.
- La imagen de la API se construye con contexto en la raíz del repositorio (`server/Dockerfile` necesita `shared/`): no copiar solo `server/` a una carpeta de servicio. El Dockerfile usa Node 24, usuario sin privilegios y healthcheck; `/api/health` comprueba disponibilidad real de la base.
- Las migraciones (`server/src/database/`) son aditivas, numeradas y se aplican al arrancar la API. Volver atrás nunca implica borrar tablas o columnas.
- Las pruebas de escritura se hacen solo en bases efímeras o staging sintético. Los contenedores locales de integración no demuestran que producción esté actualizada.

## Despliegue de la API

1. **Checkpoint.** Crear un directorio privado de respaldo (por ejemplo `~/backups/solarsim-<versión>-<fecha>` en la cuenta de servicio) con: dump PostgreSQL en formato custom, su `pg_restore --list`, la composición vigente (`docker-compose.before.yml`) y la imagen API en ejecución. Un listado de backup o un snapshot del CT no constituyen prueba de restauración.

   ```bash
   umask 077; D=~/backups/solarsim-<versión>-<sha>-$(date -u +%Y%m%dT%H%M%SZ); mkdir -m 700 "$D"
   cp ~/servicios/solarsim-api/docker-compose.yml "$D/docker-compose.before.yml"
   docker exec solarsim-db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$D/solarsim_prod.dump"
   docker exec -i solarsim-db pg_restore --list < "$D/solarsim_prod.dump" > "$D/pg_restore.list"
   docker save <imagen en ejecución> | gzip > "$D/<imagen>.tar.gz"
   ```

2. **Ensayo de restauración.** Desde la raíz de un checkout de la revisión a desplegar, con Docker local: `$S 'cat <checkpoint>/solarsim_prod.dump' | python3 scripts/qa/restoreBackupRehearsal.py`. El script guarda el dump completo (datos de producción) en una carpeta privada de `TMPDIR` (0700, archivo 0600) y la borra al terminar; si se interrumpe a la fuerza puede quedar `solarsim-logical-qa-*/input.dump`. Ejecutarlo solo en una máquina de confianza con disco cifrado y comprobar después que no quedan restos. Debe listar las migraciones de esa revisión (incluidas las nuevas: con la 012 la salida termina en `"migrations":[1,2,3,4,5,6,7,8,9,10,11,12]`). El script recibe el dump por stdin, lo restaura en PostgreSQL 16 sin red (`--network none`, 1 GB de memoria con los datos en tmpfs) con socket Unix privado, ejecuta `server/tests/backupRehearsal.ts` (migraciones del repositorio dos veces, conteos iguales, huellas iguales del contenido de cada propuesta salvo `specs`, `equipmentTotals` iguales antes y después, ningún proyecto con el espejo heredado, cero huérfanos) y `pg_amcheck --heapallindexed --parent-check`; al terminar elimina contenedor y temporales. No monta ni modifica la base de producción.
3. **Compatibilidad de clientes.** La API exige `baseVersion` (CAS), publicación autenticada y, desde la 2.7.1, `X-SolarSim-Client` con versión ≥ `MIN_CLIENT_VERSION` (426 en caso contrario; ver más abajo). Los clientes 2.6.0 y 2.7.0 dejan de sincronizar: coordinar la versión de escritorio y del Worker, avisar al equipo y exportar el trabajo pendiente de quienes vayan a cambiar.
4. **Construir y reemplazar solo la API.** La imagen se etiqueta `solarsim-api-api:<versión>-<sha corto>` para poder volver a ella. PostgreSQL, Caddy y el túnel no se recrean.

   - Subir el contexto y construir en el CT (con `S` = el comando SSH hacia `app-server`; desde fuera de la oficina, el salto por el nodo Proxmox):

     ```bash
     git archive <sha> server shared | $S 'B=~/servicios/solarsim-build-<versión>-<sha>; mkdir -p $B && tar -x -C $B && cd $B && docker build -f server/Dockerfile -t solarsim-api-api:<versión>-<sha> .'
     ```

   - Si el build en el CT falla con `EAI_AGAIN` (DNS de Docker hacia `registry.npmjs.org`), construir la misma revisión en local, pasar la imagen y comprobar que el id coincide:

     ```bash
     docker build -f server/Dockerfile -t solarsim-api-api:<versión>-<sha> .
     docker save solarsim-api-api:<versión>-<sha> | gzip | $S 'gunzip | docker load'
     ```

   - Cambiar la etiqueta en una candidata, sustituir la composición y recrear solo `api` (las migraciones nuevas se aplican al arrancar):

     ```bash
     cd ~/servicios/solarsim-api
     sed 's/<versión>-<sha anterior>/<versión>-<sha>/g' docker-compose.yml > docker-compose.<versión>-<sha>.candidate.yml
     cp docker-compose.<versión>-<sha>.candidate.yml docker-compose.yml
     docker compose up -d --no-deps --no-build api
     ```
5. **Verificar.** Contenedores `healthy` y sin reinicios; logs iniciales sin errores de conexión; `GET /api/health` local y público con la versión esperada y base conectada; `GET /api/auth/me` sin token responde 401; preflight CORS (`OPTIONS`) responde 204; health del Worker correcto. Después, comprobar login, roles y política con una cuenta autorizada, sin escrituras de prueba en datos reales.
6. **Worker y cliente.** Desplegar el Worker compatible justo después de la API (con la versión mínima activa, el Worker anterior no envía `X-SolarSim-Client` y la API rechaza su autorización con 426: hasta desplegar el nuevo, publicar propuestas responde 503; el Worker 2.7.1 es inofensivo con la API anterior, así que desplegarlo **antes** elimina esa ventana) y distribuir el cliente aprobado. Desde `workers/share-viewer/`:

   ```bash
   npx wrangler deployments list                      # anotar el Version ID actual para rollback
   npx wrangler deploy --message "SolarSim <versión> (<sha>)"
   npx wrangler rollback <version-id-anterior>        # solo si hay que volver atrás
   ```

   Verificar que una propuesta ya publicada (`npx wrangler kv key list --binding PROPOSALS_KV --remote`, claves `proposal:<id>`) sigue abriendo en `https://propuesta.electsun.net/p/<id>` y que `POST /api/share` sin token responde 401.

`npm run verify:compatibility` es solo un sondeo de salud y rechazo anónimo. Su salida 1 con `WARN` por contratos autenticados no ejercidos es deliberada: no autoriza un despliegue ni demuestra una caída. Los contratos de escritura se ensayan en staging (ver [QA.md](QA.md)).

### Versión 2.7.1 (historial): migración 006 y versión mínima de cliente

La 2.7.1 elimina el espejo heredado de los equipos (ADR 0001, oleada 4). `package.json` (raíz, `server/` y `workers/share-viewer/`) debe decir `2.7.1` antes de construir: el cliente y el Worker se identifican con esa versión y la API de la 2.7.1 rechaza todo lo anterior, así que un build de `beta` que aún diga `2.7.0` no puede hablar con ella (`npm run release:bump -- 2.7.1`, ver [Mantenimiento y releases](MAINTENANCE_AND_UPDATES.md)). Precondición: la release debe incluir las oleadas 2 y 3 del plan (lectores del renderer y escritor `equipmentGroups.ts` que usan `shared/equipment` y no escriben el espejo); la 006 solo borra el espejo una vez, y si un cliente aún lo lee o lo reescribe, las vistas muestran valores vacíos o el espejo reaparece. Orden obligatorio:

1. **Checkpoint** (paso 1) y **ensayo** (paso 2) con la imagen candidata. Antes de seguir, anotar los conteos de proyectos y, si se quiere una comprobación extra, una muestra de `system_capacity_kwp` y `version`: la migración no los modifica.
2. **Worker 2.7.1** (paso 6) antes de la API: es inofensivo con la API anterior, publica snapshots sin espejo y, con la versión mínima activa, evita la ventana en la que el Worker viejo (sin `X-SolarSim-Client`) recibe 426 de la API.
3. **Avisar al equipo antes de subir la API**, con la fecha y hora: desde ese momento SolarSim 2.6.x y 2.7.0 dejan de sincronizar (el trabajo local no se pierde) y deben actualizar a 2.7.1. Tener la release de escritorio firmada lista para publicar de inmediato.
4. **API con la migración 006.** Al arrancar aplica `migrateLegacySpecs` a `data_json.specs` de todos los proyectos (también papelera y otras organizaciones) en una sola transacción; no cambia `version`, `updated_at` ni el historial. `MIN_CLIENT_VERSION` queda en `2.7.1` por defecto. El ensayo debe terminar en `"migrations":[1,2,3,4,5,6]` con los mismos conteos que producción. Comprobar en la base:

   ```bash
   docker exec solarsim-db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT version, name FROM schema_migrations ORDER BY version" -c "SELECT count(*) AS proyectos, count(*) FILTER (WHERE (data_json->\$q\$specs\$q\$) ? \$q\$panelCount\$q\$) AS con_espejo FROM projects"'
   ```

   Esperado: la fila `6 | equipment_groups`, el mismo número de proyectos que antes y `con_espejo = 0`.
5. **Publicar la release de escritorio 2.7.1** firmada (ver [Mantenimiento y releases](MAINTENANCE_AND_UPDATES.md)) y confirmar que quienes sincronizan actualizaron; mientras no lo hagan, su sincronización devuelve 426 y el trabajo local queda pendiente.

Rollback: la imagen API anterior es compatible con los datos migrados (nunca leyó `specs`, salvo para calcular `system_capacity_kwp`, que calcularía en 0 para propuestas solo con grupos hasta volver a la 2.7.1). La 006 no se revierte con DDL; si hay que deshacerla, restaurar el checkpoint en una base nueva (sección siguiente).

Criterios para abortar: health o base fallidos, migración fallida, permisos incorrectos, pérdida no explicada de contenido o conteos, clientes antiguos todavía escribiendo, firmas ausentes o fallo de instalación.

### Versión 2.7.2: mantenimiento sin migración

La 2.7.2 (banco de baterías, supuestos y edición de proyecto: ADR 0002 a 0004) no cambia datos ni contrato de la API: el servidor solo cambia su número de versión. No hay migración (el ensayo debe terminar en `"migrations":[1,2,3,4,5,6]` con los mismos conteos) y `MIN_CLIENT_VERSION` sigue en `2.7.1`, así que los clientes 2.7.1 y 2.7.2 sincronizan con la API 2.7.2. `package.json` (raíz, `server/` y `workers/share-viewer/`) debe decir `2.7.2` antes de construir. Orden:

1. **Checkpoint** (paso 1) y **ensayo de restauración** (paso 2) con la imagen candidata: siguen siendo obligatorios aunque no haya migración.
2. **Worker 2.7.2** (paso 6): toma vigencia, retención y tasa de cambio de `shared/assumptions.ts`. Es compatible con la API 2.7.1 y con la 2.7.2.
3. **API 2.7.2** (paso 4): recrear solo `api`; no se aplica ninguna migración nueva. Verificar (paso 5) que `/api/health` informa `2.7.2`.
4. **Publicar la release de escritorio 2.7.2** firmada. La 2.7.2 no bloquea a ningún cliente 2.7.1 o posterior (`MIN_CLIENT_VERSION` sigue en 2.7.1), así que no hace falta coordinar el cambio. Las instalaciones 2.7.0 o anteriores que aún queden siguen recibiendo 426 como desde la 2.7.1: si alguien las usa, avisarle para que actualice y sincronice su trabajo pendiente.

Rollback: la imagen API anterior es compatible (mismos datos y migraciones). La sección anterior (2.7.1) se conserva como historial de la migración 006 y de la versión mínima.

### Versión 2.7.3: corrección del dock y actualización de dependencias

Igual que la 2.7.2: sin migración ni cambio de contrato, `MIN_CLIENT_VERSION` sigue en `2.7.1` y los clientes 2.7.1 o posteriores sincronizan con la API 2.7.3. Cambia el dock (precio kWh, #107) y se actualizan dependencias dentro de sus rangos compatibles (Electron 44.9, hono, wrangler; sin cambios mayores). Al construir la API, usar `--pull` para tomar la última imagen `node:24-alpine` (Node 24 LTS). Mismo orden que la 2.7.2: checkpoint y ensayo, Worker, API y release firmada. Además se actualiza la imagen de `cloudflared-tunnel` (recrear solo ese contenedor y comprobar que `/api/health` vuelve a responder por el dominio público). Antes de recrearlo, anotar la imagen en uso (`docker inspect cloudflared-tunnel --format '{{.Config.Image}} {{.Image}}'`): el rollback es volver a esa imagen y recrear solo `cloudflared-tunnel`. La 2.7.3 incluye también el README nuevo (#105) y la salida de las direcciones de producción de los archivos versionados (#106).

### Versión 2.7.4: ítems ocultos en la factura y fecha de creación

Incluye la **migración 007** (`project_created_at`). En las propuestas sincronizadas antes de esta versión, baja `created_at` al `data_json.createdAt` del cliente si ese valor es anterior; la regla de validez está en `shared/proposalDates.ts`. Nunca mueve una fecha hacia adelante y no cambia `version`. En las filas que corrige mueve `updated_at`, así que solo esas vuelven a descargarse en los clientes; no hay conflictos CAS. `MIN_CLIENT_VERSION` sigue en `2.7.1`.

El orden es el mismo que en la 2.7.3:

1. Checkpoint y ensayo de restauración. El ensayo debe terminar en `[1..7]`.
2. Worker. El visor oculta los ítems marcados con «Oculto en factura». Sin el Worker nuevo, los enlaces compartidos siguen listándolos.
3. API.
4. Release firmada.

Rollback: la imagen 2.7.3 es compatible con la migración 007. La migración solo cambia `created_at`/`updated_at` y no añade tablas ni columnas.

### Versión 2.8.0: régimen SIE-007-2026 y política de funciones con dos claves

Cambia el **contrato** de la política de funciones: pasa de una clave (`selfConsumptionProjection`) a dos (`selfConsumptionProjection`, `netMeteringRegimeSelector`). Sin migración: la columna `feature_settings` no cambia y la lectura completa la clave que falta con su valor por defecto (`netMeteringRegimeSelector: true`).

- **Lectura según la versión del cliente.** `GET /api/organization/features`, la respuesta del PATCH y `featurePolicy` de las autorizaciones de publicación del Worker devuelven la forma de una clave a los clientes anteriores a `FEATURE_POLICY_V2_CLIENT_VERSION` (`shared/clientVersion.ts`, `2.8.0`) y la de dos a esa versión o posteriores (`featureSettingsForClient`). Sin `X-SolarSim-Client` válido se devuelve la de una clave (la que entiende cualquier cliente que no se identifica; en la práctica la puerta de versión mínima ya responde 426 antes). El cliente 2.7.4 valida «exactamente una clave»: si recibiera dos, fallaría la consulta de la política y, con ella, **la publicación web** (que exige la política confirmada); el inicio de sesión y el refresco no leen la política.
- **Guardado.** PATCH solo ADMIN (rol actual en base de datos, `lockOrganizationAdmin`; un rol falso en el JWT da 403) con CAS `baseVersion` (409). Exige la forma completa: un cliente anterior que envía una sola clave recibe 400 y no puede borrar la clave nueva.
- **Versión mínima.** No hace falta subirla para desplegar: un cliente 2.7.4 sigue funcionando con la API nueva (lee una clave y no puede guardar funciones, 400). Subir `MIN_CLIENT_VERSION` a `2.8.0` es opcional y cuando se decida (actualización obligatoria): al hacerlo, la lectura por versión deja de tener efecto. `FEATURE_POLICY_V2_CLIENT_VERSION` debe coincidir con la versión de la release que incluya este cambio; si la release cambia de número, ajustarlo antes de construir.

Orden (ya no es frágil):

1. Checkpoint y ensayo de restauración. La 008 del MCP remoto ya está en producción: el ensayo termina en `[1..8]`.
2. **API** y **Worker** de la nueva versión, en cualquier orden. Los clientes 2.7.4 siguen leyendo una clave.
3. **Release de escritorio** firmada 2.8.0. Con la API anterior también funciona (acepta una clave y completa el resto); solo no puede guardar funciones hasta que la API sea la nueva.
4. Opcional: subir `MIN_CLIENT_VERSION` a `2.8.0` (y `DEFAULT_MIN_CLIENT_VERSION` en una release posterior) cuando se quiera obligar a actualizar.

Rollback: la imagen 2.7.4 es compatible con los datos (normaliza `feature_settings` a una clave e ignora la otra). Si una política se guardó con `netMeteringRegimeSelector: false` y un cliente 2.7.4 la vuelve a guardar con la API anterior, la clave se pierde y vuelve al valor por defecto (visible).

### Cotizaciones: política de funciones con tres claves (`FEATURE_POLICY_V3_CLIENT_VERSION`)

La política gana la clave `quotations` (función «Cotizaciones», activada por defecto). Sin migración: la fila que no la tiene vale el defecto al leerse.

- **Reparto por versión.** La API lee y guarda según `X-SolarSim-Client` (`featureKeysForClient`): antes de `FEATURE_POLICY_V2_CLIENT_VERSION` (2.8.0), una clave; desde 2.8.0 y antes de `FEATURE_POLICY_V3_CLIENT_VERSION` (`shared/clientVersion.ts`, `2.10.0`; una prerrelease `2.10.0-beta.N` es anterior), dos; desde esa versión, tres. El PATCH acepta exactamente las claves de esa versión y las **fusiona** con la fila guardada: un cliente 2.9.x (o una compilación de `beta` que aún se identifica como 2.9.4) guarda sus dos claves sin tocar `quotations`, y uno que envíe tres recibe 400. Los anteriores a 2.8.0 no guardan.
- **Cliente.** Guarda solo las claves que el servidor le devolvió (`managedFeatures` de la política); las demás se muestran deshabilitadas en Ajustes con «Disponible para la organización a partir de la versión X del cliente», así nunca inventa ni pisa un valor.
- **Orden: API antes que el cliente.**
  1. Checkpoint y ensayo de restauración.
  2. **API** (y Worker) de la versión nueva. Los clientes 2.9.x siguen leyendo y guardando sus dos claves.
  3. **Release de escritorio** con versión ≥ `FEATURE_POLICY_V3_CLIENT_VERSION` (lo exigen `release:bump` y `release:manifests`, ver [Mantenimiento](MAINTENANCE_AND_UPDATES.md#publicar-una-versión-de-escritorio)). Contra una API anterior el cliente nuevo funciona con dos claves, pero la organización no puede gestionar las cotizaciones (quedan visibles por defecto) hasta que la API sea la nueva.
- **Marcha atrás.** Volver a una API 2.9.x es compatible con los datos (lee dos claves), pero su PATCH **reemplaza** la fila con esas dos: la primera vez que alguien guarde la política, `quotations` se pierde y vuelve al defecto (visible). Además, la API 2.9.x tampoco devuelve esa clave al leer: desde el momento de la marcha atrás, y aunque nadie guarde, los clientes 2.10 de las organizaciones que la apagaron vuelven a mostrar Cotizaciones. Antes de volver atrás, anotar el valor de `quotations` de cada organización que la haya apagado y reaplicarlo tras recuperar la API nueva.
- **Versión mínima.** No cambia. Cuando `MIN_CLIENT_VERSION` alcance `FEATURE_POLICY_V3_CLIENT_VERSION`, el reparto por versión deja de tener efecto.

### Versión 2.8.2: imágenes del documento una sola vez (migración 009)

Migración aditiva 009 (`document_assets`) con relleno: mueve logos y miniaturas de anexos de cada propuesta a la tabla y deja referencias, sin cambiar `version` ni `updated_at` ([API](DATABASE_AND_API_SPECIFICATION.md#imágenes-del-documento-migración-009)). Los clientes que no piden `?assetRefs=1` (2.8.1 y anteriores, agentes) siguen recibiendo las imágenes en línea: `MIN_CLIENT_VERSION` no cambia.

1. Checkpoint y ensayo de restauración. El ensayo debe terminar en `[1..9]` y conservar la huella de cada propuesta (se compara con las referencias resueltas). Anotar el tamaño de `projects` antes y después (`SELECT pg_size_pretty(pg_total_relation_size('projects'))`).
2. **API** (aplica la 009 al arrancar, en una transacción) y **Worker**, en cualquier orden: el Worker no cambia de contrato.
3. **Release de escritorio** 2.8.2. Con la API anterior también funciona: esa API nunca devuelve referencias y el cliente entonces nunca las envía.

Rollback: una imagen anterior a la 009 serviría las referencias tal cual (los logos no se verían) y guardaría lo que reciba. Volver atrás exige restaurar el checkpoint en una base nueva y reconciliar las escrituras posteriores (sección siguiente); no desplegar una API anterior sobre la base migrada.

### Versión 2.9.0: registros de precio (migración 010) y versión mínima 2.9.0

Migración aditiva 010 (`equipment_price_observations`, [ADR 0006](adr/0006-precio-generico-e-historial.md)). Crea una tabla vacía y no toca otras: no rellena registros a partir de las ofertas existentes. La 2.9.0 también trae campos nuevos de tarifas (opciones de liquidación SIE-007) que los clientes anteriores ignoran, por lo que mostrarían otras cifras de una propuesta sincronizada. Por eso `MIN_CLIENT_VERSION` sube a `2.9.0`.

1. Checkpoint y ensayo de restauración. El ensayo debe terminar en `[1..10]` con los mismos conteos que producción.
2. **API** (aplica la 010 al arrancar) con `MIN_CLIENT_VERSION` todavía en `2.8.0`, y **Worker** 2.9.0. El orden entre ellos da igual: el Worker no cambia de contrato.
3. **MCP remoto** 2.9.0 (`get_price_history` y el precio genérico en la consulta de equipos), con el procedimiento de su CT. Contra una API sin la 010, el MCP responde `unsupported` y el genérico sale `null`.
4. **Release de escritorio** 2.9.0, firmada y publicada.
5. Subir `MIN_CLIENT_VERSION=2.9.0` en el `.env` de la API y recrear solo `api` ([versión mínima](MAINTENANCE_AND_UPDATES.md#versión-mínima-de-cliente)).

Rollback: una API anterior a la 010 no usa la tabla nueva y funcionaría sobre la base migrada, pero los clientes 2.9.0 recibirían 404 en `/api/equipment-prices/*`; en ese caso conservan su cola local sin mostrar errores. La 010 no se revierte con DDL. Para volver a un estado sin la tabla, restaurar el checkpoint en una base nueva (sección siguiente). Los registros confirmados después del checkpoint se perderían.

### Versión 2.10.0: cotizaciones (migraciones 011 y 012)

Lista completa en [Cotizaciones](QUOTATIONS.md#qué-exige-el-release-2100).

1. Checkpoint y ensayo de restauración. El ensayo debe terminar en `[1..12]` con los mismos conteos que producción.
2. **API** 2.10.0 (aplica la 011 y la 012 al arrancar; solo crean tablas nuevas). Trae además `POST /api/document-assets` y `GET /api/document-assets/:sha256/file`. Los clientes 2.9.x siguen leyendo y guardando sus dos claves de la política.
3. **Worker** y **MCP remoto** 2.10.0: solo cambia el número de versión; redesplegarlos es opcional.
4. **Release de escritorio** 2.10.0, firmada y publicada, después de la API.
5. `MIN_CLIENT_VERSION` no cambia.
6. Rollback: ver [Cotizaciones: política de funciones con tres claves](#cotizaciones-política-de-funciones-con-tres-claves-feature_policy_v3_client_version). Además, la API anterior no desenlaza cotizaciones al borrar clientes o carpetas.

### Clave de IA de la organización (migración 014)

Aditivo y sin variables obligatorias ([ADR 0014](adr/0014-clave-de-ia-de-la-organizacion.md)). La API va **antes** que los clientes.

1. Checkpoint y ensayo de restauración. El ensayo debe terminar en `[1..14]`.
2. Opcional: `AI_KEY_ENCRYPTION_SECRET` (32 caracteres o más, aleatorio) en el `.env` de la API. Sin ella, el cifrado se deriva de `JWT_SECRET`. Si se pone, guardarla con los demás secretos: perderla obliga a volver a escribir la clave.
3. **API**: aplica la 014 al arrancar. El contenedor necesita salida HTTPS a `generativelanguage.googleapis.com` y, desde la 015, a `api.anthropic.com`. Los clientes anteriores siguen igual, con la clave de cada dispositivo.
4. **Web** (bundle e imagen de Caddy: en modo proxy sube a 34 MB el límite de `/api/ai/gemini/*`) y **release de escritorio**, en cualquier orden. Con una API anterior también funcionan: la ruta de estado responde 404 y usan la clave del dispositivo.
5. Un ADMIN entra en Ajustes → IA y pulsa «Usar la clave de este dispositivo para toda la organización», o la añade. Comprobar con una cuenta EDITOR que el asistente responde sin clave.
6. Worker y MCP remoto no cambian. `MIN_CLIENT_VERSION` tampoco.

Rollback: la imagen anterior de la API ignora la tabla (no borrarla). Los clientes nuevos reciben 404 y vuelven a la clave del dispositivo; quien no tenga una se queda sin IA hasta escribirla. Al volver a la API nueva, la clave guardada sigue ahí. Para cortar solo esta función sin rollback, un ADMIN quita la clave en Ajustes → IA. Una API temporal (naski) descifra la clave si arranca con los mismos secretos; si no, la muestra como pendiente de volver a escribir.

### Claves de IA por proveedor: Anthropic (migración 015)

Aditivo y sin variables nuevas ([ADR 0015](adr/0015-proveedor-anthropic-claude.md)). Aquí la API va **obligatoriamente antes** que la web y el escritorio: los clientes nuevos solo consultan `/api/organization/ai-keys`, y con una API anterior reciben 404 y dejan de usar la clave de la organización, también la de Gemini.

1. Checkpoint y ensayo de restauración. El ensayo debe terminar en `[1..15]`.
2. Comprobar desde la red del contenedor de la API la salida HTTPS a `api.anthropic.com`, además de `generativelanguage.googleapis.com`.
3. **API**: aplica la 015 al arrancar (una tabla vacía; `organization_ai_keys` no cambia). Los clientes 2.16.0 siguen igual.
4. **Web**: bundle e imagen de Caddy, cuya CSP (`infra/services/solarsim-web/snippets/env-production.caddy` y `env-staging.caddy`) añade `https://api.anthropic.com` a `connect-src`, y cuyo modo `proxy` (`api-proxy.caddy`) sube a 34 MB el límite tanto de `/api/ai/gemini/*` como de `/api/ai/anthropic/*`. Sin la imagen nueva, el navegador bloquea Claude con la clave del dispositivo.
5. **Release de escritorio**, tras la [verificación en vivo](adr/0015-proveedor-anthropic-claude.md#verificación-en-vivo-antes-del-release).
6. Worker y MCP remoto no cambian. `MIN_CLIENT_VERSION` tampoco.

Rollback: la API 2.16.0 ignora la tabla nueva (no borrarla) y sigue leyendo la clave de Gemini, pero los clientes nuevos pasan a la clave del dispositivo hasta que vuelva la API nueva. Si el rollback va a durar, devolver también la web a su imagen anterior.

### Organización única: marcar la principal (migración 016)

Desde esta API solo la organización marcada con `organizations.is_primary` da acceso ([Organización única](DATABASE_AND_API_SPECIFICATION.md#organización-única)). Sin principal marcada la API **no arranca** (solo el staging, el desarrollo y las pruebas lo permiten con `ALLOW_UNCONFIGURED_PRIMARY=true`, y entonces el inicio de sesión responde 503 `server_not_configured`), y la composición de producción exige `PRIMARY_ORGANIZATION_ID`: hay que **marcarla antes** de recrear la API. Producción nunca define `ALLOW_UNCONFIGURED_PRIMARY`. En producción es la organización real de Electsun, `org-1788200140174-n0rgw`, cuyo id nunca cambia. `org-electsun-default` (catálogo de referencia) nunca puede ser principal y la CLI la rechaza.

> **No desplegar esta API sin el gestor de cuentas.** La organización única (PR #330) y el gestor de cuentas (PR #334) se fusionan y se despliegan **juntos, en una sola imagen**. En una imagen que solo tenga la primera, `must_change_password` se guarda pero **no restringe nada**: quien entra con la contraseña temporal de `bootstrap`, o trasladado con `--require-password-change`, usa toda la API y puede crear accesos de agente sin haberla cambiado. La obligación existe solo desde el gestor de cuentas (403 `password_change_required`). Antes de construir, comprobar que la revisión lo trae: `git grep -q password_change_required <sha> -- shared/accounts.ts`.

1. **Checkpoint** y ensayo de restauración. El ensayo debe terminar en `[1..16]`.
2. **Construir la imagen** y preparar la composición candidata como en el paso 4 del [despliegue](#despliegue-de-la-api), **sin** `up` todavía, con `PRIMARY_ORGANIZATION_ID=org-1788200140174-n0rgw` ya en el `.env` de la API: la composición la exige y no se interpreta sin ella (tampoco para los `run --rm` siguientes). **La candidata no puede salir solo de cambiar la etiqueta de la composición anterior** (el `sed` del paso 4): esa composición no declara la variable en `environment:` del servicio `api`, y ponerla en el `.env` no basta para que llegue al contenedor. Tras el `sed`, añadir a mano en `environment:` de `api` de la candidata la línea de `infra/services/solarsim-api/docker-compose.yml` de esta revisión (`PRIMARY_ORGANIZATION_ID: ${PRIMARY_ORGANIZATION_ID:?…}` y, para el gestor de cuentas, `REFRESH_WINDOW_DAYS: ${REFRESH_WINDOW_DAYS:-30}`: sin declararla, el valor del `.env` no se aplica y rige el predeterminado de 30 días), sin tocar `docker-compose.yml` ni la copia del checkpoint (`docker-compose.before.yml`), que son la vuelta atrás. Comprobar antes de seguir que `docker compose -f $C config | grep PRIMARY_ORGANIZATION_ID` muestra el id; si no muestra nada, la candidata está mal preparada. Las órdenes siguientes usan la imagen nueva en contenedores de un solo uso, en la red de la base, mientras la API anterior sigue sirviendo:

   ```bash
   cd ~/servicios/solarsim-api
   C=docker-compose.<versión>-<sha>.candidate.yml
   docker compose -f $C run --rm --no-deps api node dist/server/src/cli/migrate.js
   ```

   Debe imprimir `{"migrations":[1,…,16]}`. La 016 es aditiva y la API 2.17.1 sigue funcionando sobre ella.
3. **Inventario** (solo lectura):

   ```bash
   docker compose -f $C run --rm --no-deps api node dist/server/src/cli/primaryOrganization.js --org org-1788200140174-n0rgw --dry-run
   ```

   Revisar el JSON: `organizations` (cuentas, activas y propuestas de cada una; las demás quedan retiradas), `usersByOrganization`, `membershipsIntoTarget`, `pendingInvitations` (dejan de servir: avisar a quien la esperaba y crearle la cuenta), `agentGrants` (siguen valiendo si su dueño está en la principal) y `adoptable`/`blockedWithoutAdopt` (sin `--adopt`, `wouldAdopt` sale siempre vacío). Si `adoptable` no está vacío, son cuentas cuyo único vínculo con la principal es una membresía secundaria: confirmar con el responsable, repetir el ensayo con `--adopt --dry-run` para ver en `wouldAdopt` exactamente a quién movería, y solo entonces usar `--adopt`, que las mueve a la principal con el rol de esa membresía. Guardar la salida con el checkpoint.

   **Invitaciones de producción.** Desde esta API las invitaciones responden 410 y dejan de servir. En el ensayo con la copia real del 2026-12-13 la única invitación del inventario ya había caducado (2026-10-15) y su correo tenía cuenta activa en la organización principal, así que no hizo falta `--adopt-email`; el caso general sigue descrito por si aparece otra. Si el correo de una invitación no tiene cuenta, un ADMIN la crea desde «Cuentas del equipo». Si el correo ya tiene cuenta en una organización retirada (el correo es único en toda la base), crearla responde 409 `email_in_retired_organization` y hay que trasladarla después del paso 4:

   ```bash
   docker compose -f $C run --rm --no-deps api node dist/server/src/cli/primaryOrganization.js --adopt-email <correo> --role EDITOR --dry-run
   ```

   No añadir aquí `--require-password-change`: en este paso nadie tiene todavía el cliente con cambio de contraseña y la persona quedaría bloqueada ([ventana](#gestor-de-cuentas-contraseñas-temporales)). Revisar el plan (`fromOrganizationId`, `role`, `suspendedIn`) y repetir sin `--dry-run`. Si `suspendedIn` no está vacío, un ADMIN había suspendido a esa persona (`own`: su cuenta; `primary`: su membresía en Electsun) y la orden se niega (`error`, salida 1): confirmarlo con el responsable antes de añadir `--reactivate`, que le devuelve el acceso. En una transacción la cuenta pasa a la principal con ese rol (LECTOR si no se indica), sube `auth_version` (sus tokens anteriores mueren), se revocan sus accesos de agente, deja su organización anterior como membresía inactiva y, con `--require-password-change`, debe cambiar la contraseña al entrar. Los datos de la organización retirada no se mueven. Repetirlo no cambia nada (`changed: false`). Comunicarle la contraseña de siempre o, si no la recuerda, que un ADMIN se la restablezca.
4. **Marcar**: la misma orden sin `--dry-run` (y con `--adopt` solo si se decidió en el paso anterior). Una sola transacción quita la marca anterior y pone la nueva. La API anterior ignora la columna, así que no cambia nada hasta recrearla.
5. **Comprobar antes del `up`**, con la API anterior todavía sirviendo. `PRIMARY_ORGANIZATION_ID` (definida en el paso 2) es solo una comprobación: si no coincide con la fila marcada, o no hay ninguna, la API nueva no arranca. Con el mismo id que está en el `.env`, escrito a mano:

   ```bash
   docker compose -f $C config | grep PRIMARY_ORGANIZATION_ID
   docker compose -f $C run --rm --no-deps api node dist/server/src/cli/primaryOrganization.js --org "<id>" --dry-run
   ```

   Seguir solo si `current.id` es exactamente ese id (`current` es la principal marcada; `null` significa que falta el paso 4) y la primera orden muestra el mismo valor.
6. **API**: copiar la candidata y `docker compose up -d --no-deps --no-build api`. **Este paso elimina el contenedor anterior antes de saber si el nuevo arranca**: con un valor que no coincide, `restart: unless-stopped` deja la API en un bucle de reinicios y sin servicio. (Solo si la variable *falta* se conserva el contenedor anterior, porque Compose no llega a interpretar la composición). Comprobar enseguida `docker compose ps api` y `docker compose logs --tail 50 api`; si reinicia con `PRIMARY_ORGANIZATION_ID does not match…` y no se corrige al momento (arreglar el `.env` y repetir el `up`), volver a la composición del checkpoint:

   ```bash
   cp ~/backups/<checkpoint>/docker-compose.before.yml docker-compose.yml
   docker compose up -d --no-deps --no-build api
   ```

   La imagen anterior funciona sobre la 016 (ver el rollback de esta sección). Con la API arrancada, verificar como en el paso 5 del despliegue y además: una cuenta de Electsun inicia sesión, `GET /api/organizations` devuelve una sola organización y `POST /api/auth/register` responde 403 `registration_disabled`.
7. **Web**: la imagen de Caddy nueva devuelve en modo `proxy` el mismo cuerpo de registro cerrado que la API. Es un cambio de texto; puede ir después.
8. Worker y MCP remoto no cambian (el selector de organizaciones del OAuth desaparece en la API). `MIN_CLIENT_VERSION` tampoco.

Instalación nueva (sin datos): elegir el id, ponerlo en `PRIMARY_ORGANIZATION_ID` del `.env` y ejecutar, con ese mismo id escrito a mano (la shell del host no lee el `.env`: `"$PRIMARY_ORGANIZATION_ID"` llegaría vacío), `docker compose run --rm --no-deps api node dist/server/src/cli/bootstrap.js --org-id "<id>" --org-name <nombre> --admin-name <nombre> --admin-email <correo>`, que crea la organización principal y su primer ADMIN, e imprime una sola vez su contraseña temporal. `--admin-password-stdin` (con `-T` y la contraseña por la entrada estándar) la fija sin imprimirla, como hace el staging.

Rollback: la imagen anterior funciona sobre la 016 y la marca, pero vuelve a abrir el registro, las invitaciones y el acceso de las organizaciones retiradas. No quitar la marca: la API nueva la necesita al volver. Al volver a la imagen anterior, los tokens (JWT y de agente) de las cuentas de organizaciones retiradas vuelven a valer y `POST /api/auth/register` vuelve a crear organizaciones: Caddy cierra el registro solo en la web; el escritorio llama a la API directamente y no pasa por esa regla. Un rollback corto basta revisarlo al volver; uno largo exige revisar al terminar las cuentas, organizaciones, invitaciones y accesos de agente creados o usados mientras tanto (`primaryOrganization --org <id> --dry-run` los lista) y suspender o revocar lo que no corresponda.

### Gestor de cuentas (contraseñas temporales)

La API del [gestor de cuentas](DATABASE_AND_API_SPECIFICATION.md#gestor-de-cuentas) va en la misma imagen que la organización única, después de marcar la principal (sección anterior), y no añade migración: usa las columnas de la 016.

1. **Checkpoint** y ensayo hasta `[1..16]`, como siempre. Guardar con él la salida del `--dry-run` de `primaryOrganization` (inventario de cuentas por organización): es la referencia para revisar después quién quedó activo.
2. Opcional: `REFRESH_WINDOW_DAYS` en el `.env` (por defecto 30). Un valor fuera de 1–365 impide arrancar: como en el [paso 6 de la sección anterior](#organización-única-marcar-la-principal-migración-016), `docker compose up -d` ya habrá eliminado el contenedor anterior y la API queda en un bucle de reinicios. Comprobar el valor antes del `up` (`docker compose -f $C config | grep REFRESH_WINDOW_DAYS`) y, si ocurre, corregir el `.env` y repetir el `up`, o volver a `docker-compose.before.yml`.
3. **API primero**, con `MIN_CLIENT_VERSION` sin cambios: `docker compose up -d --no-deps --no-build api`. Verificar además que un ADMIN lista el equipo con `version`, `status` y `mustChangePassword` (`GET /api/users`) y que `GET /api/bootstrap` responde con su sesión. El cliente nuevo necesita esta API: contra la anterior, crear una cuenta da 400, `/api/auth/password`, `/api/me/profile` y `/api/bootstrap` dan 404, y las cuentas llegan sin `version`.
4. **Cliente** (web y release de escritorio) con las páginas «Cuentas del equipo» y «Mi cuenta», solo cuando la API ya está verificada.
5. **Worker y MCP remoto en esa misma versión**, antes de subir el mínimo: también pasan por la compuerta de versión. Con el mínimo por encima de la suya, el Worker responde 503 al publicar propuestas y las herramientas del MCP, `service_outdated`.
6. **Subir `MIN_CLIENT_VERSION`** a la versión de ese cliente en el `.env` y recrear solo `api` ([procedimiento](MAINTENANCE_AND_UPDATES.md#versión-mínima-de-cliente)), enseguida después de los pasos 4 y 5.
7. Las sesiones de Electsun siguen valiendo: el despliegue no cambia `auth_version`. Quien reciba una contraseña temporal (alta o restablecimiento) solo puede cambiarla hasta hacerlo; también sus tokens de agente.

**Ventana entre los pasos 3 y 6.** Los clientes anteriores (2.17.1 y 2.18.0) siguen sincronizando, pero no conocen las contraseñas temporales:

- No administran cuentas: la API les responde 400 `client_update_required` («Actualiza SolarSim para administrar cuentas») al crear, editar, restablecer o retirar.
- Una persona con uno de esos clientes a la que un ADMIN le restablece la contraseña (desde el cliente nuevo) **inicia sesión pero recibe 403 `password_change_required` en todo lo demás, sin pantalla para cambiarla**. Lo mismo ocurre con una cuenta recién creada o trasladada con `--require-password-change`.

Por eso, hasta completar el paso 6 no se crean cuentas, no se restablecen contraseñas y no se usa `--require-password-change`, salvo que esa persona ya tenga el cliente nuevo. Si hace falta antes, adelantar los pasos 4 a 6. A quien ya quedó atrapado le basta actualizar e iniciar sesión.

La cuenta que crea la CLI `bootstrap` sin `--admin-password-stdin` debe cambiar su contraseña temporal al entrar; con la bandera la contraseña ya es la definitiva.

Rollback: la API anterior ignora `must_change_password`, así que una cuenta con contraseña temporal entraría con ella sin cambiarla; también vuelve a admitir el registro público, las invitaciones y las organizaciones retiradas. **Condición para volver atrás:** que `SELECT email FROM users WHERE must_change_password AND is_active` no devuelva filas. Si devuelve alguna, antes de restaurar la imagen anterior hay que suspender esas cuentas con la API nueva (la suspensión revoca sus sesiones y accesos de agente) y reactivarlas con una contraseña nueva cuando la API nueva vuelva; avisar no basta. Por eso no se crean cuentas ni se restablecen contraseñas hasta haber subido `MIN_CLIENT_VERSION`: mientras tanto esa consulta sale vacía y el rollback es inmediato. Los clientes 2.19.0 dependen de `/api/bootstrap` y `/api/auth/password`: con la API anterior no completan un primer acceso ni un cambio de contraseña, así que el rollback de la API va acompañado del rollback de la web y de no publicar (o retirar) el escritorio 2.19.0.

## Rollback de la API

1. Detener escritores nuevos y coordinar clientes. Guardar un dump posterior que contenga las escrituras recientes.
2. Restaurar la composición anterior del checkpoint y recrear solo la API con `up -d --no-deps --no-build api`, usando una imagen anterior **compatible con las migraciones aplicadas** y con los secretos actuales. Una API que desconozca membresías secundarias o revocaciones (anterior a la migración 003) no es un rollback válido: podría conceder acceso indebido.
3. Mantener la misma base, credenciales y volúmenes. No borrar tablas ni columnas, no restaurar el dump sobre la base viva y conservar las publicaciones existentes en KV.
4. Si el rollback de aplicación no resuelve un fallo de datos, restaurar el respaldo en una base nueva, verificarla y reconciliar explícitamente las escrituras posteriores al checkpoint antes de cambiar el destino. Un snapshot anterior del CT no es un rollback seguro de datos que recibieron escrituras nuevas. Desde la 2.8.2 los escritorios descargan solo lo cambiado desde su último cursor: tras restaurar datos a un punto anterior, sus copias más nuevas no se reemplazan solas; pedir a cada usuario «Sincronizar ahora» en Ajustes (descarga completa).

## Servidor MCP remoto (CT dedicado)

Arquitectura, variables y modelo de amenazas en [MCP_REMOTE.md](MCP_REMOTE.md). El servicio `mcp-remote` corre en un CT de `pve01` dedicado a servidores MCP, separado del CT100; es sin estado y **no** tiene credenciales de PostgreSQL ni `JWT_SECRET`: solo conoce la dirección de la API y reenvía el token del agente. Los nombres del CT, su IP y el hostname público definitivo se anotan en el archivo privado.

**Requisitos del CT.** LXC sin privilegios con Docker (o Node 24 si se prefiere systemd), 1 vCPU, 512 MB de RAM y 2 GB de disco bastan; IP fija como el CT100 (ver [Red de pve01](#red-de-pve01-y-del-ct100)); salida HTTPS a Cloudflare para su propio túnel y acceso a la API (ver más abajo). Sin puertos publicados a Internet: solo el túnel.

1. **API primero.** Desplegar la API de esta versión con el procedimiento habitual (checkpoint, ensayo; el ensayo debe terminar en `"migrations":[1,…,8]`: la 008 crea `agent_grants`, `agent_tokens`, `oauth_clients`, `oauth_codes` y `agent_activity`, aditiva). Con `MCP_REMOTE_ENABLED` ausente nada cambia para los clientes.
2. **Ruta interna CT MCP → API.** Elegir una:
   - *Recomendada al empezar:* `API_INTERNAL_URL=https://solarsim.electsun.net` (la URL pública). Cero cambios en el CT100 y TLS de extremo a extremo; añade la latencia del paso por Cloudflare.
   - *Red interna:* un sitio extra en Caddy del CT100 que escuche en la IP de LAN (p. ej. `:8081`, publicado solo en esa IP) con `@mcp remote_ip <IP del CT MCP>` → `reverse_proxy solarsim-api:3000` y `respond 403` para el resto, más una regla del cortafuegos de Proxmox que solo permita ese puerto desde el CT MCP. Entonces `API_INTERNAL_URL=http://<IP LAN del CT100>:8081`. Los tokens viajan sin TLS por el puente de `pve01`: aceptable solo si esa red es de confianza (decisión del responsable).
3. **Variables de la API.** Añadir al `.env` de `~/servicios/solarsim-api/` y a la composición: `MCP_REMOTE_ENABLED=true`, `MCP_REMOTE_URL=https://<host MCP>/mcp`; para ChatGPT/Claude.ai, además `MCP_OAUTH_ENABLED=true` y `API_PUBLIC_URL=https://solarsim.electsun.net`. Para que los límites por IP de la página de inicio de sesión sean por persona y no globales: `TRUSTED_PROXIES=<CIDR de solarsim_net>` (red Docker donde están Caddy y `cloudflared`) y `CLIENT_IP_HEADER=cf-connecting-ip`. Esto confía en que nadie llegue a Caddy sin pasar por Cloudflare: Caddy publica 80/443 en la LAN, así que un equipo de la LAN podría inventar esa cabecera (riesgo acotado a la oficina; cerrar esos puertos con el cortafuegos del CT lo elimina). Si el MCP entra por la ruta interna, añadir su IP a `TRUSTED_PROXIES` solo tiene efecto con `CLIENT_IP_HEADER=x-forwarded-for` y Caddy configurado con `trusted_proxies` para conservar esa cabecera; si no, la API verá la dirección del servicio (ver riesgos aceptados en MCP_REMOTE.md). Recrear solo `api`. Comprobar `GET /.well-known/oauth-authorization-server` en el dominio de la API (si OAuth está activo).
4. **Imagen del servicio.** Desde la raíz de la revisión aprobada: `git archive <sha> mcp-remote shared | ssh <CT MCP> '… tar -x … && docker build -f mcp-remote/Dockerfile -t solarsim-mcp-remote:<versión>-<sha> .'` (o construir en local y `docker save | docker load`, como la API). En `~/servicios/solarsim-mcp-remote/docker-compose.yml`:

   ```yaml
   services:
     mcp:
       image: solarsim-mcp-remote:<versión>-<sha>
       container_name: solarsim-mcp-remote
       restart: unless-stopped
       environment:
         MCP_PUBLIC_URL: https://<host MCP>/mcp
         API_INTERNAL_URL: ${API_INTERNAL_URL}
         OAUTH_ISSUER_URL: https://solarsim.electsun.net   # omitir si solo hay tokens personales
         TRUSTED_PROXIES: <subred de mcp_net, p. ej. 172.30.0.0/16>   # cloudflared llega por esta red
         CLIENT_IP_HEADER: cf-connecting-ip
       networks: [mcp_net]
     cloudflared:
       image: cloudflare/cloudflared:<versión fijada>
       restart: unless-stopped
       command: tunnel --no-autoupdate run
       environment: [TUNNEL_TOKEN=${TUNNEL_TOKEN}]
       networks: [mcp_net]
   networks:
     mcp_net: {}
   ```

   Sin systemd ni Docker: `npm ci --omit=dev && npm run build` en `mcp-remote/` y una unidad con `ExecStart=/usr/bin/node dist/mcp-remote/src/index.js`, `EnvironmentFile=` (0600), `User=` sin privilegios, `Restart=on-failure` y `KillSignal=SIGTERM`.
5. **Publicación HTTPS.** Un túnel de Cloudflare **propio del CT MCP** (token en `.env` 0600 del CT) con el hostname público → `http://solarsim-mcp-remote:8787`. Así una caída de un CT no arrastra al otro. En Cloudflare: no poner Cloudflare Access delante de `/mcp`, `/.well-known/*` ni de `/oauth/*` del dominio de la API; desactivar desafíos de bots en esas rutas y permitir los rangos de salida de los proveedores (Anthropic `160.79.104.0/21`; los de OpenAI, según su documentación). Claude exige respuesta de descubrimiento y token en menos de 10 s.
6. **Comprobación.** `https://<host MCP>/health` y `/health?deep=1` → 200; `POST /mcp` sin token → 401 con `resource_metadata`; el túnel debe conservar el `Host` público (sin `httpHostHeader` en la ruta del túnel), o el servicio responderá 403; desde Ajustes → Agentes e IA crear un token de solo lectura y conectar Claude Code (`claude mcp add …`), listar herramientas y buscar una propuesta; revisar la actividad remota; revocar el token y comprobar 401. Después, si se activa OAuth, añadir el conector en Claude.ai/ChatGPT con una cuenta de prueba.

**Rollback.** El servicio no tiene estado: volver a la imagen anterior (`docker compose up -d` con la etiqueta previa) o pararlo (`docker compose down`, sin `-v`) corta el MCP remoto sin afectar a la API. Para desactivar todo el acceso de agentes, quitar `MCP_REMOTE_ENABLED` de la API y recrearla: los tokens dejan de valer al instante (las tablas de la 008 se conservan). Revocar en bloque sin desactivar: `UPDATE agent_grants SET revoked_at=clock_timestamp() WHERE revoked_at IS NULL` y `DELETE FROM agent_tokens`. Una API anterior a la 008 ignora esas tablas (rollback de la API válido).

`mcp-remote/tests/containerSmoke.ts` ensaya la pila empaquetada (API + servicio + PostgreSQL efímeros en una red Docker aislada) antes de desplegar.

## Web de SolarSim (CT propio)

La web empaquetada (Caddy sin privilegios con el bundle de Vite, `infra/services/solarsim-web/`) no corre en el CT100: su staging sintético y su producción viven en un CT propio de `pve01` con su propio túnel, y el corte a `solarsimweb.electsun.net` solo añade un túnel y un registro DNS nuevos. Creación del CT, carga de imágenes, siembra, smoke, rollback y checklist del corte en [SOLARSIM_WEB_STAGING_AND_CUTOVER.md](SOLARSIM_WEB_STAGING_AND_CUTOVER.md).

## Rotación de secretos

`npx tsx scripts/qa/prepareRotationSecrets.ts /ruta/absoluta/privada/nueva` genera `JWT_SECRET` y `DB_PASSWORD` candidatos en un directorio nuevo 0700 (archivo 0600) fuera del checkout, sin imprimirlos ni conectar a servicios. Rotar `JWT_SECRET` invalida todas las sesiones y, si no hay `AI_KEY_ENCRYPTION_SECRET`, deja ilegible la clave de IA de cada organización: un ADMIN debe volver a escribirla en Ajustes → IA (rotar `AI_KEY_ENCRYPTION_SECRET` tiene el mismo efecto). Cambiar `DB_PASSWORD` en el `.env` **no cambia** la contraseña de una base existente: aplicar `ALTER ROLE` (o `\password`) y actualizar todos los consumidores antes de recrear la API. `server/tests/containerSmoke.ts` (en CI) ensaya esta rotación en contenedores propios.

## Respaldo y conmutación en naski

`naski` (servidor personal, siempre encendido, en Tailscale) guarda una copia diaria de la base y vigila la API. Si `pve01` o el CT100 caen, permite publicar propuestas y sincronizar con una API temporal hasta que vuelva el CT100. Los scripts están en `scripts/ops/failover/`; la configuración, las direcciones y el canal de avisos viven en `~/solarsim-backup/config.env` de naski y en el archivo privado de acceso (no se versionan).

| Pieza | Dónde | Qué hace |
|---|---|---|
| `pve01-solarsim-dump.sh` | `/usr/local/sbin/solarsim-dump` en pve01 | Comando forzado de la clave de naski en `authorized_keys` (`restrict`, `from=` la IP Tailscale de naski): solo vuelca `solarsim_prod` por stdout. La clave no abre shell ni ejecuta otra cosa. |
| `naski-backup.sh` | cron de naski, 03:30 (después del vzdump de las 02:30) | Vuelca la base por SSH, exige tamaño razonable y la valida con `naski-verify-dump.sh`; solo entonces guarda `dumps/solarsim_prod-<UTC>.dump` (0600) y conserva 7 días. Avisa si falla. |
| `naski-verify-dump.sh` | invocado por el anterior | Restauración real del dump en un PostgreSQL 16 efímero (sin red, en un volumen de disco que se elimina al terminar) con `--exit-on-error` y comprobación de que hay proyectos y migraciones. Exige espacio libre ≥ 4 veces el dump. `pg_restore --list` no basta: solo lee el índice y no detecta datos truncados. El detalle de un fallo (que puede contener fragmentos de datos) queda solo en `state/verify.err` de naski; los avisos externos llevan un mensaje genérico. |
| `naski-monitor.sh` | cron de naski, cada 2 min | Consulta `/api/health` y exige `"database":"connected"`. Avisa tras 2 fallos seguidos, una sola vez, y avisa al recuperarse. Un aviso se da por enviado solo si se entregó: si el canal falla, reintenta en la siguiente ejecución. Avisa una vez al día si el último respaldo tiene más de 36 h. |
| `naski-notify.sh` | invocado por los anteriores | Envía el aviso por `NOTIFY_BACKEND` (`ntfy`, `telegram` o `none`) y devuelve error si no se entregó. Los mensajes solo informan del estado del servicio: nunca incluyen datos de clientes. |
| `tunnel-guard.sh` | invocado por `failover-up.sh --tunnel` | Autoriza encender el túnel solo si la URL pública no responde (sin conexión) o devuelve 530 (túnel sin conector). Cualquier otro HTTP (200, 502, 503, 504…) indica un conector del CT100 vivo, aunque su base esté rota, y aborta. |
| `docker-compose.failover.yml`, `Caddyfile.failover`, `failover-up.sh`, `failover-down.sh` | `~/solarsim-backup/failover/` | Receta de conmutación. |
| `reconcile-report.sql` | se ejecuta con `psql` | Informe de solo lectura de lo creado o modificado (y borrado lógico) desde un instante, por tabla, y de los proyectos tocados. Usa marcas de tiempo: **no ve filas borradas con `DELETE`**. |
| `reconcile-fingerprint.sql` | se ejecuta con `psql` | Huella (tabla, clave primaria, md5 de la fila) de todas las tablas, solo lectura. Comparando la de las dos bases con `diff` aparecen las filas borradas con `DELETE` (`organization_memberships`, `equipment_catalog` y `projects` se borran así y la tabla de membresías no tiene marca de tiempo) y cualquier fila distinta. |

Límites: naski vigila a través de la misma red doméstica. Si se cae Internet o la electricidad, el aviso tampoco sale; el aviso cubre fallos de pve01, del CT100, del túnel o de la API, no un corte total. El dump contiene datos de producción (clientes, hashes de contraseña): naski debe mantener disco cifrado o acceso restringido y los permisos 0600/0700 de la carpeta. Los secretos (`.env` de la API y token del túnel) **no** se guardan en naski: se extraen del vzdump cuando hacen falta.

### Conmutar a naski (CT100 inaccesible)

1. Confirmar que el CT100 no sirve: `curl -i <API pública>/api/health` devuelve 530/1033 (sin conector del túnel) o no responde. Cualquier otra respuesta HTTP, incluido un 503 por base caída, significa que el conector del CT100 sigue vivo: no conmutar y arreglar el CT100.
2. Obtener los secretos del último vzdump (carpeta `pve-backups/latest/dump/` del vault local): `zstd -dc vzdump-lxc-100-*.tar.zst | tar -x -C <dir 0700> ./home/agente/servicios/solarsim-api/.env ./home/agente/servicios/cloudflared/.env`. Copiar el primero como `api.env` y el segundo como `tunnel.env` a `~/solarsim-backup/failover/` de naski (0600) y borrar la copia local al terminar. El `JWT_SECRET` original mantiene válidas las sesiones.
3. Construir la imagen de la API desde un checkout de la versión en producción (`docker build -f server/Dockerfile -t solarsim-api:<versión>-failover .` en la raíz; el build en naski no es viable por memoria) y cargarla: `docker save … | gzip | ssh naski 'gunzip | docker load'`. Usar la **misma versión o una posterior** a la que opera el CT100: el dump está al día con las migraciones de esa versión.
4. En naski: `cd ~/solarsim-backup/failover && ./failover-up.sh solarsim-api:<versión>-failover --tunnel`. Restaura el último dump en un PostgreSQL 16 nuevo, levanta API y Caddy y, solo si la URL pública no responde, enciende `cloudflared` con el túnel de producción. `tunnel-guard.sh` aborta con código 2, sin crear nada, si la URL pública responde cualquier HTTP distinto de 530.
5. Comprobar `/api/health` por el dominio público y publicar una propuesta de prueba. El Worker del visor y su KV no cambian.

Los datos tienen la antigüedad del último respaldo (hasta ~24 h): lo creado en el CT100 después se perderá o habrá que recuperarlo del vzdump. El túnel de naski sirve también el dominio corporativo con 404 (solo enruta la API).

### Volver al CT100 y reconciliar

1. **Apagar naski antes de arrancar el CT100**: `./failover-down.sh` (quita túnel, API y Caddy y **conserva** el volumen `solarsim-backup_pgdata` con lo escrito durante la conmutación). El `cloudflared` del CT100 se registra solo al arrancar; con los dos activos, Cloudflare reparte el tráfico y los datos se separan.
2. Arrancar pve01/CT100 y comprobar que el CT tiene IPv4 y que `/api/health` responde por el dominio público (versión esperada, `database: connected`).
3. Reconciliar. Lo escrito durante la conmutación incluye **proyectos nuevos, ediciones y borrados de proyectos existentes** (`saveProject` actualiza la fila y añade historial) y filas de otras tablas (usuarios, carpetas, empresas, equipos, tarifas, notificaciones, lápidas). Abrir el volumen en un PostgreSQL temporal sin red y ejecutar `reconcile-report.sql` con el instante del dump como corte (`psql -v since='<UTC>' -f reconcile-report.sql`, valor sin comillas adicionales), en el volumen y en el CT100, y además `reconcile-fingerprint.sql` en ambos (`psql -At -f reconcile-fingerprint.sql > fp-<base>.txt`) para comparar con `diff fp-ct100.txt fp-volumen.txt`: las líneas con `<` solo en el CT100 son filas borradas durante la conmutación (por ejemplo una membresía revocada) que hay que borrar también en el CT100, o el usuario recuperaría su acceso al descartar el volumen. **Descontar las filas que solo cambiaron por una migración nueva al arrancar la API** (mismo `updated_at` para muchas filas, instante de `schema_migrations.applied_at`). Para cada fila tocada en el volumen, tras un dump de seguridad del CT100:
   - Proyecto nuevo (código inexistente en el CT100): importar el proyecto, su `project_version_history` y sus `team_notifications` en una sola transacción (`COPY … FROM stdin` con `ON_ERROR_STOP`).
   - Proyecto existente editado o borrado (`version` mayor, `is_deleted` o `deleted_at`) y **sin cambios en el CT100 desde el corte**: reemplazar la fila del CT100 por la del volumen e importar las filas de historial y notificaciones nuevas.
   - Proyecto tocado en ambos lados: es un conflicto. No sobrescribir a ciegas; decidir con el responsable cuál versión gana (la otra se conserva como copia con otro id).
   - Cualquier otra tabla con filas nuevas o modificadas: aplicar la misma regla fila a fila.
   Verificar cada importación con un hash de `data_json` (y de `version`/`is_deleted`) en ambos lados.
4. Solo cuando ni el informe ni el `diff` de huellas tengan diferencias pendientes (cada fila importada, borrada, descartada por conflicto resuelto o por ser efecto de migración), borrar el volumen (`docker volume rm solarsim-backup_pgdata`) y los archivos con secretos de `~/solarsim-backup/failover/`.

### Red de pve01 y del CT100

`pve01` usa IP fija en `vmbr0`, y el CT100 también (`pct set 100 -net0 …,ip=<IP>/24,gw=<puerta>`, `-nameserver`): al arrancar con el puerto del switch aún sin reenviar, el DHCP no responde, `dhclient` se rinde y el CT queda sin IPv4, con el túnel inalcanzable (error 1033 en Cloudflare). La IP fija evita esa dependencia. Debe estar fuera del rango DHCP del router o reservada para el equipo. Si la red cambia (otra subred, puerta o DNS), hay que actualizar a mano `pve01` y los CT con IP fija. Valores exactos en el archivo privado. Si un CT llega a arrancar sin IPv4: `pct exec <id> -- dhclient -4 eth0` o fijar la IP.

### Protocolo del túnel del CT100

`cloudflared-tunnel` usa `--protocol http2` (composición en [infra/services/cloudflared/docker-compose.yml](../infra/services/cloudflared/docker-compose.yml)). El 2026-11-20, tras reiniciar `pve01`, el túnel en QUIC servía unos 0.55 MB/s por petición. La descarga completa de propuestas de los clientes 2.8.1 (unos 12 MB) superaba su límite de 12 s, y sin descarga no se enviaban los cambios. Con http2 la descarga volvió a completarse al momento. Desde la 2.8.2 la sincronización es incremental, con un plazo por inactividad, y los logos van referenciados, así que ya no depende de esa velocidad. Aun así, http2 queda como protocolo fijo. Para revertir, quitar la opción y recrear solo `cloudflared-tunnel`; el respaldo de la composición anterior está en el CT, junto a ella. El túnel del CT MCP y el de conmutación en naski no cambian.

## Proxy Caddy

El `Caddyfile` vive en la carpeta de servicio de Caddy en el CT (referencia en `infra/services/caddy/`). Tras editarlo, validar con `docker exec caddy-proxy caddy validate --config /etc/caddy/Caddyfile` y recargar sin cortar conexiones con `docker exec caddy-proxy caddy reload --config /etc/caddy/Caddyfile`.
