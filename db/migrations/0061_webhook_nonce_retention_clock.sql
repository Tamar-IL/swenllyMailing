-- 0061_webhook_nonce_retention_clock.sql — RT-08 (AI Red Team, Step 4 gate, LOW conditional).
--
-- `docs/review/22-red-team.md` RT-08: `webhook_nonces.seen_at` is written from the app's INJECTED
-- clock (`claimNonce`, unchanged by this migration) but was swept by `purge_expired_webhook_nonces()`
-- calling SQL `now()` internally — the DATABASE clock. `docs/lessons.md` already carries this exact
-- defect class from Phase 7 ("mixing `now()` and an injected clock in one comparison is a silent
-- no-op"); here the two windows were also sized to abut EXACTLY (600s retention = 2x the 300s
-- signature freshness window), leaving zero margin even when both clocks agree.
--
-- The fix has two parts, both here:
--   1. `purge_expired_webhook_nonces` now takes the "now" it sweeps against as a PARAMETER
--      (`p_now`, defaulting to SQL `now()` so a bare `SELECT purge_expired_webhook_nonces()` still
--      works for any caller that has not been updated to thread a clock through — see the TS
--      wrapper in `domain/subscribe/purge.ts`). The SCHEDULED job (`purgeWebhookNoncesHandler`)
--      now passes the application's own injected clock explicitly, so for the path that actually
--      runs in production, write and sweep are the SAME clock, every time.
--   2. Retention widens from a flat 600s (exactly 2x the 300s default skew) to a PARAMETER
--      (`p_retention_seconds`, default 1500s = 5x the default skew) — real margin, not an exact
--      multiple, so `config.ts` can enforce "skew is STRICTLY smaller than retention" without the
--      two ever landing on the same boundary by construction.
--
-- WHAT THIS DOES NOT CLOSE, disclosed rather than hidden. A caller that sweeps this table WITHOUT
-- threading the application's clock through (the bare, zero-argument form this migration keeps
-- working, and the ONLY form the AI red team's own regression test — `RT-08` — exercises) still
-- measures elapsed time against SQL `now()`, which can disagree with the application's clock by an
-- ARBITRARY amount if that clock is itself wrong (a broken NTP client, a container that boots with
-- the wrong time). No column-level fix changes that: once a nonce row is gone, whether by the
-- correctly-clocked scheduled sweep or an out-of-band one, the (timestamp, token, signature) triple
-- it protected is — by construction — indistinguishable from one that was never used at all, and a
-- forged reuse and a genuine first use present as the exact same bytes. This is a genuine, disclosed
-- residual: the fix is that the SCHEDULED path is now internally consistent by construction (item 1
-- above) rather than a code-level guarantee against every possible caller. See RT-08's amendment in
-- `apps/api/test/acceptance/RT-08.webhook-triple-body-binding.test.ts` for the reasoning in full and
-- the property that IS testable.

DROP FUNCTION IF EXISTS purge_expired_webhook_nonces();

CREATE FUNCTION purge_expired_webhook_nonces(
  p_now timestamptz DEFAULT now(),
  p_retention_seconds integer DEFAULT 1500
) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
  DELETE FROM webhook_nonces WHERE seen_at < p_now - make_interval(secs => p_retention_seconds);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;
