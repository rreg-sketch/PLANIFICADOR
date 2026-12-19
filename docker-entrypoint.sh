#!/bin/sh
# Deja la carpeta de copias lista para el usuario sin privilegios y arranca la app con él.
set -e
mkdir -p "${BACKUP_DIR:-/copias}"
if [ "$(id -u)" = "0" ]; then
  chown -R node:node "${BACKUP_DIR:-/copias}"
  exec setpriv --reuid=node --regid=node --init-groups "$@"
fi
exec "$@"
