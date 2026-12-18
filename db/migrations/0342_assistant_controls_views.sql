-- 0342_assistant_controls_views.sql — FT-2 Phase 4 (docs/design/20-ft2-architecture.md §6.4, §6.6, §9).
-- Kill switches, `broadcasts.has_body_html`, the two views the assistant role reads, and the triggers that pin every
-- assistant insert to its provenance.

-- ---- the three off-switches ---------------------------------------------------------------------------------------
-- GLOBAL runtime flag (operator script, no redeploy). One row, enforced.
CREATE TABLE platform_flags (
  id                 boolean PRIMARY KEY DEFAULT true CHECK (id),
  assistant_enabled  boolean NOT NULL DEFAULT true,
  updated_at         timestamptz
);
INSERT INTO platform_flags (id) VALUES (true);

ALTER TABLE tenants ADD COLUMN assistant_disabled_at timestamptz;   -- operator: this tenant's assistant is off
ALTER TABLE tenants ADD COLUMN assistant_owner_off_at timestamptz;  -- the OWNER's own off-switch (Amendment 13)

-- The operator flag is platform-controlled, the same pattern as 0260's outbound pause: the tenant-bound app role
-- (which also serves the owner's settings route) may change only the owner's own switch.
CREATE FUNCTION tenants_guard_assistant_disabled() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.assistant_disabled_at IS DISTINCT FROM OLD.assistant_disabled_at
     AND current_user IN ('swenlly_app', 'swenlly_assistant') THEN
    RAISE EXCEPTION 'assistant_disabled_at is platform-controlled: % may not change it', current_user
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tenants_guard_assistant_disabled BEFORE UPDATE ON tenants
  FOR EACH ROW EXECUTE FUNCTION tenants_guard_assistant_disabled();

-- ---- broadcasts.has_body_html -------------------------------------------------------------------------------------
-- A broadcast with HTML is SENT as HTML (`send.ts`), so an assistant edit of `body_text` alone would send the old HTML.
-- The assistant role may not read `body_html` at all; this generated column is the only thing it learns about it, and
-- its UPDATE policy refuses a draft that has any.
ALTER TABLE broadcasts ADD COLUMN has_body_html boolean GENERATED ALWAYS AS (body_html IS NOT NULL AND body_html <> '') STORED;

-- ---- views (security_invoker: the invoker's own column grants and RLS apply underneath) ----------------------------
CREATE VIEW v_assistant_compose_context WITH (security_invoker = true) AS
  SELECT id AS tenant_id, slug::text AS slug, display_name, consent_mode::text AS consent_mode, settings FROM tenants;

-- The facts `deriveSetupState` reads, WITHOUT the four columns doc 20 §5 withholds from the assistant (the template's
-- name, the two test-mail addresses, the open batch id). A security_invoker view needs the invoker to hold SELECT on
-- every underlying column its definition references, so `v_setup_state` itself could not be granted to the role without
-- granting `test_sends.sent_to` (an address). The two `has_`/`_present` booleans replace the withheld ids.
CREATE VIEW v_assistant_setup_facts WITH (security_invoker = true) AS
  SELECT t.id AS tenant_id,
    (SELECT count(*) FROM import_batches b WHERE b.tenant_id = t.id AND b.owner_ready_at IS NOT NULL
        AND b.status IN ('ready','committing','committed','halted'))::integer AS recipients_done_count,
    (SELECT count(*) FROM import_batches b WHERE b.tenant_id = t.id AND b.owner_ready_at IS NOT NULL
        AND b.status = 'expired')::integer AS recipients_expired_count,
    (SELECT max(b.staged_expires_at) FROM import_batches b WHERE b.tenant_id = t.id
        AND b.status IN ('uploaded','parsing','staged','mapped')) AS recipients_staged_expires_at,
    (SELECT max(b.ready_expires_at) FROM import_batches b WHERE b.tenant_id = t.id AND b.owner_ready_at IS NOT NULL
        AND b.status = 'ready') AS recipients_ready_expires_at,
    (SELECT count(*) FROM groups g WHERE g.tenant_id = t.id AND g.archived_at IS NULL AND g.owner_saved_at IS NOT NULL)::integer AS groups_done_count,
    (SELECT count(*) FROM groups g WHERE g.tenant_id = t.id AND g.archived_at IS NULL AND g.name_origin = 'assistant'
        AND g.owner_saved_at IS NULL)::integer AS groups_pending_count,
    (SELECT count(*) FROM templates x WHERE x.tenant_id = t.id AND x.owner_saved_at IS NOT NULL)::integer AS templates_done_count,
    (SELECT count(*) FROM templates x WHERE x.tenant_id = t.id AND x.created_by_actor = 'assistant'
        AND x.owner_saved_at IS NULL)::integer AS templates_pending_count,
    (SELECT count(*) FROM broadcasts d WHERE d.tenant_id = t.id AND d.status = 'draft')::integer AS drafts_count,
    (SELECT count(*) FROM test_sends s WHERE s.tenant_id = t.id AND s.confirmed_at IS NOT NULL)::integer AS test_done_count,
    (SELECT count(*) FROM test_sends s WHERE s.tenant_id = t.id AND s.confirmed_at IS NULL AND s.failed_at IS NULL)::integer AS test_pending_count,
    (SELECT COALESCE(sum((b.counts ->> 'new')::integer), 0) FROM import_batches b WHERE b.tenant_id = t.id
        AND b.owner_ready_at IS NOT NULL AND b.status IN ('ready','committing','committed','halted'))::integer AS recipients_saved_total,
    (SELECT COALESCE(sum(b.confirmed), 0) FROM import_batches b WHERE b.tenant_id = t.id AND b.owner_ready_at IS NOT NULL
        AND b.status IN ('ready','committing','committed','halted'))::integer AS recipients_confirmed_total,
    (SELECT max(b.rows_purged_at) FROM import_batches b WHERE b.tenant_id = t.id AND b.owner_ready_at IS NOT NULL
        AND b.status = 'expired') AS recipients_expired_at,
    (SELECT count(*) FROM subscribers s WHERE s.tenant_id = t.id AND s.status = 'ACTIVE' AND NOT s.is_test)::integer AS active_subscribers_count,
    (SELECT count(*) FROM import_batches b WHERE b.tenant_id = t.id AND b.owner_ready_at IS NOT NULL
        AND b.status = 'ready')::integer AS recipients_ready_count,
    EXISTS (SELECT 1 FROM import_batches b WHERE b.tenant_id = t.id
        AND b.status IN ('uploaded','parsing','staged','mapped')) AS recipients_has_open_batch,
    EXISTS (SELECT 1 FROM test_sends s WHERE s.tenant_id = t.id AND s.confirmed_at IS NULL AND s.failed_at IS NULL) AS test_pending_present,
    (SELECT s.sent_at IS NOT NULL FROM test_sends s WHERE s.tenant_id = t.id AND s.confirmed_at IS NULL AND s.failed_at IS NULL
        ORDER BY s.requested_at DESC, s.id DESC LIMIT 1) AS test_pending_sent
  FROM tenants t;

-- ---- triggers that pin an assistant write to its provenance --------------------------------------------------------
-- They fire for the assistant role only (`WHEN current_user = ...`), and set what the role has no grant to set.
CREATE FUNCTION broadcasts_assistant_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.ai_assisted := true;
  NEW.lint_status := 'unchecked';
  NEW.lint_findings := '[]'::jsonb;
  RETURN NEW;
END $$;
CREATE TRIGGER broadcasts_assistant_insert BEFORE INSERT ON broadcasts
  FOR EACH ROW WHEN (current_user = 'swenlly_assistant') EXECUTE FUNCTION broadcasts_assistant_insert();

CREATE FUNCTION templates_assistant_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.created_by_actor := 'assistant';
  NEW.owner_saved_at := NULL;
  NEW.created_by_user_id := NULL;
  NEW.lint_status := 'unchecked';
  NEW.lint_findings := '[]'::jsonb;
  NEW.lint_checked_at := NULL;
  RETURN NEW;
END $$;
CREATE TRIGGER templates_assistant_insert BEFORE INSERT ON templates
  FOR EACH ROW WHEN (current_user = 'swenlly_assistant') EXECUTE FUNCTION templates_assistant_insert();

CREATE FUNCTION groups_assistant_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.name_origin := 'assistant';
  NEW.owner_saved_at := NULL;
  NEW.archived_at := NULL;
  RETURN NEW;
END $$;
CREATE TRIGGER groups_assistant_insert BEFORE INSERT ON groups
  FOR EACH ROW WHEN (current_user = 'swenlly_assistant') EXECUTE FUNCTION groups_assistant_insert();

CREATE FUNCTION test_sends_assistant_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.requested_by := 'assistant';
  NEW.verified_address_id := NULL;
  NEW.requested_by_user_id := NULL;
  RETURN NEW;
END $$;
CREATE TRIGGER test_sends_assistant_insert BEFORE INSERT ON test_sends
  FOR EACH ROW WHEN (current_user = 'swenlly_assistant') EXECUTE FUNCTION test_sends_assistant_insert();
