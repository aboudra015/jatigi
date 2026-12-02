#!/bin/sh
# Adresse publique fournie par Render : elle fixe l'émetteur des jetons et les redirections.
set -e
if [ -n "$RENDER_EXTERNAL_URL" ] && [ -z "$KC_HOSTNAME" ]; then
  export KC_HOSTNAME="$RENDER_EXTERNAL_URL"
fi
exec /opt/keycloak/bin/kc.sh start --optimized --import-realm --http-port="${PORT:-8080}"
