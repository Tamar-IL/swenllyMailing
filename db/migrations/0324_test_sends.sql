-- 0324_test_sends.sql — FT-2 Phase 2 (doc 20 §4): "send me a test".
--
-- A test send reaches ONE address: the owner's own. The row carries no address at all, only an
-- optional id of a verified address; the job resolves the single recipient at send time. The
-- owner's click on "הגיע" is stored here (`confirmed_at`), because we cannot observe delivery
-- (no tracking pixels, by design); setup step 4 reads this column, never `sent_at`.
--
-- ONE CLOCK: no timestamp defaults to `now()`; the rate limits read `requested_at` against the
-- injected clock.

-- The composite key a test send's verified-address FK needs (RI checks bypass RLS, so the tenant
-- must be part of the key).
ALTER TABLE contact_verifications ADD CONSTRAINT contact_verifications_tenant_id_key UNIQUE (tenant_id, id);

-- 'neutral' is UX 9.5's setup-step-4 fallback: with nothing written yet, the built-in neutral text, so
-- the owner still sees their sender name and the locked footer. It has no source row.
CREATE TYPE test_send_source    AS ENUM ('draft', 'template', 'neutral');
CREATE TYPE test_send_requester AS ENUM ('user', 'assistant');

CREATE TABLE test_sends (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  source_kind           test_send_source NOT NULL,
  source_id             uuid,
  verified_address_id   uuid,
  requested_by          test_send_requester NOT NULL DEFAULT 'user',
  requested_by_user_id  uuid REFERENCES users (id),
  requested_at          timestamptz NOT NULL,
  sent_at               timestamptz,
  failed_at             timestamptz,
  failure_code          text,
  confirmed_at          timestamptz,
  confirmed_by_user_id  uuid REFERENCES users (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, verified_address_id) REFERENCES contact_verifications (tenant_id, id),
  CONSTRAINT test_sends_source_shape CHECK ((source_kind = 'neutral') = (source_id IS NULL)),
  CONSTRAINT test_sends_confirmed_needs_sent CHECK (confirmed_at IS NULL OR sent_at IS NOT NULL),
  CONSTRAINT test_sends_confirmed_by_pair CHECK ((confirmed_at IS NULL) = (confirmed_by_user_id IS NULL)),
  CONSTRAINT test_sends_one_outcome CHECK (sent_at IS NULL OR failed_at IS NULL)
);
CREATE INDEX test_sends_by_tenant_time ON test_sends (tenant_id, requested_at DESC);

-- The owner's evidence is write-once: a confirmation (or the request instant the rate limit
-- counts from) can be neither cleared nor moved.
CREATE FUNCTION test_sends_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.requested_at IS DISTINCT FROM OLD.requested_at
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.source_kind IS DISTINCT FROM OLD.source_kind
     OR NEW.source_id IS DISTINCT FROM OLD.source_id THEN
    RAISE EXCEPTION 'a test send''s request is immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.confirmed_at IS NOT NULL AND (NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at
       OR NEW.confirmed_by_user_id IS DISTINCT FROM OLD.confirmed_by_user_id) THEN
    RAISE EXCEPTION 'a test send''s confirmation is write-once' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.sent_at IS NOT NULL AND NEW.sent_at IS DISTINCT FROM OLD.sent_at THEN
    RAISE EXCEPTION 'a test send''s sent_at is write-once' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER test_sends_guard BEFORE UPDATE ON test_sends
  FOR EACH ROW EXECUTE FUNCTION test_sends_guard();
