-- 0140_one_clock_retention_sweeps.sql — CLAUDE.md §3 "One clock", the third clock-mixing defect
-- (`docs/lessons.md`, 2026-09-10, "Orchestrator (merge verification)").
--
-- THE BLOCKING SYMPTOM: `S-3.operator-alerts.test.ts`'s "a lease that expires before completion
-- raises the alert on the worker's own next tick" case runs under a `manualClock` started months
-- BEHIND the real wall clock this sandbox's SQL `now()` reports. The reaper reclaims a stale
-- lease and raises a `jobs.reaper_reclaimed` alert; the resulting `send_operator_alert` job
-- completes in the SAME tick, and `completed_at` is stamped from the injected clock (`queue.ts`'s
-- `complete()` — "run_after is always written from the injected clock, never from SQL now()").
-- The very next line of that same tick's `schedulePurges()` enqueues `purge_jobs`, whose SQL
-- function (`db/migrations/0122_jobs_retention.sql`) measured "expired" against SQL `now()` — the
-- REAL wall clock, months ahead of the manual one — so the alert job just raised looks months old
-- and is deleted before anything can observe it.
--
-- THE DECISION: `jobs` timestamps are ALREADY, consistently, on the injected clock everywhere a
-- row is WRITTEN (`queue.ts`: `run_after` at enqueue, `locked_at` at claim, `completed_at` at
-- complete/fail/reap — all three take `new Date(clock.epochMs())`, never a bare `now()` default).
-- The one thing not on that clock was the SWEEP's own cutoff. Per "One clock", the sweep moves to
-- match the writes, not the other way around — the alternative (writing `jobs` rows from SQL
-- `now()` instead) would break `queue.ts`'s own documented reason for injecting a clock in the
-- first place: "a test with a controllable clock must be able to reason about when a retry
-- becomes claimable."
--
-- THE SAME AUDIT, applied to `purge.ts`'s other four sweeps and found present in three of them
-- (the fourth, `purge_expired_webhook_nonces`, was already fixed this way for RT-08 in migration
-- 0061 — this migration follows its exact shape): every deadline column these sweeps read
-- (`subscribers.pending_expires_at`, `inbound_messages.purge_after`, `consent_records.retain_until`,
-- `outbound_sends.sent_at`) is written by APPLICATION code from the injected clock
-- (`subscribe.ts`'s `pendingExpiresAt`, `webhooks.inbound.ts`'s `purgeAfter`, `records.ts`'s
-- `retainUntil(requestedAt, ...)`, `sendMail.ts`/`broadcast/send.ts`'s `sent_at` parameter) — but
-- every sweep function in `0009_retention.sql`/`0040_job_lease_and_outbound_retention.sql`
-- compared against bare SQL `now()`. `purge_expired_consent_records` is the one exception left
-- alone here: `docs/lessons.md`'s RT-08 resolution and this migration's own reasoning both apply
-- ONLY to a comparison that can DELETE a row too early under clock disagreement — F4's rule
-- ("consent evidence is never purged out from under an ACTIVE subscriber") already makes that
-- function fail closed (`NOT EXISTS (... status = 'ACTIVE')`) regardless of which clock is used,
-- but it is fixed too here for the same reason 0061 fixed a function whose worst case was also
-- bounded: an internally-consistent clock is the invariant, not a case-by-case severity call.
--
-- `purge_old_rate_counters` is NOT touched here: grepped every call site (`jobs/handlers/purge.ts`,
-- `app.ts`) and confirmed nothing in the product schedules it — the same "implemented is not
-- wired" state `purge_jobs` itself was in before migration 0122. Nothing runs it, so there is no
-- live clock-mixing defect to fix; noted so it is not mistaken for an oversight.
--
-- SHAPE, identical to 0061 for every function: `p_now timestamptz DEFAULT now()` as the LAST
-- parameter, so the zero/original-arity call every existing ad-hoc script and test still uses
-- keeps working (falls back to the database's own clock), while the TS wrapper in
-- `domain/subscribe/purge.ts` / `domain/jobs/retention.ts` now threads the SAME injected clock
-- through for the one path that actually runs in production — the SCHEDULED job.

DROP FUNCTION IF EXISTS purge_expired_pending_subscribers();
CREATE FUNCTION purge_expired_pending_subscribers(p_now timestamptz DEFAULT now())
  RETURNS integer LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
  DELETE FROM subscribers
   WHERE status = 'PENDING' AND pending_expires_at < p_now;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

DROP FUNCTION IF EXISTS purge_expired_raw_inbound();
CREATE FUNCTION purge_expired_raw_inbound(p_now timestamptz DEFAULT now())
  RETURNS integer LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
  UPDATE inbound_messages
     SET text_body = NULL, stripped_text = NULL, headers = '[]'::jsonb,
         raw_blob_key = NULL, auth_raw = NULL, subject = NULL, purged_at = p_now
   WHERE purge_after < p_now AND purged_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

DROP FUNCTION IF EXISTS purge_expired_consent_records();
CREATE FUNCTION purge_expired_consent_records(p_now timestamptz DEFAULT now())
  RETURNS integer LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
  DELETE FROM consent_records c
   WHERE c.retain_until < p_now
     AND NOT EXISTS (SELECT 1 FROM subscribers s
                      WHERE s.tenant_id = c.tenant_id AND s.id = c.subscriber_id
                        AND s.status = 'ACTIVE');
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

DROP FUNCTION IF EXISTS purge_expired_outbound_sends(interval);
CREATE FUNCTION purge_expired_outbound_sends(ttl interval, p_now timestamptz DEFAULT now())
  RETURNS integer LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
  PERFORM set_config('app.retention_purge', 'outbound_sends', true);   -- true => LOCAL to this tx
  DELETE FROM outbound_sends o
   WHERE o.sent_at < p_now - ttl
     AND NOT EXISTS (
           SELECT 1 FROM consent_records c
            WHERE c.tenant_id = o.tenant_id
              AND c.email = o.email
              AND c.retain_until > p_now);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

COMMENT ON FUNCTION purge_expired_outbound_sends(interval, timestamptz) IS
  'E4 retention for the AC-S4 send log. Never deletes a row whose address still has consent '
  'evidence inside its F4 retention window — the send log is the other half of that proof. '
  '`p_now` (0140): the SAME clock `sent_at` was written from, for the scheduled sweep.';

-- The `jobs` table's own retention (0122). Adds `p_now` as a THIRD parameter — every existing
-- call site (the two-arg form `jobs-retention.test.ts` still uses, and any ad-hoc ops query)
-- keeps working against the database's own clock; `purgeJobsHandler` threads the injected clock
-- through explicitly. Every `now()` inside the reinterpretation math (both the plain-age check
-- and the window-horizon check) becomes `p_now`, including the far-future clamp comparison —
-- the clamp's own safety property ("protects more, never less", see 0122's header) is unaffected
-- by which clock supplies "now": it compares two values that are both already expressed on
-- whichever clock `p_now` is.
DROP FUNCTION IF EXISTS purge_expired_jobs(interval, bigint);
CREATE FUNCTION purge_expired_jobs(ttl interval, purge_interval_ms bigint, p_now timestamptz DEFAULT now())
  RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  n integer;
  -- Seconds at 9999-12-31 23:59:59 UTC — a ceiling `to_timestamp()` can always represent.
  max_safe_seconds CONSTANT double precision := 253402300799.0;
BEGIN
  DELETE FROM jobs
   WHERE state IN ('done', 'dead')
     AND completed_at IS NOT NULL
     AND completed_at < p_now - ttl
     AND (
       idempotency_key IS NULL
       OR idempotency_key !~ '^window-[0-9]+$'
       OR to_timestamp(LEAST(
            (substring(idempotency_key FROM 8)::bigint * purge_interval_ms) / 1000.0,
            max_safe_seconds
          )) < p_now - ttl
     );
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;
