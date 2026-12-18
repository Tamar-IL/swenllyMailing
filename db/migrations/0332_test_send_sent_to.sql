-- 0332_test_send_sent_to.sql — FT-2 Phase 3 fix round (QA 76 / critic 77 P3-S3): the address a test mail was
-- ACTUALLY sent to. A test goes to the owner's login address or to one verified address, and the row only held
-- an optional id, so "נשלח אל {address}" had nothing true to quote. Written by the send job in the same
-- transaction that stamps `sent_at`, from the recipient the job resolved at send time; NULL until sent (and for
-- rows sent before this migration, which never recorded it). It is the owner's OWN address, shown only to the
-- owner; audit rows still carry no address.
ALTER TABLE test_sends ADD COLUMN sent_to citext;
ALTER TABLE test_sends ADD CONSTRAINT test_sends_sent_to_needs_sent CHECK (sent_to IS NULL OR sent_at IS NOT NULL);

CREATE OR REPLACE FUNCTION test_sends_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
  IF OLD.sent_to IS NOT NULL AND NEW.sent_to IS DISTINCT FROM OLD.sent_to THEN
    RAISE EXCEPTION 'a test send''s sent_to is write-once' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
