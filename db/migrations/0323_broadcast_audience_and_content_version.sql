-- 0323_broadcast_audience_and_content_version.sql — FT-2 Phase 2 (doc 20 §3.1, §4.1).
--
--   * audience_kind / audience_group_id (M6): NULL means "not chosen", never "everyone".
--   * content_version + send_locked_at (B4): the draft send lock and the review digest's version.
--   * from_template_id / ai_assisted (FT2-AC-4 provenance).
--
-- The numbering differs from doc 20's table (0320-0323): 0320/0321 were taken by Phase 1 fixes.
--
-- The doc's CHECK `(audience_kind = 'group') = (audience_group_id IS NOT NULL)` is NULL (so it
-- PASSES) when audience_kind is NULL, which would allow a group id with no kind. It is written
-- with IS NOT DISTINCT FROM here so that shape is unrepresentable.
CREATE TYPE broadcast_audience_kind AS ENUM ('all', 'group');

ALTER TABLE broadcasts
  ADD COLUMN audience_kind     broadcast_audience_kind,
  ADD COLUMN audience_group_id uuid,
  ADD COLUMN content_version   integer NOT NULL DEFAULT 1 CHECK (content_version >= 1),
  ADD COLUMN send_locked_at    timestamptz,
  ADD COLUMN ai_assisted       boolean NOT NULL DEFAULT false,
  ADD COLUMN from_template_id  uuid,
  ADD CONSTRAINT broadcasts_audience_shape
    CHECK ((audience_kind IS NOT DISTINCT FROM 'group') = (audience_group_id IS NOT NULL)),
  -- A group of ANOTHER tenant is unrepresentable (the tenant is part of the key; RI checks bypass
  -- RLS, so a single-column FK would resolve against a row RLS hides). RESTRICT: a group a
  -- broadcast names can be archived, never deleted, once that broadcast has left draft.
  ADD CONSTRAINT broadcasts_audience_group_fk FOREIGN KEY (tenant_id, audience_group_id)
    REFERENCES groups (tenant_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT broadcasts_from_template_fk FOREIGN KEY (tenant_id, from_template_id)
    REFERENCES templates (tenant_id, id) ON DELETE SET NULL (from_template_id);

-- Every entrance: whoever changes the content or the audience of a draft (the owner's PATCH, a
-- future assistant UPDATE, a script) bumps the version, drops the lint, the warning
-- acknowledgement and the send lock. An acknowledgement can never survive changed text. After
-- the draft state, content and audience are frozen. The version cannot be set by a caller.
CREATE FUNCTION broadcasts_content_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.content_version := OLD.content_version;
  IF NEW.subject IS DISTINCT FROM OLD.subject
     OR NEW.body_text IS DISTINCT FROM OLD.body_text
     OR NEW.body_html IS DISTINCT FROM OLD.body_html
     OR NEW.audience_kind IS DISTINCT FROM OLD.audience_kind
     OR NEW.audience_group_id IS DISTINCT FROM OLD.audience_group_id THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'the content and audience of a % broadcast are frozen', OLD.status
        USING ERRCODE = 'check_violation';
    END IF;
    NEW.content_version := OLD.content_version + 1;
    NEW.lint_status := 'unchecked';
    NEW.lint_findings := '[]'::jsonb;
    NEW.lint_checked_at := NULL;
    NEW.lint_warnings_acknowledged := false;
    NEW.has_advertising_label := false;
    NEW.has_sender_identification := false;
    NEW.has_optout_instructions := false;
    NEW.send_locked_at := NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER broadcasts_content_change BEFORE UPDATE ON broadcasts
  FOR EACH ROW EXECUTE FUNCTION broadcasts_content_change();
