-- Jatigi — migration 006 : assurance et bancassurance (sprint 6)

-- Réseau de distribution : agents généraux, courtiers, guichets bancaires (bancassurance), vente directe.
CREATE TABLE intermediaries (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id       uuid NOT NULL REFERENCES institutions(id),
  code                 text NOT NULL,
  name                 text NOT NULL,
  kind                 text NOT NULL CHECK (kind IN ('GENERAL_AGENT', 'BROKER', 'BANK', 'DIRECT')),
  phone                text,
  email                text,
  commission_rate_pct  numeric(5, 2) NOT NULL DEFAULT 0 CHECK (commission_rate_pct BETWEEN 0 AND 100),
  active               boolean NOT NULL DEFAULT true,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (institution_id, code)
);

CREATE TABLE policies (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id      uuid NOT NULL REFERENCES institutions(id),
  policy_number       text NOT NULL,
  customer_id         uuid NOT NULL REFERENCES customers(id),
  product             text NOT NULL CHECK (product IN ('AUTO', 'HEALTH', 'HOME', 'LIFE_SAVINGS', 'LOAN_INSURANCE', 'TRAVEL', 'OTHER')),
  intermediary_id     uuid REFERENCES intermediaries(id),
  loan_application_id uuid REFERENCES loan_applications(id),
  start_date          date NOT NULL,
  end_date            date NOT NULL,
  premium_amount      numeric(18, 2) NOT NULL CHECK (premium_amount >= 0),
  premium_frequency   text NOT NULL CHECK (premium_frequency IN ('SINGLE', 'ANNUAL', 'SEMIANNUAL', 'QUARTERLY', 'MONTHLY')),
  premium_status      text NOT NULL DEFAULT 'UP_TO_DATE' CHECK (premium_status IN ('UP_TO_DATE', 'DUE', 'UNPAID')),
  insured_amount      numeric(18, 2) CHECK (insured_amount IS NULL OR insured_amount >= 0),
  currency            char(3) NOT NULL DEFAULT 'XOF',
  status              text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED', 'CANCELLED')),
  created_by          text NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (institution_id, policy_number),
  CHECK (end_date > start_date)
);
CREATE INDEX policies_customer_idx ON policies (customer_id);
CREATE INDEX policies_renewal_idx ON policies (institution_id, status, end_date);
-- Une seule assurance emprunteur par crédit.
CREATE UNIQUE INDEX policies_loan_unique ON policies (loan_application_id) WHERE loan_application_id IS NOT NULL;

CREATE SEQUENCE claim_number_seq;
CREATE SEQUENCE policy_number_seq;

CREATE TABLE claims (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id    uuid NOT NULL REFERENCES institutions(id),
  reference         text NOT NULL,
  policy_id         uuid NOT NULL REFERENCES policies(id),
  customer_id       uuid NOT NULL REFERENCES customers(id),
  occurred_on       date NOT NULL,
  declared_at       timestamptz NOT NULL DEFAULT now(),
  description       text NOT NULL,
  estimated_amount  numeric(18, 2) CHECK (estimated_amount IS NULL OR estimated_amount >= 0),
  status            text NOT NULL DEFAULT 'DECLARED' CHECK (status IN ('DECLARED', 'UNDER_REVIEW', 'ACCEPTED', 'REJECTED', 'SETTLED')),
  decided_by        text,
  decided_at        timestamptz,
  settled_amount    numeric(18, 2) CHECK (settled_amount IS NULL OR settled_amount >= 0),
  settled_at        timestamptz,
  created_by        text NOT NULL,
  UNIQUE (institution_id, reference)
);
CREATE INDEX claims_status_idx ON claims (institution_id, status, declared_at);

CREATE TABLE claim_events (
  id              bigserial PRIMARY KEY,
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  claim_id        uuid NOT NULL REFERENCES claims(id),
  kind            text NOT NULL,
  text            text,
  actor           text NOT NULL,
  at              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX claim_events_idx ON claim_events (claim_id, at);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['intermediaries', 'policies', 'claims', 'claim_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (institution_id = nullif(current_setting(''app.institution_id'', true), '''')::uuid) '
      'WITH CHECK (institution_id = nullif(current_setting(''app.institution_id'', true), '''')::uuid)',
      t || '_isolation', t);
  END LOOP;
END $$;
