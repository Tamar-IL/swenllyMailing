-- 0330_setup_state.sql — FT-2 Phase 3 (docs/design/20-ft2-architecture.md §5): the setup state.
--
-- Setup progress is DERIVED from the real records (import batches, groups, templates, test sends).
-- Nothing here stores "step done". What is stored is the owner's CHOICE to skip a step: one row per
-- (tenant, step), deleted again by an un-skip. Phase 3 stores no `last_mode`, no `dismissed_at`, no
-- conversation pointer: those belong to the assistant (Phase 4/5) and to a per-session UI dismissal
-- (doc 21 §1: "Dismissal is per-session"), so a column for them now would be a column nobody writes.
--
-- ONE CLOCK: `skipped_at` has no default; the application writes it from the injected clock.
-- `v_setup_state` holds NO `now()` and no config: it returns raw facts, and
-- `domain/setup/state.ts#deriveSetupState` applies the table with the injected clock.
CREATE TYPE setup_step AS ENUM ('recipients', 'groups', 'template', 'test_email');

CREATE TABLE setup_step_skips (
  tenant_id           uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  step                setup_step NOT NULL,
  skipped_at          timestamptz NOT NULL,
  skipped_by_user_id  uuid REFERENCES users (id),
  PRIMARY KEY (tenant_id, step)
);

-- One row per tenant visible to the caller (`tenants` is under RLS and the view is security_invoker,
-- so a session sees its own tenant's row and nothing else). Every count is a count of OWNER events.
CREATE VIEW v_setup_state WITH (security_invoker = true) AS
SELECT
  t.id AS tenant_id,
  -- ① a list the owner saved ("list ready"); `expired` = a saved list the 30-day sweep deleted.
  (SELECT count(*) FROM import_batches b WHERE b.tenant_id = t.id AND b.owner_ready_at IS NOT NULL
      AND b.status IN ('ready', 'committing', 'committed', 'halted'))::int        AS recipients_done_count,
  (SELECT count(*) FROM import_batches b WHERE b.tenant_id = t.id AND b.owner_ready_at IS NOT NULL
      AND b.status = 'expired')::int                                              AS recipients_expired_count,
  (SELECT max(b.staged_expires_at) FROM import_batches b WHERE b.tenant_id = t.id
      AND b.status IN ('uploaded', 'parsing', 'staged', 'mapped'))                AS recipients_staged_expires_at,
  (SELECT max(b.ready_expires_at) FROM import_batches b WHERE b.tenant_id = t.id
      AND b.owner_ready_at IS NOT NULL AND b.status = 'ready')                    AS recipients_ready_expires_at,
  -- ② groups
  (SELECT count(*) FROM groups g WHERE g.tenant_id = t.id AND g.archived_at IS NULL
      AND g.owner_saved_at IS NOT NULL)::int                                      AS groups_done_count,
  (SELECT count(*) FROM groups g WHERE g.tenant_id = t.id AND g.archived_at IS NULL
      AND g.name_origin = 'assistant' AND g.owner_saved_at IS NULL)::int          AS groups_pending_count,
  -- ③ template
  (SELECT count(*) FROM templates x WHERE x.tenant_id = t.id
      AND x.owner_saved_at IS NOT NULL)::int                                      AS templates_done_count,
  (SELECT count(*) FROM templates x WHERE x.tenant_id = t.id
      AND x.created_by_actor = 'assistant' AND x.owner_saved_at IS NULL)::int     AS templates_pending_count,
  (SELECT count(*) FROM broadcasts d WHERE d.tenant_id = t.id AND d.status = 'draft')::int AS drafts_count,
  -- ④ test email: "הגיע" clicked; a pending one is sent or queued and not yet confirmed or failed.
  (SELECT count(*) FROM test_sends s WHERE s.tenant_id = t.id AND s.confirmed_at IS NOT NULL)::int AS test_done_count,
  (SELECT count(*) FROM test_sends s WHERE s.tenant_id = t.id AND s.confirmed_at IS NULL
      AND s.failed_at IS NULL)::int                                               AS test_pending_count
FROM tenants t;
