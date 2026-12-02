-- Jatigi — migration 001 : socle multi-institution
-- Chaque institution (banque, assureur, SFD) ne voit que ses propres données.
-- L'isolation est garantie par PostgreSQL (Row Level Security), pas seulement par le code.
-- La variable de session app.institution_id est posée par l'API au début de chaque transaction.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Référentiel des institutions clientes de Jatigi (non soumis à RLS : lu au login).
CREATE TABLE institutions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL UNIQUE,                 -- ex. BOA-ML
  name        text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('BANK', 'INSURER', 'MFI', 'FINANCIAL_INSTITUTION')),
  country     char(2) NOT NULL,                     -- ISO 3166-1 alpha-2, ex. ML
  sib_type    text,                                 -- ex. AMPLITUDE, FLEXCUBE, T24, ORASS, OTHER
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Client : personne physique ou morale, tel que connu du SIB.
CREATE TABLE customers (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id     uuid NOT NULL REFERENCES institutions(id),
  external_ref       text NOT NULL,                 -- identifiant client dans le SIB
  kind               text NOT NULL CHECK (kind IN ('PERSON', 'COMPANY')),
  first_name         text,
  last_name          text,
  company_name       text,
  birth_date         date,
  phone              text,                          -- format E.164, ex. +22370000000
  email              text,
  branch_code        text,
  segment            text,
  kyc_status         text NOT NULL DEFAULT 'PENDING' CHECK (kyc_status IN ('PENDING', 'VALID', 'EXPIRED')),
  risk_level         text CHECK (risk_level IN ('LOW', 'MEDIUM', 'HIGH')),
  source_updated_at  timestamptz,                   -- date de l'arrêté SIB qui a fourni la donnée
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (institution_id, external_ref),
  CHECK (
    (kind = 'PERSON' AND last_name IS NOT NULL) OR
    (kind = 'COMPANY' AND company_name IS NOT NULL)
  )
);
CREATE INDEX customers_search_idx ON customers (institution_id, lower(coalesce(last_name, company_name)));
CREATE INDEX customers_phone_idx ON customers (institution_id, phone);

-- Compte (ou contrat) rattaché à un client.
CREATE TABLE accounts (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id   uuid NOT NULL REFERENCES institutions(id),
  customer_id      uuid NOT NULL REFERENCES customers(id),
  external_ref     text NOT NULL,
  product_code     text NOT NULL,
  currency         char(3) NOT NULL DEFAULT 'XOF',
  balance          numeric(18, 2),
  status           text NOT NULL CHECK (status IN ('OPEN', 'BLOCKED', 'CLOSED')),
  opened_at        date,
  source_updated_at timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (institution_id, external_ref)
);
CREATE INDEX accounts_customer_idx ON accounts (customer_id);

-- Trace de chaque import de fichier. L'empreinte SHA-256 empêche d'importer deux fois le même fichier.
CREATE TABLE import_runs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  connector       text NOT NULL,
  dataset         text NOT NULL CHECK (dataset IN ('customers', 'accounts')),
  file_name       text NOT NULL,
  file_sha256     text NOT NULL,
  status          text NOT NULL CHECK (status IN ('QUEUED', 'RUNNING', 'DONE', 'DONE_WITH_ERRORS', 'FAILED')),
  rows_total      integer NOT NULL DEFAULT 0,
  rows_ok         integer NOT NULL DEFAULT 0,
  rows_error      integer NOT NULL DEFAULT 0,
  errors          jsonb NOT NULL DEFAULT '[]'::jsonb,
  requested_by    text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  UNIQUE (institution_id, connector, dataset, file_sha256)
);

-- Journal d'audit : qui a fait quoi, sur quelle donnée.
CREATE TABLE audit_log (
  id              bigserial PRIMARY KEY,
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  actor           text NOT NULL,
  action          text NOT NULL,
  entity          text NOT NULL,
  entity_id       text,
  details         jsonb NOT NULL DEFAULT '{}'::jsonb,
  at              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_institution_at_idx ON audit_log (institution_id, at DESC);

-- Isolation par institution : FORCE s'applique même au propriétaire des tables.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['customers', 'accounts', 'import_runs', 'audit_log'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (institution_id = nullif(current_setting(''app.institution_id'', true), '''')::uuid) '
      'WITH CHECK (institution_id = nullif(current_setting(''app.institution_id'', true), '''')::uuid)',
      t || '_isolation', t);
  END LOOP;
END $$;

-- Le journal d'audit est en ajout seul pour le rôle applicatif.
-- (Les droits du rôle applicatif sont accordés par scripts/migrate.ts, qui connaît son nom.)
