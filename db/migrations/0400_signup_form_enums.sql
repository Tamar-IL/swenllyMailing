-- 0400_signup_form_enums.sql: the new enum values 0401 and 0402 use. On their own because PostgreSQL refuses to use a
-- value in the transaction that added it.
ALTER TYPE consent_request_kind ADD VALUE IF NOT EXISTS 'web_form';
ALTER TYPE subscriber_source    ADD VALUE IF NOT EXISTS 'web_form';
ALTER TYPE group_member_source  ADD VALUE IF NOT EXISTS 'form';
