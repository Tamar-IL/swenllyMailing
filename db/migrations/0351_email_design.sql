-- 0351_email_design.sql — designed emails, and the A/B subject.
--
-- `design` is DATA (a versioned list of blocks, `domain/design/model.ts`), never markup: the HTML is rendered from it
-- at read and send time by one pure function, so nothing in this table can carry a script, an image or a tracker.
-- `body_text` stays NOT NULL and is derived from the design by the server on every save.
--
--   * A designed message has no hand-written `body_html`: two sources for one HTML part cannot coexist.
--   * `design` and `subject_b` are CONTENT: they join the version/lint/lock/freeze trigger, so an acknowledgement or a
--     review digest can never survive a changed design, and nothing changes after the draft state.
--   * A template still carries no file block, in either representation.
ALTER TABLE broadcasts
  ADD COLUMN design    jsonb,
  ADD COLUMN subject_b text CHECK (subject_b IS NULL OR (btrim(subject_b) <> '' AND length(subject_b) <= 200)),
  ADD CONSTRAINT broadcasts_design_shape CHECK (design IS NULL OR (body_html IS NULL
    AND jsonb_typeof(design -> 'blocks') = 'array' AND octet_length(design::text) <= 400000));

ALTER TABLE templates
  ADD COLUMN design jsonb,
  ADD CONSTRAINT templates_design_shape CHECK (design IS NULL OR (jsonb_typeof(design -> 'blocks') = 'array'
    AND octet_length(design::text) <= 400000
    AND NOT jsonb_path_exists(design, '$.blocks[*] ? (@.type == "file")')
    -- A block shown to one group names a group of this list: it belongs to a draft, not to a reusable template.
    AND NOT jsonb_path_exists(design, '$.blocks[*] ? (@.showTo != null)')));

-- Which subject a recipient got. NULL = the broadcast had one subject.
ALTER TABLE broadcast_recipients ADD COLUMN subject_variant text CHECK (subject_variant IN ('a', 'b'));

CREATE OR REPLACE FUNCTION broadcasts_content_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  resumable boolean := OLD.status = 'paused' AND OLD.paused_reason IN
    ('audience_changed', 'audience_empty', 'audience_group_unusable', 'audience_unchosen');
  content_changed boolean := NEW.subject IS DISTINCT FROM OLD.subject
     OR NEW.subject_b IS DISTINCT FROM OLD.subject_b
     OR NEW.body_text IS DISTINCT FROM OLD.body_text
     OR NEW.body_html IS DISTINCT FROM OLD.body_html
     OR NEW.design IS DISTINCT FROM OLD.design;
BEGIN
  NEW.content_version := OLD.content_version;
  IF content_changed
     OR NEW.audience_kind IS DISTINCT FROM OLD.audience_kind
     OR NEW.audience_group_id IS DISTINCT FROM OLD.audience_group_id THEN
    IF OLD.status <> 'draft' AND NOT (resumable AND NOT content_changed) THEN
      RAISE EXCEPTION 'the content and audience of a % broadcast are frozen', OLD.status
        USING ERRCODE = 'check_violation';
    END IF;
    NEW.content_version := OLD.content_version + 1;
    NEW.send_locked_at := NULL;
    IF OLD.status = 'draft' THEN
      NEW.lint_status := 'unchecked';
      NEW.lint_findings := '[]'::jsonb;
      NEW.lint_checked_at := NULL;
      NEW.lint_warnings_acknowledged := false;
      NEW.has_advertising_label := false;
      NEW.has_sender_identification := false;
      NEW.has_optout_instructions := false;
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION templates_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION 'templates.tenant_id is immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.created_by_actor IS DISTINCT FROM OLD.created_by_actor THEN
    RAISE EXCEPTION 'templates.created_by_actor is immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.owner_saved_at IS NOT NULL AND NEW.owner_saved_at IS DISTINCT FROM OLD.owner_saved_at THEN
    RAISE EXCEPTION 'an owner-saved template cannot be un-saved or re-saved' USING ERRCODE = 'check_violation';
  END IF;
  NEW.content_version := OLD.content_version;
  IF NEW.subject IS DISTINCT FROM OLD.subject OR NEW.body_text IS DISTINCT FROM OLD.body_text
     OR NEW.design IS DISTINCT FROM OLD.design THEN
    NEW.content_version := OLD.content_version + 1;
  END IF;
  RETURN NEW;
END $$;
