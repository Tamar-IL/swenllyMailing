-- 0455_form_code_copied.sql: which code for the owner's site was last copied from the screen, and when.
-- release: compatible
-- (Two new empty columns. The release before it neither reads nor writes them. It also reads forms made in the new kinds and
-- layouts, which live inside `draft` and `content`: it shows their page without the new look, and offers the plain HTML code.)
--
-- The code is pasted into the owner's site by hand and tells us nothing from there. `mark` names the code (its owner's words,
-- questions, look and settings), so the screen can say truthfully that what was copied is not what the form is now.
ALTER TABLE signup_forms
  ADD COLUMN code_copied_mark text CHECK (code_copied_mark ~ '^[0-9a-f]{8}$'),
  ADD COLUMN code_copied_at   timestamptz,
  ADD CONSTRAINT signup_forms_copied_whole CHECK ((code_copied_mark IS NULL) = (code_copied_at IS NULL));
