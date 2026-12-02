-- Sprint 8 : envoi direct des campagnes par une passerelle (SMS, WhatsApp), accusés de réception, désinscriptions.

ALTER TABLE campaigns
  ADD COLUMN send_status      text CHECK (send_status IN ('SENDING', 'DONE', 'CANCELLED')),
  ADD COLUMN provider         text,
  ADD COLUMN send_started_at  timestamptz,
  ADD COLUMN send_started_by  text,
  ADD COLUMN send_finished_at timestamptz;

-- PENDING : figé au lancement, pas encore mis en file. QUEUED : à envoyer. SENDING : remis à la passerelle en ce moment.
-- SENT : accepté par la passerelle. DELIVERED / FAILED : accusé de réception. SKIPPED : non envoyé (consentement retiré, annulation).
ALTER TABLE campaign_recipients
  ADD COLUMN status              text NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'QUEUED', 'SENDING', 'SENT', 'DELIVERED', 'FAILED', 'SKIPPED')),
  ADD COLUMN provider_message_id text,
  ADD COLUMN error               text,
  ADD COLUMN sent_at             timestamptz,
  ADD COLUMN delivered_at        timestamptz,
  ADD COLUMN attempts            integer NOT NULL DEFAULT 0,
  ADD COLUMN updated_at          timestamptz NOT NULL DEFAULT now();

CREATE UNIQUE INDEX campaign_recipients_provider_id ON campaign_recipients (institution_id, provider_message_id)
  WHERE provider_message_id IS NOT NULL;
CREATE INDEX campaign_recipients_queue ON campaign_recipients (institution_id, status) WHERE status IN ('QUEUED', 'SENDING');

-- Messages reçus des clients (STOP, ARRET…) et suite donnée.
CREATE TABLE inbound_messages (
  id              bigserial PRIMARY KEY,
  institution_id  uuid NOT NULL REFERENCES institutions(id),
  provider        text NOT NULL,
  from_address    text NOT NULL,
  text            text NOT NULL,
  action          text NOT NULL CHECK (action IN ('OPT_OUT', 'IGNORED')),
  customers       integer NOT NULL DEFAULT 0,
  received_at     timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE inbound_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE inbound_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY inbound_messages_isolation ON inbound_messages
  USING (institution_id = nullif(current_setting('app.institution_id', true), '')::uuid)
  WITH CHECK (institution_id = nullif(current_setting('app.institution_id', true), '')::uuid);
