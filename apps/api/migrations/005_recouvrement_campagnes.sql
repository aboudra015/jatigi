-- Jatigi — migration 005 : recouvrement amiable et campagnes (sprint 5)

-- ---------- Recouvrement amiable ----------
-- Les impayés viennent du SIB (jeu de données « arrears ») : chaque fichier est la liste complète du jour.
ALTER TABLE import_runs DROP CONSTRAINT import_runs_dataset_check;
ALTER TABLE import_runs ADD CONSTRAINT import_runs_dataset_check CHECK (dataset IN ('customers', 'accounts', 'arrears'));

CREATE TABLE arrears (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  account_id      uuid NOT NULL REFERENCES accounts(id),
  customer_id     uuid NOT NULL REFERENCES customers(id),
  amount_due      numeric(18, 2) NOT NULL CHECK (amount_due > 0),
  currency        char(3) NOT NULL DEFAULT 'XOF',
  days_past_due   integer NOT NULL CHECK (days_past_due >= 0),
  first_seen_at   timestamptz NOT NULL DEFAULT now(),
  source_updated_at timestamptz NOT NULL,
  status          text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'PROMISE', 'ESCALATED', 'SETTLED')),
  promise_amount  numeric(18, 2),
  promise_date    date,
  settled_at      timestamptz,
  UNIQUE (institution_id, account_id)
);
CREATE INDEX arrears_open_idx ON arrears (institution_id, status, days_past_due DESC);

CREATE TABLE collection_actions (
  id              bigserial PRIMARY KEY,
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  arrear_id       uuid NOT NULL REFERENCES arrears(id),
  kind            text NOT NULL CHECK (kind IN ('CALL', 'SMS', 'VISIT', 'LETTER', 'PROMISE', 'ESCALATED', 'NOTE')),
  text            text,
  promise_amount  numeric(18, 2),
  promise_date    date,
  actor           text NOT NULL,
  at              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX collection_actions_idx ON collection_actions (arrear_id, at);

-- ---------- Campagnes ----------
-- Consentement du client aux messages commerciaux (loi malienne n°2013-015 : consentement préalable).
ALTER TABLE customers
  ADD COLUMN marketing_opt_in boolean NOT NULL DEFAULT false,
  ADD COLUMN marketing_opt_in_at timestamptz,
  ADD COLUMN marketing_opt_in_by text;

CREATE TABLE campaigns (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id   uuid NOT NULL REFERENCES institutions(id),
  name             text NOT NULL,
  channel          text NOT NULL CHECK (channel IN ('SMS', 'WHATSAPP', 'EMAIL')),
  message          text NOT NULL,
  filters          jsonb NOT NULL DEFAULT '{}'::jsonb,
  status           text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'READY')),
  recipients_count integer,
  created_by       text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  launched_at      timestamptz,
  launched_by      text
);

-- Destinataires figés au lancement : la liste ne change plus, même si les clients changent ensuite.
CREATE TABLE campaign_recipients (
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  campaign_id     uuid NOT NULL REFERENCES campaigns(id),
  customer_id     uuid NOT NULL REFERENCES customers(id),
  address         text NOT NULL,
  message         text NOT NULL,
  PRIMARY KEY (campaign_id, customer_id)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['arrears', 'collection_actions', 'campaigns', 'campaign_recipients'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (institution_id = nullif(current_setting(''app.institution_id'', true), '''')::uuid) '
      'WITH CHECK (institution_id = nullif(current_setting(''app.institution_id'', true), '''')::uuid)',
      t || '_isolation', t);
  END LOOP;
END $$;
