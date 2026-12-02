#!/bin/sh
# Démarrage sur Render : migrations (et données de démo si SEED_DEMO=true), puis API.
# Render ne fournit qu'un utilisateur PostgreSQL : il sert aux migrations et à l'API.
set -e
export DATABASE_ADMIN_URL="${DATABASE_ADMIN_URL:-$DATABASE_URL}"
node dist/db/migrate.js
exec node dist/main.js
