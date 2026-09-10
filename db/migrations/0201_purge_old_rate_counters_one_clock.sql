-- 0201_purge_old_rate_counters_one_clock.sql — RT4-07 (AI Red Team pass 4, MEDIUM, fix round 7B):
-- schedule `purge_old_rate_counters`, and give it the SAME "One clock" (CLAUDE.md §3) shape
-- migration 0140 gave the other four sweeps.
--
-- `0140`'s own header explicitly left this function untouched: "grepped every call site
-- (`jobs/handlers/purge.ts`, `app.ts`) and confirmed nothing in the product schedules it ... .
-- Nothing runs it, so there is no live clock-mixing defect to fix; noted so it is not mistaken for
-- an oversight." Now that `jobs/worker.ts`'s `purgeKinds` schedules it (this fix round), that
-- absence becomes a live one: `rate_counters.window_start` is written by `rateGate.ts#bump` from
-- the value its caller passes as `at` — the SAME injected clock `pipeline.ts` threads through
-- every other write in this codebase — never SQL `now()`. A sweep comparing against SQL `now()`
-- would be the exact defect 0140 fixed three times over, reintroduced in the one sweep 0140
-- deliberately skipped because it was not yet reachable.
--
-- SHAPE: identical to `purge_expired_outbound_sends` in 0140 — a non-clock parameter first
-- (`older_than interval`, UNCHANGED position and default, so the bare one-arg call every existing
-- ad-hoc script/test still uses keeps resolving against the database's own clock), `p_now
-- timestamptz DEFAULT now()` appended last.
DROP FUNCTION IF EXISTS purge_old_rate_counters(interval);
CREATE FUNCTION purge_old_rate_counters(
  older_than interval DEFAULT interval '1 day', p_now timestamptz DEFAULT now()
) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
  DELETE FROM rate_counters WHERE window_start < p_now - older_than;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

COMMENT ON FUNCTION purge_old_rate_counters(interval, timestamptz) IS
  'AC-I4 fixed-window counter retention (0201/RT4-07). `p_now`: the SAME clock rateGate.ts#bump '
  'wrote window_start from, for the scheduled sweep (jobs/handlers/purge.ts) — see that migration '
  'header for the full One-clock reasoning.';
