-- Schéma réservé au serveur d'identité Keycloak lorsqu'il partage l'instance PostgreSQL (démo Render).
-- Keycloak ne crée pas lui-même le schéma demandé par KC_DB_SCHEMA. Aucune table Jatigi n'y est placée.
CREATE SCHEMA IF NOT EXISTS keycloak;
