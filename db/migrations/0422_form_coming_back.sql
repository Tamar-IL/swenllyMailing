-- A "כן" to a form's mail may bring back only the left-out topics that very mail named: what it named is kept with the request.
-- release: compatible
ALTER TABLE signup_form_submissions ADD COLUMN coming_back jsonb;
-- A choice made by confirming a form is told apart from the reader's own answers, which end an older mail's offer.
ALTER TABLE preference_changes ADD COLUMN from_form boolean NOT NULL DEFAULT false;
