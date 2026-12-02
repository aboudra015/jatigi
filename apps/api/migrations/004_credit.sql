-- Jatigi — migration 004 : parcours crédit (sprint 4)
-- De la demande à la décision, puis à l'envoi au SIB qui reste le système de gestion du prêt.

CREATE SEQUENCE loan_number_seq;

CREATE TABLE loan_applications (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id        uuid NOT NULL REFERENCES institutions(id),
  reference             text NOT NULL,
  customer_id           uuid NOT NULL REFERENCES customers(id),
  opportunity_id        uuid REFERENCES opportunities(id),
  product               text NOT NULL CHECK (product IN ('CONSUMER', 'SALARY_ADVANCE', 'SME', 'CAMPAIGN', 'MORTGAGE', 'OTHER')),
  amount                numeric(18, 2) NOT NULL CHECK (amount > 0),
  currency              char(3) NOT NULL DEFAULT 'XOF',
  duration_months       integer NOT NULL CHECK (duration_months BETWEEN 1 AND 360),
  annual_rate_pct       numeric(5, 2) CHECK (annual_rate_pct IS NULL OR annual_rate_pct BETWEEN 0 AND 100),
  purpose               text NOT NULL,
  monthly_income        numeric(18, 2) CHECK (monthly_income IS NULL OR monthly_income >= 0),
  existing_monthly_debt numeric(18, 2) NOT NULL DEFAULT 0 CHECK (existing_monthly_debt >= 0),
  status                text NOT NULL DEFAULT 'DRAFT'
                        CHECK (status IN ('DRAFT', 'SUBMITTED', 'IN_REVIEW', 'APPROVED', 'REJECTED', 'WITHDRAWN', 'SENT_TO_SIB')),
  bic_consent_at        timestamptz,
  bic_consent_by        text,
  submitted_at          timestamptz,
  decided_at            timestamptz,
  decided_by            text,
  decision_note         text,
  sent_to_sib_at        timestamptz,
  created_by            text NOT NULL,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (institution_id, reference),
  -- Quatre yeux : celui qui monte le dossier ne peut pas le décider.
  CHECK (decided_by IS NULL OR decided_by <> created_by)
);
CREATE INDEX loan_applications_status_idx ON loan_applications (institution_id, status, created_at DESC);
CREATE INDEX loan_applications_customer_idx ON loan_applications (customer_id);

-- Pièces du dossier : la liste attendue dépend du produit ; chaque réception est tracée.
CREATE TABLE loan_documents (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  application_id  uuid NOT NULL REFERENCES loan_applications(id),
  kind            text NOT NULL,
  label           text NOT NULL,
  required        boolean NOT NULL DEFAULT true,
  received_at     timestamptz,
  received_by     text,
  UNIQUE (application_id, kind)
);

CREATE TABLE loan_events (
  id              bigserial PRIMARY KEY,
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  application_id  uuid NOT NULL REFERENCES loan_applications(id),
  kind            text NOT NULL,
  text            text,
  actor           text NOT NULL,
  at              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX loan_events_idx ON loan_events (application_id, at);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['loan_applications', 'loan_documents', 'loan_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (institution_id = nullif(current_setting(''app.institution_id'', true), '''')::uuid) '
      'WITH CHECK (institution_id = nullif(current_setting(''app.institution_id'', true), '''')::uuid)',
      t || '_isolation', t);
  END LOOP;
END $$;
