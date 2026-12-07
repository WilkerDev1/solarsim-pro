# syntax=docker/dockerfile:1
# check=skip=SecretsUsedInArgOrEnv
# Web de SolarSim: bundle Vite servido por Caddy sin privilegios. Contexto = raíz del repositorio:
#   docker build -f infra/services/solarsim-web/Dockerfile -t solarsim-web:<versión>-<sha> .
#   docker build -f infra/services/solarsim-web/Dockerfile --target tools -t solarsim-web-tools:<versión>-<sha> .
# Runbook: docs/SOLARSIM_WEB_STAGING_AND_CUTOVER.md

# Dependencias y fuentes del cliente (sin el binario de Electron: no se usa en la web).
FROM node:24-alpine AS deps
WORKDIR /app
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1 \
    npm_config_audit=false \
    npm_config_fund=false \
    npm_config_update_notifier=false
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json vite.config.ts index.html postcss.config.js tailwind.config.js ./
COPY public ./public
COPY src ./src
COPY shared ./shared
COPY electron ./electron
# `npx tsc` comprueba el mismo proyecto que `npm run lint` (src y electron); sus pruebas importan scripts/ y mcp-remote/src.
COPY scripts ./scripts
COPY mcp-remote/src ./mcp-remote/src

# Bundle web. Ninguna clave entra en el bundle: VITE_GEMINI_API_KEY vacía y verificación final.
FROM deps AS builder
# VITE_GEMINI_API_KEY se fija vacía a propósito (de ahí check=skip arriba): ninguna clave entra en el bundle.
ENV VITE_GEMINI_API_KEY=""
# `npm run build:web` = `tsc && vite build --mode web`: base `/`, salida `dist-web/`, sin mapas e identidad web/<versión>.
RUN npm run build:web
RUN test -f dist-web/index.html \
    && grep -q 'id="root"' dist-web/index.html \
    && if find dist-web -name '*.map' | grep -q .; then echo 'El bundle no puede llevar .map' >&2; exit 1; fi \
    && if grep -rqE 'AIza[0-9A-Za-z_-]{35}' dist-web; then echo 'El bundle contiene una clave AIza…' >&2; exit 1; fi \
    && if grep -rqE 'sk-ant-[0-9A-Za-z._-]{16,}' dist-web; then echo 'El bundle contiene una clave sk-ant-…' >&2; exit 1; fi

# Datos sintéticos del staging, generados desde el caso de referencia del motor.
FROM deps AS fixtures
COPY infra/staging/seed/buildFixtures.ts ./infra/staging/seed/
RUN mkdir -p /out && npx tsx infra/staging/seed/buildFixtures.ts /out/fixtures.json

# Herramientas del staging: siembra idempotente y smoke test (Node puro, sin dependencias).
FROM node:24-alpine AS tools
WORKDIR /opt/solarsim-tools
COPY --from=fixtures /out/fixtures.json ./fixtures.json
COPY infra/staging/seed/seed.mjs ./seed.mjs
COPY infra/tests/webStagingSmoke.mjs ./webStagingSmoke.mjs
USER node
ENTRYPOINT ["node"]
CMD ["seed.mjs"]

# Runtime (etapa por defecto): Caddy sin cap_net_bind_service, usuario web (10001), puerto 8080.
FROM caddy:2.11-alpine AS runtime
RUN setcap -r /usr/bin/caddy \
    && addgroup -S -g 10001 web \
    && adduser -S -D -H -u 10001 -G web -s /sbin/nologin web \
    && mkdir -p /var/lib/solarsim-web \
    && chown web:web /var/lib/solarsim-web \
    && chmod 0700 /var/lib/solarsim-web
ENV XDG_DATA_HOME=/var/lib/solarsim-web/data \
    XDG_CONFIG_HOME=/var/lib/solarsim-web/config \
    SOLARSIM_ENV=production \
    SOLARSIM_API_MODE=none \
    SOLARSIM_API_UPSTREAM=solarsim-api:3000 \
    SOLARSIM_API_ORIGIN=none
COPY infra/services/solarsim-web/Caddyfile /etc/caddy/Caddyfile
COPY infra/services/solarsim-web/snippets /etc/caddy/snippets
COPY --from=builder /app/dist-web /srv/solarsim-web
USER web
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
    CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
