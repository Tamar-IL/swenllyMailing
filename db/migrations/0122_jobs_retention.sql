-- 0122_jobs_retention.sql — the `jobs` table has NO retention at all (`docs/progress.md`,
-- fix-round-4 handoff note: "jobs table has no retention"). Every completed/dead job row —
-- including the four (soon five) purge kinds' own `window-*` scheduling rows — accumulates
-- forever. This adds `purge_jobs`, in the same family as the retention purges in 0009, scheduled
-- the same way (`jobs/worker.ts`'s window-keyed scheduler).
--
-- THE HARD PART, and the reason this is not a one-line `DELETE ... WHERE completed_at < ttl`:
-- migration 0100's `jobs_idempotency_window_forever` index makes a `window-<n>` idempotency key
-- claimed FOREVER for its `kind` — deleting the row that claims it FREES the key, and the
-- scheduler could in principle re-enqueue window `n` again later, silently defeating the
-- once-per-window guarantee 0100 exists to provide. Read 0100's header before touching this file.
--
-- WHEN CAN THE SCHEDULER EVER RECOMPUTE AN OLD WINDOW NUMBER? `jobs/worker.ts`'s
-- `schedulePurges()` only ever enqueues `window-<floor(now/purgeIntervalMs)>` — THE CURRENT
-- window, never a past one. With `purgeIntervalMs` HELD FIXED, `floor(now/interval)` is
-- non-decreasing in `now`, so a window index that has fallen behind "current" can never become
-- "current" again — it is safe to delete the instant it stops being current. The one way the
-- scheduler's own arithmetic CAN revisit an old, already-deleted window number is an operator
-- INCREASING `PURGE_INTERVAL_MS` later: a coarser interval divides wall-clock time into fewer,
-- bigger buckets, so `floor(now / biggerInterval)` can land back on a small index an earlier,
-- finer interval had already used and finished with. (Decreasing the interval moves the opposite
-- direction — finer buckets race PAST old indices, never back into them — so that direction needs
-- no special protection.)
--
-- THE FIX: reinterpret each `window-<n>` row's number using the CURRENT `purge_interval_ms` at
-- purge time, not the (unknown, unrecorded) interval that was configured when the row was
-- created: `implied_at := to_timestamp(n * current_interval_ms / 1000.0)`. Two cases:
--
--   * interval unchanged since creation  → implied_at ≈ the row's real creation time; this
--     collapses to the obvious "age > ttl" rule.
--   * interval INCREASED since creation  → `n * new_interval` is LARGER than the row's true
--     creation time (the same n, multiplied by a bigger interval), so `implied_at` reads as
--     LATER than reality. The row is judged "not old enough to purge" for LONGER than plain
--     wall-clock age would say — specifically, until `now` has advanced BEYOND the exact instant
--     `n * new_interval` at which the scheduler's own arithmetic could revisit `n`. By the time
--     this function is willing to delete the row, that revisit instant has already passed
--     uneventfully with the row still present — which is what actually prevents the collision:
--     0100's unique index refuses the scheduler's re-enqueue attempt for as long as the row
--     exists, and this function does not let the row disappear until after the risky instant.
--
-- A window-* row is therefore purge-eligible only once BOTH clocks agree it is safe: its own
-- `completed_at` age exceeds `ttl`, AND its reinterpreted implied window time also exceeds `ttl`.
-- Every other job kind (no `window-` prefix, or a malformed one) is governed by `completed_at`
-- alone, exactly like every other retention sweep in this schema.
--
-- OVERFLOW, FOUND BY THIS MIGRATION'S OWN TEST (`jobs-retention.test.ts`'s "BOTH WAYS" case) AND
-- FIXED HERE, NOT WORKED AROUND IN THE TEST: `window index * purge_interval_ms` is an ordinary
-- bigint and cannot itself overflow, but `to_timestamp()` raises `timestamp out of range` once
-- the implied SECONDS value describes a moment beyond Postgres's own timestamp range (~294276
-- AD) — which a large-enough window index reinterpreted under a much larger interval reaches
-- easily (a real, if extreme, case: an old window from a fine-grained interval, reinterpreted
-- under an interval raised by many orders of magnitude). An unhandled exception here would abort
-- the WHOLE sweep — every OTHER row's deletion too — which is a strictly worse failure than the
-- bug this function exists to prevent. `LEAST(...)` clamps the implied seconds to a fixed, safe
-- ceiling (9999-12-31, comfortably inside Postgres's range) before it ever reaches
-- `to_timestamp()`: a clamped value can only read as "in the far future", which can only ever
-- make a row look MORE protected than it truly is — never less — so clamping is safe in the same
-- direction the whole reinterpretation scheme already leans (see the header above: "protects
-- more, not less").
CREATE OR REPLACE FUNCTION purge_expired_jobs(ttl interval, purge_interval_ms bigint)
  RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  n integer;
  -- Seconds at 9999-12-31 23:59:59 UTC — a ceiling `to_timestamp()` can always represent.
  max_safe_seconds CONSTANT double precision := 253402300799.0;
BEGIN
  DELETE FROM jobs
   WHERE state IN ('done', 'dead')
     AND completed_at IS NOT NULL
     AND completed_at < now() - ttl
     AND (
       idempotency_key IS NULL
       OR idempotency_key !~ '^window-[0-9]+$'
       OR to_timestamp(LEAST(
            (substring(idempotency_key FROM 8)::bigint * purge_interval_ms) / 1000.0,
            max_safe_seconds
          )) < now() - ttl
     );
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

-- The delete's own WHERE clause: `state IN ('done','dead') AND completed_at < <deadline>`.
-- Partial on the terminal states for the same reason `jobs_stale_leases` (0040) is partial on
-- `running` — at MVP volume most of `jobs` will be exactly these two states once this job has run
-- a few times, so an unindexed scan here is the whole table.
CREATE INDEX jobs_terminal_completed ON jobs (completed_at) WHERE state IN ('done', 'dead');
