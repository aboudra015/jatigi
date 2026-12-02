-- Jatigi — migration 002 : revues KYC/LBC-FT et réclamations clients (sprint 2)

-- ---------- KYC ----------
-- Une revue faite dans Jatigi fait foi : les imports SIB ne remplacent plus le statut KYC
-- d'un client revu (voir file-importer.service.ts).
ALTER TABLE customers
  ADD COLUMN pep boolean NOT NULL DEFAULT false,               -- personne politiquement exposée
  ADD COLUMN kyc_reviewed_at timestamptz,
  ADD COLUMN kyc_next_review_on date;

CREATE TABLE kyc_reviews (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  customer_id     uuid NOT NULL REFERENCES customers(id),
  decision        text NOT NULL CHECK (decision IN ('VALID', 'PENDING', 'EXPIRED')),
  risk_level      text NOT NULL CHECK (risk_level IN ('LOW', 'MEDIUM', 'HIGH')),
  pep             boolean NOT NULL,
  notes           text NOT NULL,
  next_review_on  date NOT NULL,
  reviewed_by     text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX kyc_reviews_customer_idx ON kyc_reviews (customer_id, created_at DESC);
CREATE INDEX customers_kyc_due_idx ON customers (institution_id, kyc_next_review_on);

-- ---------- Réclamations ----------
CREATE SEQUENCE complaint_number_seq;

CREATE TABLE complaints (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id   uuid NOT NULL REFERENCES institutions(id),
  reference        text NOT NULL,
  customer_id      uuid NOT NULL REFERENCES customers(id),
  channel          text NOT NULL CHECK (channel IN ('AGENCY', 'PHONE', 'EMAIL', 'WHATSAPP', 'MAIL', 'OTHER')),
  category         text NOT NULL CHECK (category IN ('FEES', 'TRANSACTION', 'CREDIT', 'CARD', 'MOBILE', 'SERVICE', 'OTHER')),
  subject          text NOT NULL,
  description      text NOT NULL,
  status           text NOT NULL DEFAULT 'NEW' CHECK (status IN ('NEW', 'ACKNOWLEDGED', 'RESOLVED', 'REJECTED')),
  assigned_to      text,
  received_at      timestamptz NOT NULL DEFAULT now(),
  ack_due_at       timestamptz NOT NULL,
  response_due_at  timestamptz NOT NULL,
  acknowledged_at  timestamptz,
  closed_at        timestamptz,
  resolution       text,
  created_by       text NOT NULL,
  UNIQUE (institution_id, reference),
  CHECK ((status IN ('RESOLVED', 'REJECTED')) = (closed_at IS NOT NULL AND resolution IS NOT NULL))
);
CREATE INDEX complaints_open_idx ON complaints (institution_id, status, response_due_at);
CREATE INDEX complaints_customer_idx ON complaints (customer_id);

-- Historique d'une réclamation : chaque action est une ligne, jamais modifiée.
CREATE TABLE complaint_events (
  id              bigserial PRIMARY KEY,
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  complaint_id    uuid NOT NULL REFERENCES complaints(id),
  kind            text NOT NULL CHECK (kind IN ('CREATED', 'ACKNOWLEDGED', 'NOTE', 'ASSIGNED', 'RESOLVED', 'REJECTED')),
  text            text,
  actor           text NOT NULL,
  at              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX complaint_events_idx ON complaint_events (complaint_id, at);

-- Délais de traitement par institution, en jours calendaires.
-- Valeurs par défaut à aligner sur la circulaire de la Commission bancaire et la politique interne.
CREATE TABLE institution_settings (
  institution_id           uuid PRIMARY KEY REFERENCES institutions(id),
  complaint_ack_days       integer NOT NULL DEFAULT 2 CHECK (complaint_ack_days > 0),
  complaint_response_days  integer NOT NULL DEFAULT 30 CHECK (complaint_response_days > 0),
  kyc_review_months_low    integer NOT NULL DEFAULT 36,
  kyc_review_months_medium integer NOT NULL DEFAULT 24,
  kyc_review_months_high   integer NOT NULL DEFAULT 12
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['kyc_reviews', 'complaints', 'complaint_events', 'institution_settings'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (institution_id = nullif(current_setting(''app.institution_id'', true), '''')::uuid) '
      'WITH CHECK (institution_id = nullif(current_setting(''app.institution_id'', true), '''')::uuid)',
      t || '_isolation', t);
  END LOOP;
END $$;
