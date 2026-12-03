-- Jatigi — migration 003 : portefeuille commercial et ventes (sprint 3)

-- Chargé de clientèle responsable du client (identifiant de connexion).
ALTER TABLE customers ADD COLUMN assigned_to text;
CREATE INDEX customers_assigned_idx ON customers (institution_id, assigned_to);

-- Contacts avec le client : appel, visite, rendez-vous… avec, si besoin, la prochaine action à faire.
CREATE TABLE interactions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  customer_id     uuid NOT NULL REFERENCES customers(id),
  kind            text NOT NULL CHECK (kind IN ('CALL', 'VISIT', 'MEETING', 'EMAIL', 'WHATSAPP', 'NOTE')),
  summary         text NOT NULL,
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  next_action     text,
  next_action_on  date,
  next_action_done_at timestamptz,
  created_by      text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((next_action IS NULL) = (next_action_on IS NULL))
);
CREATE INDEX interactions_customer_idx ON interactions (customer_id, occurred_at DESC);
CREATE INDEX interactions_agenda_idx ON interactions (institution_id, next_action_on) WHERE next_action_done_at IS NULL;

-- Opportunités commerciales : un produit proposé à un client, suivi jusqu'à la signature ou l'abandon.
CREATE TABLE opportunities (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id     uuid NOT NULL REFERENCES institutions(id),
  customer_id        uuid NOT NULL REFERENCES customers(id),
  product            text NOT NULL CHECK (product IN ('ACCOUNT', 'SAVINGS', 'LOAN', 'CARD', 'MOBILE', 'INSURANCE', 'OTHER')),
  title              text NOT NULL,
  amount             numeric(18, 2) CHECK (amount IS NULL OR amount >= 0),
  currency           char(3) NOT NULL DEFAULT 'XOF',
  stage              text NOT NULL DEFAULT 'LEAD' CHECK (stage IN ('LEAD', 'QUALIFIED', 'PROPOSAL', 'WON', 'LOST')),
  expected_close_on  date,
  owner              text NOT NULL,
  lost_reason        text,
  created_by         text NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  closed_at          timestamptz,
  CHECK ((stage IN ('WON', 'LOST')) = (closed_at IS NOT NULL)),
  CHECK (stage <> 'LOST' OR lost_reason IS NOT NULL)
);
CREATE INDEX opportunities_pipeline_idx ON opportunities (institution_id, stage, owner);
CREATE INDEX opportunities_customer_idx ON opportunities (customer_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['interactions', 'opportunities'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (institution_id = nullif(current_setting(''app.institution_id'', true), '''')::uuid) '
      'WITH CHECK (institution_id = nullif(current_setting(''app.institution_id'', true), '''')::uuid)',
      t || '_isolation', t);
  END LOOP;
END $$;
