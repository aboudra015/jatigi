#!/bin/sh
# Tests de contrat pendant le build Docker : PostgreSQL et Node installés dans l'étape de test, jamais dans l'image finale.
set -e
apt-get update -qq
apt-get install -y -qq --no-install-recommends postgresql nodejs npm > /dev/null
PGVER=$(ls /usr/lib/postgresql | sort -n | tail -1)
PGBIN=/usr/lib/postgresql/$PGVER/bin
mkdir -p /tmp/pgdata && chown postgres /tmp/pgdata
# Mot de passe jetable, propre au build, passé par un fichier lisible par l'utilisateur postgres.
echo postgres-build > /tmp/pgpw && chown postgres /tmp/pgpw && chmod 600 /tmp/pgpw
su postgres -c "$PGBIN/initdb -D /tmp/pgdata -A scram-sha-256 --pwfile=/tmp/pgpw" > /dev/null
rm -f /tmp/pgpw
su postgres -c "$PGBIN/pg_ctl -D /tmp/pgdata -o '-p 5432 -k /tmp' -l /tmp/pg.log -w start"
PGPASSWORD=postgres-build psql -h 127.0.0.1 -U postgres -q <<'SQL'
CREATE ROLE jatigi_owner LOGIN PASSWORD 'owner-build' NOSUPERUSER;
CREATE ROLE jatigi_app LOGIN PASSWORD 'app-build' NOSUPERUSER;
CREATE DATABASE jatigi_test OWNER jatigi_owner;
SQL
cd /src/tests/contract
npm ci --no-audit --no-fund --loglevel=error
DATABASE_ADMIN_URL=postgres://jatigi_owner:owner-build@127.0.0.1:5432/jatigi_test \
DATABASE_URL=postgres://jatigi_app:app-build@127.0.0.1:5432/jatigi_test \
JATIGI_API_DLL=/out/Jatigi.Api.dll \
npx jest --runInBand --ci
su postgres -c "$PGBIN/pg_ctl -D /tmp/pgdata -m fast stop" > /dev/null
