-- 0100_purge_window_survives_completion.sql — C-2 follow-up (orchestrator-diagnosed): the
-- retention-purge scheduler in `jobs/worker.ts` ran each purge kind up to ~5x per window instead
-- of once.
--
-- ROOT CAUSE. `schedulePurges()` enqueues each purge kind with idempotency key
-- `window-<floor(now/interval)>` and relies on `jobs_idempotency` (0004_system_tables.sql) —
-- `UNIQUE (kind, idempotency_key) WHERE idempotency_key IS NOT NULL AND state IN ('queued',
-- 'running')` — to make "once per window" a database property. But that index is PARTIAL: it
-- only covers LIVE rows. The instant a purge job reaches `done`, its key falls out of the index
-- and is free to reuse. `schedulePurges()` is checked every `purgeIntervalMs / 4`
-- (`purgeCheckEveryMs`), so once a job for the current window finishes before the next quarter-
-- window check — the common case, since purge handlers are fast — the scheduler re-enqueues the
-- SAME window up to 3 more times before the window rolls over. The lesson this generalises
-- (recorded in `docs/lessons.md`): a partial unique index scoped to live rows is an
-- enqueue-once-while-pending guarantee, not an idempotency guarantee across completion — those
-- are different properties and the send-broadcast continuation keys elsewhere in this table
-- correctly RELY on the weaker one (a completed `welcome:<id>` or
-- `send_broadcast:<id>:remaining:<n>` key must become reusable once its job is `done`, or a
-- retry after a crash could never re-arm a continuation). The purge scheduler needed the
-- stronger, permanent property and never had it.
--
-- OPTIONS CONSIDERED.
--   (a) A separate `scheduled_windows (kind, window_index) PRIMARY KEY` table, written in the
--       same transaction as the enqueue, deciding whether to enqueue at all.
--   (b) A second unique index on `jobs (kind, idempotency_key)`, scoped by key SHAPE
--       (`idempotency_key LIKE 'window-%'`) rather than by row state, with no state predicate at
--       all — so it keeps enforcing after the row reaches `done` or `dead`.
--
-- (b) is what this migration does, because it is strictly simpler while being equally correct
-- under concurrent workers: `INSERT ... ON CONFLICT DO NOTHING` with no explicit conflict target
-- (which is exactly what `jobs/queue.ts`'s `enqueue()` already uses, unchanged) applies to ANY
-- violated unique index, so this needs zero application-code changes — `schedulePurges()` and
-- `enqueue()` are correct today, with only the index widened. Two workers racing to insert the
-- same `(kind, window-N)` row still resolve at the index level: Postgres serialises the
-- conflicting inserts, exactly one wins, the other's `INSERT` returns zero rows — the same
-- mechanism (and the same test, extended below) that already proves the two-worker race for the
-- live-row case. (a) is not wrong, but it is more moving parts (a new table, a new queue method
-- threading two statements through one transaction) to buy the identical guarantee, and the
-- brief for this fix asked for the simpler option that is actually correct.
--
-- GENERALITY. The new index is on `(kind, idempotency_key)`, not on any specific `kind` value —
-- it protects EVERY current and future job kind that schedules itself with a `window-<n>` key,
-- not just today's four purge kinds. The contract this migration establishes: any idempotency key
-- prefixed `window-` is claimed FOREVER for its `kind`, by design, and must never be reused for a
-- job that is meant to run again later (the send-broadcast continuation keys deliberately avoid
-- this prefix for exactly that reason — see `jobs/handlers/sendBroadcast.ts`).
--
-- RETENTION. This does not add a new table, so there is nothing new to retain: the `jobs` rows
-- carrying `window-*` keys already lived in `jobs` before this fix (the bug's symptom was MORE of
-- them per window, up to 5x, not fewer) and this fix strictly reduces that growth to exactly one
-- row per (kind, window) — never more. General `jobs` retention (all kinds, not just purge scheduling)
-- is an existing, separate concern outside this migration's scope and unaffected by it either way.
--
-- CLEANUP FIRST. Any database that has already hit this bug (this repo's own dev/test databases
-- included) can already hold MULTIPLE `done`/`dead` rows sharing one `(kind, idempotency_key)`
-- pair matching `window-%` — `CREATE UNIQUE INDEX` fails outright against existing duplicates, so
-- they are collapsed to one row first. Preference order: keep a `done` row over any other state
-- (it is the auditable "the purge ran" fact — a stray leftover `queued`/`running` duplicate is not
-- worth resurrecting), ties broken by lowest `id` (the first one that ran). This is safe to run
-- more than once (idempotent: no duplicates ⇒ no deletions) and safe on a database that never hit
-- the bug (no rows match ⇒ no-op).
WITH ranked AS (
  SELECT id, row_number() OVER (
           PARTITION BY kind, idempotency_key
           ORDER BY (state = 'done') DESC, id
         ) AS rn
    FROM jobs
   WHERE idempotency_key LIKE 'window-%'
)
DELETE FROM jobs USING ranked
 WHERE jobs.id = ranked.id AND ranked.rn > 1;

-- THE FIX. No state predicate — unlike `jobs_idempotency`, this index applies to a `window-*`
-- key in ANY state, which is precisely what makes "once per (kind, window) window" survive a
-- job reaching `done` or `dead`.
CREATE UNIQUE INDEX jobs_idempotency_window_forever
  ON jobs (kind, idempotency_key)
  WHERE idempotency_key LIKE 'window-%';
