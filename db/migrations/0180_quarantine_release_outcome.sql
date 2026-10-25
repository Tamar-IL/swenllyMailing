-- 0180_quarantine_release_outcome.sql — release-UI gap 1 (frontend engineer's gap list, fix
-- round 7A): the dashboard's own reload could not reproduce the disposition the session that
-- just released a row had shown, because `POST /api/inbound/quarantine/:id/release`'s
-- `{ intent, detail }` outcome was never written anywhere — `inbound_quarantine` already had
-- `released_at`/`released_by` (migration 0110), but not the RESULT the release actually produced.
-- `apps/web/src/pages/Inbound.tsx`'s own header named this precisely: "a page reload loses it,
-- and the row then looks exactly like an unactioned one again."
--
-- `release_intent`/`release_detail` store `domain/inbound/release.ts`'s `ReleaseOutcome`'s
-- `released` variant verbatim (`intent`: the human-readable label `intentLabel()` produces;
-- `detail`: one of `pipeline.ts#dispatch`'s handler-result codes, now a typed union —
-- `DispatchDetail`, see that file — rather than a bare string; see gap 4). Nullable and written
-- TOGETHER or not at all (the CHECK below): a row can be `released_at IS NOT NULL` with no outcome
-- recorded when dispatch itself threw AFTER the release marker was claimed — `release.ts`'s own
-- documented residual ("the row stays marked released with no further effect") — and that is a
-- state this column pair must be able to represent honestly, not paper over with an empty string.
--
-- Text, not an enum, for the same reason `would_have_been` (0110) is text: `DispatchDetail` is
-- application-level classification derived from five different handlers' own result types, not a
-- database state machine, and a CHECK constraint mirroring a TypeScript union here would be a
-- second list to keep in sync by hand — exactly what deriving the type in `pipeline.ts` is for.
ALTER TABLE inbound_quarantine
  ADD COLUMN release_intent text,
  ADD COLUMN release_detail text,
  ADD CONSTRAINT inbound_quarantine_release_outcome_paired CHECK (
    (release_intent IS NULL) = (release_detail IS NULL)
  );
