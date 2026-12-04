#!/bin/sh
# Genera .env.staging con secretos aleatorios propios del staging sintético.
# - umask 077: el archivo nace 0600 (y su directorio no se toca).
# - No imprime ningún secreto y se niega a sobrescribir un archivo existente.
#   sh init-env.sh [ruta]        (por defecto ./.env.staging junto a este script)
set -eu
umask 077
target="${1:-$(dirname "$0")/.env.staging}"
if [ -e "$target" ]; then
  echo "Ya existe $target: no se sobrescribe. Bórralo a mano si de verdad quieres regenerar los secretos." >&2
  exit 1
fi
command -v od >/dev/null 2>&1 || { echo "Falta od" >&2; exit 1; }
rand() {
  # $1 bytes aleatorios en hexadecimal, sin saltos de línea.
  od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'
}
tmp="$target.tmp.$$"
trap 'rm -f "$tmp"' EXIT INT TERM
{
  echo "# Generado por init-env.sh. 0600. No imprimir ni versionar."
  printf 'STAGING_DB_PASSWORD=%s\n' "$(rand 24)"
  printf 'STAGING_JWT_SECRET=%s\n' "$(rand 48)"
  printf 'STAGING_SEED_PASSWORD=%s\n' "$(rand 18)"
  echo "STAGING_TUNNEL_TOKEN="
  echo "SOLARSIM_WEB_PORT=8080"
  echo "STAGING_MIN_CLIENT_VERSION=2.9.0"
} > "$tmp"
chmod 0600 "$tmp"
mv "$tmp" "$target"
trap - EXIT INT TERM
echo "Creado $target (0600). Añade STAGING_TUNNEL_TOKEN solo si usas el perfil tunnel."
