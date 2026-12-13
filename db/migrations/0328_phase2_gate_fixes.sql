-- 0328 (FT-2 Phase 2 gate fixes: code review 74, critic 75, QA 73).
-- 1. S-1: EVERY pause carries a reason code, so the UI never infers one from NULL. The audience reasons stay
--    resumable (an allow-list in the code); `owner_inactive` and `operator` are not.
-- 2. S-3: a draft whose group was deleted has no audience AND remembers why (`audience_group_gone`), so a
--    schedule can refuse it (`audience_unchosen`) even when no group is left to make the choice mandatory.
-- 3. CR-6: `test_sends.dispatched_at`, written and committed BEFORE the provider call, so a database failure
--    after a successful send can never cause a second mail.
UPDATE broadcasts SET paused_reason = 'operator' WHERE status = 'paused' AND paused_reason IS NULL;
ALTER TABLE broadcasts DROP CONSTRAINT broadcasts_paused_reason_shape;
ALTER TABLE broadcasts ADD CONSTRAINT broadcasts_paused_reason_shape CHECK (
  (status = 'paused') = (paused_reason IS NOT NULL)
  AND (paused_reason IS NULL OR paused_reason IN
    ('audience_changed', 'audience_empty', 'audience_group_unusable', 'audience_unchosen', 'owner_inactive', 'operator')));

ALTER TABLE broadcasts ADD COLUMN audience_group_gone boolean NOT NULL DEFAULT false;
ALTER TABLE test_sends ADD COLUMN dispatched_at timestamptz;

-- The 0327 exception now names the resumable reasons instead of "any reason".
CREATE OR REPLACE FUNCTION broadcasts_content_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE resumable boolean := OLD.status = 'paused' AND OLD.paused_reason IN
  ('audience_changed', 'audience_empty', 'audience_group_unusable', 'audience_unchosen');
BEGIN
  NEW.content_version := OLD.content_version;
  IF NEW.subject IS DISTINCT FROM OLD.subject
     OR NEW.body_text IS DISTINCT FROM OLD.body_text
     OR NEW.body_html IS DISTINCT FROM OLD.body_html
     OR NEW.audience_kind IS DISTINCT FROM OLD.audience_kind
     OR NEW.audience_group_id IS DISTINCT FROM OLD.audience_group_id THEN
    IF OLD.status <> 'draft' AND NOT (resumable
         AND NEW.subject IS NOT DISTINCT FROM OLD.subject
         AND NEW.body_text IS NOT DISTINCT FROM OLD.body_text
         AND NEW.body_html IS NOT DISTINCT FROM OLD.body_html) THEN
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
