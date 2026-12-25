-- 0442_automation_failures.sql — an automation the worker could not move on is remembered, so it is tried less often and the
-- others are not held up by it (docs/design/26 section 4.7).
-- release: compatible
-- (two columns with a default; the release before does not read them)
ALTER TABLE automations
  -- In a row. Back to 0 when it works, and when it is turned on.
  ADD COLUMN sweep_failures integer NOT NULL DEFAULT 0 CHECK (sweep_failures BETWEEN 0 AND 100),
  -- Not before this. NULL = at the next turn.
  ADD COLUMN sweep_retry_at timestamptz;
