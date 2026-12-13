# Web de SolarSim: staging sintético y corte a producción

Runbook del empaquetado web: imagen Caddy con el bundle de Vite, staging **sintético** en un CT propio de `pve01`, pruebas, rollback y el corte a `solarsimweb.electsun.net`. Lo que el cliente necesita para funcionar como web (lectura de `/runtime-config.json`, almacenamiento, sesión) es la plataforma web del cliente, que va aparte. Las direcciones, usuarios y comandos SSH exactos están en `docs/private/ACCESO_PRODUCCION.md` (no versionado), como en [la infraestructura](INFRASTRUCTURE_ARCHITECTURE.md#acceso-y-dominios).

Reglas que no cambian con la web:

- **Nada de esto toca el CT100** (`app-server`), su base, su API, su túnel, el visor de propuestas (Worker) ni los registros DNS que ya existen. El corte solo **añade** un túnel y un registro nuevos.
- El staging usa su propia base PostgreSQL efímera, secretos propios y datos sintéticos (`*.invalid`). Nunca se copian datos, dumps ni secretos de producción.
- No se despliega nada sin una solicitud explícita. Las imágenes se construyen fuera del CT y se cargan ya hechas.

## Piezas

| Ruta | Qué es |
|---|---|
| `infra/services/solarsim-web/Dockerfile` | Multietapa: `deps` y `builder` (bundle con `npm run build:web` = `tsc && vite build --mode web`: base `/`, `dist-web/`, sin mapas e identidad `web/<versión>`; sin Electron, `VITE_GEMINI_API_KEY` vacía; falla si falta `index.html`, si hay `.map` o si aparece una clave `AIza…`), `fixtures` (datos sintéticos), `tools` (siembra y smoke en Node puro) y `runtime` (por defecto: Caddy 2 Alpine sin `cap_net_bind_service`, usuario `web` 10001, puerto 8080, `HEALTHCHECK` a `/healthz`). Su `Dockerfile.dockerignore` deja fuera `.git`, `node_modules`, `.env*`, `docs/private`, dumps y claves. |
| `infra/services/solarsim-web/Caddyfile` y `snippets/` | Borde web. `SOLARSIM_ENV` (`staging`/`production`) importa `env-<valor>.caddy` (CSP y HSTS); `SOLARSIM_API_MODE` (`proxy`/`none`) importa `api-<valor>.caddy`. |
| `infra/services/solarsim-web/docker-compose.yml` | Referencia de producción: solo `solarsim-web` y su `cloudflared` (`--protocol http2`), sin base ni API. |
| `infra/staging/docker-compose.staging.yml` | Staging: `solarsim-web`, `solarsim-api-staging`, `solarsim-db-staging` (PostgreSQL 16 sin puertos al host), `tools` (perfil `seed`) y `cloudflared` (perfil `tunnel`). |
| `infra/staging/init-env.sh`, `.env.staging.example` | Genera `.env.staging` (0600) con secretos aleatorios propios; no imprime nada y no sobrescribe. |
| `infra/staging/seed/` | `buildFixtures.ts` (datos sintéticos desde `BENCHMARK_PROJECT`) y `seed.mjs` (siembra idempotente). |
| `infra/staging/check-ports.sh` | Aislamiento: base y API sin puertos al host, web solo en `127.0.0.1`, web y API sin UID 0, web con raíz de solo lectura. |
| `infra/tests/webStagingSmoke.mjs` | Smoke HTTP de la web (sin dependencias). |
| `infra/tests/webStagingLocal.ts` | Prueba de extremo a extremo en Docker efímero (local y CI, trabajo `web-staging`). |
| `scripts/qa/tests/webStagingGuards.test.ts` | Guardas sin Docker: host del smoke, destino de la siembra, reglas de CSP y contratos de los archivos anteriores. |

## Contrato del borde web

| Ruta | Respuesta |
|---|---|
| `/healthz` | 200 `ok`, `Cache-Control: no-store`. |
| `/assets/*` existente | El archivo con `public, max-age=31536000, immutable`, comprimido con zstd o gzip. |
| `/assets/*` inexistente | 404 en texto, nunca el SPA. |
| `/runtime-config.json` | `{"schema":1,"environment":"staging"\|"production","apiOrigin":…}` con `no-store`. `apiOrigin` es `"same-origin"` en modo `proxy` y `SOLARSIM_API_ORIGIN` (un origen `https://…` o `"none"`) en modo `none`. Es lo que lee la plataforma web del cliente. |
| `/api/auth/register` (y con barra final) | 403 JSON `registration_disabled` en modo `proxy`, el mismo cuerpo que da la API (`REGISTRATION_DISABLED_BODY`, `shared/accounts.ts`): el registro público está cerrado y las cuentas las crea un ADMIN (el cliente ya no ofrece registro). |
| `/api/*` | Modo `proxy`: a `SOLARSIM_API_UPSTREAM` con cuerpo máximo de 21 MB (la API acepta 20 MiB) y 34 MB en `/api/ai/gemini/*` y `/api/ai/anthropic/*` (la API acepta 32 MiB). Modo `none`: 404 JSON `api_not_here`. |
| Cualquier otra ruta | Archivo estático si existe; si no, `index.html` (SPA). Siempre `no-cache`. |

Cabeceras en todas las respuestas (también las que vienen del proxy): `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` con `microphone=(self)` (notas de voz del asistente) y el resto bloqueado, `Cross-Origin-Opener-Policy: same-origin` y sin cabecera `Server`. CSP: `default-src 'self'`, `script-src 'self'` (sin `unsafe-inline` ni `unsafe-eval`), `frame-ancestors 'none'`, `object-src 'none'`, `blob:` en `worker-src` e `img-src` (pdf.js y miniaturas), y en `connect-src` solo el propio origen, Gemini, Anthropic (`api.anthropic.com`) y Open-Meteo. En producción `connect-src` añade la API (`solarsim.electsun.net`) y el visor (`propuesta.electsun.net`), con `upgrade-insecure-requests` y HSTS de un año; en staging no hay ningún origen `electsun.net` (el staging no puede publicar en el visor real) y se añade `X-Robots-Tag: noindex`.

## Verificación local y en CI

La construcción necesita BuildKit (`docker buildx`, lo normal en Docker reciente y en GitHub Actions): el constructor clásico ignora `Dockerfile.dockerignore` y usa la lista blanca de la raíz.

```bash
npm ci
docker build -f server/Dockerfile -t solarsim-api:qa-web .
docker build -f infra/services/solarsim-web/Dockerfile -t solarsim-web:qa .
docker build -f infra/services/solarsim-web/Dockerfile --target tools -t solarsim-web-tools:qa .
for mode in proxy none; do
  docker run --rm -e SOLARSIM_API_MODE=$mode -e SOLARSIM_ENV=staging solarsim-web:qa \
    caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
done
npx tsx infra/tests/webStagingLocal.ts
npx tsx --test scripts/qa/tests/webStagingGuards.test.ts
```

`webStagingLocal.ts` crea el proyecto compose `solarsim-web-qa-<uuid>` con secretos aleatorios en un directorio temporal 0700 (archivo 0600) y un puerto libre de `127.0.0.1`; arranca la instalación con la CLI `bootstrap` de la imagen de la API (organización principal A y su ADMIN, contraseña por la entrada estándar), crea la organización retirada B con `infra/staging/seed/retiredOrganization.sql`, siembra dos veces (la segunda no debe crear nada), ejecuta el smoke completo desde el host, el smoke de solo lectura desde el contenedor `tools` por la red interna y `check-ports.sh`; al terminar, también si falla o con `Ctrl+C`, imprime el diagnóstico si hizo falta y ejecuta `down -v` **solo** de ese proyecto. El trabajo `web-staging` de `verify.yml` hace lo mismo y forma parte de `gates`.

Qué comprueba el smoke (`node infra/tests/webStagingSmoke.mjs --base <origen>`): `/healthz`, `/` y la caída al SPA en una ruta profunda, el 404 de un asset inexistente, un asset real (MIME, `immutable`, compresión), cabeceras y CSP, que ningún asset JS (los del HTML y los chunks que estos referencian) contenga `AIza…` ni `sk-ant-…`, `/runtime-config.json`, `/api/health` por el proxy con la base conectada, 401 de `/api/auth/me` sin token, 426 de `/api/sync/pull` sin `X-SolarSim-Client` y 401 con ella sin token, el 403 del registro (también con variantes de la ruta), el inicio de sesión de las cuentas sintéticas ADMIN, EDITOR y LECTOR, permisos (el LECTOR recibe 403 al escribir, el EDITOR guarda y borra un equipo sintético y recibe 403 en `POST /api/users`, el ADMIN lista exactamente sus 3 usuarios) y la organización retirada (`otra-admin` recibe 403 `organization_retired` con su contraseña y 401 con una incorrecta; A no ve la propuesta de B, `GET /api/organizations` devuelve una sola).

Guardia de host del smoke: solo acepta loopback, `solarsim-web-staging` o un host pasado con `--allow-host`; `*.electsun.net` se rechaza salvo con `--allow-host` **y** `--read-only` (en ese modo no inicia sesión ni escribe). La siembra exige `SOLARSIM_ENV=staging` y la API `http://solarsim-api-staging:<puerto>`, el nombre de la red interna del staging. Ninguna de las dos imprime tokens ni contraseñas.

Cuentas sintéticas (contraseña común `STAGING_SEED_PASSWORD` del `.env.staging`): `admin@org-a.staging.invalid` (ADMIN), `editor@org-a.staging.invalid` (EDITOR), `lector@org-a.staging.invalid` (LECTOR) en la «Organización Sintética A», y `otra-admin@org-b.staging.invalid` (ADMIN) en la «Organización Sintética B (retirada)». El ADMIN de A sale de la CLI `bootstrap`; EDITOR y LECTOR los crea la siembra con `POST /api/users`. A recibe 2 clientes, 3 equipos y 2 propuestas `stg-a-…`; B, creada por SQL (no es principal), tiene su cuenta y la propuesta `stg-b-prop-retirada`.

## CT de staging en pve01

CT independiente, por ejemplo **CT150 `solarsim-web-stg`**, sin relación con el CT100. Comprobar antes que el id está libre (`pct status 150` debe responder que no existe; si no, elegir otro y usarlo en todo lo que sigue).

1. **Crear el CT** (en el nodo, con la plantilla Debian estable que liste `pveam available --section system`; IP fija fuera del rango DHCP, como el CT100, ver [red de pve01](INFRASTRUCTURE_ARCHITECTURE.md#red-de-pve01-y-del-ct100); valores reales en el archivo privado):

   ```bash
   pveam update
   pveam download local <plantilla-debian>.tar.zst
   pct create 150 local:vztmpl/<plantilla-debian>.tar.zst \
     --hostname solarsim-web-stg --unprivileged 1 --features nesting=1,keyctl=1 \
     --cores 2 --memory 2048 --swap 512 --rootfs <almacenamiento>:16 \
     --net0 name=eth0,bridge=vmbr0,ip=<IP fija>/24,gw=<puerta>,firewall=1 \
     --nameserver <DNS> --onboot 0 --tags solarsim,staging
   pct start 150
   ```

   Cortafuegos de Proxmox para el CT: entrada por defecto `DROP` salvo SSH desde el nodo; la salida queda abierta (el túnel sale a Cloudflare). Ningún puerto del CT se abre a la LAN ni a Internet.

2. **Docker en el CT** (repositorio oficial de Docker para Debian, con `docker-ce`, `docker-buildx-plugin` y `docker-compose-plugin`), un usuario de servicio sin privilegios en el grupo `docker` y la carpeta `~/servicios/solarsim-web-stg/` (0700) con `docker-compose.staging.yml`, `init-env.sh` y `check-ports.sh` de la revisión aprobada:

   ```bash
   git archive <sha> infra/staging | ssh <CT150> 'mkdir -p ~/servicios/solarsim-web-stg && tar -x -C ~/servicios/solarsim-web-stg --strip-components=2'
   ```

3. **Secretos**: en el CT, `sh init-env.sh` crea `.env.staging` (0600). Son secretos propios del staging; no se imprimen ni se copian a otro sitio. Fijar en él `SOLARSIM_WEB_IMAGE`, `SOLARSIM_API_IMAGE` y `SOLARSIM_TOOLS_IMAGE` con las etiquetas `<versión>-<sha>` del paso siguiente.

## Cargar imágenes ya construidas

El CT no compila. En una máquina con BuildKit y la revisión aprobada (checkout limpio o `git worktree` en `<sha>`):

```bash
TAG=<versión>-<sha>
docker build -f server/Dockerfile -t solarsim-api:$TAG .
docker build -f infra/services/solarsim-web/Dockerfile -t solarsim-web:$TAG .
docker build -f infra/services/solarsim-web/Dockerfile --target tools -t solarsim-web-tools:$TAG .
docker save solarsim-api:$TAG solarsim-web:$TAG solarsim-web-tools:$TAG | gzip | ssh <CT150> 'gunzip | docker load'
docker image inspect --format '{{.Id}}' solarsim-web:$TAG       # mismo Id en local y en el CT
ssh <CT150> "docker image inspect --format '{{.Id}}' solarsim-web:$TAG"
```

Antes de cargarla, la misma revisión debe haber pasado `webStagingLocal.ts` (en local o el trabajo `web-staging` de CI). Conservar en el CT la etiqueta anterior: es el rollback.

## Arranque, siembra y smoke en el CT

```bash
cd ~/servicios/solarsim-web-stg
C="docker compose -p solarsim-web-stg --env-file .env.staging -f docker-compose.staging.yml"
$C up -d --wait
# Solo la primera vez (o tras down -v): organización principal A y su ADMIN; la contraseña va por stdin, nunca en argv.
API=$($C ps -q solarsim-api-staging)
grep '^STAGING_SEED_PASSWORD=' .env.staging | cut -d= -f2- | docker exec -i $API node dist/server/src/cli/bootstrap.js \
  --org-name 'Organización Sintética A' --org-id org-staging-a --admin-name 'Admin Sintética A' \
  --admin-email admin@org-a.staging.invalid --admin-password-stdin
# Organización retirada B (idempotente): solo el hash bcrypt sale del contenedor.
HASH=$(grep '^STAGING_SEED_PASSWORD=' .env.staging | cut -d= -f2- | tr -d '\n' | docker exec -i $API node --input-type=module -e \
  "import b from 'bcryptjs'; let p=''; for await (const c of process.stdin) p+=c; console.log(await b.hash(p, 12));")
$C exec -T solarsim-db-staging psql -v ON_ERROR_STOP=1 -v password_hash="$HASH" -U solarsim_staging -d solarsim_staging -q -f - < seed/retiredOrganization.sql
$C --profile seed run --rm tools                                   # siembra (idempotente)
$C --profile seed run --rm tools webStagingSmoke.mjs --base http://solarsim-web-staging:8080
sh check-ports.sh solarsim-web-stg
```

Para mirarla en un navegador sin abrir puertos: túnel SSH a `127.0.0.1:${SOLARSIM_WEB_PORT}` del CT. Acceso por nombre (opcional): un túnel de Cloudflare **propio del CT150** (`STAGING_TUNNEL_TOKEN` en `.env.staging`, `$C --profile tunnel up -d cloudflared`) con un hostname de staging detrás de Cloudflare Access hacia `http://solarsim-web-staging:8080`. Nunca el token ni el túnel del CT100.

Reiniciar el staging desde cero borra solo su base sintética: `$C down -v` en esta carpeta y con este proyecto (`-p solarsim-web-stg`). En el CT100 nunca se ejecuta `down -v`.

## Rollback inmediato

De menor a mayor alcance; ninguno toca la API, la base de producción ni el visor:

1. **Imagen**: volver a la etiqueta anterior en `.env.staging` (o en el `.env` de producción) y `$C up -d solarsim-web` (o `docker compose up -d solarsim-web`). La web no tiene estado.
2. **Túnel**: `$C stop cloudflared` (o `docker compose stop cloudflared` en producción) corta el acceso público al instante; en Cloudflare también se puede quitar la ruta pública del túnel.
3. **CT completo**: `pct stop 150` en el nodo. El escritorio, la API y el visor siguen igual porque no dependen de este CT.

## Corte a producción: `solarsimweb.electsun.net`

Solo con petición explícita. La web de producción corre en su propio CT (el CT150 tras retirar el staging, o uno nuevo) con `infra/services/solarsim-web/docker-compose.yml`: modo `none`, la API pública como `SOLARSIM_API_ORIGIN` y un túnel propio. Ni CT100, ni su base, ni su túnel, ni el visor, ni los registros DNS existentes cambian.

**Requisitos previos**

- [ ] La plataforma web del cliente está publicada en `beta`/`main` y lee `apiOrigin` de `/runtime-config.json`; la revisión pasó `gates` (incluido `web-staging`).
- [ ] El staging de esa revisión pasó siembra, smoke completo y `check-ports.sh` en el CT.
- [ ] La API de producción acepta `X-SolarSim-Client: web/<versión>` (≥ `MIN_CLIENT_VERSION`) y responde a CORS desde otro origen (hoy `origin: *`): `curl -sI -X OPTIONS -H 'Origin: https://solarsimweb.electsun.net' -H 'Access-Control-Request-Method: POST' https://solarsim.electsun.net/api/sync/pull` debe devolver `access-control-allow-origin`.
- [ ] Token de la API de Cloudflare propio para esta tarea, con solo *Account → Cloudflare Tunnel: Edit* y *Zone → DNS: Edit* de la zona `electsun.net`, guardado en un archivo 0600 fuera del repositorio. Variables de la sesión: `CF_API_TOKEN`, `CF_ACCOUNT_ID`, `CF_ZONE_ID` (no se imprimen).
- [ ] Imagen `solarsim-web:<versión>-<sha>` cargada en el CT de producción con el mismo Id que la probada, y una etiqueta de `cloudflared` fijada.

**Checklist del corte**

1. Confirmar que el nombre está libre (no se modifica nada existente). Debe devolver `"result":[]`; si devuelve un registro, parar y decidir con el responsable:

   ```bash
   curl -s -H "Authorization: Bearer $CF_API_TOKEN" \
     "https://api.cloudflare.com/client/v4/zones/$CF_ZONE_ID/dns_records?name=solarsimweb.electsun.net"
   ```

2. Crear un túnel nuevo, gestionado de forma remota, solo para la web:

   ```bash
   curl -s -X POST -H "Authorization: Bearer $CF_API_TOKEN" -H 'Content-Type: application/json' \
     "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/cfd_tunnel" \
     --data '{"name":"solarsim-web","config_src":"cloudflare"}'          # anotar result.id → TUNNEL_ID
   ```

3. Configurar su ingreso: el hostname público hacia el contenedor y 404 para el resto.

   ```bash
   curl -s -X PUT -H "Authorization: Bearer $CF_API_TOKEN" -H 'Content-Type: application/json' \
     "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/cfd_tunnel/$TUNNEL_ID/configurations" \
     --data '{"config":{"ingress":[{"hostname":"solarsimweb.electsun.net","service":"http://solarsim-web:8080"},{"service":"http_status:404"}]}}'
   ```

4. Obtener el token del túnel (`GET …/cfd_tunnel/$TUNNEL_ID/token`) y escribirlo **directamente** en el `.env` (0600) del CT de producción como `TUNNEL_TOKEN`, junto con `SOLARSIM_WEB_IMAGE_TAG`, `SOLARSIM_API_ORIGIN=https://solarsim.electsun.net` y `CLOUDFLARED_TAG`. Arrancar: `docker compose up -d` y comprobar `docker compose ps` (web `healthy`, túnel conectado en el panel de Cloudflare).
5. Crear el registro DNS nuevo, con proxy de Cloudflare, apuntando al túnel:

   ```bash
   curl -s -X POST -H "Authorization: Bearer $CF_API_TOKEN" -H 'Content-Type: application/json' \
     "https://api.cloudflare.com/client/v4/zones/$CF_ZONE_ID/dns_records" \
     --data "{\"type\":\"CNAME\",\"name\":\"solarsimweb\",\"content\":\"$TUNNEL_ID.cfargotunnel.com\",\"proxied\":true,\"comment\":\"SolarSim web (túnel solarsim-web)\"}"
   ```

6. Smoke de producción, solo lectura (no inicia sesión ni escribe):

   ```bash
   node infra/tests/webStagingSmoke.mjs --base https://solarsimweb.electsun.net \
     --allow-host solarsimweb.electsun.net --read-only --env production --api-mode none
   ```

7. Prueba manual con una cuenta real autorizada: iniciar sesión, abrir una propuesta, generar un PDF y comprobar en la consola del navegador que no hay violaciones de CSP. Revisar que `https://solarsim.electsun.net/api/health` y `https://propuesta.electsun.net` siguen respondiendo igual que antes.

**Rollback del corte**: borrar solo el registro creado en el paso 5 (`DELETE /zones/$CF_ZONE_ID/dns_records/<id del registro nuevo>`) o quitar la ruta del túnel; `docker compose stop` en el CT de la web. El escritorio, la API y el visor no se ven afectados en ningún caso.
