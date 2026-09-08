-- 0040_job_lease_and_outbound_retention.sql — the integration step: decisions E2 and E4.
--
-- Additive only. Two unrelated gaps that both live in the retention/queue corner of the schema:
--
--   E2  a `running` job whose worker died is never returned to `queued`, so a `send_broadcast`
--       wedges its broadcast in `sending` forever. NO NEW COLUMN IS NEEDED — 0004 already carries
--       `locked_at` and `locked_by` — only the index the sweep reads.
--
--   E4  `outbound_sends` (0010) is append-only and grows monotonically with nothing to trim it.
--       This adds its retention function, and the ONE controlled hole in the append-only trigger
--       that a retention job needs.

-- ---------------------------------------------------------------------------------------------
-- 1. E2 — the stale-lease sweep's index
-- ---------------------------------------------------------------------------------------------
-- The sweep: ... WHERE state='running' AND locked_at <= <deadline> AND attempts <> max_attempts.
-- Partial on `state='running'`, which is the small set: at MVP volume almost every row in `jobs`
-- is `done`, and a sequential scan of history on every worker tick is exactly the sort of query
-- that is free in week one and the whole database in month six.
CREATE INDEX jobs_stale_leases ON jobs (locked_at) WHERE state = 'running';

-- ---------------------------------------------------------------------------------------------
-- 2. E4 — outbound_sends retention
-- ---------------------------------------------------------------------------------------------
-- THE APPEND-ONLY HOLE, and why it is shaped like this.
--
-- 0010 put `forbid_update_delete()` on `outbound_sends` for the reason `audit_log` has it: the
-- send log is EVIDENCE, and a log that can be edited proves nothing. That trigger fires for
-- everyone, the schema owner included, so a retention job cannot simply DELETE.
--
-- The two ways out, and why this one:
--   (a) `ALTER TABLE ... DISABLE TRIGGER` around the delete. Rejected: it takes a SHARE ROW
--       EXCLUSIVE lock, which conflicts with the ROW EXCLUSIVE that every INSERT holds — the
--       purge would block live sends for its whole run.
--   (b) split the trigger, so an UPDATE is refused unconditionally and a DELETE is refused unless
--       the transaction has deliberately declared itself the retention sweep. Chosen: no lock
--       escalation, and the property that actually matters — a recorded send can never be
--       ALTERED — becomes unconditional rather than merely usual.
--
-- Stated honestly: the GUC gate is defence against a stray DELETE in application code, not
-- against a compromised application, which could set the GUC itself. The privilege boundary is
-- in `rls.sql`: `swenlly_system` gets no DELETE at all, `swenlly_app` gets one and runs the
-- sweep inside `withTenant()`, so RLS bounds it to a single tenant. This is the same class of
-- guarantee 0010's trigger already made (an owner can always drop a trigger) — stated here
-- rather than implied.
DROP TRIGGER outbound_sends_append_only ON outbound_sends;

CREATE TRIGGER outbound_sends_no_update BEFORE UPDATE ON outbound_sends
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete();

CREATE TRIGGER outbound_sends_no_delete BEFORE DELETE ON outbound_sends
  FOR EACH ROW
  WHEN (current_setting('app.retention_purge', true) IS DISTINCT FROM 'outbound_sends')
  EXECUTE FUNCTION forbid_update_delete();

-- E4: the send log's own clock, with the consent clock able only to EXTEND it, never to shorten
-- it. Two conditions, and the second is the one that matters:
--
--   1. `sent_at` older than the TTL (OUTBOUND_SENDS_TTL_DAYS, default 400 days).
--   2. NO consent record for the same (tenant, address) is still inside its own retention
--      window. AC-S4 is worded as a JOIN of the send log against the consent log — "zero sends
--      without a matching confirmed consent record" — so while the consent half of that pair is
--      retained as legal proof, deleting the send half would destroy the other side of the
--      evidence the criterion is proved from. `retain_until` is the F4 seven-year clock, so in
--      practice this keeps a send row for as long as the consent behind it lives, and the TTL
--      only ever governs rows with no surviving consent at all.
--
-- Deliberately "keep longer, not shorter": the condition is on the EXISTENCE of a live consent
-- record for the address, not on `consent_record_id`, which 0010 records but leaves nullable and
-- which is NULL for every system message.
--
-- SECURITY INVOKER (the default) and tenant-scoped, like `purge_expired_consent_records()`:
-- `consent_records` is a TENANT-class table that `swenlly_system` holds no grant on at all, so
-- the join is only possible from inside `withTenant()`, where RLS bounds the whole sweep to one
-- tenant.
CREATE OR REPLACE FUNCTION purge_expired_outbound_sends(ttl interval)
  RETURNS integer LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
  PERFORM set_config('app.retention_purge', 'outbound_sends', true);   -- true => LOCAL to this tx
  DELETE FROM outbound_sends o
   WHERE o.sent_at < now() - ttl
     AND NOT EXISTS (
           SELECT 1 FROM consent_records c
            WHERE c.tenant_id = o.tenant_id
              AND c.email = o.email
              AND c.retain_until > now());
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

COMMENT ON FUNCTION purge_expired_outbound_sends(interval) IS
  'E4 retention for the AC-S4 send log. Never deletes a row whose address still has consent '
  'evidence inside its F4 retention window — the send log is the other half of that proof.';

-- The sweep query: "this tenant's send rows older than X". `outbound_sends_by_tenant` is
-- (tenant_id, sent_at DESC), which serves it.
