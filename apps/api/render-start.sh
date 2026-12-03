#!/bin/sh
# Démarrage sur Render : migrations (et données de démo si SEED_DEMO=true), puis API.
# Render ne fournit qu'un utilisateur PostgreSQL : il sert aux migrations et à l'API.
set -e
export DATABASE_ADMIN_URL="${DATABASE_ADMIN_URL:-$DATABASE_URL}"
# Adresse interne de Keycloak : hôte:port fourni par Render, sinon hôte seul + port 8080.
if [ -z "$KEYCLOAK_DISCOVERY_URL" ]; then
  if [ -n "$KEYCLOAK_HOSTPORT" ]; then
    export KEYCLOAK_DISCOVERY_URL="http://$KEYCLOAK_HOSTPORT/realms/jatigi"
  elif [ -n "$KEYCLOAK_HOST" ]; then
    export KEYCLOAK_DISCOVERY_URL="http://$KEYCLOAK_HOST:8080/realms/jatigi"
  fi
fi
echo "Keycloak interne : ${KEYCLOAK_DISCOVERY_URL:-non configuré} (hostport='${KEYCLOAK_HOSTPORT}', host='${KEYCLOAK_HOST}')"
dotnet Jatigi.Api.dll migrate
exec dotnet Jatigi.Api.dll
