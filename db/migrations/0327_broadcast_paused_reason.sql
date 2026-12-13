-- 0327 (FT-2 Phase 2): why the send JOB paused a broadcast, when the cause is one the owner can clear by
-- reviewing again (`audience_changed`, `audience_empty`, `audience_group_unusable`, `audience_unchosen`).
-- A broadcast paused with one of these may be re-scheduled through the normal review (fresh digest). Any other
-- pause (owner_inactive, operator holds) has NULL here and is not resumable. Set only by the send job, cleared by
-- scheduling or cancelling. The content guard now lets such a pause change its AUDIENCE (never its text), so the
-- owner can pick another group or an explicit audience; that bumps `content_version` like any audience change.
ALTER TABLE broadcasts ADD COLUMN paused_reason text;
ALTER TABLE broadcasts ADD CONSTRAINT broadcasts_paused_reason_shape CHECK (
  paused_reason IS NULL OR (status = 'paused' AND paused_reason IN
    ('audience_changed', 'audience_empty', 'audience_group_unusable', 'audience_unchosen')));

CREATE OR REPLACE FUNCTION broadcasts_content_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.content_version := OLD.content_version;
  IF NEW.subject IS DISTINCT FROM OLD.subject
     OR NEW.body_text IS DISTINCT FROM OLD.body_text
     OR NEW.body_html IS DISTINCT FROM OLD.body_html
     OR NEW.audience_kind IS DISTINCT FROM OLD.audience_kind
     OR NEW.audience_group_id IS DISTINCT FROM OLD.audience_group_id THEN
    IF OLD.status <> 'draft' THEN
      -- The one exception: a pause the owner can clear may change who receives it, never what it says.
      IF NOT (OLD.status = 'paused' AND OLD.paused_reason IS NOT NULL
              AND NEW.subject IS NOT DISTINCT FROM OLD.subject
              AND NEW.body_text IS NOT DISTINCT FROM OLD.body_text
              AND NEW.body_html IS NOT DISTINCT FROM OLD.body_html) THEN
        RAISE EXCEPTION 'the content and audience of a % broadcast are frozen', OLD.status
          USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    NEW.content_version := OLD.content_version + 1;
    IF OLD.status <> 'draft' THEN
      -- A paused row keeps its lint and labelling (its text did not change, and the table's CHECKs require
      -- them for every non-draft status); the schedule gate re-lints before it goes out again.
      NEW.send_locked_at := NULL;
      RETURN NEW;
    END IF;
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
