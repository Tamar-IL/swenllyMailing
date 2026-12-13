-- 0318_import_gate_fixes.sql — FT-2 Phase 1a gate fix round (docs/review/63, 64).
--   rows_fingerprint     : hash of the sorted `new` addresses; part of the review digest so the digest
--                          binds WHICH people will be invited, not just how many (AppSec L-2).
--   ready_reminder_at    : set once when the day-23 "your held list expires in 7 days" notice is raised.
ALTER TABLE import_batches
  ADD COLUMN rows_fingerprint  text,
  ADD COLUMN ready_reminder_at      timestamptz;
