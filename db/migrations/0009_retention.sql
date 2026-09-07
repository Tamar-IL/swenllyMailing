-- 0009_retention.sql — the A4 retention split, as executable SQL rather than prose in a runbook.
--
-- PRD §9 requires SHORT retention on raw inbound content and on unconfirmed pending rows; AC-S3
-- requires the two consent-bearing messages to survive as legal proof. Both are satisfiable at
-- once, and this migration is where the two clocks live:
--
--   inbound_messages.purge_after       short  (RAW_INBOUND_TTL_DAYS, default 14)
--   subscribers.pending_expires_at     short  (PENDING_SUBSCRIBER_TTL_DAYS, default 7)  AC-S5
--   consent_records.retain_until       long   (CONSENT_EVIDENCE_RETENTION_YEARS, default 7) F4
--
-- Every function is SECURITY INVOKER (the default) on purpose: the tenant-scoped ones must run
-- inside withTenant() and are therefore bounded by RLS to one tenant, and the system-scoped ones
-- run on the system pool which has no reach into tenant tables at all. The job layer schedules
-- them; it does not get to decide what "expired" means.

-- AC-S5: forged / never-confirmed sign-ups do not accumulate. Cascades their pending consent row.
CREATE OR REPLACE FUNCTION purge_expired_pending_subscribers() RETURNS integer
  LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
  DELETE FROM subscribers
   WHERE status = 'PENDING' AND pending_expires_at < now();
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

-- A4: the raw body goes, the fact that the message existed stays. Keeping the skeleton row is what
-- preserves the (provider, provider_message_id, recipient) idempotency key, so a very late
-- provider retry still cannot replay a subscribe or a file share after the body has been purged.
CREATE OR REPLACE FUNCTION purge_expired_raw_inbound() RETURNS integer
  LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
  UPDATE inbound_messages
     SET text_body = NULL, stripped_text = NULL, headers = '[]'::jsonb,
         raw_blob_key = NULL, auth_raw = NULL, subject = NULL, purged_at = now()
   WHERE purge_after < now() AND purged_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

-- F4: consent evidence outlives everything else, and is deleted only once its own clock expires
-- AND the subscriber is no longer relying on it. Deleting a live consent record would strip the
-- proof out from under an ACTIVE subscriber and trip the AC-S4 guard on their next broadcast —
-- which is the correct failure, but it must never happen by way of a retention job.
CREATE OR REPLACE FUNCTION purge_expired_consent_records() RETURNS integer
  LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
  DELETE FROM consent_records c
   WHERE c.retain_until < now()
     AND NOT EXISTS (SELECT 1 FROM subscribers s
                      WHERE s.tenant_id = c.tenant_id AND s.id = c.subscriber_id
                        AND s.status = 'ACTIVE');
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

-- §6.1 step 5: the replay window is 300 s, so nonces older than 600 s carry no information.
CREATE OR REPLACE FUNCTION purge_expired_webhook_nonces() RETURNS integer
  LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
  DELETE FROM webhook_nonces WHERE seen_at < now() - interval '600 seconds';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

-- Fixed-window counters are only meaningful inside their window.
CREATE OR REPLACE FUNCTION purge_old_rate_counters(older_than interval DEFAULT interval '1 day')
  RETURNS integer LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
  DELETE FROM rate_counters WHERE window_start < now() - older_than;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;
