-- 0192_sendable_consent_predicate.sql — fix round 7A, RT4-01 (AI red team, pass 4, CRITICAL,
-- `docs/review/31-red-team-pass4.md`) / Round 12 (binding, `docs/design/13-orchestrator-
-- decisions.md`): "AC-S4's join... treat operator_release as a distinct class" was RECORDED as
-- closed (Round 11, RT3-02 row) and never built — `domain/broadcast/materialize.ts` had no
-- `trust_basis` predicate at all. A forged quarantine backlog, released in bulk on a
-- single-opt-in tenant, materialised straight onto the next `פרסומת`-labelled broadcast.
--
-- THE PREDICATE. "Sendable consent" = a live, confirmed record whose `trust_basis =
-- 'dmarc_verified'`. An `operator_release` leg is real, audited evidence that a MESSAGE was
-- unblocked; it is never, on its own, evidence that a PERSON consented (RT4-01's decision: "an
-- operator override may unblock a message; it may never manufacture consent"). Genuine
-- single-opt-in consent already satisfies this trivially: its `trust_basis` was never touched, so
-- it stays the default `dmarc_verified` — this predicate adds no new requirement to the ordinary
-- path, only closes the one `trust_basis` was built to close.
--
-- WHY NOT A NEW FUNCTION OR VIEW (disclosed, not a shortcut taken silently). A stored routine
-- shared by both call sites is the more usual shape for "one predicate, not two copies" — but
-- EVERY database object needs its EXECUTE/SELECT grant recorded in `db/policies/rls.sql`
-- ("nothing is granted to PUBLIC, ever" — that file REVOKEs ALL FUNCTIONS from PUBLIC on every
-- apply, so a function with no entry there is uncallable by `swenlly_app`), and this round's brief
-- keeps `db/policies/rls.sql` on a PARALLEL backend-engineer worktree this migration must not
-- touch. The predicate is instead written IDENTICALLY, inline, in the two places that need it —
-- `broadcast_recipients_guard_insert` below (redefining an EXISTING function `rls.sql` already
-- grants; no new grant needed) and `domain/broadcast/materialize.ts`'s own SELECT (querying
-- `consent_records`, a table `swenlly_app` already has SELECT on) — cross-referenced by comment in
-- both places so a future change to one is found by grep for the other. Promoting this to a real
-- shared function once `rls.sql` next lands in the same worktree is the natural follow-up; noted
-- in the handoff rather than worked around by reaching into a file owned by parallel work.
--
-- Used in TWO places, both updated here: `broadcast_recipients_guard_insert` (0007's "belt and
-- braces over the FK" trigger — the DATABASE'S OWN copy of AC-S4) and `materialize.ts`'s own
-- SELECT (see that file's diff in this round). An arch/integration test
-- (`apps/api/test/acceptance/RT4-01.forged-backlog-becomes-a-mailing-list.test.ts`, moved from the
-- regression staging area in this same round) reads the value at the decision point: a subscriber
-- whose ONLY consent is `operator_release` never appears in `broadcast_recipients`, proven against
-- both the query path and — because the trigger is the one that actually enforces it — the
-- database path too.
CREATE OR REPLACE FUNCTION broadcast_recipients_guard_insert() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  sub subscribers%ROWTYPE;
BEGIN
  -- 1. The caller does not get to choose this: it is pinned, so the FK above does the work.
  NEW.subscriber_is_active := true;

  SELECT * INTO sub FROM subscribers
   WHERE tenant_id = NEW.tenant_id AND id = NEW.subscriber_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'subscriber % is not visible in tenant % (AC-B1)',
      NEW.subscriber_id, NEW.tenant_id USING ERRCODE = 'foreign_key_violation';
  END IF;

  -- 2. The address is the subscriber's, never the caller's: a recipient row addressed to some
  --    other mailbox is unrepresentable (AC-B1).
  NEW.email := sub.email;

  -- 3. AC-S4, belt and braces over the FK: consent evidence must exist, in both consent modes —
  --    AND it must be SENDABLE evidence. RT4-01 (Round 12): "sendable consent" — kept identical to
  --    domain/broadcast/materialize.ts's own copy of this predicate; see this migration's header
  --    for why the two are not one shared function.
  IF NOT EXISTS (
    SELECT 1 FROM consent_records c
     WHERE c.tenant_id = NEW.tenant_id AND c.subscriber_id = NEW.subscriber_id
       AND c.state = 'confirmed' AND c.revoked_at IS NULL
       AND c.trust_basis = 'dmarc_verified'
  ) THEN
    RAISE EXCEPTION 'subscriber % has no live, sendable (dmarc_verified) confirmed consent record (AC-S4/RT4-01)',
      NEW.subscriber_id USING ERRCODE = 'check_violation';
  END IF;

  -- 4. AC-B5 / A7: a suppressed address is never materialised into a send list.
  IF EXISTS (
    SELECT 1 FROM suppressions s
     WHERE s.tenant_id = NEW.tenant_id AND s.email = sub.email
       AND (s.permanent OR s.expires_at > now())
  ) THEN
    RAISE EXCEPTION 'address % is suppressed and cannot be added to a broadcast (AC-B5)', sub.email
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END
$$;
