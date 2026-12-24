-- 0426_one_sendable_rule.sql — the guard on a mailing's recipients reads a suppression the way the rest of the product does.
-- release: compatible
--
-- A row that is not permanent and has no `expires_at` (what an unsubscribe writes) counted as suppressed when a single mail
-- was sent and as not suppressed here and in the lists of recipients. It is suppressed until it is taken away, which joining
-- again does. Everything else in this function is as in 0192. The rule in code is domain/broadcast/sendable.ts.
CREATE OR REPLACE FUNCTION broadcast_recipients_guard_insert() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  sub subscribers%ROWTYPE;
BEGIN
  -- 1. The caller does not get to choose this: it is pinned, so the FK above does the work.
  NEW.subscriber_is_active := true;

  SELECT * INTO sub FROM subscribers
   WHERE tenant_id = NEW.tenant_id AND id = NEW.subscriber_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'subscriber % is not visible in tenant % (AC-B1)',
      NEW.subscriber_id, NEW.tenant_id USING ERRCODE = 'foreign_key_violation';
  END IF;

  -- 2. The address is the subscriber's, never the caller's (AC-B1).
  NEW.email := sub.email;

  -- 3. AC-S4 / RT4-01: a live consent the person gave themselves.
  IF NOT EXISTS (
    SELECT 1 FROM consent_records c
     WHERE c.tenant_id = NEW.tenant_id AND c.subscriber_id = NEW.subscriber_id
       AND c.state = 'confirmed' AND c.revoked_at IS NULL
       AND c.trust_basis = 'dmarc_verified'
  ) THEN
    RAISE EXCEPTION 'subscriber % has no live, sendable (dmarc_verified) confirmed consent record (AC-S4/RT4-01)',
      NEW.subscriber_id USING ERRCODE = 'check_violation';
  END IF;

  -- 4. AC-B5 / A7: a suppressed address is never materialised into a send list.
  IF EXISTS (
    SELECT 1 FROM suppressions s
     WHERE s.tenant_id = NEW.tenant_id AND s.email = sub.email
       AND (s.permanent OR s.expires_at IS NULL OR s.expires_at > now())
  ) THEN
    RAISE EXCEPTION 'address % is suppressed and cannot be added to a broadcast (AC-B5)', sub.email
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END
$$;
