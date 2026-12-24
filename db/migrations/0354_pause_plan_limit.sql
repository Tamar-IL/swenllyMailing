-- 0354_pause_plan_limit.sql — a message scheduled days ahead is counted against the plan again when it leaves.
-- `plan_limit`: the plan did not cover it at that moment (quota, subscriber ceiling or billing state). The owner may
-- choose a smaller group or upgrade, and schedule again, so it is an audience pause like the others.
ALTER TABLE broadcasts DROP CONSTRAINT broadcasts_paused_reason_shape;
ALTER TABLE broadcasts ADD CONSTRAINT broadcasts_paused_reason_shape CHECK (
  (status = 'paused') = (paused_reason IS NOT NULL)
  AND (paused_reason IS NULL OR paused_reason IN
    ('audience_changed', 'audience_empty', 'audience_group_unusable', 'audience_unchosen', 'plan_limit', 'owner_inactive', 'operator', 'unrecorded')));

CREATE OR REPLACE FUNCTION broadcasts_content_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  resumable boolean := OLD.status = 'paused' AND OLD.paused_reason IN
    ('audience_changed', 'audience_empty', 'audience_group_unusable', 'audience_unchosen', 'plan_limit');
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
