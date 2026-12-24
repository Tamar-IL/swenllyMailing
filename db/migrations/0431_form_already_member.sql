-- 0431_form_already_member.sql — a sign-up form filled in with the address of somebody who is already on the list.
-- release: compatible
-- Decided when the request is mailed, and kept: they are told they are already on the list, and the form does not count them
-- among the people it brought.
ALTER TABLE signup_form_submissions ADD COLUMN already_member boolean NOT NULL DEFAULT false;
