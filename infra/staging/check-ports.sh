#!/bin/sh
# Comprueba el aislamiento de red y privilegios de una composición de staging web en marcha.
#   sh infra/staging/check-ports.sh <proyecto-compose>
# - solarsim-db-staging y solarsim-api-staging NO publican puertos al host.
# - solarsim-web solo publica en 127.0.0.1.
# - web y API corren con UID distinto de 0; la web con raíz de solo lectura.
# Sale con 1 al primer incumplimiento. No imprime variables de entorno ni secretos.
set -eu
project="${1:?Uso: check-ports.sh <proyecto-compose>}"
failures=0
fail() { echo "  FALLO $*"; failures=$((failures + 1)); }
ok() { echo "  ok    $*"; }

container() {
  id=$(docker ps -q --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=$1")
  [ -n "$id" ] || { echo "  FALLO servicio $1 no está en marcha en $project" >&2; exit 1; }
  [ "$(printf '%s\n' "$id" | wc -l)" -eq 1 ] || { echo "  FALLO servicio $1 tiene varias réplicas" >&2; exit 1; }
  printf '%s' "$id"
}

echo "Aislamiento del staging web ($project)"
db=$(container solarsim-db-staging)
api=$(container solarsim-api-staging)
web=$(container solarsim-web)

for pair in "solarsim-db-staging:$db" "solarsim-api-staging:$api"; do
  name=${pair%%:*}
  id=${pair#*:}
  published=$(docker port "$id" 2>/dev/null || true)
  bindings=$(docker inspect -f '{{range $p, $b := .HostConfig.PortBindings}}{{$p}} {{end}}' "$id")
  if [ -n "$published" ] || [ -n "$(printf '%s' "$bindings" | tr -d ' ')" ]; then fail "$name publica puertos al host"; else ok "$name sin puertos al host"; fi
done

web_ports=$(docker port "$web" 2>/dev/null || true)
if [ -z "$web_ports" ]; then
  fail "solarsim-web no publica ningún puerto (se espera 127.0.0.1)"
elif printf '%s\n' "$web_ports" | grep -v -- '-> 127\.0\.0\.1:' | grep -q .; then
  fail "solarsim-web publica fuera de 127.0.0.1"
else
  ok "solarsim-web publica solo en 127.0.0.1"
fi

for pair in "solarsim-web:$web" "solarsim-api-staging:$api"; do
  name=${pair%%:*}
  id=${pair#*:}
  uid=$(docker exec "$id" id -u)
  if [ "$uid" = "0" ]; then fail "$name corre como root"; else ok "$name corre con UID $uid"; fi
done

if [ "$(docker inspect -f '{{.HostConfig.ReadonlyRootfs}}' "$web")" = "true" ]; then ok "solarsim-web con ReadonlyRootfs=true"; else fail "solarsim-web sin ReadonlyRootfs"; fi

if [ "$failures" -gt 0 ]; then
  echo "Aislamiento FALLÓ: $failures comprobaciones."
  exit 1
fi
echo "Aislamiento OK."
