#!/bin/sh
set -e

PUID="${PUID:-1000}"
PGID="${PGID:-1000}"

mkdir -p "${DATA_DIR:-/data}" "${BACKUP_DIR:-/backups}"

# Roda como root apenas para acertar o dono dos volumes e entao larga privilegios,
# assim os arquivos aparecem no host com o UID/GID escolhido.
if [ "$(id -u)" = "0" ]; then
  chown "$PUID:$PGID" "${DATA_DIR:-/data}" "${BACKUP_DIR:-/backups}" 2>/dev/null || true
  export HOME=/tmp
  exec gosu "$PUID:$PGID" "$@"
fi

exec "$@"
