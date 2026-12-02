#!/bin/sh
# Crée, au premier démarrage du conteneur PostgreSQL, les deux rôles de Jatigi :
#  - jatigi_owner : propriétaire du schéma, utilisé uniquement pour les migrations ;
#  - jatigi_app   : rôle de l'API et du worker, soumis à la Row Level Security.
# Aucun des deux n'est superutilisateur : un superutilisateur contournerait la RLS.
set -e
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" <<SQL
CREATE ROLE jatigi_owner LOGIN PASSWORD '${JATIGI_OWNER_PASSWORD}';
CREATE ROLE jatigi_app LOGIN PASSWORD '${JATIGI_APP_PASSWORD}';
CREATE DATABASE jatigi OWNER jatigi_owner;
SQL
