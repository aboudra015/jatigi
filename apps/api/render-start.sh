#!/bin/sh
# Démarrage sur Render : migrations (et données de démo si SEED_DEMO=true), puis API.
# Render ne fournit qu'un utilisateur PostgreSQL : il sert aux migrations et à l'API.
set -e
export DATABASE_ADMIN_URL="${DATABASE_ADMIN_URL:-$DATABASE_URL}"
if [ -n "$KEYCLOAK_HOSTPORT" ] && [ -z "$KEYCLOAK_DISCOVERY_URL" ]; then
  export KEYCLOAK_DISCOVERY_URL="http://$KEYCLOAK_HOSTPORT/realms/jatigi"
fi
node dist/db/migrate.js
exec node dist/main.js
