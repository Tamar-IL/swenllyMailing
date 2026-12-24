-- 0404_form_safety.sql: a form that is being misused closes itself; the evidence knows what the mail said; and details a
-- stranger could have typed carry a mark.
-- release: compatible
-- (New columns that are empty or false for whatever the release before writes.)
ALTER TABLE signup_forms
  -- Why it was closed without the owner. NULL = the owner closed it, or it is open.
  ADD COLUMN paused_reason text CHECK (paused_reason IN ('few_answers', 'declines', 'bounces', 'complaints')),
  -- The owner opened it again: what came before is not held against it a second time.
  ADD COLUMN health_since  timestamptz,
  ADD CONSTRAINT signup_forms_reason_only_paused CHECK (paused_reason IS NULL OR status = 'paused');

-- The consent sentence exactly as it stood in the confirmation mail. The owner's words, not the reader's.
ALTER TABLE signup_form_submissions ADD COLUMN mailed_consent text;

-- Typed into a public page and never seen by the person whose "yes" let it in. Any later writing (the owner, an import) clears the mark.
ALTER TABLE subscribers             ADD COLUMN name_from_form boolean NOT NULL DEFAULT false;
ALTER TABLE subscriber_field_values ADD COLUMN from_form      boolean NOT NULL DEFAULT false;
CREATE FUNCTION clear_name_from_form() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.name_from_form := false; RETURN NEW; END $$;
CREATE TRIGGER subscribers_name_rewritten BEFORE UPDATE OF display_name ON subscribers FOR EACH ROW
  WHEN (OLD.name_from_form AND NEW.display_name IS DISTINCT FROM OLD.display_name) EXECUTE FUNCTION clear_name_from_form();
CREATE FUNCTION clear_value_from_form() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.from_form := false; RETURN NEW; END $$;
CREATE TRIGGER subscriber_field_values_rewritten BEFORE UPDATE ON subscriber_field_values FOR EACH ROW
  WHEN (OLD.from_form AND (NEW.value_text, NEW.value_num, NEW.value_date) IS DISTINCT FROM (OLD.value_text, OLD.value_num, OLD.value_date))
  EXECUTE FUNCTION clear_value_from_form();
