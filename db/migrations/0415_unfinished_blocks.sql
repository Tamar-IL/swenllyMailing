-- 0415_unfinished_blocks.sql — the parts of a designed draft that are not finished yet.
--
-- `design` holds only complete blocks, because it is what is rendered, reviewed and sent. A block the owner has begun
-- (one column of two, a picture with no words) is kept beside it, with its place in the message, so leaving the page
-- loses nothing. It is never rendered. While there is one, the lint blocks the send (L-18). It counts as content: a
-- change bumps `content_version`, so a review and a save made in another window are both seen to be stale.
ALTER TABLE broadcasts ADD COLUMN unfinished jsonb
  CHECK (unfinished IS NULL OR (jsonb_typeof(unfinished -> 'blocks') = 'array' AND pg_column_size(unfinished) <= 400000));

CREATE OR REPLACE FUNCTION broadcasts_content_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  resumable boolean := OLD.status = 'paused' AND OLD.paused_reason IN
    ('audience_changed', 'audience_empty', 'audience_group_unusable', 'audience_unchosen', 'plan_limit');
  content_changed boolean := NEW.subject IS DISTINCT FROM OLD.subject
     OR NEW.subject_b IS DISTINCT FROM OLD.subject_b
     OR NEW.body_text IS DISTINCT FROM OLD.body_text
     OR NEW.body_html IS DISTINCT FROM OLD.body_html
     OR NEW.design IS DISTINCT FROM OLD.design
     OR NEW.unfinished IS DISTINCT FROM OLD.unfinished;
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

DROP TRIGGER broadcasts_edited ON broadcasts;
CREATE TRIGGER broadcasts_edited BEFORE UPDATE ON broadcasts
  FOR EACH ROW WHEN (NEW.subject IS DISTINCT FROM OLD.subject OR NEW.subject_b IS DISTINCT FROM OLD.subject_b
    OR NEW.body_text IS DISTINCT FROM OLD.body_text OR NEW.body_html IS DISTINCT FROM OLD.body_html
    OR NEW.design IS DISTINCT FROM OLD.design OR NEW.unfinished IS DISTINCT FROM OLD.unfinished
    OR NEW.audience_kind IS DISTINCT FROM OLD.audience_kind
    OR NEW.audience_group_id IS DISTINCT FROM OLD.audience_group_id)
  EXECUTE FUNCTION broadcasts_edited();
